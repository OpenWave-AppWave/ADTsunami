import type { PgBoss } from "pg-boss";
import { runAnswer, waitingQuestions } from "@/lib/campaign-chat/chat";
import { withoutQueryValues } from "@/lib/db";
import { CHAT_QUEUE } from "@/lib/jobs";
import { beat } from "@/worker/job";
import { safely } from "@/worker/safely";

/**
 * The queue of questions about campaigns (feature 033): three are answered side by side, each for up to some minutes, and
 * hold up no other queue. Never tried again by itself, because every try is paid. A job without an id is the round of every
 * minute: it ends answers whose worker died and sends lost questions again.
 */
export async function workChat(boss: PgBoss, answer: typeof runAnswer = runAnswer) {
  await boss.createQueue(CHAT_QUEUE, { expireInSeconds: 900, retryLimit: 0 });
  await boss.schedule(CHAT_QUEUE, "* * * * *", null, { tz: "UTC" });
  await boss.work<{ id: string } | null>(CHAT_QUEUE, { localConcurrency: 3, batchSize: 1, pollingIntervalSeconds: 1 }, safely(async ([job]) => {
    void beat();
    if (job.data?.id) {
      const outcome = await withoutQueryValues(answer(job.data.id, { stop: job.signal }));
      if (outcome !== "skipped") console.log(`campaign-chat: one ${outcome}`);
      return;
    }
    for (const id of await withoutQueryValues(waitingQuestions())) await boss.send(CHAT_QUEUE, { id });
  }));
}

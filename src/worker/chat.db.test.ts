import { randomUUID } from "node:crypto";
import { PgBoss } from "pg-boss";
import { afterAll, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { CHAT_QUEUE } from "@/lib/jobs";
import { workChat } from "./chat";

afterAll(async () => {
  await db.$client.end();
});

it("three long answers are written side by side, a fourth waits, and none of them holds up another queue", async () => {
  const boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, supervise: false, schedule: false });
  await boss.start();
  const over = Promise.withResolvers<"done">();
  const begun: string[] = [];
  await workChat(boss, (id) => (begun.push(id), over.promise));
  const managed = vi.fn(async () => {});
  await boss.createQueue("manager");
  await boss.work("manager", { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 1 }, managed);
  const ids = Array.from({ length: 4 }, () => randomUUID());
  for (const id of ids) await boss.send(CHAT_QUEUE, { id });
  await vi.waitFor(() => expect(begun).toHaveLength(3), { timeout: 10_000 });
  await boss.send("manager", {});
  await vi.waitFor(() => expect(managed).toHaveBeenCalledTimes(1), { timeout: 4_000 });
  expect(begun).toHaveLength(3);
  over.resolve("done");
  await vi.waitFor(() => expect(begun.toSorted()).toEqual(ids.toSorted()), { timeout: 10_000 });
  // Paid for each time: a job that failed is not tried again by itself.
  expect(await boss.getQueue(CHAT_QUEUE)).toMatchObject({ retryLimit: 0 });
  await boss.stop({ graceful: false });
});

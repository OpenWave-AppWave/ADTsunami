import { type JobWithMetadata, PgBoss } from "pg-boss";
import { followJobs } from "@/lib/ad-publish";
import { deleteUnusedPhotos, pollPendingImages } from "@/lib/ad-generator/service";
import { runWriting, waitingRuns } from "@/lib/ad-generator/writing";
import { closeInterrupted } from "@/lib/ad-changes";
import { fetchPictures, queueNews, readPages } from "@/lib/ad-library";
import { runBackfills } from "@/lib/ad-backfill";
import { eachAlone } from "@/lib/each-alone";
import { fillQuestions } from "@/lib/form-words";
import { refreshCreatives } from "@/lib/ad-previews";
import { scoreAccount, scoreDueAccounts } from "@/lib/ad-scores";
import { checkVideo, deleteUnusedVideos, pendingVideos } from "@/lib/ad-videos";
import { refreshAccount, runAdsSync } from "@/lib/ads-sync";
import { evaluateAlerts } from "@/lib/alerts";
import { withoutQueryValues } from "@/lib/db";
import { beatWorker } from "@/lib/health";
import { queueErasures } from "@/lib/connect/erasure-out";
import { runOutbox } from "@/lib/connect/outbox";
import { LIBRARY_QUEUE, OCEAN_QUEUE, RECORDINGS_QUEUE, REFRESH_QUEUE, REPORTS_QUEUE, VIDEOS_QUEUE, WRITING_QUEUE } from "@/lib/jobs";
import { runLeadsSync } from "@/lib/leads-import";
import { runAutopilot } from "@/lib/manager/autopilot";
import { dueAccounts, runPlan } from "@/lib/manager/plan";
import { cleanUpReads } from "@/lib/connect/reads";
import { cleanUpOauth } from "@/lib/oauth-grants";
import { pendingRecordings, processRecording, removeOrphans, sweepRecordings } from "@/lib/recordings";
import { expireReports, makeReport, pendingReports } from "@/lib/reports";
import { workChat } from "@/worker/chat";
import { beat, beating, withTimeout } from "@/worker/job";
import { notificationsRound } from "@/worker/notifications";
import { safely } from "@/worker/safely";

// Fail at start, not at the first sync: credentials need the key material, links need the public URL.
for (const name of ["ENCRYPTION_KEYS", "BETTER_AUTH_URL"]) if (!process.env[name]) throw new Error(`${name} is not set`);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const boss = new PgBoss(databaseUrl);
boss.on("error", (error) => console.error("pg-boss error", error instanceof Error ? error.message : error));
// Also a handler that never returns: its job fails without it, and its queue stands still. Type and queue only: others quote queries.
boss.on("warning", ({ data }: { data?: { type?: string; queue?: string; name?: string } }) => console.error(`pg-boss warning: ${data?.type ?? "unknown"} ${data?.queue ?? data?.name ?? ""}`));
await boss.start();

// Alert rules (feature 010): after every sync round that brought new figures, and hourly. One evaluation runs at a
// time, with at most one more waiting.
await boss.createQueue("alerts", { policy: "stately", expireInSeconds: 600 });
await boss.schedule("alerts", "5 * * * *", null, { tz: "UTC" });
await boss.work("alerts", beating(async (signal) => {
  const s = await withoutQueryValues(evaluateAlerts(undefined, undefined, signal));
  if (s.opened || s.resolved) console.log(`alerts: ${s.opened} opened, ${s.resolved} resolved (${s.rules} rules)`);
}));
// Every minute: stale connections are re-listed and up to 5 due accounts synced (each at most 8 minutes), then the ads
// of accounts synced since their last scoring get their winner, loser and fatigue badges (feature 012), then up to 2
// requested backfills read up to 3 older months each (feature 020).
// Created first: the sync below queues manager runs.
await boss.createQueue("manager", { expireInSeconds: 1800 });
await boss.createQueue("ads-sync", { expireInSeconds: 900 });
await boss.schedule("ads-sync", "* * * * *", null, { tz: "UTC" });
await boss.work("ads-sync", beating(async (signal) => {
  const s = await runAdsSync(undefined, signal);
  if (s.listed + s.claimed) console.log(`ads-sync: listed ${s.listed} connections, synced ${s.synced} of ${s.claimed} accounts`);
  if (s.synced) await boss.send("alerts");
  const scored = await withoutQueryValues(scoreDueAccounts(undefined, signal));
  if (scored) console.log(`ads-sync: scored the ads of ${scored} accounts`);
  if (s.synced) await boss.send("manager", { daily: false });
  const backfilled = await withoutQueryValues(runBackfills(undefined, signal));
  if (backfilled) console.log(`ads-sync: read older data of ${backfilled} accounts`);
}));
// "Refresh" (one job per click, limited in `requestSync`): at once and on a queue of its own, since a round above may be
// busy with other accounts or older data for minutes. The lease keeps the two from syncing one account twice.
await boss.createQueue(REFRESH_QUEUE, { expireInSeconds: 900, retryLimit: 0 });
await boss.work<{ id: string }>(REFRESH_QUEUE, { localConcurrency: 2, batchSize: 1, pollingIntervalSeconds: 1 }, safely(async ([job]) => {
  void beat();
  if (!(await withoutQueryValues(refreshAccount(job.data.id)))) return;
  await boss.send("alerts");
  try {
    await withoutQueryValues(scoreAccount(job.data.id));
  } finally {
    await boss.send("manager", { daily: false });
  }
}));
// The AI manager (feature 019), one run at a time: every tracked account at 07:30 Europe/Warsaw (with
// the AI's texts; late when the worker was not up by then), and after syncs those without a run for 6 hours (no AI); autopilot follows each account's run.
await boss.schedule("manager", "30 7 * * *", { daily: true }, { tz: "Europe/Warsaw", missed: "once" });
await boss.work<{ daily?: boolean }>("manager", { localConcurrency: 1, batchSize: 1 }, safely(async ([job]) => {
  void beat();
  const daily = job.data?.daily === true;
  await eachAlone("manager: an account", await dueAccounts(daily ? "daily" : "sync"), async (id) => {
    const run = await withoutQueryValues(runPlan(id, { ai: daily, memberId: null }));
    const pilot = run.ok ? await withoutQueryValues(runAutopilot(id)) : null;
    console.log(`manager: ${run.ok ? `${run.count} recommendations, AI ${run.ai}` : run.error}${pilot?.applied || pilot?.stopped ? `, autopilot ${pilot.applied} changes${pilot.stopped ? ` (stopped: ${pilot.stopped})` : ""}` : ""}`);
  });
}));
// Every minute: changes in ad accounts that a restart cut off are closed as unknown, and the team is told.
await boss.createQueue("changes-lost", { policy: "stately", expireInSeconds: 60 });
await boss.schedule("changes-lost", "* * * * *", null, { tz: "UTC" });
await boss.work("changes-lost", beating(async () => {
  const closed = await withoutQueryValues(closeInterrupted());
  if (closed) console.log(`changes-lost: ${closed} interrupted changes closed`);
}));
// Every minute, up to 3 ads of one screen that Zernio may still be making, each asked about every 10 minutes (reads only). On a queue of its
// own: a finished ad is also read back, which with a slow Zernio takes longer than the minute above allows.
await boss.createQueue("ads-open", { policy: "stately", expireInSeconds: 600 });
await boss.schedule("ads-open", "* * * * *", null, { tz: "UTC" });
await boss.work("ads-open", beating(async (signal) => {
  const ended = await withoutQueryValues(followJobs(signal));
  if (ended) console.log(`ads-open: ${ended} ads nobody learned the outcome of`);
}));
// Every minute, on its own queue: lead polls when due (each source every 5 minutes), then ads and thumbnails of new leads.
await boss.createQueue("leads-sync", { expireInSeconds: 600 });
await boss.schedule("leads-sync", "* * * * *", null, { tz: "UTC" });
await boss.work("leads-sync", beating(async (signal) => {
  const s = await runLeadsSync(undefined, signal);
  if (s.zernio || s.native || s.ads || s.thumbnails) console.log(`leads-sync: read ${s.zernio ?? 0} Zernio and ${s.native ?? 0} native leads, ${s.ads} ads, ${s.thumbnails} thumbnails`);
}));
// At start and hourly: leads of forms made here that have only the keys of their questions get the whole texts.
await boss.createQueue("lead-questions", { policy: "stately", expireInSeconds: 600 });
await boss.schedule("lead-questions", "23 * * * *", null, { tz: "UTC" });
await boss.work("lead-questions", beating(async (signal) => {
  const filled = await withoutQueryValues(fillQuestions(signal));
  if (filled) console.log(`lead-questions: ${filled} leads got the whole questions`);
}));
await boss.send("lead-questions");
// Every minute, on its own queue so a long sync never delays an email: follow-up and meeting reminders that came
// due are queued, then the outbox is sent (email and Slack), then digests that came due (feature 010), then old rows dropped.
await boss.createQueue("notifications", { expireInSeconds: 300 });
await boss.schedule("notifications", "* * * * *", null, { tz: "UTC" });
await boss.work("notifications", beating(notificationsRound));
// Every minute: pending generated images are checked at Runware and stored once ready (the open page also polls).
await boss.createQueue("ad-images", { expireInSeconds: 300 });
await boss.schedule("ad-images", "* * * * *", null, { tz: "UTC" });
await boss.work("ad-images", beating(async (signal) => {
  const finished = await pollPendingImages(undefined, signal);
  if (finished) console.log(`ad-images: ${finished} finished`);
}));
// What the AI writes for new ads (feature 029): a member watches it, so it starts within a second, and a few ads are
// written side by side. Never tried again by itself, because every try is paid. A job without an id is the round of
// every minute: it ends runs whose worker died and sends lost ones again.
await boss.createQueue(WRITING_QUEUE, { expireInSeconds: 900, retryLimit: 0 });
await boss.schedule(WRITING_QUEUE, "* * * * *", null, { tz: "UTC" });
await boss.work<{ id: string } | null>(WRITING_QUEUE, { localConcurrency: 5, batchSize: 1, pollingIntervalSeconds: 1 }, safely(async ([job]) => {
  void beat();
  if (job.data?.id) {
    const outcome = await withoutQueryValues(runWriting(job.data.id, { stop: job.signal }));
    if (outcome !== "skipped") console.log(`ad-writing: one ${outcome}`);
    return;
  }
  for (const id of await withoutQueryValues(waitingRuns())) await boss.send(WRITING_QUEUE, { id });
}));
// Questions about campaigns (feature 033), on a queue of their own like everything that takes long.
await workChat(boss);
// Members' own videos for ads (feature 022): checked one at a time, on a queue of their own, because a member waits for
// it and a transcription may take a quarter of an hour. Lost jobs are sent again at start and hourly.
await boss.createQueue(VIDEOS_QUEUE, { expireInSeconds: 5400, retryLimit: 1 });
await boss.work(VIDEOS_QUEUE, { localConcurrency: 1, batchSize: 1, includeMetadata: true }, safely(async ([job]: JobWithMetadata<{ id: string }>[]) => {
  void beat();
  const outcome = await withoutQueryValues(checkVideo(job.data.id, job.retryCount >= job.retryLimit));
  if (outcome !== "skipped") console.log(`ad-videos: one ${outcome}`);
}));
const requeueVideos = async () => {
  for (const id of await withoutQueryValues(pendingVideos())) await boss.send(VIDEOS_QUEUE, { id });
};
await requeueVideos();
// Hourly: uploads of videos that nobody finished, which hold the team's share, and videos that nothing uses.
await boss.createQueue("video-cleanup", { policy: "stately", expireInSeconds: 600 });
await boss.schedule("video-cleanup", "41 * * * *", null, { tz: "UTC" });
await boss.work("video-cleanup", beating(async () => {
  const videos = await withoutQueryValues(deleteUnusedVideos());
  if (videos) console.log(`video-cleanup: ${videos} unused videos removed`);
  await requeueVideos();
}));
// PDF reports (feature 028), one at a time: drawing one takes up to 400 MB for a few seconds. A member waits for it, so the
// queue is looked at every second. Lost jobs are sent again at start and every minute.
await boss.createQueue(REPORTS_QUEUE, { expireInSeconds: 600, retryLimit: 1 });
const requeueReports = async (started: boolean) => {
  for (const id of await withoutQueryValues(pendingReports(started))) await boss.send(REPORTS_QUEUE, { id });
};
// Before the queue is worked on: a report begun by then would count as left behind.
await requeueReports(true);
await boss.work<{ id: string }>(REPORTS_QUEUE, { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 1 }, safely(async ([job]) => {
  void beat();
  const outcome = await withoutQueryValues(makeReport(job.data.id));
  if (outcome !== "skipped") console.log(`reports: one ${outcome}`);
}));
await boss.createQueue("reports-lost", { policy: "stately", expireInSeconds: 300 });
await boss.schedule("reports-lost", "* * * * *", null, { tz: "UTC" });
await boss.work("reports-lost", beating(() => requeueReports(false)));
// Daily: members' photos that nothing uses (feature 022).
await boss.createQueue("photo-cleanup", { policy: "stately", expireInSeconds: 600 });
await boss.schedule("photo-cleanup", "27 3 * * *", null, { tz: "UTC" });
await boss.work("photo-cleanup", beating(async () => {
  const deleted = await withoutQueryValues(deleteUnusedPhotos());
  if (deleted) console.log(`photo-cleanup: ${deleted} unused photos removed`);
}));
// Every minute: what tracked accounts' ads look like (feature 008), up to 20 missing or day-old creatives with their images.
await boss.createQueue("ad-previews", { expireInSeconds: 600 });
await boss.schedule("ad-previews", "* * * * *", null, { tz: "UTC" });
await boss.work("ad-previews", beating(async (signal) => {
  const s = await withoutQueryValues(refreshCreatives(undefined, undefined, signal));
  if (s.due) console.log(`ad-previews: read ${s.read} of ${s.due} creatives`);
}));
// Followed Pages of Meta's Ad Library (feature 031): every quarter from 06:15 Europe/Warsaw the ones not read today, as far
// as the worker's half of the hour's searches goes, and a Page at once when somebody follows it; from 07:00 the day's
// news. One job at a time, so the news never miss a reading that is still going on.
await boss.createQueue(LIBRARY_QUEUE, { expireInSeconds: 3600, retryLimit: 0 });
await boss.schedule(LIBRARY_QUEUE, "*/15 6-22 * * *", null, { tz: "Europe/Warsaw" });
await boss.work<{ pageId?: string } | null>(LIBRARY_QUEUE, { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 2 }, safely(async ([job]) => {
  void beat();
  const pageId = job.data?.pageId;
  const read = await withoutQueryValues(readPages({ signal: job.signal }, pageId));
  if (read) console.log(`ad-library: read ${read} followed Pages`);
  // Before the pictures, which take a while.
  const news = pageId ? 0 : await withoutQueryValues(queueNews());
  if (news) console.log(`ad-library: ${news} messages with news queued`);
  await withoutQueryValues(fetchPictures(job.signal));
}));
// Events for the other Ocean apps (feature 021): sent right after a member's click, and looked for every minute. One run
// at a time, with at most one more waiting. Types and outcomes only: events carry personal data. A run that was killed
// holds the queue until it expires, so not for long; `createQueue` leaves a queue that is there as it was.
await boss.createQueue(OCEAN_QUEUE, { policy: "stately", expireInSeconds: 180 });
await boss.updateQueue(OCEAN_QUEUE, { expireInSeconds: 180 });
await boss.schedule(OCEAN_QUEUE, "* * * * *", null, { tz: "UTC" });
await boss.work(OCEAN_QUEUE, { pollingIntervalSeconds: 1 }, beating(async (signal) => {
  // Erasures an app could not be told about at the time, because it was disconnected.
  await withoutQueryValues(queueErasures());
  const s = await withoutQueryValues(runOutbox(signal));
  if (s.sent) console.log(`ocean-events: ${s.delivered} of ${s.sent} delivered`);
}));
// Call recordings (feature 018): one transcription at a time (ffmpeg, then up to 15 minutes of speech-to-text and the
// summary), sent by the upload. Daily, with the files of reports over 7 days old: abandoned uploads and files without a recording are deleted, and recordings
// whose job was lost are sent again (also at start). Outcomes only: transcripts and summaries are never logged.
await boss.createQueue(RECORDINGS_QUEUE, { expireInSeconds: 5400, retryLimit: 1 });
await boss.work<{ id: string }>(RECORDINGS_QUEUE, { localConcurrency: 1, batchSize: 1 }, safely(async ([job]) => {
  void beat();
  const outcome = await withoutQueryValues(processRecording(job.data.id));
  if (outcome !== "skipped") console.log(`recordings: one ${outcome}`);
}));
const requeueRecordings = async () => {
  for (const id of await withoutQueryValues(pendingRecordings())) await boss.send(RECORDINGS_QUEUE, { id });
};
await boss.createQueue("recordings-sweep", { policy: "stately", expireInSeconds: 600 });
await boss.schedule("recordings-sweep", "17 3 * * *", null, { tz: "UTC" });
await boss.work("recordings-sweep", beating(async () => {
  const s = await withoutQueryValues(sweepRecordings());
  if (s.abandoned || s.orphans) console.log(`recordings-sweep: ${s.abandoned} abandoned uploads, ${s.orphans} orphaned files removed`);
  const reports = await withoutQueryValues(expireReports());
  if (reports) console.log(`recordings-sweep: files of ${reports} reports older than 7 days removed`);
  await requeueRecordings();
}));
await requeueRecordings();
// Every 5 minutes: files of the last hour whose recording was erased while the server stopped at writing them. Older ones
// wait for the sweep above.
await boss.createQueue("recordings-orphans", { policy: "stately", expireInSeconds: 60 });
await boss.schedule("recordings-orphans", "*/5 * * * *", null, { tz: "UTC" });
await boss.work("recordings-orphans", beating(async () => {
  const orphans = await withoutQueryValues(removeOrphans(Date.now() - 3_600_000));
  if (orphans) console.log(`recordings-orphans: ${orphans} orphaned files removed`);
}));
// AI assistants signed in with OAuth: expired tokens and sign-ins nothing works for any more; and old counts of what assistants read. Daily.
await boss.createQueue("oauth-cleanup", { policy: "stately", expireInSeconds: 600 });
await boss.schedule("oauth-cleanup", "37 3 * * *", null, { tz: "UTC" });
await boss.work("oauth-cleanup", beating(async () => {
  await withoutQueryValues(cleanUpOauth());
  await withoutQueryValues(cleanUpReads());
}));
console.log("worker ready");

// Heartbeat for the container healthcheck (compose.yaml): rewritten whenever pg-boss hands out a job (beating) and
// every 30 s while the database takes the sign of life that the web reads (`workerState`) within 5 s.
async function heartbeat() {
  try {
    await withTimeout(beatWorker(), 5_000);
  } catch (error) {
    console.error(`worker heartbeat not stored (${error instanceof Error ? error.name : "unknown"})`);
    return;
  }
  await beat();
}
await heartbeat();
const heartbeatTimer = setInterval(heartbeat, 30_000);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, async () => {
    console.log(`${signal} received, stopping worker`);
    clearInterval(heartbeatTimer);
    await boss.stop();
  });
}

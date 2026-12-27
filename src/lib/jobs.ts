import { PgBoss } from "pg-boss";

/** The worker's queue of recordings to transcribe (one job per recording id, created by the worker). */
export const RECORDINGS_QUEUE = "recordings";

/** The worker's queue of members' own videos to check and clean (one job per video id). */
export const VIDEOS_QUEUE = "ad-videos";

/** The worker's queue of texts and details the AI writes for new ads (one job per run id). */
export const WRITING_QUEUE = "ad-writing";

/** The worker's queue of questions about campaigns the AI answers (one job per question id). */
export const CHAT_QUEUE = "campaign-chat";

/** The worker's queue that sends events to the other Ocean apps (one job covers everything due). */
export const OCEAN_QUEUE = "ocean-events";

/** The worker's queue of ad accounts a member asked to refresh (one job per account id), apart from the sync's minute rounds. */
export const REFRESH_QUEUE = "ads-refresh";
/** The worker's queue of PDF reports to make (one job per report id). */
export const REPORTS_QUEUE = "reports";
/** The worker's queue that reads followed Pages of Meta's Ad Library (one job per Page just followed, and a round every quarter). */
export const LIBRARY_QUEUE = "ad-library";

let boss: Promise<PgBoss> | undefined;

/**
 * Queues a job for the worker from the web process: a send-only pg-boss (no maintenance, no schedules, no migrations;
 * the worker owns those). A failed send is only logged: every queue also has a sweep.
 */
async function send(queue: string, data: object) {
  boss ??= (async () => {
    const instance = new PgBoss({ connectionString: process.env.DATABASE_URL, supervise: false, schedule: false, migrate: false, max: 2 });
    instance.on("error", (error) => console.error("pg-boss error", error instanceof Error ? error.message : error));
    await instance.start();
    return instance;
  })().catch((error) => {
    boss = undefined;
    throw error;
  });
  try {
    await (await boss).send(queue, data);
  } catch (error) {
    console.error(`${queue} job not queued`, error instanceof Error ? error.message : error);
  }
}

/** A recording to transcribe; a lost job is sent again by the worker's start and its daily sweep. */
export const queueRecording = (id: string) => send(RECORDINGS_QUEUE, { id });
/** An own video to check; a lost job is sent again the same way. */
export const queueVideo = (id: string) => send(VIDEOS_QUEUE, { id });
/** A run of the AI for a new ad; a lost job is sent again by the queue's round every minute. */
export const queueWriting = (id: string) => send(WRITING_QUEUE, { id });
/** A question about a campaign; a lost job is sent again the same way. */
export const queueChat = (id: string) => send(CHAT_QUEUE, { id });
/** An account to sync now; a lost job is made up for by the next minute's round. */
export const queueRefresh = (id: string) => send(REFRESH_QUEUE, { id });
/** Events were written to the outbox; the worker looks every minute as well. */
export const queueOceanEvents = () => send(OCEAN_QUEUE, {});
/** A Page just followed, to read now; a lost job is made up for by the next round. */
export const queueLibrary = (pageId: string) => send(LIBRARY_QUEUE, { pageId });
/** A round of the followed Pages now instead of at the next quarter. */
export const queueLibraryRound = () => send(LIBRARY_QUEUE, {});
/** An approved report to make; a lost job is sent again the same way. */
export const queueReport = (id: string) => send(REPORTS_QUEUE, { id });

import { PgBoss } from "pg-boss";

/** The worker's queue of recordings to transcribe (one job per recording id, created by the worker). */
export const RECORDINGS_QUEUE = "recordings";

let boss: Promise<PgBoss> | undefined;

/**
 * Queues a recording for the worker from the web process: a send-only pg-boss (no maintenance, no schedules, no
 * migrations; the worker owns those). A failed send is retried by the worker's start and its daily sweep.
 */
export async function queueRecording(id: string) {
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
    await (await boss).send(RECORDINGS_QUEUE, { id });
  } catch (error) {
    console.error("recording job not queued", error instanceof Error ? error.message : error);
  }
}

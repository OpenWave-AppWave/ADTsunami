import { writeFile } from "node:fs/promises";
import { safely } from "@/worker/safely";

/** The compose healthcheck reads this file's age (compose.yaml). */
export const HEARTBEAT_FILE = "/tmp/worker-heartbeat";

/** Rewrites the heartbeat file; a failed write is logged, never thrown into a job. */
export const beat = (write: (path: string, data: string) => Promise<void> = writeFile) =>
  write(HEARTBEAT_FILE, new Date().toISOString()).catch((error) => console.error("worker heartbeat failed", error instanceof Error ? error.message : error));

/** Rejects when `work` has not settled within `ms` (a hung database connection must not hold up the heartbeat). */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A pg-boss handler that beats whenever pg-boss hands out a job, then runs `run` with the job's signal (fires when the
 * queue's expireInSeconds passes or the worker stops). Runs stop between iterations by throwing `signal.reason`.
 */
export function beating(run: (signal: AbortSignal) => Promise<void>, onBeat: () => unknown = beat) {
  return safely(async ([job]: { signal: AbortSignal }[]) => {
    void onBeat();
    await run(job.signal);
  });
}

import { eq } from "drizzle-orm";
import { appSetting } from "@/db/schema";
import { db } from "@/lib/db";

/** The worker says every 30 seconds that it is there; a deployment takes it away for a minute or two. */
const SILENT_MS = 5 * 60_000;
const BEAT = "worker_beat";

/** The worker's sign of life, for the web: also a round trip to the database. */
export async function beatWorker(now = new Date()) {
  await db.insert(appSetting).values({ name: BEAT, value: "{}", updatedAt: now }).onConflictDoUpdate({ target: appSetting.name, set: { updatedAt: now } });
}

export type WorkerState = { up: boolean; /** Its last sign of life; null when there never was one. */ at: Date | null };

export async function workerState(now = new Date()): Promise<WorkerState> {
  const [beat] = await db.select({ at: appSetting.updatedAt }).from(appSetting).where(eq(appSetting.name, BEAT));
  return { up: beat !== undefined && now.getTime() - beat.at.getTime() < SILENT_MS, at: beat?.at ?? null };
}

export type Health = { ok: true; db: "up"; worker: "up" | "down" } | { ok: false; db: "down" };

/** `ok` is about the web alone: a restart of it, which its container's check would cause, brings no worker back. */
export async function checkHealth(worker = workerState): Promise<Health> {
  try {
    return { ok: true, db: "up", worker: (await worker()).up ? "up" : "down" };
  } catch (error) {
    console.error("health: database ping failed", error);
    return { ok: false, db: "down" };
  }
}

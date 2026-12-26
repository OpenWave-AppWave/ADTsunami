import { eq } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";
import { appSetting } from "@/db/schema";
import { db } from "@/lib/db";
import { beatWorker, workerState } from "@/lib/health";

afterAll(() => db.$client.end());

it("takes the worker for silent 5 minutes after its last sign of life, or when there never was one", async () => {
  await db.delete(appSetting).where(eq(appSetting.name, "worker_beat"));
  expect(await workerState()).toEqual({ up: false, at: null });
  const now = new Date("2026-12-16T12:00:00Z");
  await beatWorker(new Date(now.getTime() - 60_000));
  await beatWorker(now);
  expect(await workerState(new Date(now.getTime() + 4 * 60_000))).toEqual({ up: true, at: now });
  expect(await workerState(new Date(now.getTime() + 5 * 60_000))).toEqual({ up: false, at: now });
});

import { randomBytes } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";
import { adAccount, adBrief, adCopyVersion, adWriting, managerRecommendation, managerRun, reachCache } from "@/db/schema";
import { db } from "@/lib/db";
import { pruneOld } from "@/lib/notifications";

const ACCOUNT = `77${Date.now()}`;
const KEY = `prune-${randomBytes(4).toString("hex")}`;
const now = new Date("2026-12-16T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
let briefId = "";

afterAll(async () => {
  await db.delete(adAccount).where(eq(adAccount.id, ACCOUNT));
  if (briefId) await db.delete(adBrief).where(eq(adBrief.id, briefId));
  await db.delete(reachCache).where(like(reachCache.key, `${KEY}%`));
  await db.$client.end();
});

it("drops what nothing reads any more, and keeps decisions, the latest runs and texts that are nowhere else", async () => {
  await db.insert(adAccount).values({ id: ACCOUNT, name: "Konto", status: 1, currency: "PLN", timeZone: "Europe/Warsaw" });
  const runs = await db.insert(managerRun).values([91, 89].map((days) => ({ adAccountId: ACCOUNT, planDate: "2026-09-01", createdAt: ago(days) }))).returning();
  const row = (status: "superseded" | "expired" | "applied" | "dismissed" | "open", days: number) => ({ adAccountId: ACCOUNT, runId: runs[0].id, planDate: "2026-09-01", kind: "pause_ad" as const, level: "ad" as const, objectId: `${status}${days}`, objectName: "Reklama", snapshot: {} as never, proposed: {} as never, priority: 1, status, createdAt: ago(days) });
  await db.insert(managerRecommendation).values([row("superseded", 31), row("expired", 31), row("superseded", 29), row("applied", 100), row("dismissed", 100), row("open", 31)]);
  await db.insert(reachCache).values([25, 23].map((hours) => ({ key: `${KEY}${hours}`, reach: 1, fetchedAt: ago(hours / 24) })));

  briefId = (await db.insert(adBrief).values({ name: "Ogrody", brief: { offer: "Nawadnianie", language: "pl" } as never }).returning({ id: adBrief.id }))[0].id;
  const [version] = await db.insert(adCopyVersion).values({ briefId, content: {} as never, model: "m", n: 1 } as never).returning({ id: adCopyVersion.id });
  const parts = { ads: [{ text: { headline: "Ogród" }, ad: null }] } as never;
  const wrote = (state: "done" | "failed", days: number, versionId: string | null, kind: "texts" | "details" = "texts") => ({ briefId, kind, state, ...(state === "failed" && { error: "interrupted" }), parts, versionId, finishedAt: ago(days), createdAt: ago(days) });
  const made = await db.insert(adWriting).values([wrote("done", 8, version.id), wrote("done", 6, version.id), wrote("failed", 8, null), wrote("done", 8, null, "details")]).returning({ id: adWriting.id });

  await pruneOld(now);
  const left = await db.select({ objectId: managerRecommendation.objectId, runId: managerRecommendation.runId }).from(managerRecommendation).where(eq(managerRecommendation.adAccountId, ACCOUNT));
  expect(left.map((r) => r.objectId).sort()).toEqual(["applied100", "dismissed100", "open31", "superseded29"]);
  expect((await db.select().from(managerRun).where(eq(managerRun.adAccountId, ACCOUNT))).map((r) => r.id)).toEqual([runs[1].id]);
  expect((await db.select().from(reachCache).where(like(reachCache.key, `${KEY}%`))).map((r) => r.key)).toEqual([`${KEY}23`]);
  const written = new Map((await db.select().from(adWriting).where(inArray(adWriting.id, made.map((r) => r.id)))).map((r) => [r.id, "ads" in r.parts]));
  expect(made.map((r) => written.get(r.id))).toEqual([false, true, true, false]);
});

import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ad, adAccount, adChange, adDay, adScore, adWindow, appSetting, campaign, lead, metaConnection } from "@/db/schema";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import { computeScores, saveScoreRules, scoreDueAccounts, scoresFor, winners } from "@/lib/ad-scores";
import { adWindowReach } from "@/lib/ads-sync";
import type { ReachById } from "@/lib/ads-types";
import { db } from "@/lib/db";
import { addDays } from "@/lib/report-period";
import { createMember } from "@/lib/team";
import { knowLeads } from "@/test/leads-known";

// Winners and fatigue (feature 012) against the compose Postgres. These tests own the ads, leads and score tables;
// stop the compose worker first (it scores accounts after its syncs).
// 16 December 2026, noon in Warsaw: the 14-day window is 3–16 December.
const NOW = new Date("2026-12-16T11:00:00Z");
const TODAY = "2026-12-16";
const NEXT_DAY = new Date(NOW.getTime() + 86_400_000);
let memberId: string;

/**
 * Account 951 over 14 days: 9511 PLN 15/day, 10 leads, CTR down from 3 % to 1.2 % in the last 3 days, frequency 3.5
 * (winner, tired); 9512 PLN 20/day, 4 leads (loser); 9513 PLN 10/day, 7 leads, 2 qualified, frequency 1.6 (winner);
 * 9514 PLN 10 today, no lead (not enough data). Account CPL: 640 / 21 = 30.48.
 */
const REACH: ReachById = { "9511": { reach: 2000, impressions: 7000 }, "9512": { reach: 5000, impressions: 10500 }, "9513": { reach: 3500, impressions: 5600 } };

async function clean() {
  await db.execute(sql`delete from ad_score; delete from ad_window; delete from lead_event; delete from lead; delete from ad_day; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`);
  await db.delete(appSetting).where(eq(appSetting.name, "ad_scoring"));
}

async function seed() {
  const connectionId = randomUUID();
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Native", accountsListedAt: NOW });
  await db.insert(adAccount).values({ id: "951", name: "Sklep 951", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId, lastSyncedAt: NOW, storedSince: "2026-11-01" });
  await db.insert(ad).values(["9511", "9512", "9513", "9514"].map((id) => ({ id, adAccountId: "951", campaignId: "c951", name: `Ad ${id}` })));
  const day = (adId: string, offset: number, spend: number, impressions: number, clicks: number) => ({
    adId,
    day: addDays(TODAY, -offset),
    adAccountId: "951",
    campaignId: "c951",
    spend: String(spend),
    impressions: BigInt(impressions),
    clicks: BigInt(clicks),
  });
  const days = Array.from({ length: 14 }, (_, offset) => [day("9511", offset, 15, 1000, offset <= 2 ? 12 : 30), day("9512", offset, 20, 1500, 30), day("9513", offset, 10, 800, 24)]).flat();
  await db.insert(adDay).values([...days, day("9514", 0, 10, 5000, 20)]);
  const leads = (adId: string, count: number, qualified = 0) =>
    Array.from({ length: count }, (_, i) => ({
      metaLeadId: `${adId}-${i}-${randomBytes(3).toString("hex")}`,
      source: "native" as const,
      adAccountId: "951",
      adId,
      createdTime: new Date(`${addDays(TODAY, -(i % 14))}T10:00:00Z`),
      qualifiedAt: i < qualified ? NOW : null,
    }));
  await db.insert(lead).values([...leads("9511", 10), ...leads("9512", 4), ...leads("9513", 7, 2)]);
  await knowLeads();
}

const scores = async () => Object.fromEntries((await db.select().from(adScore)).map((s) => [s.adId, s]));

/** A connection whose ad reach read is counted (and fails while `fail.on`). */
function reachProvider(fail = { on: false }) {
  const calls: string[][] = [];
  const provider = async () =>
    ({
      reach: async (_level: string, accountId: string, since: string, until: string) => {
        calls.push([accountId, since, until]);
        return fail.on ? { ok: false as const, error: { kind: "transient" as const, code: "x" } } : { ok: true as const, value: { objects: REACH } };
      },
    }) as never;
  return { calls, provider };
}

beforeAll(async () => {
  const member = await createMember(`scores.${randomBytes(4).toString("hex")}@db-test.example`, "Score Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
});

beforeEach(async () => {
  await clean();
  await seed();
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

describe("scoring after a sync", () => {
  it("takes the account's average from lead campaigns alone", async () => {
    await db.insert(campaign).values({ id: "c952", adAccountId: "951", name: "Ruch", status: "active", objective: "OUTCOME_TRAFFIC" });
    await db.insert(adDay).values({ adId: "9520", day: TODAY, adAccountId: "951", campaignId: "c952", spend: "2000", impressions: BigInt(100), clicks: BigInt(100) });
    const { baseline } = await computeScores({ id: "951", currency: "PLN", timeZone: "Europe/Warsaw" } as Parameters<typeof computeScores>[0], DEFAULT_SCORE_RULES, TODAY, null, NOW);
    expect(baseline).toEqual({ cpl: 640 / 21, cpq: 320 });
  });

  it("scores a synced account's ads against its average and stores the reasons", async () => {
    const { calls, provider } = reachProvider();
    expect(await scoreDueAccounts({ provider, now: NOW })).toBe(1);
    const s = await scores();
    expect(Object.keys(s).sort()).toEqual(["9511", "9512", "9513", "9514"]);
    expect(s["9511"]).toMatchObject({ badge: "winner", tired: true, leads: 10, windowDays: 14, cpl: "21.000000", frequency: "3.5000", ctrRecent: "0.01200000", ctrBefore: "0.03000000" });
    expect(Number(s["9511"].baselineCpl)).toBeCloseTo(640 / 21);
    expect(s["9511"].reasons.map((r) => r.kind)).toEqual(["cpl", "frequency", "ctrDrop"]);
    expect(s["9512"]).toMatchObject({ badge: "loser", tired: false, cpl: "70.000000" });
    expect(s["9513"]).toMatchObject({ badge: "winner", tired: false, qualified: 2, frequency: "1.6000" });
    expect(s["9514"]).toMatchObject({ badge: "learning", reasons: [{ kind: "learning", spend: 10, leads: 0 }] });
    // One reach read for the 7 days ending today, in the account's time zone.
    expect(calls).toEqual([["951", "2026-12-10", TODAY]]);
    // Scored as of the last sync: not due again until the next one.
    expect(await scoreDueAccounts({ provider, now: NOW })).toBe(0);
  });

  it("reads no reach while the account or its connection waits, and waits as long as it is told to", async () => {
    const { calls, provider } = reachProvider();
    const wait = new Date(Date.now() + 3_600_000);
    const waits = async () => (await db.select().from(adAccount).where(eq(adAccount.id, "951")))[0].waitUntil;
    await db.update(adAccount).set({ waitUntil: wait }).where(eq(adAccount.id, "951"));
    expect(await adWindowReach("951", TODAY, { provider })).toBeNull();
    await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, "951"));
    await db.update(metaConnection).set({ waitUntil: wait });
    expect(await adWindowReach("951", TODAY, { provider })).toBeNull();
    expect(calls).toEqual([]);
    await db.update(metaConnection).set({ waitUntil: null });
    const limited = async () => ({ reach: async () => ({ ok: false as const, error: { kind: "rate_limited" as const, until: wait } }) }) as never;
    expect(await adWindowReach("951", TODAY, { provider: limited })).toBeNull();
    expect(await waits()).toEqual(wait);
  });

  it("judges no ad of a campaign for another goal, neither as a loser nor as tired", async () => {
    await db.insert(campaign).values({ id: "c952", adAccountId: "951", name: "Sprzedaż", objective: "OUTCOME_SALES" });
    await db.update(ad).set({ campaignId: "c952" }).where(sql`${ad.id} in ('9511', '9512')`);
    await scoreDueAccounts({ provider: reachProvider().provider, now: NOW });
    const s = await scores();
    for (const id of ["9511", "9512"]) expect(s[id]).toMatchObject({ badge: "learning", tired: false, reasons: [{ kind: "otherGoal" }] });
    expect(s["9513"].badge).toBe("winner");
  });

  it("scores again after the next sync, dropping ads that left the window", async () => {
    const { provider } = reachProvider();
    await scoreDueAccounts({ provider, now: NOW });
    await db.delete(adDay).where(eq(adDay.adId, "9514"));
    await db.update(adAccount).set({ lastSyncedAt: new Date(NOW.getTime() + 3_600_000) });
    expect(await scoreDueAccounts({ provider, now: NOW })).toBe(1);
    expect(Object.keys(await scores()).sort()).toEqual(["9511", "9512", "9513"]);
  });

  it("judges an ad edited lately only by the days since", async () => {
    // Its object is new in every run: the history cannot be emptied.
    const id = `95${Date.now()}`;
    await db.update(ad).set({ id }).where(eq(ad.id, "9512"));
    await db.update(adDay).set({ adId: id }).where(eq(adDay.adId, "9512"));
    await db.update(lead).set({ adId: id }).where(eq(lead.adId, "9512"));
    const score = async () => (await computeScores({ id: "951", timeZone: "Europe/Warsaw" }, DEFAULT_SCORE_RULES, TODAY, null, NOW)).ads.find((a) => a.adId === id);
    expect(await score()).toMatchObject({ badge: "loser", spend: 280 });
    const [change] = await db.insert(adChange).values({ connectionId: randomUUID(), source: "native", adAccountId: "951", objectType: "ad", objectId: id, objectName: "x", field: "edit", before: "{}", after: '{"text":"Nowa"}', currency: "PLN", requestedBy: memberId, idempotencyKey: randomUUID() }).returning();
    await db.update(adChange).set({ state: "applied", appliedAt: new Date("2026-12-14T10:00:00Z") }).where(eq(adChange.id, change.id));
    expect(await score()).toMatchObject({ badge: "learning", spend: 40 });
  });

  it("scores every account again when the team changes the rules", async () => {
    const { provider } = reachProvider();
    await scoreDueAccounts({ provider, now: NOW });
    expect(await saveScoreRules(memberId, { ...DEFAULT_SCORE_RULES, winnerRatio: 0.5 })).toEqual({ ok: true });
    expect(await saveScoreRules(memberId, { ...DEFAULT_SCORE_RULES, windowDays: 10 })).toEqual({ ok: false, error: "invalid" });
    expect(await scoreDueAccounts({ provider, now: NOW })).toBe(1);
    // CPL 21 and 20 against 0.5 × 30.48: winners by CPL no more; 9513 stays one by its qualified leads (70 vs 320).
    const s = await scores();
    expect(s["9511"].badge).toBe("neutral");
    expect(s["9513"]).toMatchObject({ badge: "winner", reasons: [{ kind: "cpq", value: 70, base: 320 }] });
  });
});

describe("ad reach cache", () => {
  it("reads reach once per sync day and falls back to yesterday's reading when the read fails", async () => {
    const fail = { on: false };
    const { calls, provider } = reachProvider(fail);
    await scoreDueAccounts({ provider, now: NOW });
    await db.update(adAccount).set({ lastSyncedAt: new Date(NOW.getTime() + 3_600_000) });
    await scoreDueAccounts({ provider, now: new Date(NOW.getTime() + 3_600_000) });
    expect(calls).toHaveLength(1);
    expect(await db.select({ key: adWindow.windowKey }).from(adWindow).groupBy(adWindow.windowKey)).toEqual([{ key: `last7:${TODAY}` }]);

    // The next day Meta does not answer: yesterday's reach still judges fatigue.
    fail.on = true;
    await db.update(adAccount).set({ lastSyncedAt: NEXT_DAY });
    await scoreDueAccounts({ provider, now: NEXT_DAY });
    expect(calls.at(-1)).toEqual(["951", "2026-12-11", "2026-12-17"]);
    expect((await scores())["9511"]).toMatchObject({ tired: true, frequency: "3.5000" });

    // It answers again: the new day's reading replaces the old one.
    fail.on = false;
    await db.update(adAccount).set({ lastSyncedAt: new Date(NEXT_DAY.getTime() + 60_000) });
    await scoreDueAccounts({ provider, now: NEXT_DAY });
    expect(calls).toHaveLength(3);
    expect(await db.select({ key: adWindow.windowKey }).from(adWindow).groupBy(adWindow.windowKey)).toEqual([{ key: "last7:2026-12-17" }]);
  });
});

describe("winners", () => {
  it("lists winners most improved first, hides tired ones on request and judges another window from stored figures", async () => {
    const { provider } = reachProvider();
    await scoreDueAccounts({ provider, now: NOW });
    const list = await winners({ accountId: null, includeTired: true, windowDays: 14 }, NOW);
    // 9513 saves 34 % against the account by CPL, 9511 31 %; both well below.
    expect(list.map((w) => [w.adId, w.tired])).toEqual([
      ["9513", false],
      ["9511", true],
    ]);
    expect(list[0]).toMatchObject({ name: "Ad 9513", accountName: "Sklep 951", currency: "PLN", leads: 7, qualified: 2 });
    expect((await winners({ accountId: "951", includeTired: false, windowDays: 14 }, NOW)).map((w) => w.adId)).toEqual(["9513"]);
    // Its sync stopped 10 days ago: what was cheap then is no winner now.
    expect(await winners({ accountId: null, includeTired: true, windowDays: 14 }, new Date(NOW.getTime() + 10 * 86_400_000))).toEqual([]);
    expect([...(await scoresFor(["9513"], new Date(NOW.getTime() + 10 * 86_400_000))).values()]).toMatchObject([{ badge: "learning", tired: false, reasons: [{ kind: "daysMissing" }] }]);
    expect(await winners({ accountId: "nope", includeTired: true, windowDays: 14 }, NOW)).toEqual([]);
    // Over the last 7 days instead (judged now): account CPL 325 / 18 = 18.06, so 9511 at 15.00 is no winner, 9513 at 10.00 is.
    expect((await winners({ accountId: null, includeTired: true, windowDays: 7 }, NOW)).map((w) => [w.adId, w.cpl, w.tired])).toEqual([["9513", 10, false]]);
  });
});

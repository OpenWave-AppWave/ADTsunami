import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ad, adAccount, adAccountGoal, adDay, adScore, adset, campaign, lead } from "@/db/schema";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import { analysisPanel } from "@/lib/analysis-panel";
import { adsTree, parseTreeFilters } from "@/lib/ads-tree";
import { syncWindow } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import { addDays } from "@/lib/report-period";
import { statsScopes } from "@/lib/stats";
import { knowLeads } from "@/test/leads-known";

// Feature 027. These tests own the ads and lead tables (they start clean).
const now = new Date();
const today = syncWindow("Europe/Warsaw", now).until;
const day = (back: number) => addDays(today, -back);
const account = { id: "2701", name: "Klinika", timeZone: "Europe/Warsaw", currency: "PLN" };
// Yesterday back, so that no test depends on the hour it runs at.
const week = { since: day(7), until: day(1) };
const panel = (of = account, period = week) => analysisPanel(of, period, DEFAULT_SCORE_RULES, now);

async function clean() {
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad_score; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_goal; delete from ad_account_reach; delete from ad_account`);
}

let ids = 0;
/** One campaign with one ad: what it spent and brought on one day of each week. */
async function run(id: string, now: [spend: number, leads: number], before: [number, number], { of = account, objective = "OUTCOME_LEADS", ...extra }: { of?: typeof account; objective?: string } & Partial<typeof ad.$inferInsert> = {}) {
  await db.insert(campaign).values({ id, adAccountId: of.id, name: `Campaign ${id}`, objective, status: "active" });
  await db.insert(adset).values({ id: `5${id}`, adAccountId: of.id, campaignId: id, name: "Set", ownStatus: "active", effectiveStatus: "ACTIVE" });
  await db.insert(ad).values({ id: `9${id}`, adAccountId: of.id, campaignId: id, adsetId: `5${id}`, name: `Ad ${id}`, status: "active", ownStatus: "active", effectiveStatus: "ACTIVE", ...extra });
  const inside = { adAccountId: of.id, campaignId: id, adsetId: `5${id}`, adId: `9${id}` };
  for (const [back, [spend, leads]] of [[3, now], [10, before]] as const) {
    if (spend) await db.insert(adDay).values({ ...inside, day: day(back), spend: String(spend), impressions: BigInt(spend * 10), clicks: BigInt(spend), linkClicks: BigInt(spend) });
    if (leads) await db.insert(lead).values(Array.from({ length: leads }, () => ({ ...inside, metaLeadId: `p${++ids}`, source: "native" as const, createdTime: new Date(`${day(back)}T12:00:00Z`) })));
  }
}
const track = (of = account, extra: Partial<typeof adAccount.$inferInsert> = {}) => db.insert(adAccount).values({ ...of, status: 1, tracked: true, lastSyncedAt: now, storedSince: day(29), createdAt: new Date(now.getTime() - 90 * 864e5), ...extra });

beforeAll(clean);
beforeEach(clean);
afterAll(async () => {
  await clean();
  await db.$client.end();
});

describe("analysisPanel", () => {
  it("splits the account's change into its campaigns, with new, stopped, zero-lead and other-goal ones, as the campaigns view counts it", async () => {
    await track();
    await run("11", [300, 6], [200, 10]);
    await run("12", [100, 5], [0, 0]);
    await run("13", [0, 0], [120, 6]);
    await run("14", [90, 0], [60, 0]);
    await run("15", [500, 0], [400, 0], { objective: "OUTCOME_SALES" });
    await knowLeads();
    const p = await panel();
    expect(p).toMatchObject({ whole: { now: true, before: true }, leadsComplete: true, unread: null, otherSpend: 500, empty: false });
    // 490 for 11 leads against 380 for 16.
    expect(p.headline).toMatchObject({ spend: { value: 990, previous: 780 }, leads: { value: 11, previous: 16 }, roasLeads: { value: 0 } });
    expect(p.headline.cpl.value).toBeCloseTo(490 / 11, 9);
    expect(p.headline.cpl.previous).toBeCloseTo(380 / 16, 9);
    const change = 490 / 11 - 380 / 16;
    expect(p.changes?.cpl?.change).toBeCloseTo(change, 9);
    expect(p.changes?.rows.reduce((sum, r) => sum + (r.cpl?.part ?? 0), 0)).toBeCloseTo(change, 9);
    expect(p.changes?.rows.reduce((sum, r) => sum + r.leads.part, 0)).toBe(-5);
    // The one for sales has no part in either, so it is not listed.
    expect(Object.fromEntries(p.changes?.rows.map((r) => [r.id, r.kind]) ?? [])).toEqual({ "11": "running", "12": "new", "13": "stopped", "14": "running" });
    expect(p.summary).toMatchObject({ state: "worse", cost: "up", leads: "down", cause: { figure: "cpl", name: "Campaign 11", how: "own" } });
    const tree = await adsTree(account, parseTreeFilters({ period: "custom", ...week }, today), DEFAULT_SCORE_RULES);
    expect(tree.totals).toMatchObject({ spend: 990, leads: 11, otherSpend: 500, before: { spend: 780, leads: 16 } });
    expect(tree.totals.cpl).toBeCloseTo(p.headline.cpl.value as number, 9);
    // It is one plain object: what a report freezes is what the page drew.
    expect(JSON.parse(JSON.stringify(p))).toEqual(p);
  });

  it("does not judge leads it does not know, and splits only those it does", async () => {
    await track();
    await run("21", [300, 6], [200, 10]);
    await run("22", [300, 2], [100, 2]);
    await knowLeads();
    // The second ad opens a form nobody read.
    await db.execute(sql`update ad set creative = creative || '{"leadFormId":"3999"}' where id = '922'`);
    const p = await panel();
    expect(p).toMatchObject({ leadsComplete: false, unread: { why: "forms", ads: 1 }, summary: { state: "leadsUnknown", cause: null } });
    expect(p.headline).toMatchObject({ spend: { value: 600, previous: 300 }, leads: { value: 8, change: null }, cpl: { change: null }, qualified: { change: null }, roasLeads: { value: null } });
    expect(p.changes).toMatchObject({ leads: { before: 10, now: 6, change: -4 }, cpl: { before: 20, now: 50 }, rows: [{ id: "21" }] });
    expect(p.funnel.find((s) => s.step === "leads")?.count).toBe(6);
    // At 150 a lead against 50 it would be the weakest.
    expect([p.weakestAds, p.attention]).toEqual([[], []]);
  });

  it("compares with nothing and judges nothing while days are not stored, until they are", async () => {
    await track();
    await run("31", [300, 6], [200, 10]);
    await knowLeads();
    const long = { since: day(60), until: day(1) };
    const p = await panel(account, long);
    expect(p).toMatchObject({ whole: { now: false, before: false }, changes: null, summary: { state: "incomplete" }, headline: { spend: { value: 500, change: null }, leads: { value: 16 }, cpl: { value: null }, roasLeads: { value: null } }, bestAds: [], weakestAds: [], judgedAds: 0 });
    expect(p.funnel.slice(0, 3)).toMatchObject([{ count: null }, { count: null }, { count: 16, rate: null }]);
    // Three weeks: this one was synced whole, the one before was not.
    expect(await panel(account, { since: day(21), until: day(1) })).toMatchObject({ whole: { now: true, before: false }, changes: null, summary: { state: "noBefore" }, headline: { leads: { change: null }, cpl: { value: 500 / 16 } } });
    await db.update(adAccount).set({ storedSince: day(400) });
    expect(await panel(account, long)).toMatchObject({ whole: { now: true, before: true }, summary: { state: "started" } });
  });

  it("counts what became of the earlier leads as it stood after the same time", async () => {
    await track();
    await run("41", [100, 5], [100, 5]);
    await knowLeads();
    const earlier = sql`created_time < ${`${week.since}T00:00:00Z`}::timestamp`;
    // Both weeks' leads were qualified: two of the earlier ones within two days, the rest only this morning.
    await db.execute(sql`update lead set stage = 'won', value = 1000, currency = 'PLN', qualified_at = created_time + interval '2 days', won_at = created_time + interval '2 days' where ${earlier} and meta_lead_id in (select meta_lead_id from lead where ${earlier} order by 1 limit 2)`);
    await db.execute(sql`update lead set qualified_at = ${now.toISOString()}::timestamp where qualified_at is null and ${earlier}`);
    await db.execute(sql`update lead set qualified_at = created_time + interval '1 day' where qualified_at is null`);
    expect((await panel()).headline).toMatchObject({ qualified: { value: 5, previous: 2, change: 1.5 }, won: { value: 0, previous: 2, change: -1 }, roasLeads: { value: 0, previous: 20 } });
  });

  describe("a period that runs into today", () => {
    // Noon, in an account whose days are UTC days.
    const noon = new Date(`${day(1)}T12:00:00Z`);
    const utc = { ...account, timeZone: "UTC" };
    const inside = { adAccountId: account.id, campaignId: "71", adsetId: "571", adId: "971" };
    const spent = (back: number, spend: number) => ({ ...inside, day: day(back), spend: String(spend), impressions: BigInt(spend * 10), clicks: BigInt(0), linkClicks: BigInt(spend) });
    const at = (back: number, hour: string, n: number) => Array.from({ length: n }, () => ({ ...inside, metaLeadId: `p${++ids}`, source: "native" as const, createdTime: new Date(`${day(back)}T${hour}:00:00Z`) }));
    const started = async (synced: string) => {
      await track(utc, { lastSyncedAt: new Date(synced) });
      await run("71", [0, 0], [0, 0]);
    };

    it("compares a week with the same hours of the one before", async () => {
      await started(`${day(1)}T09:00:00Z`);
      // The last day of the week before is day 8.
      await db.insert(adDay).values([spent(1, 75), spent(3, 100), spent(8, 200), spent(10, 100)]);
      await db.insert(lead).values([...at(1, "08", 6), ...at(8, "08", 6), ...at(8, "20", 6)]);
      await knowLeads();
      const p = await analysisPanel(utc, { since: day(7), until: day(1) }, DEFAULT_SCORE_RULES, noon);
      // Three eighths of day 8's 200, up to the sync at nine, and its leads of the morning only.
      expect(p).toMatchObject({ untilNow: true, tooEarly: false, whole: { now: true, before: true }, headline: { spend: { value: 175, previous: 175 }, leads: { value: 6, previous: 6 }, cpl: { change: 0 } }, changes: { leads: { change: 0 } }, summary: { state: "same", estimated: true } });
      expect(p.funnel[0]).toMatchObject({ count: 1750, previous: 1750 });
      expect(await analysisPanel(utc, { since: day(8), until: day(2) }, DEFAULT_SCORE_RULES, noon)).toMatchObject({ untilNow: false, headline: { spend: { value: 300 }, leads: { value: 12 } }, summary: { estimated: false } });
    });

    it("compares only the leads of a shorter one: by nine, ads have spent far less than nine hours' part", async () => {
      await started(`${day(1)}T09:00:00Z`);
      // Two equal days, 12 % of the money and of the leads by nine.
      await db.insert(adDay).values([spent(1, 240), spent(2, 2000)]);
      await db.insert(lead).values([...at(1, "08", 15), ...at(2, "08", 15), ...at(2, "20", 112)]);
      await knowLeads();
      const p = await analysisPanel(utc, { since: day(1), until: day(1) }, DEFAULT_SCORE_RULES, noon);
      expect(p).toMatchObject({ tooEarly: true, whole: { now: true, before: true }, summary: { state: "tooEarly", cause: null }, changes: null });
      expect(p.headline).toMatchObject({ spend: { value: 240, change: null }, leads: { value: 15, previous: 15, change: 0 }, cpl: { value: 16, change: null }, roasLeads: { change: null } });
      expect(p.funnel.slice(0, 3).map((s) => [s.previous, s.change])).toEqual([[null, null], [null, null], [15, null]]);
      // Six days are too few as well; a day that is over is compared.
      expect((await analysisPanel(utc, { since: day(6), until: day(1) }, DEFAULT_SCORE_RULES, noon)).summary.state).toBe("tooEarly");
      expect((await analysisPanel(utc, { since: day(2), until: day(2) }, DEFAULT_SCORE_RULES, noon)).tooEarly).toBe(false);
    });

    it("says after midnight that today has no figures yet, not that nothing was spent", async () => {
      await started(`${day(2)}T23:40:00Z`);
      await db.insert(adDay).values(spent(2, 200));
      await db.insert(lead).values(at(2, "08", 6));
      await knowLeads();
      const night = new Date(`${day(1)}T00:20:00Z`);
      expect(await analysisPanel(utc, { since: day(1), until: day(1) }, DEFAULT_SCORE_RULES, night)).toMatchObject({ summary: { state: "notYet" }, empty: false });
      // Later in the day that is a sync that stopped, and nothing happened is no answer either.
      expect(await analysisPanel(utc, { since: day(1), until: day(1) }, DEFAULT_SCORE_RULES, noon)).toMatchObject({ summary: { state: "incomplete" }, empty: false });
      await db.update(adAccount).set({ lastSyncedAt: night });
      expect((await analysisPanel(utc, { since: day(1), until: day(1) }, DEFAULT_SCORE_RULES, night)).summary.state).toBe("noSpend");
    });
  });

  it("judges no costs over days the sync has not reached, says when the figures end, and draws only stored days", async () => {
    const stopped = new Date(`${day(3)}T12:00:00Z`);
    await track(account, { lastSyncedAt: stopped });
    await run("81", [300, 10], [300, 10]);
    await knowLeads();
    const p = await panel();
    expect(p).toMatchObject({ whole: { now: false, before: true }, storedUntil: stopped.toISOString(), summary: { state: "incomplete" }, headline: { cpl: { value: null } }, changes: null });
    expect(p.series.points.map((d) => d.date)).toEqual([7, 6, 5, 4, 3].map(day));
    // A period that ended before the sync stopped is as good as ever.
    expect((await panel(account, { since: day(10), until: day(5) })).whole.now).toBe(true);
    await db.update(adAccount).set({ lastSyncedAt: now, storedSince: day(4) });
    expect(await panel()).toMatchObject({ whole: { now: false }, storedUntil: null, series: { points: [{ date: day(4) }, { date: day(3), spend: 300, leads: 10 }, { date: day(2) }, { date: day(1) }] } });
    // Today: an hour without a sync is usual, a morning is not.
    const live = { since: day(6), until: today };
    await db.update(adAccount).set({ lastSyncedAt: new Date(now.getTime() - 36e5), storedSince: day(29) });
    expect((await panel(account, live)).whole.now).toBe(true);
    await db.update(adAccount).set({ lastSyncedAt: new Date(now.getTime() - 7 * 36e5) });
    expect((await panel(account, live)).whole.now).toBe(false);
  });

  it("tells unread leads of the period before from those of this one", async () => {
    await track();
    await run("85", [300, 10], [300, 10]);
    await run("86", [0, 0], [300, 10]);
    await knowLeads();
    await db.execute(sql`update ad set creative = creative || '{"leadFormId":"3999"}' where id = '986'`);
    const p = await panel();
    expect(p).toMatchObject({ leadsComplete: false, unread: null, summary: { state: "leadsUnknown" }, headline: { cpl: { value: 30 } } });
    expect(p.changes?.rows.map((r) => r.id)).toEqual(["85"]);
  });

  it("keeps the rest when one part cannot be read, and names it", async () => {
    await track();
    await run("88", [300, 10], [300, 10]);
    await knowLeads();
    await db.execute(sql`alter table ad_score rename to ad_score_away`);
    try {
      expect(await panel()).toMatchObject({ failed: ["tired"], headline: { spend: { value: 300 } }, summary: { state: "same" } });
    } finally {
      await db.execute(sql`alter table ad_score_away rename to ad_score`);
    }
  });

  it("lists what needs attention once each: costs, rejected and tired ads that still run", async () => {
    await track();
    await db.insert(adAccountGoal).values({ adAccountId: account.id, targetCpl: "20" });
    await run("51", [400, 8], [100, 5]);
    await run("52", [200, 10], [200, 10], { status: "rejected", effectiveStatus: "DISAPPROVED" });
    await run("53", [200, 10], [200, 10]);
    await run("54", [200, 10], [200, 10], { status: "rejected", effectiveStatus: "DISAPPROVED", ownStatus: "paused" });
    await knowLeads();
    const score = { adAccountId: account.id, badge: "neutral" as const, tired: true, windowDays: 14, spend: "1", leads: 1, qualified: 0, reasons: [{ kind: "frequency" as const, value: 4 }] };
    await db.insert(adScore).values([{ ...score, adId: "953" }, { ...score, adId: "952" }, { ...score, adId: "954" }]);
    const p = await panel();
    expect(p.attention.map((a) => [a.kind, a.type, a.id])).toEqual([["over", "campaign", "51"], ["rejected", "ad", "952"], ["tired", "ad", "953"]]);
    expect(p.attention[0]).toMatchObject({ cpl: 50, base: 20, basis: "target", stake: 240 });
    expect(p.weakestAds.map((a) => a.id)).toEqual(["951"]);
  });

  it("answers for an account without anything, and for one with campaigns for something else only", async () => {
    await track();
    expect(await panel()).toMatchObject({ empty: true, summary: { state: "noSpend" }, attention: [], bestAds: [], judgeableAds: 0 });
    const yen = { id: "2702", name: "京都", timeZone: "Asia/Tokyo", currency: "JPY" };
    await track(yen);
    await run("61", [84000, 0], [70000, 0], { of: yen, objective: "OUTCOME_TRAFFIC" });
    await knowLeads();
    const p = await panel(yen);
    expect(p).toMatchObject({ empty: false, otherSpend: 84000, summary: { state: "otherGoals" }, headline: { spend: { value: 84000, change: 0.2 }, cpl: { value: null }, roasLeads: { value: null } }, changes: { rows: [], cpl: null }, judgeableAds: 0, attention: [] });
    expect(p.funnel.every((s) => !s.count)).toBe(true);
    // Only tracked accounts have a panel: the page asks this list.
    await track({ ...yen, id: "2703" }, { tracked: false });
    expect((await statsScopes()).accounts.map((a) => a.id).sort()).toEqual(["2701", "2702"]);
  });

  it("adds up over 60 campaigns", async () => {
    await track();
    for (let i = 0; i < 60; i++) await run(String(700 + i), [40 + ((i * 37) % 160), (i * 7) % 6], [50 + ((i * 53) % 140), (i * 5) % 6]);
    await knowLeads();
    const p = await panel();
    expect(p.changes?.rows).toHaveLength(60);
    expect(p.changes?.rows.reduce((sum, r) => sum + (r.cpl?.part ?? 0), 0)).toBeCloseTo((p.headline.cpl.value as number) - (p.headline.cpl.previous as number), 9);
    expect(p.bestAds.length).toBeLessThanOrEqual(6);
  });
});

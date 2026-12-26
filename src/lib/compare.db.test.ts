import { rowsOf } from "@/test/scope";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ad, adAccount, adDay, adset, campaign, lead, metaConnection } from "@/db/schema";
import { bestAds, compareObject, compareOptions, sideFigures, storedSetup } from "@/lib/compare";
import { metricValues } from "@/lib/compare-view";
import { db } from "@/lib/db";
import { addDays } from "@/lib/report-period";
import {  } from "@/lib/stats";
import { knowLeads } from "@/test/leads-known";

// Feature 016: one side of a comparison counts as `/stats` does with its ad account as the scope. These tests own the
// ads and leads tables (like stats.db.test.ts).
const period = { since: "2026-12-01", until: "2026-12-10" };
const at = (iso: string, plusS = 0) => new Date(Date.parse(iso) + plusS * 1000);
const today = new Date().toISOString().slice(0, 10);
const connectionId = randomUUID();

async function clean() {
  await db.execute(
    sql`delete from period_cache; delete from lead_event; delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`,
  );
}

beforeAll(async () => {
  await clean();
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Native", accountsListedAt: new Date() });
  await db.insert(adAccount).values([
    { id: "951", name: "Sklep 951", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId, storedSince: "2026-11-25", lastSyncedAt: new Date() },
    { id: "952", name: "Shop 952", status: 1, currency: "EUR", timeZone: "Europe/Berlin", tracked: true },
    { id: "953", name: "Old 953", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: false },
  ]);
  await db.insert(campaign).values([
    { id: "9501", adAccountId: "951", name: "Zima", status: "active", objective: "OUTCOME_LEADS", dailyBudget: "150.00" },
    { id: "9502", adAccountId: "952", name: "Winter", status: "paused" },
    { id: "9503", adAccountId: "953", name: "Untracked" },
  ]);
  await db.insert(adset).values([
    { id: "8501", campaignId: "9501", adAccountId: "951", name: "Polska" },
    { id: "8502", campaignId: "9501", adAccountId: "951", name: "Remarketing" },
    { id: "8503", campaignId: "9502", adAccountId: "952", name: "Deutschland" },
  ]);
  await db.insert(ad).values([
    { id: "7501", adAccountId: "951", campaignId: "9501", adsetId: "8501", name: "Karuzela", status: "active" },
    { id: "7502", adAccountId: "951", campaignId: "9501", adsetId: "8501", name: "Wideo", status: "paused" },
    { id: "7503", adAccountId: "951", campaignId: "9501", adsetId: "8502", name: "Powrót" },
    { id: "7504", adAccountId: "952", campaignId: "9502", adsetId: "8503", name: "Video DE" },
  ]);
  const day = (adId: string, adAccountId: string, campaignId: string, adsetId: string, d: string, spend: string, impressions: number, clicks: number, results: string | null = null) => ({
    adId,
    day: d,
    adAccountId,
    campaignId,
    adsetId,
    spend,
    impressions: BigInt(impressions),
    clicks: BigInt(clicks),
    results,
    // Not leads, so that they say nothing of the leads we hold.
    resultType: results && "link_click",
  });
  await db.insert(adDay).values([
    day("7501", "951", "9501", "8501", "2026-12-01", "100", 10000, 200, "4"),
    day("7502", "951", "9501", "8501", "2026-12-02", "50", 5000, 50),
    day("7503", "951", "9501", "8502", "2026-12-05", "30", 3000, 30, "1"),
    day("7501", "951", "9501", "8501", "2026-11-25", "70", 7000, 70),
    day("7504", "952", "9502", "8503", "2026-12-03", "40", 4000, 80),
    // Campaign ids live in one account; a row of another account with the same campaign id is not this campaign's.
    day("7599", "952", "9501", "8599", "2026-12-03", "999", 1, 1),
    day("7501", "951", "9501", "8501", today, "5", 100, 1),
  ]);
  const paid = (metaLeadId: string, adId: string, adsetId: string, created: string, extra: Partial<typeof lead.$inferInsert> = {}) => ({
    metaLeadId,
    source: "zernio" as const,
    adAccountId: "951",
    adId,
    adsetId,
    campaignId: "9501",
    createdTime: at(created),
    ...extra,
  });
  await db.insert(lead).values([
    // First contact after 3 min, 30 min, 2 h and 30 h; one never contacted.
    paid("C1", "7501", "8501", "2026-12-01T10:00:00Z", { firstContactAt: at("2026-12-01T10:00:00Z", 180), meetingBookedAt: at("2026-12-01T11:00:00Z"), qualifiedAt: at("2026-12-01T12:00:00Z"), stage: "won", value: "900", currency: "PLN", wonAt: at("2026-12-02T10:00:00Z") }),
    paid("C2", "7501", "8501", "2026-12-02T10:00:00Z", { firstContactAt: at("2026-12-02T10:00:00Z", 1800), qualifiedAt: at("2026-12-02T12:00:00Z"), stage: "qualified" }),
    paid("C3", "7502", "8501", "2026-12-03T10:00:00Z", { firstContactAt: at("2026-12-03T10:00:00Z", 7200), meetingBookedAt: at("2026-12-03T13:00:00Z"), noShowAt: at("2026-12-04T13:00:00Z"), stage: "no_show" }),
    paid("C4", "7503", "8502", "2026-12-05T10:00:00Z", { firstContactAt: at("2026-12-05T10:00:00Z", 108_000), stage: "lost" }),
    paid("C5", "7503", "8502", "2026-12-06T10:00:00Z"),
    // 23:30 UTC on 10 December is 11 December in Warsaw: outside the period.
    paid("C6", "7501", "8501", "2026-12-10T23:30:00Z"),
  ]);
  await knowLeads();
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

const account = { kind: "account" as const, id: "951" };

describe("one side", () => {
  it("matches the /stats breakdown of its account for campaigns, ad sets and ads", async () => {
    for (const [kind, id] of [
      ["campaign", "9501"],
      ["adset", "8501"],
      ["adset", "8502"],
      ["ad", "7501"],
      ["ad", "7503"],
    ] as const) {
      const o = await compareObject(kind, id);
      if (!o) throw new Error(`${kind} ${id} not found`);
      const { totals } = await sideFigures(o, period);
      const row = (await rowsOf(kind, account, period)).find((r) => r.key === id);
      expect(row, `${kind} ${id}`).toBeDefined();
      expect([totals.spend, totals.impressions, totals.clicks, totals.leads, totals.meetings, totals.qualified, totals.won, totals.revenue], `${kind} ${id}`).toEqual([
        row?.spend,
        row?.impressions,
        row?.clicks,
        row?.leads,
        row?.meetings,
        row?.qualified,
        row?.won,
        row?.revenue,
      ]);
    }
  });

  it("adds up Meta's results, lists every day and divides sums per day when asked", async () => {
    const o = await compareObject("campaign", "9501");
    if (!o) throw new Error("not found");
    const { totals, days } = await sideFigures(o, period);
    expect(totals).toEqual({ spend: 180, impressions: 18000, clicks: 280, results: 5, resultKinds: ["link_click"], leads: 5, contacted: 4, meetings: 2, qualified: 2, won: 1, wonValued: 1, revenue: 900, days: 10 });
    expect(days).toHaveLength(10);
    expect(days[0]).toEqual({ day: "2026-12-01", spend: 100, impressions: 10000, clicks: 200, results: 4, leads: 1 });
    expect(days[3]).toEqual({ day: "2026-12-04", spend: 0, impressions: 0, clicks: 0, results: null, leads: 0 });
    const perDay = metricValues({ ...totals, reach: null }, true);
    expect([perDay.spend, perDay.leads, perDay.cpl, perDay.ctr]).toEqual([18, 0.5, 36, 280 / 18000]);
  });

  it("does not add up results of different kinds, over days or within one", async () => {
    const [mixed, traffic] = await Promise.all([compareObject("campaign", "9501"), compareObject("ad", "7501")]);
    if (!mixed || !traffic) throw new Error("not found");
    const today = and(eq(adDay.adId, "7502"), eq(adDay.day, "2026-12-02"));
    try {
      await db.update(adDay).set({ results: "2", resultType: "lead" }).where(today);
      const [a, b] = await Promise.all([sideFigures(mixed, period), sideFigures(traffic, period)]);
      expect([a.totals.results, a.totals.resultKinds?.sort()]).toEqual([null, ["lead", "link_click"]]);
      expect([b.totals.results, b.totals.resultKinds]).toEqual([4, ["link_click"]]);
      // Results Meta gave no kind are of another kind too; its names of a purchase are one.
      await db.update(adDay).set({ resultType: null }).where(today);
      const unnamed = await sideFigures(mixed, period);
      expect([unnamed.totals.results, unnamed.totals.resultKinds?.sort()]).toEqual([null, ["", "link_click"]]);
      await db.update(adDay).set({ day: "2026-12-01" }).where(today);
      expect((await sideFigures(mixed, period)).days[0].results).toBeNull();
      const buys = await compareObject("ad", "7502");
      await db.update(adDay).set({ resultType: "omni_purchase" }).where(eq(adDay.adId, "7502"));
      expect((await sideFigures(buys!, period)).totals.resultKinds).toEqual(["purchase"]);
    } finally {
      await db.update(adDay).set({ day: "2026-12-02", results: null, resultType: null }).where(and(eq(adDay.adId, "7502"), sql`${adDay.day} < '2026-12-03' and ${adDay.day} >= '2026-12-01'`));
    }
  });

  it("counts each side in its own period (the same campaign in two periods)", async () => {
    const o = await compareObject("campaign", "9501");
    if (!o) throw new Error("not found");
    const [early, late] = await Promise.all([sideFigures(o, { since: "2026-11-20", until: "2026-11-30" }), sideFigures(o, { since: "2026-12-01", until: "2026-12-03" })]);
    expect([early.totals.spend, early.totals.leads, early.totals.days]).toEqual([70, 0, 11]);
    expect([late.totals.spend, late.totals.leads, late.totals.days]).toEqual([150, 3, 3]);
    // Days were read back to 25 November.
    expect([early.totals.partial, late.totals.partial]).toEqual(["start", undefined]);
    await db.update(campaign).set({ objective: "OUTCOME_SALES" }).where(eq(campaign.id, "9501"));
    try {
      const ofAd = await compareObject("ad", "7501");
      if (!ofAd) throw new Error("not found");
      expect((await sideFigures(ofAd, period)).totals.otherGoal).toBe(true);
    } finally {
      await db.update(campaign).set({ objective: "OUTCOME_LEADS" }).where(eq(campaign.id, "9501"));
    }
  });

  it("reports the funnel and how fast leads were first contacted", async () => {
    const o = await compareObject("campaign", "9501");
    if (!o) throw new Error("not found");
    const { totals, funnel } = await sideFigures(o, period);
    expect([totals.leads, totals.contacted, totals.meetings, totals.qualified, totals.won]).toEqual([5, 4, 2, 2, 1]);
    // Contacts after 180, 1,800, 7,200 and 108,000 s: median between the middle two, p75 a quarter past 7,200.
    expect(funnel).toEqual({ medianFirstContactS: 4500, p75FirstContactS: 32_400, within5m: 1, within1h: 2, within24h: 3 });
  });
});

describe("objects and pickers", () => {
  it("finds objects of tracked accounts only, with their account, currency and parent", async () => {
    expect(await compareObject("campaign", "9503")).toBeNull();
    expect(await compareObject("ad", "9999")).toBeNull();
    expect(await compareObject("adset", "8503")).toMatchObject({ name: "Deutschland", accountName: "Shop 952", currency: "EUR", campaignName: "Winter", status: null });
    expect(await compareObject("ad", "7502")).toMatchObject({ name: "Wideo", campaignName: "Zima", adsetId: "8501", status: "paused" });
  });

  it("lists a kind's objects by 30-day spend, without untracked accounts", async () => {
    // The 31st day back is no part of 30 days.
    await db.insert(adDay).values({ adId: "7501", day: addDays(today, -30), adAccountId: "951", campaignId: "9501", adsetId: "8501", spend: "1000", impressions: BigInt(1), clicks: BigInt(1) }).onConflictDoNothing();
    const since = addDays(new Date().toISOString().slice(0, 10), -29);
    const spend30 = (rows: [string, number][]) => rows.filter(([d]) => d >= since).reduce((s, [, v]) => s + v, 0);
    const campaigns = await compareOptions("campaign");
    // The other account's row with the same campaign id (999) is not counted.
    expect(campaigns.map((c) => [c.id, c.spend30])).toEqual([
      ["9501", spend30([["2026-12-01", 100], ["2026-12-02", 50], ["2026-12-05", 30], ["2026-11-25", 70], [today, 5]])],
      ["9502", spend30([["2026-12-03", 40]])],
    ]);
    const ads = await compareOptions("ad");
    expect(ads.map((a) => a.id).sort()).toEqual(["7501", "7502", "7503", "7504"]);
    expect(ads[0].id).toBe("7501");
  });

  it("ranks the best ads by cost per lead among ads with a lead, then by spend", async () => {
    const o = await compareObject("campaign", "9501");
    if (!o) throw new Error("not found");
    // 7502: 50 for 1 lead; 7501: 100 for 2; 7503: 30 for 2 (15 each).
    expect((await bestAds(o, period)).map((r) => [r.id, r.cpl])).toEqual([
      ["7503", 15],
      ["7501", 50],
      ["7502", 50],
    ]);
    expect((await bestAds(o, period, 1)).map((r) => r.id)).toEqual(["7503"]);
  });

  it("keeps our stored copy of a campaign's setup for when Meta cannot be read", async () => {
    const o = await compareObject("campaign", "9501");
    if (!o) throw new Error("not found");
    expect(await storedSetup(o)).toMatchObject({ objective: "OUTCOME_LEADS", dailyBudget: BigInt(15000), lifetimeBudget: null });
    const s = await compareObject("adset", "8501");
    expect(s && (await storedSetup(s))).toBeNull();
  });
});

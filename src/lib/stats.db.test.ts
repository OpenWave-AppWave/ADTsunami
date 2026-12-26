import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ad, adAccount, adDay, campaign, lead } from "@/db/schema";
import { db } from "@/lib/db";
import { knowLeads } from "@/test/leads-known";
import { delta, presetPeriod, previousPeriod, ratios } from "@/lib/stats";
import { figuresOf, rowsOf, totalsOf, trendOf } from "@/test/scope";

// A fixture small enough to compute by hand (spec 005 SC-001). These tests own the ads and leads tables.
const period = { since: "2026-12-01", until: "2026-12-10" };
const hour = 3_600_000;
const at = (iso: string, plusMs = 0) => new Date(Date.parse(iso) + plusMs);

async function clean() {
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account`);
}

beforeAll(async () => {
  await clean();
  const account = (id: string, currency: string) => ({ id, name: `Account ${id}`, status: 1, currency, timeZone: "Europe/Warsaw", tracked: true, storedSince: "2026-11-11", lastSyncedAt: new Date() });
  await db.insert(adAccount).values([account("901", "PLN"), account("902", "PLN"), account("903", "EUR")]);
  await db.insert(campaign).values([
    { id: "c1", adAccountId: "901", name: "Winter sale" },
    { id: "c2", adAccountId: "902", name: "Brand" },
    { id: "c3", adAccountId: "903", name: "Euro" },
  ]);
  await db.insert(ad).values([
    { id: "11", adAccountId: "901", campaignId: "c1", adsetId: "s1", name: "Ad 11", creativeId: "cr1" },
    { id: "12", adAccountId: "901", campaignId: "c1", adsetId: "s1", name: "Ad 12", creativeId: "cr1" },
    { id: "21", adAccountId: "902", campaignId: "c2", adsetId: "s2", name: "Ad 21", creativeId: "cr2" },
  ]);
  const day = (adId: string, adAccountId: string, campaignId: string, d: string, spend: string, impressions: number, clicks: number) => ({
    adId,
    day: d,
    adAccountId,
    campaignId,
    adsetId: campaignId === "c1" ? "s1" : "s2",
    spend,
    impressions: BigInt(impressions),
    clicks: BigInt(clicks),
  });
  await db.insert(adDay).values([
    day("11", "901", "c1", "2026-12-01", "100", 10000, 200),
    day("12", "901", "c1", "2026-12-02", "50", 5000, 50),
    day("21", "902", "c2", "2026-12-05", "50", 5000, 50),
    day("31", "903", "c3", "2026-12-05", "999", 1, 1),
    day("11", "901", "c1", "2026-11-25", "100", 1000, 10),
  ]);
  const paid = (metaLeadId: string, adAccountId: string, adId: string, campaignId: string, created: string, extra: Partial<typeof lead.$inferInsert> = {}) => ({
    metaLeadId,
    source: "zernio" as const,
    adAccountId,
    adId,
    adsetId: campaignId === "c1" ? "s1" : "s2",
    campaignId,
    createdTime: at(created),
    ...extra,
  });
  await db.insert(lead).values([
    paid("L1", "901", "11", "c1", "2026-12-01T10:00:00Z", { firstContactAt: at("2026-12-01T10:00:00Z", hour), meetingBookedAt: at("2026-12-01T11:00:00Z"), qualifiedAt: at("2026-12-01T12:00:00Z"), inCrm: true, stage: "won", value: "1000", currency: "PLN", wonAt: at("2026-12-01T10:00:00Z", 48 * hour) }),
    paid("L2", "901", "11", "c1", "2026-12-02T10:00:00Z", { firstContactAt: at("2026-12-02T10:00:00Z", 3 * hour), meetingBookedAt: at("2026-12-02T14:00:00Z"), noShowAt: at("2026-12-03T14:00:00Z"), qualifiedAt: at("2026-12-02T15:00:00Z"), stage: "lost" }),
    paid("L3", "901", "12", "c1", "2026-12-03T10:00:00Z"),
    paid("L4", "902", "21", "c2", "2026-12-05T10:00:00Z", { stage: "unreachable" }),
    paid("L5", "901", "12", "c1", "2026-12-06T10:00:00Z", { firstContactAt: at("2026-12-06T10:00:00Z", 2 * hour), qualifiedAt: at("2026-12-06T13:00:00Z"), stage: "won", value: "500", currency: "EUR", wonAt: at("2026-12-06T10:00:00Z", 24 * hour) }),
    // 23:30 UTC on 30 November is 00:30 on 1 December in Warsaw: inside the period.
    paid("L6", "901", "11", "c1", "2026-11-30T23:30:00Z"),
    // 23:30 UTC on 10 December is 00:30 on 11 December in Warsaw: outside the period.
    paid("L9", "901", "11", "c1", "2026-12-10T23:30:00Z"),
    paid("L8", "903", "31", "c3", "2026-12-05T10:00:00Z"),
    { metaLeadId: "L7", source: "zernio" as const, organic: true, createdTime: at("2026-12-04T10:00:00Z") },
  ]);
  await knowLeads();
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

describe("period totals (PLN accounts, 1–10 December)", () => {
  it("adds up spend, leads, the funnel, revenue and the medians", async () => {
    const t = await totalsOf({ kind: "currency", currency: "PLN" }, period);
    expect(t).toMatchObject({
      bought: { spend: 200, leads: 6, meetings: 2, qualified: 3, won: 2, revenue: 1000 },
      otherSpend: 0,
      spend: 200,
      impressions: 20000,
      clicks: 300,
      leads: 6,
      contacted: 3,
      meetings: 2,
      noShows: 1,
      qualified: 3,
      inCrm: 1,
      won: 2,
      wonValued: 1,
      unreachable: 1,
      disqualified: 0,
      lost: 1,
      revenue: 1000,
      otherCurrencyValues: 1,
      medianFirstContactS: 7200,
      medianToWonS: 129600,
    });
    const r = t;
    expect(r.cpm).toBe(10);
    expect(r.ctr).toBe(0.015);
    expect(r.cpc).toBeCloseTo(200 / 300, 10);
    expect(r.cpl).toBeCloseTo(200 / 6, 10);
    expect(r.costPerQualified).toBeCloseTo(200 / 3, 10);
    expect(r.meetingRate).toBeCloseTo(2 / 6, 10);
    expect(r.costPerMeeting).toBe(100);
    expect(t.showRate).toBe(0.5);
    expect(r.cac).toBe(100);
    expect(r.roas).toBe(5);
    expect(r.averageDeal).toBe(1000);
  });

  it("leaves out an account that was not read whole for the period, from every figure, and names it", async () => {
    // Both were read back to 11 November.
    const older = { since: "2026-11-05", until: "2026-12-10" };
    const pln = { kind: "currency", currency: "PLN" } as const;
    // Neither has them: no cost, the spend is what was read, the leads are all there.
    expect(await figuresOf(pln, older)).toMatchObject({ figures: { spend: 300, leads: 6, cpl: null, roas: null }, notes: { whole: false, missing: [{ id: "901", gap: "start" }, { id: "902", gap: "start" }] } });
    expect((await rowsOf("campaign", pln, older)).map((r) => ratios(r).roas)).toEqual([null, null]);
    await db.update(adAccount).set({ storedSince: older.since }).where(eq(adAccount.id, "901"));
    const own = await totalsOf({ kind: "account", id: "901" }, older);
    expect(own.roas).toBe(4);
    const without = await figuresOf(pln, older, { waits: true });
    expect(without).toMatchObject({ figures: own, notes: { whole: true, missing: [{ id: "902", gap: "start" }] } });
    expect((await rowsOf("campaign", pln, older)).map((r) => r.key)).toEqual(["c1"]);
    await db.update(adAccount).set({ storedSince: older.since }).where(eq(adAccount.id, "902"));
    // 1,000 won over all of the 300 spent.
    expect((await totalsOf(pln, older)).roas).toBeCloseTo(1000 / 300, 10);
  });

  it("includes organic leads only when asked, and scopes one account", async () => {
    expect((await totalsOf({ kind: "currency", currency: "PLN" }, period, true)).leads).toBe(7);
    const one = await totalsOf({ kind: "account", id: "902" }, period);
    expect([one.spend, one.leads, one.unreachable]).toEqual([50, 1, 1]);
    const euro = await totalsOf({ kind: "currency", currency: "EUR" }, period);
    expect([euro.spend, euro.leads, euro.revenue]).toEqual([999, 1, 0]);
  });

  it("shows '—' instead of dividing by zero, and compares with the previous period", async () => {
    const empty = await totalsOf({ kind: "account", id: "903" }, { since: "2026-01-01", until: "2026-01-02" });
    expect(Object.values(ratios(empty)).every((v) => v === null)).toBe(true);
    const previous = previousPeriod(period);
    expect(previous).toEqual({ since: "2026-11-21", until: "2026-11-30" });
    expect((await totalsOf({ kind: "currency", currency: "PLN" }, previous)).spend).toBe(100);
    expect(delta(200, 100)).toBe(1);
    expect(delta(5, 0)).toBe("new");
    expect(delta(0, 0)).toBeNull();
  });
});

describe("breakdown and trend", () => {
  it("groups spend and the leads' outcomes by campaign, ad and creative", async () => {
    const scope = { kind: "currency" as const, currency: "PLN" };
    const byCampaign = await rowsOf("campaign", scope, period);
    expect(byCampaign.map((r) => [r.key, r.name, r.spend, r.leads, r.meetings, r.qualified, r.won, r.revenue])).toEqual([
      ["c1", "Winter sale", 150, 5, 2, 3, 2, 1000],
      ["c2", "Brand", 50, 1, 0, 0, 0, 0],
    ]);
    const byAd = await rowsOf("ad", scope, period);
    expect(byAd.map((r) => [r.key, r.spend, r.leads])).toEqual([
      ["11", 100, 3],
      ["12", 50, 2],
      ["21", 50, 1],
    ]);
    const byCreative = await rowsOf("creative", scope, period);
    expect(byCreative.map((r) => [r.key, r.ads, r.spend, r.leads])).toEqual([
      ["cr1", 2, 150, 5],
      ["cr2", 1, 50, 1],
    ]);
  });

  it("lists every day of the period with its spend and leads", async () => {
    const days = await trendOf({ kind: "currency", currency: "PLN" }, period);
    expect(days).toHaveLength(10);
    expect(days[0]).toEqual({ day: "2026-12-01", spend: 100, leads: 2 });
    expect(days.reduce((s, d) => s + (d.spend ?? 0), 0)).toBe(200);
    expect(days.reduce((s, d) => s + d.leads, 0)).toBe(6);
  });

  it("turns presets into dates", () => {
    expect(presetPeriod("7d", "2026-12-16")).toEqual({ since: "2026-12-10", until: "2026-12-16" });
    expect(presetPeriod("last_month", "2026-12-16")).toEqual({ since: "2026-11-01", until: "2026-11-30" });
    expect(presetPeriod("this_month", "2026-03-05")).toEqual({ since: "2026-03-01", until: "2026-03-05" });
  });
});

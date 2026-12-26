import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ad, adAccount, adAccountGoal, adChange, adDay, adset, campaign, campaignGoal, lead } from "@/db/schema";
import { accountTotals, adAnalysis, analysisRows, parseAnalysisFilters, RATIOS, ratiosOf, type Sums, sumsOf } from "@/lib/ad-analysis";
import { analysisPanel } from "@/lib/analysis-panel";
import { computeScores } from "@/lib/ad-scores";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import { adsTree, parseTreeFilters, TREE_LEVELS, TREE_PAGE, TREE_SORTS, type TreeLevel } from "@/lib/ads-tree";
import { syncWindow } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import { DEFAULT_MANAGER_RULES } from "@/lib/manager/engine";
import { loadFacts } from "@/lib/manager/plan";
import { type PeriodReads, periodLevels } from "@/lib/period-figures";
import { addDays } from "@/lib/report-period";
import { FIGURE_KEYS } from "@/lib/tree-stats";
import { createMember } from "@/lib/team";
import { knowLeads } from "@/test/leads-known";

// Feature 022. These tests own the ads and lead tables (they start clean).
// What a first sync today reads.
const synced = { lastSyncedAt: new Date(), storedSince: syncWindow("Europe/Warsaw").since };
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
const account = { id: "2201", timeZone: "Europe/Warsaw", currency: "PLN" };
const tree = (params: Record<string, string> = {}, of = account) => adsTree(of, parseTreeFilters(params, TODAY), DEFAULT_SCORE_RULES);
const row = async (id: string, params: Record<string, string>) => (await tree(params)).rows.find((r) => r.id === id);

async function clean() {
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad_score; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_goal; delete from ad_account_reach; delete from ad_account`);
}

beforeAll(async () => {
  await clean();
  await db.insert(adAccount).values([account, { id: "2202", timeZone: "Asia/Tokyo", currency: "JPY" }].map((a) => ({ ...a, name: `Konto ${a.id}`, status: 1, tracked: true, ...synced })));
  await db.insert(campaign).values([
    { id: "11", adAccountId: "2201", name: "Zima", status: "active" },
    { id: "12", adAccountId: "2201", name: "Lato", status: "paused", lifetimeBudget: "1000" },
    { id: "13", adAccountId: "2201", name: "Stara", status: "archived" },
    { id: "14", adAccountId: "2201", name: "Nowa", status: "with_issues", dailyBudget: "150.50" },
    { id: "19", adAccountId: "2202", name: "Obca", status: "active", dailyBudget: "500" },
  ]);
  const active = { ownStatus: "active", effectiveStatus: "ACTIVE" } as const;
  await db.insert(adset).values([
    { id: "21", campaignId: "11", adAccountId: "2201", name: "Polska", ...active, dailyBudget: "50" },
    { id: "22", campaignId: "12", adAccountId: "2201", name: "Niemcy", ...active },
    { id: "23", campaignId: "11", adAccountId: "2201", name: "Usunięty", ownStatus: "deleted", effectiveStatus: "DELETED" },
    { id: "24", campaignId: "11", adAccountId: "2201", name: "Wyłączony", ownStatus: "paused", effectiveStatus: "PAUSED" },
    { id: "25", campaignId: "13", adAccountId: "2201", name: "W archiwalnej", ...active },
    { id: "29", campaignId: "19", adAccountId: "2202", name: "Obcy", ...active },
  ]);
  const inside = { adAccountId: "2201", campaignId: "11", adsetId: "21" };
  await db.insert(ad).values([
    { id: "31", ...inside, name: "Karuzela", ...active },
    { id: "32", ...inside, name: "100% ŻÓŁTA", ownStatus: "active", effectiveStatus: "PENDING_REVIEW" },
    { id: "33", adAccountId: "2201", campaignId: "12", adsetId: "22", name: "Lato", ...active },
    { id: "34", ...inside, name: "Archiwalna", ownStatus: "archived", effectiveStatus: "ARCHIVED" },
    { id: "35", ...inside, name: "Karuzela", ownStatus: "active", effectiveStatus: "DISAPPROVED" },
    // Read before its ad set was paused, and before its campaign was resumed.
    { id: "36", ...inside, adsetId: "24", name: "Pod wyłączonym", ...active },
    { id: "37", ...inside, name: "Wznowiona", ownStatus: "active", effectiveStatus: "CAMPAIGN_PAUSED" },
    { id: "38", ...inside, name: "Nieznana" },
    { id: "39", adAccountId: "2202", campaignId: "19", adsetId: "29", name: "Obca", ...active },
  ]);
  const day = (adId: string, back: number, spend: string, results: string | null, parents: { adAccountId: string; campaignId: string; adsetId: string } = inside) => ({ adId, day: addDays(TODAY, -back), ...parents, spend, impressions: BigInt(1000), clicks: BigInt(20), results, resultType: results && "lead" });
  await db.insert(adDay).values([
    day("31", 0, "60", "2"),
    day("31", 3, "40", null),
    day("31", 45, "999", "9"),
    day("33", 1, "30", null, { ...inside, campaignId: "12", adsetId: "22" }),
    day("34", 2, "25", "1"),
    day("39", 1, "777", "7", { adAccountId: "2202", campaignId: "19", adsetId: "29" }),
  ]);
  const lead0 = { source: "zernio" as const, ...inside, createdTime: new Date(), intakeAt: new Date() };
  const id = () => randomBytes(6).toString("hex");
  await db.insert(lead).values([
    { ...lead0, metaLeadId: id(), adId: "31", qualifiedAt: new Date() },
    { ...lead0, metaLeadId: id(), adId: "31" },
    { ...lead0, metaLeadId: id(), adId: "31", excludedAt: new Date() },
    { ...lead0, metaLeadId: id(), adId: "34" },
  ]);
  await knowLeads();
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

describe("adsTree", () => {
  it("lists every object, also without spend, with its switch, budget in offset units and figures; an excluded lead does not count", async () => {
    const campaigns = await tree();
    expect(campaigns.rows.map((r) => [r.id, r.on, r.delivery, r.budget, r.spend, r.leads, r.children])).toEqual([
      ["11", true, "active", null, 125, 3, 2],
      ["12", false, "off", { field: "lifetime_budget", units: "100000" }, 30, 0, 1],
      ["14", true, "issues", { field: "daily_budget", units: "15050" }, 0, 0, 0],
    ]);
    expect(await row("31", { level: "ad" })).toMatchObject({ campaign: { id: "11", name: "Zima" }, adset: { id: "21", name: "Polska" }, spend: 100, impressions: 2000, clicks: 40, ctr: 0.02, results: 2, resultType: "lead", leads: 2, qualified: 1, cpl: 50, children: 0 });
    expect(await row("21", { level: "adset" })).toMatchObject({ budget: { field: "daily_budget", units: "5000" }, children: 5 });
    expect((await tree({}, { id: "2202", timeZone: "Asia/Tokyo", currency: "JPY" })).rows[0].budget).toEqual({ field: "daily_budget", units: "500" });
  });

  it("says what Meta does with each ad now, from its own switch, Meta's word and the switches above", async () => {
    const { rows } = await tree({ level: "ad", sort: "name", dir: "asc" });
    expect(Object.fromEntries(rows.map((r) => [r.id, [r.on, r.delivery]]))).toEqual({
      "31": [true, "active"],
      "32": [true, "review"],
      "33": [true, "parent_off"],
      "35": [true, "rejected"],
      "36": [true, "parent_off"],
      "37": [true, "active"],
      "38": [null, "unknown"],
    });
    expect(await row("22", { level: "adset" })).toMatchObject({ on: true, delivery: "parent_off" });
  });

  it("hides archived and deleted objects, and those under an archived campaign, until asked for", async () => {
    const ids = async (params: Record<string, string>) => (await tree({ level: "adset", sort: "name", dir: "asc", ...params })).rows.map((r) => [r.id, r.on, r.delivery]);
    expect((await ids({})).map(([id]) => id).sort()).toEqual(["21", "22", "24"]);
    expect((await ids({ state: "archived" })).sort()).toEqual([["23", null, "deleted"], ["25", null, "archived"]]);
    expect((await ids({ state: "on" })).map(([id]) => id).sort()).toEqual(["21", "22"]);
    expect(await ids({ state: "off" })).toEqual([["24", false, "off"]]);
  });

  it("adds up at every level to the analysis of the same period", async () => {
    const f = { period: parseTreeFilters({}, TODAY).period, campaign: null, adset: null, status: null, format: null, tired: false };
    // Video figures count for video ads only, and days that did not report a figure leave its ratio alone.
    await db.update(ad).set({ creative: { format: "video", leadFormId: "3001" } as never }).where(eq(ad.id, "31"));
    await db.update(adDay).set({ linkClicks: BigInt(8), landingPageViews: BigInt(4), videoPlays: BigInt(300), thruplays: BigInt(60), outboundClicks: BigInt(5), purchases: BigInt(2), purchaseValue: "99.5" }).where(and(inArray(adDay.adId, ["31", "33"]), gte(adDay.day, addDays(TODAY, -1))));
    const SUMS = Object.keys(sumsOf({})) as (keyof Sums)[];
    const figures = (r: Sums) => SUMS.map((key) => [key, r[key]]);
    for (const level of TREE_LEVELS) {
      const rows = [...(await tree({ level })).rows, ...(await tree({ level, state: "archived" })).rows].filter((r) => r.spend || r.leads);
      const analysis = await analysisRows(account, { ...f, level });
      expect(Object.fromEntries(rows.map((r) => [r.id, figures(r)])), level).toEqual(Object.fromEntries(analysis.map((r) => [r.key, figures(r)])));
      for (const r of rows) expect(r, `${level} ${r.id}`).toMatchObject(ratiosOf(r));
    }
  });

  it("judges nothing of a campaign for another goal, at any level, here and in the analysis", async () => {
    await db.update(campaign).set({ objective: "OUTCOME_TRAFFIC" }).where(eq(campaign.id, "12"));
    try {
      const f = { period: parseTreeFilters({}, TODAY).period, campaign: "12", adset: null, status: null, format: null, tired: false };
      for (const [level, id, forLeads] of [["campaign", "12", "11"], ["adset", "22", "21"], ["ad", "33", "31"]] as const) {
        expect((await row(id, { level }))?.verdict, level).toEqual({ lane: "unknown", reasons: [{ kind: "otherGoal" }] });
        expect((await row(forLeads, { level }))?.verdict.reasons, level).not.toContainEqual({ kind: "otherGoal" });
        expect((await analysisRows(account, { ...f, level })).map((r) => [r.key, r.otherGoal]), level).toEqual([[id, true]]);
      }
      // All that was spent, and the cost of a lead without the PLN 30 that were not for leads: the average verdicts use too.
      expect((await tree()).totals).toMatchObject({ spend: 155, leads: 3, cpl: 125 / 3, otherSpend: 30, target: null });
      expect((await accountTotals(account, f.period)).basis).toMatchObject({ spend: 125, leads: 3 });
      expect((await tree({ campaign: "12" })).totals).toMatchObject({ spend: 30, leads: 0, cpl: null, otherSpend: 30, target: null });
      expect((await tree({ campaign: "11" })).totals).toMatchObject({ spend: 125, otherSpend: 0 });
    } finally {
      await db.update(campaign).set({ objective: null }).where(eq(campaign.id, "12"));
    }
  });

  it("opens a campaign or an ad set of the account, with the counts and totals of that scope", async () => {
    await db.insert(adAccountGoal).values({ adAccountId: "2201", targetCpl: "40" });
    expect((await tree()).totals).toMatchObject({ spend: 155, leads: 3, cpl: 155 / 3, otherSpend: 0, target: 40 });
    const open = await tree({ level: "ad", campaign: "12" });
    expect(open).toMatchObject({ total: 1, counts: { campaign: 1, adset: 1, ad: 1 }, campaign: { id: "12", name: "Lato" }, adset: null, totals: { spend: 30, leads: 0, cpl: null, target: 40 } });
    expect(open.rows.map((r) => r.id)).toEqual(["33"]);
    const inAdset = await tree({ level: "ad", adset: "24" });
    expect(inAdset).toMatchObject({ campaign: { id: "11", name: "Zima" }, adset: { id: "24", name: "Wyłączony" }, counts: { campaign: 1, adset: 1, ad: 1 }, totals: { spend: 0, leads: 0 } });
    expect(inAdset.rows.map((r) => r.id)).toEqual(["36"]);
  });

  it("judges a campaign with its own maximum CPL, and what is in it, by that, here and in the analysis", async () => {
    const goal = (maxCpl: string) => db.insert(campaignGoal).values({ campaignId: "11", customerValue: "1", marketingPct: "1", closeRate: "1", maxCpl }).onConflictDoUpdate({ target: campaignGoal.campaignId, set: { maxCpl } });
    const { period } = parseTreeFilters({}, TODAY);
    const all = { period, campaign: null, adset: null, status: null, format: null, tired: false, leads: null, minSpend: null, maxCpl: null, lane: null, q: null, sort: "spend", dir: "desc" } as never as Parameters<typeof adAnalysis>[1];
    try {
      // A lead cost about 42 in the campaign and 50 on the ad: five times a maximum of 10, a quarter of one of 200.
      for (const max of [200, 10]) {
        await goal(String(max));
        for (const [level, id] of [["campaign", "11"], ["adset", "21"], ["ad", "31"]] as const) {
          const [here, there] = [await row(id, { level }), (await adAnalysis(account, { ...all, level }, DEFAULT_SCORE_RULES)).rows.find((r) => r.key === id)];
          expect([here?.maxCpl, there?.maxCpl], level).toEqual([max, max]);
          expect(here?.verdict, level).toEqual(there?.verdict);
          expect(here?.verdict.lane === "stop", `${level} ${max}`).toBe(max === 10);
        }
      }
      expect((await row("12", {}))?.maxCpl).toBeNull();
      expect((await tree({ campaign: "11", level: "adset" })).totals).toMatchObject({ target: 10, maxCpl: 10 });
      expect((await tree({ adset: "21", level: "ad" })).totals).toMatchObject({ target: 10, maxCpl: 10 });
      expect((await tree()).totals).toMatchObject({ target: 40, maxCpl: null });
      expect((await adAnalysis(account, { ...all, level: "ad", campaign: "11" }, DEFAULT_SCORE_RULES)).basis).toEqual({ kind: "campaign", cpl: 10 });
      expect(await adAnalysis(account, { ...all, level: "ad", campaign: "11", status: "other", minSpend: 1e6 } as never, DEFAULT_SCORE_RULES)).toMatchObject({ basis: { kind: "campaign", cpl: 10 }, rows: [] });
      expect((await adAnalysis(account, { ...all, level: "ad" }, DEFAULT_SCORE_RULES)).basis).toEqual({ kind: "target", cpl: 40 });
    } finally {
      await db.delete(campaignGoal);
    }
  });

  it("answers an empty scope for ids of another account, or an ad set of another campaign", async () => {
    for (const scope of [{ campaign: "19" }, { adset: "29" }, { campaign: "11", adset: "29" }, { campaign: "12", adset: "21" }, { campaign: "404" }] as Record<string, string>[]) {
      for (const level of TREE_LEVELS) {
        const answer = await tree({ ...scope, level });
        expect(answer, JSON.stringify(scope)).toMatchObject({ rows: [], total: 0, counts: { campaign: 0, adset: 0, ad: 0 }, campaign: null, adset: null, totals: { spend: 0, leads: 0, cpl: null } });
      }
    }
  });

  it("searches names without regard to case, with % and _ as letters, on every tab", async () => {
    const found = await tree({ level: "ad", q: "100% żó" });
    expect(found.rows.map((r) => r.id)).toEqual(["32"]);
    expect(found.counts).toEqual({ campaign: 0, adset: 0, ad: 1 });
    expect((await tree({ level: "ad", q: "100% zolta" })).rows.map((r) => r.id)).toEqual(["32"]);
    expect((await tree({ level: "ad", q: "%" })).total).toBe(1);
    expect((await tree({ level: "ad", q: "_" })).total).toBe(0);
  });

  it("shows what the period before had, and nothing while that period is not stored whole", async () => {
    // Its 30 days were read: whole for 7 days before the last 7, not for 30 before the last 30, though a row is older.
    expect((await row("31", { level: "ad" }))?.before).toBeNull();
    expect((await tree()).totals).toMatchObject({ before: null, change: null });
    const earlier = { adId: "31", adAccountId: "2201", campaignId: "11", adsetId: "21", day: addDays(TODAY, -8), spend: "50", impressions: BigInt(1), clicks: BigInt(1) };
    const at = new Date(Date.now() - 8 * 86_400_000);
    await db.insert(adDay).values(earlier);
    await db.insert(lead).values({ source: "zernio", metaLeadId: "before", adAccountId: "2201", campaignId: "11", adsetId: "21", adId: "31", createdTime: at, intakeAt: at });
    try {
      const week = { period: "7d" };
      expect(await row("31", { level: "ad", ...week })).toMatchObject({ spend: 100, leads: 2, cpl: 50, before: { spend: 50, leads: 1, cpl: 50 }, change: { spend: 1, leads: 1, cpl: 0 } });
      expect(await row("33", { level: "ad", ...week })).toMatchObject({ before: { spend: 0, leads: 0, cpl: null }, change: { spend: "new", leads: null, cpl: null } });
      expect((await tree(week)).totals).toMatchObject({ before: { spend: 50, leads: 1, cpl: 50 } });
      expect((await tree({ campaign: "12", ...week })).totals.before).toEqual({ spend: 0, leads: 0, cpl: null });
    } finally {
      await db.delete(lead).where(eq(lead.metaLeadId, "before"));
      await db.delete(adDay).where(and(eq(adDay.adId, "31"), eq(adDay.day, earlier.day)));
    }
  });

  it("adds up what is listed on every page, without what the search and the state leave out", async () => {
    // The archived ad's 25 count in the scope's totals, not in the list's.
    expect((await tree({ level: "ad" })).listed).toMatchObject({ spend: 130, leads: 2, results: 2, linkClicks: 16 });
    expect((await tree({ level: "ad", q: "lato" })).listed).toMatchObject({ spend: 30, leads: 0, cpl: null });
    expect((await tree({ level: "ad", q: "nothing like it" })).listed).toBeNull();
    // Leads and link clicks do not add up to anything.
    await db.update(adDay).set({ results: "7", resultType: "link_click" }).where(eq(adDay.adId, "33"));
    const mixed = await tree();
    expect([mixed.totals.results, mixed.totals.costPerResult, mixed.listed?.results]).toEqual([null, null, null]);
    expect((await tree({ campaign: "12" })).totals).toMatchObject({ results: 7, costPerResult: 30 / 7 });
  });

  it("shows on a card of a campaign or an ad set the four ads that spent most", async () => {
    const best = async (level: TreeLevel, id: string, view = "cards") => (await row(id, { level, view }))?.creatives.map((c) => c.id);
    expect(await best("campaign", "11")).toEqual(["31", "34", "32", "35"]);
    expect(await best("adset", "24")).toEqual(["36"]);
    expect(await best("campaign", "11", "table")).toEqual([]);
    expect((await row("31", { level: "ad", view: "cards" }))?.format).toBe("video");
  });

  it("sorts by every figure, rows without it last either way", async () => {
    expect(TREE_SORTS).toEqual(["name", "budget", ...FIGURE_KEYS]);
    for (const level of TREE_LEVELS)
      for (const sort of FIGURE_KEYS)
        for (const dir of ["asc", "desc"] as const) {
          const values = (await tree({ level, sort, dir })).rows.map((r) => r[sort]);
          const known = values.filter((v) => v !== null);
          expect(values, `${level} ${sort} ${dir}`).toEqual([...[...known].sort((a, b) => (dir === "asc" ? a - b : b - a)), ...values.slice(known.length).map(() => null)]);
        }
    expect(Object.keys(RATIOS).filter((key) => !(FIGURE_KEYS as string[]).includes(key))).toEqual([]);
  });

  it("sorts rows without the figure last either way, equal names by id, and pages the rest", async () => {
    const order = async (params: Record<string, string>, level: TreeLevel = "ad") => (await tree({ level, ...params })).rows.map((r) => r.id);
    expect((await order({ sort: "ctr", dir: "asc" })).slice(0, 2).sort()).toEqual(["31", "33"]);
    expect((await order({ sort: "cpl", dir: "asc" }))[0]).toBe("31");
    expect((await order({ sort: "cpl", dir: "desc" }))[0]).toBe("31");
    expect(await order({ q: "karuzela", sort: "name", dir: "desc" })).toEqual(["31", "35"]);
    expect(await order({ sort: "budget", dir: "desc" }, "campaign")).toEqual(["12", "14", "11"]);
    await db.insert(ad).values(Array.from({ length: TREE_PAGE + 3 }, (_, i) => ({ id: `5${String(i).padStart(3, "0")}`, adAccountId: "2201", campaignId: "14", name: "Seria", ownStatus: "paused" as const, effectiveStatus: "PAUSED" })));
    const [first, second] = [await tree({ level: "ad", q: "seria" }), await tree({ level: "ad", q: "seria", page: "2" })];
    expect([first.rows.length, first.total, second.rows.map((r) => r.id)]).toEqual([TREE_PAGE, TREE_PAGE + 3, ["5050", "5051", "5052"]]);
    // The export asks for every row at once.
    expect((await adsTree(account, parseTreeFilters({ level: "ad", q: "seria" }, TODAY), DEFAULT_SCORE_RULES, 10_000)).rows).toHaveLength(TREE_PAGE + 3);
  });
});

// Feature 026, on an account of its own: three campaigns with an ad set and an ad each, the first with two of both.
describe("reach, outbound clicks, purchases and ROAS", () => {
  const shop = { id: "2203", timeZone: "Europe/Warsaw", currency: "PLN" };
  const of = (reach: number, impressions: number, unique: number | null, spend = 10) => ({ reach, impressions, spend, uniqueOutboundClicks: unique });
  // People overlap: the ad set reached 700, its ads 500 and 400; the account 1000, its campaigns 900 and 300.
  const PERIOD: PeriodReads = {
    account: { "2203": of(1000, 3000, 80, 200) },
    campaign: { "41": of(900, 2250, 60, 150), "42": of(300, 600, 0), "43": of(0, 0, 0, 0) },
    adset: { "51": of(700, 1400, 50, 100), "52": of(350, 850, 15, 50) },
    ad: { "61": of(500, 900, 30, 60), "62": of(400, 500, 25, 40), "63": of(0, 850, 15, 50) },
  };
  const view = (params: Record<string, string> = {}, period = PERIOD) => adsTree(shop, parseTreeFilters(params, TODAY), DEFAULT_SCORE_RULES, TREE_PAGE, period);
  const get = async (id: string, params: Record<string, string>, period = PERIOD) => (await view(params, period)).rows.find((r) => r.id === id);
  const home = { "61": ["41", "51"], "62": ["41", "51"], "63": ["41", "52"], "64": ["42", "53"], "65": ["43", "54"] } as const;
  type Day = { outbound?: number | null; purchases?: number | null; value?: string | null; spend?: string };
  const day = (adId: keyof typeof home, back: number, { outbound = 0, purchases = 0, value = "0", spend = "10" }: Day = {}) => ({
    adId, day: addDays(TODAY, -back), adAccountId: "2203", campaignId: home[adId][0], adsetId: home[adId][1], spend, impressions: BigInt(100), clicks: BigInt(5),
    outboundClicks: outbound === null ? null : BigInt(outbound), purchases: purchases === null ? null : BigInt(purchases), purchaseValue: value,
  });
  const won = (adId: keyof typeof home, value: string | null, currency: string | null, stage: "won" | "new" = "won") => ({ source: "zernio" as const, metaLeadId: randomBytes(6).toString("hex"), adAccountId: "2203", campaignId: home[adId][0], adsetId: home[adId][1], adId, createdTime: new Date(), intakeAt: new Date(), stage, value, currency });

  beforeAll(async () => {
    const on = { ownStatus: "active", effectiveStatus: "ACTIVE" } as const;
    await db.insert(adAccount).values({ ...shop, name: "Sklep", status: 1, tracked: true, ...synced });
    await db.insert(campaign).values(["41", "42", "43"].map((id) => ({ id, adAccountId: "2203", name: `Kampania ${id}`, status: "active" as const })));
    await db.insert(adset).values(([["51", "41"], ["52", "41"], ["53", "42"], ["54", "43"]] as const).map(([id, campaignId]) => ({ id, campaignId, adAccountId: "2203", name: `Zestaw ${id}`, ...on })));
    await db.insert(ad).values(Object.entries(home).map(([id, [campaignId, adsetId]]) => ({ id, adAccountId: "2203", campaignId, adsetId, name: `Reklama ${id}`, ...on })));
    await db.insert(adDay).values([
      day("61", 0, { outbound: 7, purchases: 2, value: "300.50" }),
      day("61", 1, { outbound: 3 }),
      day("62", 0, { outbound: 4 }),
      day("64", 0, { outbound: 6, purchases: 1, value: "50" }),
      // Stored before these were read.
      day("64", 2, { outbound: null, purchases: null, value: null }),
    ]);
    await db.insert(lead).values([won("61", "500", "PLN"), won("61", null, null), won("61", "900", "EUR"), won("62", null, null), won("62", "80", "EUR"), won("64", null, null, "new")]);
    await knowLeads();
  });

  it("takes people from Meta's row of the object, with the impressions and the spend of the same read", async () => {
    expect(await get("51", { level: "adset" })).toMatchObject({ reach: 700, frequency: 2, uniqueOutboundClicks: 50, uniqueOutboundCtr: 50 / 700, costPerUniqueOutboundClick: 2, impressions: 300 });
    expect(await get("61", { level: "ad" })).toMatchObject({ reach: 500, frequency: 1.8 });
    // Nobody reached is a zero; impressions without anybody reached is a figure Meta left out; no row at all is not known.
    expect(await get("43", {})).toMatchObject({ reach: 0, frequency: null, uniqueOutboundCtr: null, costPerUniqueOutboundClick: null });
    expect(await get("63", { level: "ad" })).toMatchObject({ reach: null, frequency: null, uniqueOutboundClicks: 15 });
    expect(await get("64", { level: "ad" })).toMatchObject({ reach: null, frequency: null, uniqueOutboundClicks: null });
    expect(await get("61", { level: "ad" }, {})).toMatchObject({ reach: null, frequency: null, uniqueOutboundCtr: null, spend: 20 });
  });

  it("totals are Meta's own row of what is open, never a sum, and unknown for a searched or filtered list", async () => {
    expect((await view()).listed).toMatchObject({ reach: 1000, frequency: 3, uniqueOutboundClicks: 80, costPerUniqueOutboundClick: 2.5 });
    expect((await view({ level: "ad" })).listed).toMatchObject({ reach: 1000 });
    expect((await view({ level: "adset", campaign: "41" })).listed).toMatchObject({ reach: 900, frequency: 2.5 });
    expect((await view({ level: "ad", adset: "51" })).listed).toMatchObject({ reach: 700, frequency: 2 });
    for (const some of [{ q: "reklama" }, { state: "on" }] as Record<string, string>[]) expect((await view({ level: "ad", ...some })).listed, JSON.stringify(some)).toMatchObject({ reach: null, frequency: null, uniqueOutboundClicks: null, spend: 50 });
    // The campaign of an open ad set shows that ad set's days, so its people too.
    expect((await view({ level: "campaign", adset: "51" })).rows).toMatchObject([{ id: "41", spend: 30, reach: 700 }]);
  });

  it("names the levels to read: the rows' and the one the total comes from", () => {
    const levels = (params: Record<string, string>, total?: boolean) => periodLevels(parseTreeFilters(params, TODAY), total);
    expect(levels({})).toEqual(["campaign", "account"]);
    expect(levels({ level: "ad", campaign: "41" })).toEqual(["ad", "campaign"]);
    expect(levels({ level: "campaign", campaign: "41" })).toEqual(["campaign"]);
    expect(levels({ level: "ad", adset: "51" })).toEqual(["ad", "adset"]);
    expect(levels({ level: "campaign", adset: "51" })).toEqual(["adset"]);
    expect(levels({ level: "ad", q: "x" })).toEqual(["ad"]);
    expect(levels({ level: "adset", state: "off" })).toEqual(["adset"]);
    expect(levels({ level: "ad" }, false)).toEqual(["ad"]);
  });

  it("purchases are unknown when Meta reported none or a day is missing, also in the total", async () => {
    expect(await get("61", { level: "ad" })).toMatchObject({ outboundClicks: 10, purchases: 2, purchaseValue: 300.5, roasMeta: 300.5 / 20 });
    expect(await get("62", { level: "ad" })).toMatchObject({ outboundClicks: 4, purchases: null, purchaseValue: null, roasMeta: null });
    expect(await get("64", { level: "ad" })).toMatchObject({ outboundClicks: null, purchases: null, purchaseValue: null, roasMeta: null, spend: 20 });
    // An ad that never ran takes nothing from the sum; one with an unknown day does.
    expect((await view({ level: "ad", campaign: "41" })).listed).toMatchObject({ outboundClicks: 14, purchases: 2, purchaseValue: 300.5, roasMeta: 300.5 / 30 });
    expect((await view()).listed).toMatchObject({ outboundClicks: null, purchases: null, roasMeta: null, spend: 50 });
    expect((await view({ period: "today" })).listed).toMatchObject({ outboundClicks: 17, purchases: 3, purchaseValue: 350.5 });
  });

  it("revenue is won leads' amounts in the account's currency, unknown when none has one", async () => {
    expect(await get("61", { level: "ad" })).toMatchObject({ won: 3, revenue: 500, roasLeads: 25 });
    expect(await get("62", { level: "ad" })).toMatchObject({ won: 2, revenue: null, roasLeads: null });
    expect(await get("64", { level: "ad" })).toMatchObject({ won: 0, revenue: 0, roasLeads: 0 });
    // Nothing spent: nothing to divide by.
    expect(await get("65", { level: "ad" })).toMatchObject({ spend: 0, revenue: 0, roasLeads: null, roasMeta: null });
    expect((await view()).listed).toMatchObject({ revenue: 500, roasLeads: 10 });
    expect((await view({ level: "ad", q: "reklama 62" })).listed).toMatchObject({ revenue: null, roasLeads: null });
  });

  it("ROAS from leads is unknown where leads are not known, up to the total", async () => {
    await db.update(ad).set({ creative: null }).where(eq(ad.id, "64"));
    try {
      expect(await get("64", { level: "ad" })).toMatchObject({ roasLeads: null });
      expect(await get("42", {})).toMatchObject({ roasLeads: null });
      expect(await get("41", {})).toMatchObject({ roasLeads: 500 / 30 });
      const all = await view();
      expect([all.listed?.roasLeads, all.totals.roasLeads]).toEqual([null, null]);
      expect((await view({ level: "ad", campaign: "41" })).listed).toMatchObject({ roasLeads: 500 / 30 });
      for (const dir of ["asc", "desc"]) expect((await view({ sort: "roasLeads", dir })).rows.map((r) => r.id), dir).toEqual(["41", "42", "43"]);
      expect((await analysisRows(shop, { ...parseTreeFilters({}, TODAY), level: "ad", campaign: null, adset: null, status: null, format: null, tired: false })).find((r) => r.key === "61")).toMatchObject({ purchases: 2, revenue: 500 });
    } finally {
      await knowLeads();
    }
  });

  it("sorts by each of them, what is not known last either way", async () => {
    const ids = async (sort: string, dir: string) => (await view({ level: "ad", sort, dir })).rows.map((r) => r.id);
    expect(await ids("reach", "desc")).toEqual(["61", "62", "63", "64", "65"]);
    expect(await ids("reach", "asc")).toEqual(["62", "61", "63", "64", "65"]);
    for (const level of TREE_LEVELS)
      for (const sort of FIGURE_KEYS)
        for (const dir of ["asc", "desc"] as const) {
          const values = (await view({ level, sort, dir })).rows.map((r) => r[sort]);
          const known = values.filter((v) => v !== null);
          expect(values, `${level} ${sort} ${dir}`).toEqual([...[...known].sort((a, b) => (dir === "asc" ? a - b : b - a)), ...values.slice(known.length).map(() => null)]);
        }
  });
});

// An account synced for the first time today: a form campaign with an ad, one for leads on a website, one archived.
describe("figures that must not look like more than they are", () => {
  const young = { id: "2204", timeZone: "Europe/Warsaw", currency: "PLN" };
  const row1 = (reach: number, impressions: number, spend: number, uniqueOutboundClicks: number) => ({ reach, impressions, spend, uniqueOutboundClicks });
  const PERIOD: PeriodReads = { account: { "2204": row1(15_000, 21_000, 1100, 110) }, campaign: { "71": row1(900, 1000, 100, 50), "72": row1(800, 1000, 900, 0), "73": row1(14_000, 19_000, 100, 60) } };
  const view = (params: Record<string, string> = {}) => adsTree(young, parseTreeFilters(params, TODAY), DEFAULT_SCORE_RULES, TREE_PAGE, PERIOD);
  const analysis = async (params: Record<string, string> = {}) =>
    (await adAnalysis(young, { ...parseTreeFilters(params, TODAY), level: "ad", campaign: null, adset: null, status: null, format: null, tired: false, leads: null, minSpend: null, maxCpl: null, lane: null, sort: "spend" }, DEFAULT_SCORE_RULES)).rows;
  const day = (adId: string, campaignId: string, back: number, spend: string, impressions: number, more: object = {}) => ({ adId, day: addDays(TODAY, -back), adAccountId: "2204", campaignId, spend, impressions: BigInt(impressions), clicks: BigInt(5), outboundClicks: BigInt(4), purchases: BigInt(0), purchaseValue: "0", ...more });

  beforeAll(async () => {
    await db.insert(adAccount).values({ ...young, name: "Nowe", status: 1, tracked: true, ...synced });
    await db.insert(campaign).values((["71", "72", "73"] as const).map((id) => ({ id, adAccountId: "2204", name: `Kampania ${id}`, status: id === "73" ? ("archived" as const) : ("active" as const) })));
    await db.insert(ad).values((["71", "72", "73"] as const).map((id) => ({ id: `8${id}`, adAccountId: "2204", campaignId: id, name: `Reklama ${id}`, ownStatus: "active" as const, effectiveStatus: "ACTIVE" })));
    await db.insert(adDay).values([
      day("871", "71", 1, "100", 1000, { purchases: BigInt(2), purchaseValue: "300" }),
      // Its leads come in on the website, where Meta counts them.
      day("872", "72", 1, "900", 1000, { results: "30", resultType: "offsite_conversion.fb_pixel_lead" }),
    ]);
    const lead1 = (back: number, value: string) => ({ source: "zernio" as const, metaLeadId: randomBytes(6).toString("hex"), adAccountId: "2204", campaignId: "71", adId: "871", createdTime: new Date(Date.now() - back * 86_400_000), intakeAt: new Date(), stage: "won" as const, value, currency: "PLN" });
    await db.insert(lead).values([lead1(1, "500"), lead1(80, "9500")]);
    await knowLeads();
  });

  it("a period older than what is stored has no purchases, outbound clicks or ROAS, until older data was fetched", async () => {
    const NONE = { outboundClicks: null, purchases: null, purchaseValue: null, roasMeta: null, roasLeads: null, cpl: null, costPerQualified: null, cac: null };
    const old = { period: "90d" };
    const partial = await view(old);
    // The leads of 80 days ago are there, the spend that brought them is not.
    expect(partial.rows.find((r) => r.id === "71")).toMatchObject({ ...NONE, spend: 100, revenue: 10_000 });
    expect(partial.listed).toMatchObject({ ...NONE, reach: null });
    expect(partial.totals).toMatchObject(NONE);
    expect(partial.gap).toBe("start");
    for (const sort of ["roasLeads", "purchases", "cpl"]) for (const dir of ["asc", "desc"]) expect((await view({ ...old, sort, dir })).rows.map((r) => r.id), `${sort} ${dir}`).toEqual(["71", "72"]);
    expect((await analysis(old)).find((r) => r.key === "871")).toMatchObject(NONE);
    // The sync's own 30 days are whole, though the first spend came later.
    expect(await view()).toMatchObject({ gap: null, listed: { purchases: 2 } });
    try {
      const readBackTo = (back: number) => db.update(adAccount).set({ storedSince: addDays(TODAY, -back) }).where(eq(adAccount.id, "2204"));
      await readBackTo(60);
      expect((await view(old)).gap).toBe("start");
      await db.insert(adDay).values(day("871", "71", 200, "1", 1));
      // A row from long ago says nothing of the days after it.
      expect((await view(old)).gap).toBe("start");
      await readBackTo(95);
      expect((await view(old)).rows.find((r) => r.id === "71")).toMatchObject({ purchases: 2, roasMeta: 3, roasLeads: 100 });
      expect((await analysis(old)).find((r) => r.key === "871")).toMatchObject({ purchases: 2, roasLeads: 100 });
    } finally {
      await db.update(adAccount).set(synced).where(eq(adAccount.id, "2204"));
      await db.delete(adDay).where(and(eq(adDay.adId, "871"), eq(adDay.day, addDays(TODAY, -200))));
    }
  });

  it("Meta's row is the total only while the list holds everything that was shown", async () => {
    expect((await view()).listed).toMatchObject({ impressions: 2000, reach: 15_000 });
    await db.insert(adDay).values(day("873", "73", 1, "100", 19_000));
    try {
      const { listed, totals } = await view();
      expect(listed).toMatchObject({ impressions: 2000, reach: null, frequency: null, uniqueOutboundClicks: null, costPerUniqueOutboundClick: null });
      expect(totals).toMatchObject({ impressions: 21_000, reach: 15_000 });
    } finally {
      await db.delete(adDay).where(eq(adDay.adId, "873"));
    }
  });

  it("ROAS from leads is unknown where leads come in elsewhere, and the total takes only what leads were bought with", async () => {
    for (const dir of ["asc", "desc"]) expect((await view({ sort: "roasLeads", dir })).rows.map((r) => [r.id, r.roasLeads]), dir).toEqual([["71", 5], ["72", null]]);
    const { listed, totals } = await view();
    // As the cost of a won lead beside it: PLN 100 of the form campaign, not all 1,000.
    expect(listed).toMatchObject({ spend: 1000, cac: 100, roasLeads: 5 });
    expect(totals).toMatchObject({ cac: 100, roasLeads: 5 });
    expect((await analysis()).map((r) => [r.key, r.roasLeads])).toEqual([["872", null], ["871", 5]]);
    // The same for a campaign with another goal, whose customers no form of ours sees.
    await db.update(campaign).set({ objective: "OUTCOME_SALES" }).where(eq(campaign.id, "72"));
    await db.update(adDay).set({ results: null, resultType: null }).where(eq(adDay.adId, "872"));
    expect((await view()).rows.find((r) => r.id === "72")?.roasLeads).toBeNull();
  });
});

it("an ad changed within the period is not judged by the figures of both its versions, here as in the analysis", async () => {
  // New in every run: the history cannot be emptied.
  const [id, now] = [`2${Date.now()}`, new Date()];
  const shop = { id: `${id}1`, timeZone: "Europe/Warsaw", currency: "PLN" };
  const [name, before, fresh, led, resumed] = [`${id}3`, `${id}4`, `${id}6`, `${id}7`, `${id}8`];
  const all = [id, name, before, fresh, led, resumed];
  await db.insert(adAccount).values({ ...shop, name: "Zmiany", status: 1, tracked: true, ...synced });
  await db.insert(adAccountGoal).values({ adAccountId: shop.id, targetCpl: "20" });
  await db.insert(campaign).values({ id: `${id}2`, adAccountId: shop.id, name: "Zima", status: "active" });
  await db.insert(ad).values(all.map((a) => ({ id: a, adAccountId: shop.id, campaignId: `${id}2`, adsetId: `${id}5`, name: a, status: "active" as const, ownStatus: "active" as const, effectiveStatus: "ACTIVE" })));
  await db.insert(adDay).values([...all.map((adId) => [adId, 0, "300"]), [id, 5, "10"], [fresh, 40, "10"], [led, 5, "0"], [resumed, 5, "10"]].map(([adId, back, spend]) => ({ adId: adId as string, day: addDays(TODAY, -Number(back)), adAccountId: shop.id, campaignId: `${id}2`, adsetId: `${id}5`, spend: spend as string, impressions: BigInt(1000), clicks: BigInt(20) })));
  // A lead from before the change is of the former ad, too.
  await db.insert(lead).values({ metaLeadId: randomUUID(), source: "native", adAccountId: shop.id, adId: led, createdTime: new Date(now.getTime() - 5 * 86_400_000) });
  await knowLeads();
  const member = await createMember(`tree.${randomBytes(4).toString("hex")}@db-test.example`, "Tree", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  const edited = async (objectId: string, after: string, days: number) => {
    const [row] = await db.insert(adChange).values({ connectionId: randomUUID(), source: "native", adAccountId: shop.id, objectType: "ad", objectId, objectName: "x", field: "edit", before: "{}", after, currency: "PLN", requestedBy: member.userId, idempotencyKey: randomUUID() }).returning();
    await db.update(adChange).set({ state: "applied", appliedAt: new Date(now.getTime() - days * 86_400_000) }).where(eq(adChange.id, row.id));
  };
  await edited(id, '{"text":"Nowa"}', 0);
  await edited(name, '{"name":"Nowa"}', 0);
  await edited(before, '{"text":"Nowa"}', 60);
  // New, or off until then: everything it spent in the period is of the ad as it is.
  await edited(fresh, '{"text":"Nowa"}', 0);
  await edited(led, '{"text":"Nowa"}', 0);
  // Off for a weekend and on again: still the same ad.
  const [on] = await db.insert(adChange).values({ connectionId: randomUUID(), source: "native", adAccountId: shop.id, objectType: "ad", objectId: resumed, objectName: "x", field: "status", before: "paused", after: "active", requestedBy: member.userId, idempotencyKey: randomUUID() }).returning();
  await db.update(adChange).set({ state: "applied", appliedAt: now }).where(eq(adChange.id, on.id));
  const { rows } = await adsTree(shop, parseTreeFilters({ level: "ad" }, TODAY), DEFAULT_SCORE_RULES);
  const analysis = await adAnalysis(shop, parseAnalysisFilters({}, TODAY, null), DEFAULT_SCORE_RULES);
  for (const verdicts of [new Map(rows.map((r) => [r.id, r.verdict])), new Map(analysis.rows.map((r) => [r.key, r.verdict]))]) {
    for (const mixed of [id, led]) expect(verdicts.get(mixed)).toEqual({ lane: "unknown", reasons: [{ kind: "changed", on: TODAY }] });
    expect([name, before, fresh, resumed].map((a) => verdicts.get(a)?.lane)).toEqual(["stop", "stop", "stop", "stop"]);
  }
  const scores = new Map((await computeScores(shop, DEFAULT_SCORE_RULES, TODAY, null)).ads.map((a) => [a.adId, a.spend]));
  expect([scores.get(resumed), scores.get(id)]).toEqual([310, undefined]);
  const plan = await loadFacts({ ...shop, name: "Zmiany" }, { ...DEFAULT_MANAGER_RULES, quietDays: 1 }, now);
  expect(plan.ads.filter((a) => a.window !== undefined).map((a) => [a.id, a.spend]).sort()).toEqual([id, fresh, led, resumed].map((a) => [a, 0]).sort());
  expect(await analysisPanel({ ...shop, name: "Zmiany" }, parseAnalysisFilters({}, TODAY, null).period, DEFAULT_SCORE_RULES)).toMatchObject({ changedAds: 2, judgeableAds: 4, judgedAds: 4 });
  // While days are missing that is why nothing is judged, a changed ad too: another period would not help it.
  await db.update(adAccount).set({ lastSyncedAt: new Date(now.getTime() - 3 * 86_400_000) }).where(eq(adAccount.id, shop.id));
  const stopped = await adsTree(shop, parseTreeFilters({ level: "ad" }, TODAY), DEFAULT_SCORE_RULES);
  expect(new Set(stopped.rows.map((r) => r.verdict.reasons[0].kind))).toEqual(new Set(["daysMissing"]));
  expect(await analysisPanel({ ...shop, name: "Zmiany" }, parseAnalysisFilters({}, TODAY, null).period, DEFAULT_SCORE_RULES)).toMatchObject({ changedAds: 0, judgeableAds: 0, judgedAds: 0 });
});

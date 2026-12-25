import { randomBytes } from "node:crypto";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ad, adAccount, adAccountGoal, adDay, adset, campaign, campaignGoal, lead } from "@/db/schema";
import { accountTotals, adAnalysis, analysisRows, RATIOS, ratiosOf, type Sums, sumsOf } from "@/lib/ad-analysis";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import { adsTree, parseTreeFilters, TREE_LEVELS, TREE_PAGE, TREE_SORTS, type TreeLevel } from "@/lib/ads-tree";
import { db } from "@/lib/db";
import { addDays } from "@/lib/report-period";
import { FIGURE_KEYS } from "@/lib/tree-stats";
import { knowLeads } from "@/test/leads-known";

// Feature 022. These tests own the ads and lead tables (they start clean).
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
const account = { id: "2201", timeZone: "Europe/Warsaw", currency: "PLN" };
const tree = (params: Record<string, string> = {}, of = account) => adsTree(of, parseTreeFilters(params, TODAY), DEFAULT_SCORE_RULES);
const row = async (id: string, params: Record<string, string>) => (await tree(params)).rows.find((r) => r.id === id);

async function clean() {
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad_score; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_goal; delete from ad_account_reach; delete from ad_account`);
}

beforeAll(async () => {
  await clean();
  await db.insert(adAccount).values([account, { id: "2202", timeZone: "Asia/Tokyo", currency: "JPY" }].map((a) => ({ ...a, name: `Konto ${a.id}`, status: 1, tracked: true })));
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
    await db.update(adDay).set({ linkClicks: BigInt(8), landingPageViews: BigInt(4), videoPlays: BigInt(300), thruplays: BigInt(60) }).where(and(inArray(adDay.adId, ["31", "33"]), gte(adDay.day, addDays(TODAY, -1))));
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
    expect((await tree({ level: "ad", q: "%" })).total).toBe(1);
    expect((await tree({ level: "ad", q: "_" })).total).toBe(0);
  });

  it("shows what the period before had, and nothing while that period is not stored whole", async () => {
    // Stored since 45 days ago: whole for 7 days before the last 7, not for 30 before the last 30.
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

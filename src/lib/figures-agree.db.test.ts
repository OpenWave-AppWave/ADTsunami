import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ad, adAccount, adDay, adset, alertRule, campaign, campaignGoal, lead } from "@/db/schema";
import { adAnalysis, parseAnalysisFilters } from "@/lib/ad-analysis";
import { campaignResults } from "@/lib/ad-accounts";
import { winnerAds } from "@/lib/ad-generator/service";
import { adResults } from "@/lib/ad-previews";
import { DEFAULT_SCORE_RULES as RULES } from "@/lib/ad-score-rules";
import { computeScores, winners } from "@/lib/ad-scores";
import { syncWindow } from "@/lib/ads-sync";
import { adsTree, parseTreeFilters } from "@/lib/ads-tree";
import { alertsOverview, evaluateAlerts, openAlerts } from "@/lib/alerts";
import { analysisPanel } from "@/lib/analysis-panel";
import { bestAds, compareObject, sideFigures } from "@/lib/compare";
import { metricValues } from "@/lib/compare-view";
import { routes } from "@/lib/connect/api";
import { dashboardView } from "@/lib/dashboard";
import { db } from "@/lib/db";
import { digestData } from "@/lib/digest";
import { suggestedBudget } from "@/lib/manager/builder";
import { DEFAULT_MANAGER_RULES } from "@/lib/manager/engine";
import { loadFacts } from "@/lib/manager/plan";
import { managerAccounts } from "@/lib/manager/view";
import { addDays } from "@/lib/report-period";
import { reportData } from "@/lib/report/figures";
import { freeze } from "@/lib/reports";
import { type Period, ratios, type Scope } from "@/lib/stats";
import { knowLeads } from "@/test/leads-known";
import { figuresOf, rowsOf, totalsOf, trendOf } from "@/test/scope";

// One account on every surface that shows figures: the same number everywhere, and a dash everywhere when days are missing.
// These tests own the ads, leads and alert tables (they start clean).
const ID = "2901";
const TODAY = syncWindow("Europe/Warsaw").until;
const day = (back: number) => addDays(TODAY, -back);
const account = { id: ID, name: "Klinika", timeZone: "Europe/Warsaw", currency: "PLN" };
const scope = { kind: "account", id: ID } as const;
const month = { since: day(29), until: TODAY };

async function clean() {
  await db.execute(sql`delete from alert; delete from alert_rule; delete from notification; delete from lead_event; delete from lead; delete from campaign_goal; delete from ad_score; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_goal; delete from ad_account_reach; delete from period_cache; delete from ad_account`);
}
const track = (over: Partial<typeof adAccount.$inferInsert> = {}) =>
  db.insert(adAccount).values({ ...account, status: 1, tracked: true, lastSyncedAt: new Date(), storedSince: day(29), createdAt: new Date(Date.now() - 200 * 864e5), ...over });
const sync = (over: Partial<typeof adAccount.$inferInsert>) => db.update(adAccount).set({ access: "ok", ...over }).where(eq(adAccount.id, ID));
async function object(id: string, objective = "OUTCOME_LEADS", of = ID) {
  await db.insert(campaign).values({ id, adAccountId: of, name: `Kampania ${id}`, objective, status: "active" });
  await db.insert(adset).values({ id: `5${id}`, adAccountId: of, campaignId: id, name: "Zestaw", ownStatus: "active", effectiveStatus: "ACTIVE" });
  await db.insert(ad).values({ id: `9${id}`, adAccountId: of, campaignId: id, adsetId: `5${id}`, name: `Reklama ${id}`, status: "active", ownStatus: "active", effectiveStatus: "ACTIVE" });
}
const inside = (id: string, of = ID) => ({ adAccountId: of, campaignId: id, adsetId: `5${id}`, adId: `9${id}` });
const spent = (id: string, back: number, spend: number, over: Partial<typeof adDay.$inferInsert> = {}) => db.insert(adDay).values({ ...inside(id), day: day(back), spend: String(spend), impressions: BigInt(spend * 10), clicks: BigInt(spend), ...over });
const came = (id: string, back: number, n: number, over: Partial<typeof lead.$inferInsert> = {}) =>
  db.insert(lead).values(Array.from({ length: n }, () => ({ ...inside(id), metaLeadId: randomUUID(), source: "native" as const, createdTime: new Date(`${day(back)}T11:00:00Z`), ...over })));
const api = async (path: string, query: object) => {
  const route = routes.find((r) => r.method === "GET" && r.path === path);
  if (!route) throw new Error(path);
  const answer = await route.run({ params: { id: ID }, query: route.query?.parse(query) } as never);
  if (!answer.ok) throw new Error(answer.code);
  return route.response.parse(answer.value) as Record<string, never>;
};
const cents = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);

/** The cost of a lead and what goes with it, as each surface says it. */
async function surfaces(period: { since: string; until: string }) {
  const custom = { period: "custom", ...period };
  const [{ totals }, panel, home, answer, digest] = await Promise.all([
    adsTree(account, parseTreeFilters(custom, TODAY), RULES),
    analysisPanel(account, period, RULES),
    dashboardView({ scope: `account:${ID}`, ...custom }, new Date()),
    api("/stats", { adAccountId: ID, ...period }),
    digestData("weekly", period),
  ]);
  const own = await totalsOf(scope, period);
  const said = (spend: number, leads: number, r: { cpl: number | null; costPerQualified?: number | null; cac?: number | null; roas: number | null }) => ({ spend, leads, cpl: cents(r.cpl), costPerQualified: cents(r.costPerQualified), cac: cents(r.cac), roas: cents(r.roas) });
  const { current } = home.figures ?? { current: own };
  const { now } = digest.currencies[0];
  return {
    campaigns: said(totals.spend, totals.leads, { ...totals, roas: totals.roasLeads }),
    statistics: said(own.spend, own.leads, own),
    home: said(current.spend, current.leads, current),
    digest: said(now.spend, now.leads, now),
    api: said(Number(answer.spendMinor) / 100, answer.leads, { cpl: minor(answer.costPerLeadMinor), costPerQualified: minor(answer.costPerQualifiedMinor), cac: minor(answer.customerCostMinor), roas: answer.roas }),
    panel: { spend: panel.headline.spend.value, leads: panel.headline.leads.value, cpl: cents(panel.headline.cpl.value), roas: cents(panel.headline.roasLeads.value) },
  };
}
const minor = (v: number | null) => (v === null ? null : v / 100);

beforeEach(clean);
afterAll(async () => {
  await clean();
  await db.$client.end();
});

/** 1,000 for 20 leads of forms, 500 on traffic and 300 on an ad for leads on a website. */
async function mixed() {
  await track();
  await object("31");
  await object("32", "OUTCOME_TRAFFIC");
  await object("33");
  for (let i = 1; i <= 10; i++) await spent("31", i, 100);
  await spent("32", 3, 500);
  await spent("33", 4, 300, { results: "7", resultType: "offsite_conversion.fb_pixel_lead" });
  await came("31", 5, 17);
  await came("31", 5, 2, { qualifiedAt: new Date() });
  await came("31", 5, 1, { stage: "won", wonAt: new Date(), value: "3000", currency: "PLN" });
  await came("32", 3, 1);
  await knowLeads();
}

describe("the cost of a lead", () => {
  it("is one number everywhere: of the spend and the leads of campaigns for leads, with what went elsewhere beside it", async () => {
    await mixed();
    const same = { spend: 1800, leads: 21, cpl: 50, costPerQualified: 500, cac: 1000, roas: 3 };
    expect(await surfaces(month)).toEqual({ campaigns: same, statistics: same, home: same, digest: same, api: same, panel: { spend: 1800, leads: 21, cpl: 50, roas: 3 } });
    expect((await totalsOf(scope, month)).otherSpend).toBe(800);
    expect(await api("/stats", { adAccountId: ID, ...month })).toMatchObject({ complete: true, otherGoalsSpendMinor: 80000 });
    expect((await digestData("weekly", month)).currencies[0].now.otherSpend).toBe(800);
    // The client's report prints the team's number, and no cost of a lead for what was not for leads.
    const made = await freeze("nobody", account, month, { read: async () => "unavailable", breakdown: (async () => ({ ok: false, error: "x" })) as never });
    if (!made.ok) throw new Error(made.error);
    for (const template of ["client", "team"] as const) {
      const report = reportData(made.frozen, { template, locale: "pl", comment: "" });
      expect([report.headline.cpl.value, report.otherSpend]).toEqual([50, 800]);
      expect(Object.fromEntries(report.campaigns.map((c) => [c.name, c.cpl]))).toEqual({ "Kampania 31": 50, "Kampania 32": null, "Kampania 33": null });
    }
  });

  it("of one campaign, ad set or ad is the same on the lists, in the comparison and on the ad's page", async () => {
    await mixed();
    const cost = async (id: string) => {
      const compared = await compareObject("campaign", id);
      if (!compared) throw new Error(id);
      return [
        (await adsTree(account, parseTreeFilters({}, TODAY), RULES)).rows.find((r) => r.id === id)?.cpl,
        (await adAnalysis(account, parseAnalysisFilters({ level: "campaign" }, TODAY, null), RULES)).rows.find((r) => r.key === id)?.cpl,
        ratios((await rowsOf("campaign", scope, month)).find((r) => r.key === id) as never).cpl,
        metricValues({ ...(await sideFigures(compared, month)).totals, reach: null }).cpl,
        (await bestAds(compared, month))[0].cpl,
        (await adResults({ id: `9${id}`, adAccountId: ID, timeZone: account.timeZone, currency: "PLN" })).costs,
      ];
    };
    expect(await cost("31")).toEqual([50, 50, 50, 50, 50, true]);
    for (const id of ["32", "33"]) expect(await cost(id), id).toEqual([null, null, null, null, null, false]);
  });

  it("counts organic leads of all Pages in the leads of the tiles, never in a cost", async () => {
    await mixed();
    await db.insert(lead).values(Array.from({ length: 20 }, () => ({ metaLeadId: randomUUID(), source: "native" as const, organic: true, createdTime: new Date(`${day(2)}T11:00:00Z`) })));
    const all = await totalsOf(scope, month, true);
    expect([all.leads, all.cpl]).toEqual([41, 50]);
  });

  it("gives won leads without an amount no revenue and no ROAS, in the totals and in the rows", async () => {
    await mixed();
    await db.update(lead).set({ value: null, currency: null });
    const t = await totalsOf(scope, month);
    expect([t.won, t.revenue, t.roas]).toEqual([1, null, null]);
    expect((await rowsOf("campaign", scope, month)).find((r) => r.key === "31")).toMatchObject({ won: 1, wonValued: 0, revenue: null });
    expect(await api("/stats", { adAccountId: ID, ...month })).toMatchObject({ won: 1, revenueMinor: null, roas: null });
  });
});

describe("while days of the period are missing", () => {
  const DASH = { cpl: null, roas: null };
  const COSTS = { ...DASH, costPerQualified: null, cac: null };
  const dashes = { campaigns: COSTS, statistics: COSTS, home: COSTS, digest: COSTS, api: COSTS, panel: DASH };

  it.each([
    ["the sync stopped 4 days ago and leads go on", { since: day(6), until: TODAY }, { lastSyncedAt: new Date(Date.now() - 4 * 864e5) }],
    ["the sync stopped before a day that is over", { since: day(8), until: day(1) }, { lastSyncedAt: new Date(Date.now() - 4 * 864e5) }],
    ["the leads go further back than the spend", { since: day(89), until: TODAY }, {}],
  ])("no surface shows a cost, a verdict or a change: %s", async (_, period, over) => {
    await mixed();
    await sync(over);
    expect(await surfaces(period)).toMatchObject(dashes);
    const custom = { period: "custom", ...period };
    const tree = await adsTree(account, parseTreeFilters(custom, TODAY), RULES);
    const details = await adAnalysis(account, parseAnalysisFilters({ ...custom, level: "campaign" }, TODAY, null), RULES);
    expect(tree.totals).toMatchObject({ change: null, before: null });
    expect([...tree.rows, ...details.rows].filter((r) => !("otherGoal" in r) || !r.otherGoal).map((r) => r.verdict.lane)).not.toContain("scale");
    expect([tree.rows.find((r) => r.id === "31")?.verdict, details.rows.find((r) => r.key === "31")?.verdict]).toEqual(Array(2).fill({ lane: "unknown", reasons: [{ kind: "daysMissing" }] }));
    expect(details.basis).toEqual({ kind: "average", cpl: null });
    const home = await dashboardView({ scope: `account:${ID}`, ...custom }, new Date());
    expect(home.figures).toMatchObject({ notes: { whole: false, missing: [{ id: ID }], compare: null }, top: [], bottom: [] });
    expect(Object.values(home.figures?.changes ?? {}).every((change) => change === null)).toBe(true);
    const o = await compareObject("campaign", "31");
    if (!o) throw new Error("31");
    expect([metricValues({ ...(await sideFigures(o, period)).totals, reach: null }).cpl, (await bestAds(o, period))[0].cpl]).toEqual([null, null]);
    expect(await api("/stats/breakdown", { adAccountId: ID, ...period })).toMatchObject({ complete: false, incompleteAdAccounts: [{ id: ID }] });
    expect(await api("/ad-accounts/{id}/analysis", period)).toMatchObject({ complete: false, basis: { costPerLeadMinor: null } });
  });

  it("a day nobody read has no spend, not 0, and the charts leave it out", async () => {
    await mixed();
    await sync({ lastSyncedAt: new Date(Date.now() - 4 * 864e5), storedSince: day(8) });
    const days = await trendOf(scope, { since: day(9), until: TODAY });
    expect(days.map((d) => d.spend === null)).toEqual([true, false, false, false, false, false, true, true, true, true]);
    expect(days.at(-4)).toMatchObject({ spend: null, leads: 1 });
    const answer = await api("/stats/trend", { adAccountId: ID, since: day(9), until: TODAY });
    expect(answer).toMatchObject({ complete: false });
    expect((answer.items as { spendMinor: number | null }[]).at(-1)?.spendMinor).toBeNull();
    const page = await adResults({ id: "931", adAccountId: ID, timeZone: account.timeZone, currency: "PLN" });
    expect([page.trend.length, page.costs, page.missing]).toEqual([5, false, [expect.objectContaining({ id: ID })]]);
  });

  it("an account of a currency is left out of every figure and named, and one without the days before out of the changes alone", async () => {
    await mixed();
    await sync({ storedSince: day(60) });
    await spent("31", 35, 500);
    await came("31", 35, 5);
    // Lost 40 days ago, though leads go on; and one connected a month ago.
    const others = [{ id: "2902", name: "Utracone", lastSyncedAt: new Date(Date.now() - 40 * 864e5), storedSince: day(200) }, { id: "2903", name: "Nowe", lastSyncedAt: new Date(), storedSince: day(29) }];
    await db.insert(adAccount).values(others.map((a) => ({ ...account, status: 1, tracked: true, ...a })));
    await object("42", "OUTCOME_LEADS", "2902");
    await object("43", "OUTCOME_LEADS", "2903");
    await db.insert(adDay).values({ ...inside("43", "2903"), day: day(3), spend: "200", impressions: BigInt(100), clicks: BigInt(10) });
    for (const [id, of, n] of [["42", "2902", 9], ["43", "2903", 5]] as const) await came(id, 3, n, inside(id, of));
    await knowLeads();
    const pln: Scope = { kind: "currency", currency: "PLN" };
    const [all, own] = [await figuresOf(pln, month), await figuresOf(scope, month)];
    // 1,000 + 200 for 20 + 5 leads of forms.
    expect(all).toMatchObject({ figures: { spend: 2000, leads: 26, otherSpend: 800, cpl: 48 }, notes: { whole: true, missing: [{ id: "2902", gap: "end" }], withoutBefore: ["Nowe"] } });
    // What it changed by is what the one account with both months did.
    expect(all.changes).toEqual(own.changes);
    expect(own.changes).toMatchObject({ spend: 2.6, leads: 3.2, cpl: -0.5 });
    expect((await rowsOf("campaign", pln, month)).map((x) => x.key)).toEqual(["31", "32", "33", "43"]);
    expect((await trendOf(pln, month)).reduce((sum, d) => sum + d.leads, 0)).toBe(26);
    const digest = await digestData("weekly", { since: day(7), until: day(1) });
    expect(digest).toMatchObject({ daysMissing: [{ account: "Utracone", gap: "end", whole: true }], withoutBefore: [], currencies: [{ whole: true, now: { spend: 1700, leads: 26 } }] });
    expect(await api("/stats", { currency: "PLN", ...month })).toMatchObject({ complete: false, incompleteAdAccounts: [{ id: "2902", name: "Utracone", missing: "end" }], leads: 26, costPerLeadMinor: 4800 });
    const items = (await api("/stats/breakdown", { currency: "PLN", ...month })).items as { id: string; costPerLeadMinor: number | null }[];
    expect(items.map((x) => [x.id, x.costPerLeadMinor])).toEqual([["31", 5000], ["32", null], ["33", null], ["43", 4000]]);
  });

  it("a day one of the accounts was not read on is no low day of all of them", async () => {
    await mixed();
    await sync({ lastSyncedAt: new Date(Date.now() - 4 * 864e5) });
    await db.insert(adAccount).values({ ...account, id: "2902", status: 1, tracked: true, lastSyncedAt: new Date(Date.now() - 2 * 864e5), storedSince: day(29) });
    const days = await trendOf({ kind: "currency", currency: "PLN" }, { since: day(6), until: day(1) });
    expect(days.map((d) => d.spend === null)).toEqual([false, false, false, true, true, true]);
  });

  it("the plan and the suggested budget use no average of a part of the spend", async () => {
    await mixed();
    const [facts, budget, listed] = [() => loadFacts(account, DEFAULT_MANAGER_RULES), () => suggestedBudget(ID), async () => (await managerAccounts()).find((a) => a.id === ID)?.average30];
    expect([(await facts()).leads30, (await budget())?.why, await listed()]).toEqual([20, "one", 50]);
    await sync({ lastSyncedAt: new Date(Date.now() - 4 * 864e5) });
    expect(await facts()).toMatchObject({ spend30: 0, leads30: 0 });
    expect([(await budget())?.why, await listed()]).not.toContain("one");
    expect(await listed()).toBeNull();
  });

  it("an open alert stays open, whatever its kind, and none opens by the cost of a lead", async () => {
    await mixed();
    await db.insert(alertRule).values([
      { kind: "cpl_above", threshold: "20", windowDays: 7, channels: ["email"], scopeAccountId: ID },
      { kind: "frequency_above", threshold: "3", windowDays: 3, channels: ["email"], scopeAccountId: ID },
    ]);
    const reach = async () => ({ "31": { reach: 10, impressions: 100 } });
    await evaluateAlerts(new Date(), { reach });
    expect((await openAlerts()).rows.map((a) => a.kind).sort()).toEqual(["cpl_above", "frequency_above"]);
    await sync({ lastSyncedAt: new Date(Date.now() - 2 * 864e5) });
    // The days without spend make a lead look cheap, and the window of 3 days empty.
    await db.delete(adDay).where(sql`day > ${day(4)}`);
    await db.insert(alertRule).values({ kind: "spend_no_leads", threshold: "1", windowDays: 7, channels: ["email"], scopeAccountId: ID });
    expect(await evaluateAlerts(new Date(), { reach })).toMatchObject({ opened: 0, resolved: 0 });
    expect((await openAlerts()).count).toBe(2);
    // Once the last sync is older than the whole window, of 3 days and of 7, nobody can check them any more.
    await sync({ lastSyncedAt: new Date(Date.now() - 4 * 864e5) });
    expect(await evaluateAlerts(new Date(), { reach })).toMatchObject({ opened: 0, resolved: 1 });
    expect((await openAlerts()).rows).toMatchObject([{ kind: "cpl_above", unchecked: false }]);
    await sync({ lastSyncedAt: new Date(Date.now() - 8 * 864e5) });
    expect(await evaluateAlerts(new Date(), { reach })).toMatchObject({ opened: 0, resolved: 1 });
    expect((await alertsOverview()).resolved).toMatchObject([{ unchecked: true }, { unchecked: true }]);
    expect(await evaluateAlerts(new Date(), { reach })).toMatchObject({ opened: 0, resolved: 0 });
  });

  it("no ad is a winner or a loser by its cost", async () => {
    await mixed();
    await object("34");
    await spent("34", 2, 2000);
    await came("34", 2, 4);
    await knowLeads();
    const badges = async () => (await computeScores(account, RULES, TODAY, null)).ads.map((a) => [a.adId, a.badge]).filter(([id]) => id === "931" || id === "934");
    expect((await badges()).sort()).toEqual([["931", "winner"], ["934", "loser"]]);
    expect((await winners({ accountId: ID, includeTired: true, windowDays: 7 })).map((w) => w.adId)).toEqual(["931"]);
    // An example for a new ad goes by its cost over the days that were read, however few of the 90 they are.
    await came("31", 40, 30);
    expect((await winnerAds()).map((w) => [w.adId, w.cpl])).toEqual([["931", 50], ["934", 500], ["932", null]]);
    await sync({ lastSyncedAt: new Date(Date.now() - 4 * 864e5) });
    expect((await badges()).sort()).toEqual([["931", "learning"], ["934", "learning"]]);
    expect(await winners({ accountId: ID, includeTired: true, windowDays: 7 })).toEqual([]);
  });
});

describe("comparing with the period before", () => {
  type Changes = Record<"spend" | "leads" | "cpl", number | "new" | null>;
  /** What each surface says the three main figures changed by. */
  async function changes(of: { id: string; name: string; timeZone: string; currency: string }, period: Period, now: Date) {
    const custom = { period: "custom", ...period };
    const [home, statistics, tree, panel] = [
      await dashboardView({ scope: `account:${ID}`, ...custom }, now),
      await figuresOf(scope, period, { now, waits: true }),
      await adsTree(of, parseTreeFilters(custom, period.until), RULES, 50, {}, now),
      await analysisPanel(of, period, RULES, now),
    ];
    const three = (c: Changes | null | undefined) => c && { spend: c.spend, leads: c.leads, cpl: c.cpl };
    const { spend, leads, cpl } = panel.headline;
    return {
      said: { home: three(home.figures?.changes), statistics: three(statistics.changes), campaigns: three(tree.totals.change), row: three(tree.rows.find((x) => x.id === "31")?.change), panel: { spend: spend.change, leads: leads.change, cpl: cpl.change } },
      notes: [home.figures?.notes.compare, statistics.notes.compare, tree.note],
    };
  }
  const everywhere = (c: Changes) => ({ home: c, statistics: c, campaigns: c, row: c, panel: c });
  const utc = { ...account, timeZone: "UTC" };
  // Noon, and a sync at nine.
  const noon = new Date(`${day(1)}T12:00:00Z`);
  const morning = (back: number, n: number) => came("31", back, n, { createdTime: new Date(`${day(back)}T08:00:00Z`) });

  it("is up to the same hour on every page while today runs, and says so", async () => {
    await track({ timeZone: "UTC", storedSince: day(60), lastSyncedAt: new Date(`${day(1)}T09:00:00Z`) });
    await object("31");
    // Three eighths of the 200 of a week ago by nine, and its leads of the morning: nothing changed.
    for (const [back, spend] of [[1, 75], [3, 100], [8, 200], [10, 100]]) await spent("31", back, spend);
    await morning(1, 6);
    await morning(8, 6);
    await came("31", 8, 6, { createdTime: new Date(`${day(8)}T20:00:00Z`) });
    await knowLeads();
    const week = { since: day(7), until: day(1) };
    expect(await changes(utc, week, noon)).toEqual({ said: everywhere({ spend: 0, leads: 0, cpl: 0 }), notes: ["sameHour", "sameHour", "sameHour"] });
    // Today alone: its leads against those of yesterday by noon. What of a day is spent by nine nobody knows.
    await morning(2, 4);
    await came("31", 2, 9, { createdTime: new Date(`${day(2)}T20:00:00Z`) });
    expect(await changes(utc, { since: day(1), until: day(1) }, noon)).toEqual({ said: everywhere({ spend: null, leads: 0.5, cpl: null }), notes: ["sameHourLeads", "sameHourLeads", "sameHourLeads"] });
    // A week that is over is compared whole.
    const over = await changes(utc, { since: day(8), until: day(2) }, noon);
    expect(over).toEqual({ said: everywhere({ spend: 2, leads: "new", cpl: null }), notes: [null, null, null] });
    // With leads that may be missing no page says there are fewer.
    await db.update(ad).set({ creative: { format: "image", leadFormId: "9" } as never }).where(eq(ad.id, "931"));
    expect((await changes(utc, week, noon)).said).toEqual(everywhere({ spend: 0, leads: null, cpl: null }));
  });

  it("of leads and costs leaves out an account with leads that are not known, and names it", async () => {
    const week = { since: day(7), until: day(1) };
    await track({ storedSince: day(60) });
    await db.insert(adAccount).values({ ...account, id: "2902", name: "Nieznane", status: 1, tracked: true, lastSyncedAt: new Date(), storedSince: day(60) });
    await object("31");
    await object("42", "OUTCOME_LEADS", "2902");
    for (const [id, of] of [["31", ID], ["42", "2902"]] as const) {
      for (const back of [3, 10]) await db.insert(adDay).values({ ...inside(id, of), day: day(back), spend: "100", impressions: BigInt(1), clicks: BigInt(1) });
      await came(id, 10, 6, { ...inside(id, of), firstContactAt: new Date(`${day(10)}T12:00:00Z`) });
      await came(id, 3, 2, { ...inside(id, of), firstContactAt: new Date(`${day(3)}T13:00:00Z`) });
    }
    await knowLeads();
    await db.update(ad).set({ creative: { format: "image", leadFormId: "9" } as never }).where(eq(ad.id, "942"));
    const pln: Scope = { kind: "currency", currency: "PLN" };
    const [all, own] = [await figuresOf(pln, week, { waits: true }), await figuresOf(scope, week, { waits: true })];
    expect(all).toMatchObject({ figures: { spend: 200, leads: 4 }, notes: { withoutBefore: [], withoutLeads: ["Nieznane"], leadsCompared: true } });
    expect(all.changes).toEqual(own.changes);
    expect(all.changes).toMatchObject({ spend: 0, leads: -2 / 3, cpl: expect.closeTo(2, 9), medianFirstContactS: 1 });
    expect(await digestData("weekly", week)).toMatchObject({ withoutLeads: ["Nieznane"], currencies: [{ changes: { leads: -2 / 3 } }] });
    await db.update(ad).set({ creative: { format: "image", leadFormId: "9" } as never });
    const none = await figuresOf(pln, week);
    expect(none).toMatchObject({ changes: { spend: 0, leads: null, cpl: null }, notes: { withoutLeads: ["Klinika", "Nieznane"], leadsCompared: false } });
  });

  it("takes nothing off for a day before the period before: at 00:20 yesterday counts as none of it, not as less", async () => {
    await track({ timeZone: "UTC", storedSince: day(60), lastSyncedAt: new Date(`${day(2)}T23:50:00Z`) });
    await object("31");
    for (const back of [2, 3]) await spent("31", back, 1000);
    const period = { since: day(1), until: day(1) };
    const tree = await adsTree(utc, parseTreeFilters({ period: "custom", ...period }, day(1)), RULES, 50, {}, new Date(`${day(1)}T00:20:00Z`));
    expect([tree.totals.before?.spend, tree.rows[0].before?.spend]).toEqual([0, 0]);
  });

  it("goes by the clock where the account is, also over the night it changes", async () => {
    // Noon on the Sunday the clocks went back; noon of Saturday was an hour more than a day ago.
    const now = new Date("2026-10-25T11:00:00Z");
    await track({ storedSince: "2026-09-01", lastSyncedAt: now });
    await came("31", 0, 1, { createdTime: new Date("2026-10-24T09:30:00Z") });
    await came("31", 0, 1, { createdTime: new Date("2026-10-24T10:30:00Z") });
    expect((await figuresOf(scope, { since: "2026-10-25", until: "2026-10-25" }, { now })).before?.leads).toBe(1);
  });

  it("is not done while days before were not read: a first month is no growth", async () => {
    await track();
    await object("31");
    for (let i = 0; i <= 29; i++) await spent("31", i, 100);
    await came("31", 5, 30);
    await came("31", 40, 30);
    await knowLeads();
    expect(await changes(account, month, new Date())).toEqual({ said: { ...everywhere({ spend: null, leads: null, cpl: null }), campaigns: null, row: null }, notes: ["noBefore", "noBefore", "noBefore"] });
  });
});

it("Home names no ad for traffic, for a website or with leads we do not know as the best or the worst", async () => {
  await mixed();
  await object("34");
  await spent("34", 2, 400, { results: "5", resultType: "lead" });
  await came("34", 2, 2);
  await db.insert(lead).values({ ...inside("33"), metaLeadId: randomUUID(), source: "native", createdTime: new Date(`${day(4)}T11:00:00Z`) });
  await db.execute(sql`insert into app_setting (name, value) values ('ad_scoring', '{"minSpendMultiple":0.1,"minLeads":1}') on conflict (name) do update set value = excluded.value`);
  try {
    const { figures } = await dashboardView({ scope: `account:${ID}`, period: "30d" }, new Date());
    expect([figures?.top.map((r) => r.key), figures?.bottom.map((r) => r.key)]).toEqual([["931"], []]);
  } finally {
    await db.execute(sql`delete from app_setting where name = 'ad_scoring'`);
  }
});

it("an account where it is still yesterday shows its own day", async () => {
  const zone = "America/Los_Angeles";
  // 08:00 in Warsaw.
  const now = new Date(`${TODAY}T07:00:00Z`);
  const there = syncWindow(zone, now).until;
  await track({ timeZone: zone, currency: "USD", lastSyncedAt: now });
  await object("31");
  await db.insert(adDay).values({ ...inside("31"), day: there, spend: "100", impressions: BigInt(1), clicks: BigInt(1) });
  for (const params of [{ scope: `account:${ID}` }, {}]) {
    const home = await dashboardView({ ...params, period: "today" }, now);
    expect([home.today, home.figures?.current.spend]).toEqual([there, 100]);
  }
});

it("results of more than one kind do not add up in a row, a total or on the account's page", async () => {
  await track();
  await object("31");
  await spent("31", 1, 100, { results: "20", resultType: "lead" });
  await db.insert(adDay).values({ ...inside("31"), adId: "9999", day: day(1), spend: "50", impressions: BigInt(1), clicks: BigInt(1), results: "300", resultType: "link_click" });
  const none = { results: null, costPerResult: null, resultType: null };
  const tree = await adsTree(account, parseTreeFilters({}, TODAY), RULES);
  expect(tree.rows[0]).toMatchObject(none);
  expect([tree.totals.results, tree.listed?.results]).toEqual([null, null]);
  expect((await adAnalysis(account, parseAnalysisFilters({ level: "campaign" }, TODAY, null), RULES)).rows[0]).toMatchObject(none);
  expect(await campaignResults(ID, day(29), TODAY)).toMatchObject([{ results: null, resultType: null, mixed: true }]);
  await db.delete(adDay).where(eq(adDay.adId, "9999"));
  expect((await campaignResults(ID, day(29), TODAY))[0]).toMatchObject({ results: "20.0000", resultType: "lead", mixed: false });
  expect((await adsTree(account, parseTreeFilters({}, TODAY), RULES)).rows[0]).toMatchObject({ results: 20, resultType: "lead" });
});

it("an ad over its campaign's maximum CPL is no winner, and the score says why", async () => {
  await track();
  await object("31");
  await object("32");
  await spent("31", 1, 1000);
  await spent("32", 1, 3000);
  await came("31", 1, 20);
  await came("32", 1, 20);
  await knowLeads();
  const maximum = (maxCpl: string) => db.insert(campaignGoal).values({ campaignId: "31", customerValue: "1", marketingPct: "1", closeRate: "1", maxCpl }).onConflictDoUpdate({ target: campaignGoal.campaignId, set: { maxCpl } });
  const score = async () => (await computeScores(account, RULES, TODAY, null)).ads.find((a) => a.adId === "931");
  await maximum("60");
  expect(await score()).toMatchObject({ badge: "winner" });
  await maximum("30");
  expect(await score()).toMatchObject({ badge: "neutral", reasons: [{ kind: "overMax", value: 50, base: 30 }] });
  expect(await winners({ accountId: ID, includeTired: true, windowDays: 7 })).toEqual([]);
});

it("an ad that was for a website before and opens a form now is judged by now, in the analysis panel as in Campaigns", async () => {
  await track({ storedSince: day(100) });
  await object("31");
  await object("32");
  for (const id of ["31", "32"]) await spent(id, 2, 1000);
  await came("31", 2, 20);
  await came("32", 2, 40);
  await spent("32", 45, 100, { results: "3", resultType: "offsite_conversion.fb_pixel_lead" });
  await knowLeads();
  const [tree, panel] = [await adsTree(account, parseTreeFilters({}, TODAY), RULES), await analysisPanel(account, month, RULES)];
  expect([tree.totals.cpl, tree.totals.otherSpend, panel.headline.cpl.value, panel.otherSpend]).toEqual([2000 / 60, 0, 2000 / 60, 0]);
  expect(panel.campaigns.map((c) => c.verdict).sort()).toEqual(tree.rows.map((r) => r.verdict.lane).sort());
  // What it spent then bought no lead of a form.
  expect([tree.totals.before, panel.headline.cpl.previous]).toEqual([{ spend: 100, leads: 0, cpl: null }, null]);
});

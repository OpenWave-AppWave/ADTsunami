import { describe, expect, it } from "vitest";
import { analysisQuery, isAnalysisQuery, matchesRow, parseAnalysisFilters, rateRow, type RawRow, sortRows, viewQuery } from "./ad-analysis";
import { DEFAULT_SCORE_RULES } from "./ad-score-rules";

const TODAY = "2026-12-20";
const owned = { campaigns: new Set(["901", "902"]), adsets: new Map([["801", "901"]]) };
const parse = (params: Record<string, string>, own: Parameters<typeof parseAnalysisFilters>[2] = owned) => parseAnalysisFilters(params, TODAY, own);

describe("parseAnalysisFilters", () => {
  it("defaults to ads over the last 30 days by spend, as a table", () => {
    expect(parse({})).toEqual({
      preset: "30d",
      period: { since: "2026-11-21", until: TODAY },
      rangeInvalid: false,
      level: "ad",
      campaign: null,
      adset: null,
      status: null,
      format: null,
      leads: null,
      minSpend: null,
      maxCpl: null,
      lane: null,
      tired: false,
      q: null,
      sort: "spend",
      dir: "desc",
      view: "table",
      page: 1,
    });
    expect(parse({ period: "today" }).period).toEqual({ since: TODAY, until: TODAY });
    expect(parse({ period: "last_month" }).period).toEqual({ since: "2026-11-01", until: "2026-11-30" });
  });

  it("drops invalid values back to the defaults", () => {
    const f = parse({ period: "1y", level: "creative", status: "deleted", format: "gif", leads: "maybe", minSpend: "-5", maxCpl: "abc", lane: "best", sort: "drop table", dir: "up", view: "grid", page: "0", tired: "yes" });
    expect(f).toMatchObject({ preset: "30d", level: "ad", status: null, format: null, leads: null, minSpend: null, maxCpl: null, lane: null, sort: "spend", dir: "desc", view: "table", page: 1, tired: false });
    expect(parse({ minSpend: "12,5", maxCpl: "40" })).toMatchObject({ minSpend: 12.5, maxCpl: 40 });
  });

  it("takes a custom range only over days that can be stored: within 37 months and not after today", () => {
    expect(parse({ period: "custom", since: "2023-12-01", until: "2024-01-31" })).toMatchObject({ period: { since: "2023-12-01", until: "2024-01-31" }, rangeInvalid: false });
    for (const [since, until] of [
      ["2023-11-30", "2024-01-31"],
      ["2026-12-01", "2026-12-21"],
      ["2026-12-10", "2026-12-01"],
      ["2026-02-30", "2026-03-01"],
      ["", ""],
    ])
      expect(parse({ period: "custom", since, until })).toMatchObject({ preset: "custom", period: { since: "2026-11-21", until: TODAY }, rangeInvalid: true });
  });

  it("keeps only campaigns and ad sets of the account, and an ad set only inside the chosen campaign (SR-101)", () => {
    expect(parse({ campaign: "901", adset: "801" })).toMatchObject({ campaign: "901", adset: "801" });
    expect(parse({ campaign: "903", adset: "802" })).toMatchObject({ campaign: null, adset: null });
    expect(parse({ campaign: "902", adset: "801" })).toMatchObject({ campaign: "902", adset: null });
    expect(parse({ campaign: "1 or 1=1" })).toMatchObject({ campaign: null });
    // A saved view's query is checked for shape only; the page applying it checks the account.
    expect(parse({ campaign: "903", adset: "802" }, null)).toMatchObject({ campaign: "903", adset: "802" });
  });

  it("shows cards only for ads", () => {
    expect(parse({ view: "cards" }).view).toBe("cards");
    expect(parse({ view: "cards", level: "campaign" }).view).toBe("table");
  });
});

describe("analysisQuery and viewQuery", () => {
  it("writes only what differs from the defaults, and reads back the same filters", () => {
    expect(analysisQuery(parse({})).toString()).toBe("");
    const params = { period: "custom", since: "2026-10-01", until: "2026-10-31", level: "campaign", campaign: "901", lane: "stop", tired: "1", minSpend: "50", sort: "cpl", dir: "asc", q: "zima" };
    const query = analysisQuery(parse(params));
    expect(query.toString()).toBe("period=custom&since=2026-10-01&until=2026-10-31&level=campaign&campaign=901&minSpend=50&lane=stop&tired=1&q=zima&sort=cpl&dir=asc");
    expect(parse(Object.fromEntries(query))).toEqual(parse(params));
  });

  it("keeps a saved view to known filters of the right shape (SR-102)", () => {
    expect(viewQuery("format=video&lane=scale&secret=x&campaign=abc&page=3&sort=cpl", TODAY)).toBe("format=video&lane=scale&sort=cpl");
    expect(viewQuery("", TODAY)).toBe("");
  });
});

const raw = (extra: Partial<RawRow> = {}): RawRow => ({
  key: "1",
  name: "Zima",
  parent: null,
  otherGoal: false,
  maxCpl: null,
  status: "active",
  format: "video",
  image: null,
  spend: 100,
  impressions: 10_000,
  clicks: 200,
  results: null,
  resultType: null,
  linkClicks: null,
  linkImpressions: null,
  linkSpend: null,
  landingPageViews: null,
  landingSpend: null,
  videoPlays: null,
  videoImpressions: null,
  thruplays: null,
  holdPlays: null,
  outboundClicks: null,
  purchases: null,
  purchaseValue: null,
  leads: 0,
  qualified: 0,
  won: 0,
  revenue: 0,
  reach: null,
  reachImpressions: null,
  uniqueOutboundClicks: null,
  uniqueOutboundSpend: null,
  ...extra,
});
const basis = { kind: "target" as const, cpl: 20 };
const rate = (extra: Partial<RawRow> = {}) => rateRow(raw(extra), basis, null, DEFAULT_SCORE_RULES);

describe("isAnalysisQuery", () => {
  it("knows an old address of the analysis by any of its filters", () => {
    expect(isAnalysisQuery({ level: "campaign" })).toBe(true);
    expect(isAnalysisQuery({ view: "cards" })).toBe(true);
    expect(isAnalysisQuery({})).toBe(false);
    expect(isAnalysisQuery({ utm_source: "mail", lane: ["stop", "scale"] })).toBe(false);
  });
});

describe("rateRow", () => {
  it("computes ratios over the days that carry the figure and leaves unreported ones empty (FR-003)", () => {
    expect(rate()).toMatchObject({ cpm: 10, ctr: 0.02, linkCtr: null, costPerLinkClick: null, costPerLandingPageView: null, hookRate: null, holdRate: null, cpl: null, costPerQualified: null, cac: null });
    // Link clicks reported on days with 8,000 impressions and PLN 80 spend; landing page views on days with PLN 60.
    const r = rate({ linkClicks: 40, linkImpressions: 8000, linkSpend: 80, landingPageViews: 30, landingSpend: 60, videoPlays: 3000, videoImpressions: 10_000, thruplays: 600, holdPlays: 3000, leads: 4, qualified: 2, won: 1 });
    expect(r).toMatchObject({ linkCtr: 0.005, costPerLinkClick: 2, costPerLandingPageView: 2, hookRate: 0.3, holdRate: 0.2, cpl: 25, costPerQualified: 50, cac: 100 });
    expect(r.verdict.lane).toBe("watch");
  });

  it("judges by leads only what is for leads", () => {
    expect([false, true].map((otherGoal) => rate({ otherGoal }).verdict.lane)).toEqual(["stop", "unknown"]);
  });
});

describe("matchesRow", () => {
  it("filters by leads, min spend, max CPL (rows without a CPL do not pass) and name", () => {
    const none = { leads: null, minSpend: null, maxCpl: null, q: null };
    expect(matchesRow(rate(), { ...none, leads: "no" })).toBe(true);
    expect(matchesRow(rate(), { ...none, leads: "yes" })).toBe(false);
    expect(matchesRow(rate({ leads: 2 }), { ...none, leads: "no" })).toBe(false);
    expect(matchesRow(rate(), { ...none, minSpend: 100 })).toBe(true);
    expect(matchesRow(rate(), { ...none, minSpend: 100.01 })).toBe(false);
    expect(matchesRow(rate({ leads: 5 }), { ...none, maxCpl: 20 })).toBe(true);
    expect(matchesRow(rate({ leads: 4 }), { ...none, maxCpl: 20 })).toBe(false);
    expect(matchesRow(rate(), { ...none, maxCpl: 1000 })).toBe(false);
    expect(matchesRow(rate({ name: "Zima - Wideo" }), { ...none, q: "wideo" })).toBe(true);
    expect(matchesRow(rate({ name: "Ciepła – Łódź" }), { ...none, q: "ciepla - lodz" })).toBe(true);
    expect(matchesRow(rate(), { ...none, q: "lato" })).toBe(false);
  });
});

describe("sortRows", () => {
  it("sorts either way with empty figures last, then by spend", () => {
    const rows = [rate({ key: "a", spend: 50, leads: 1 }), rate({ key: "b", spend: 300 }), rate({ key: "c", spend: 100, leads: 10 }), rate({ key: "d", spend: 200 })];
    expect(sortRows(rows, "cpl", "asc").map((r) => r.key)).toEqual(["c", "a", "b", "d"]);
    expect(sortRows(rows, "cpl", "desc").map((r) => r.key)).toEqual(["a", "c", "b", "d"]);
    expect(sortRows(rows, "spend", "desc").map((r) => r.key)).toEqual(["b", "d", "c", "a"]);
    expect(sortRows([rate({ key: "x", name: "Beta" }), rate({ key: "y", name: "alfa" })], "name", "asc").map((r) => r.key)).toEqual(["y", "x"]);
  });
});

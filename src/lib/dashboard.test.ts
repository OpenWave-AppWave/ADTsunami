import { describe, expect, it } from "vitest";
import { parseDashboardPeriod, pickTopAndBottomAds } from "@/lib/dashboard";
import { judgedAds, NOTHING_BOUGHT } from "@/lib/stats";
import { breakdownRow as row } from "@/test/breakdown-row";

const keys = (ads: { key: string }[]) => ads.map((a) => a.key);
// One lead is enough data: the ranking itself under test.
const ANY = { minSpendMultiple: 2, minLeads: 1 };

describe("pickTopAndBottomAds", () => {
  it("ranks ads with at least one lead by cost per lead: the 3 cheapest on top, the 3 dearest at the bottom, worst first", () => {
    const rows = [row("a", 100, 1), row("b", 100, 4), row("c", 30, 1), row("d", 60, 2), row("e", 500, 0), row("f", 90, 1), row("g", 40, 2), row("h", 0, 3)];
    const { top, bottom } = pickTopAndBottomAds(rows, ANY, null);
    // CPL: g 20, b 25, d 30, c 30, f 90, a 100; e has no lead, and h spent nothing: a late lead of a paused ad is not free.
    expect(keys(top)).toEqual(["g", "b", "d"]);
    expect(keys(bottom)).toEqual(["a", "f", "c"]);
    expect(top[0].cpl).toBe(20);
  });

  it("judges only ads for leads whose leads are known, against the average of those", () => {
    const { rows, spend, leads } = judgedAds([row("form", 100, 4), row("traffic", 500, 1, { judged: false, bought: NOTHING_BOUGHT })], { spend: 600, leads: 5 });
    expect([keys(rows), spend, leads]).toEqual([["form"], 100, 4]);
  });

  it("splits a short list so no ad is both best and worst", () => {
    const { top, bottom } = pickTopAndBottomAds([row("a", 10, 1), row("b", 30, 1), row("c", 20, 1)], ANY, null);
    expect(keys(top)).toEqual(["a", "c"]);
    expect(keys(bottom)).toEqual(["b"]);
    expect(pickTopAndBottomAds([row("a", 10, 1)], ANY, null)).toMatchObject({ top: [{ key: "a" }], bottom: [] });
    expect(pickTopAndBottomAds([row("a", 10, 0)], ANY, null)).toEqual({ top: [], bottom: [] });
  });

  it("breaks a tie in cost per lead by more leads first", () => {
    const { top } = pickTopAndBottomAds([row("one", 10, 1), row("two", 20, 2), row("x", 99, 1), row("y", 98, 1)], ANY, null);
    expect(keys(top)).toEqual(["two", "one"]);
  });

  it("leaves out ads without enough data by the team's rules: spend of 2 × the scope's cost per lead or 5 leads", () => {
    // Scope CPL 50: enough data from PLN 100 spend or 5 leads; exactly on the line counts.
    const rows = [row("cheap", 60, 3), row("edge", 100, 1), row("many", 50, 5), row("thin", 99, 1), row("none", 500, 0)];
    const { top, bottom } = pickTopAndBottomAds(rows, { minSpendMultiple: 2, minLeads: 5 }, 50);
    expect(keys([...top, ...bottom]).sort()).toEqual(["edge", "many"]);
    expect(pickTopAndBottomAds(rows, { minSpendMultiple: 2, minLeads: 5 }, null)).toMatchObject({ top: [{ key: "many" }], bottom: [] });
  });
});

describe("parseDashboardPeriod", () => {
  const TODAY = "2026-12-19";
  const last7 = { since: "2026-12-13", until: TODAY };

  it("reads the presets, the last 7 days when the period is missing or unknown", () => {
    expect(parseDashboardPeriod({}, TODAY)).toEqual({ key: "7d", period: last7, rangeInvalid: false });
    expect(parseDashboardPeriod({ period: "1y" }, TODAY)).toEqual({ key: "7d", period: last7, rangeInvalid: false });
    expect(parseDashboardPeriod({ period: "today" }, TODAY).period).toEqual({ since: TODAY, until: TODAY });
    expect(parseDashboardPeriod({ period: "90d" }, TODAY).period).toEqual({ since: "2026-09-21", until: TODAY });
    expect(parseDashboardPeriod({ period: "this_month" }, TODAY).period).toEqual({ since: "2026-12-01", until: TODAY });
    expect(parseDashboardPeriod({ period: "last_month" }, TODAY).period).toEqual({ since: "2026-11-01", until: "2026-11-30" });
  });

  it("takes a custom range of one to 366 days that ends by today", () => {
    expect(parseDashboardPeriod({ period: "custom", since: TODAY, until: TODAY }, TODAY)).toEqual({ key: "custom", period: { since: TODAY, until: TODAY }, rangeInvalid: false });
    expect(parseDashboardPeriod({ period: "custom", since: "2025-12-19", until: TODAY }, TODAY).period).toEqual({ since: "2025-12-19", until: TODAY });
  });

  it("shows the last 7 days for a custom range that does not work, and says so once dates were given", () => {
    for (const [since, until] of [
      [TODAY, "2026-12-01"],
      ["2025-12-18", TODAY],
      ["2026-12-01", "2026-12-20"],
      ["1999-12-31", "2000-01-02"],
      ["2026-02-30", TODAY],
      ["x", TODAY],
    ]) {
      expect(parseDashboardPeriod({ period: "custom", since, until }, TODAY), `${since}..${until}`).toEqual({ key: "custom", period: last7, rangeInvalid: true });
    }
    expect(parseDashboardPeriod({ period: "custom" }, TODAY)).toEqual({ key: "custom", period: last7, rangeInvalid: false });
  });
});

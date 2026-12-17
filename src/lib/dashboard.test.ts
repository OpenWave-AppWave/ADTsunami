import { describe, expect, it } from "vitest";
import { pickTopAndBottomAds } from "@/lib/dashboard";
import type { BreakdownRow } from "@/lib/stats";

const row = (key: string, spend: number, leads: number): BreakdownRow => ({
  key,
  name: `Ad ${key}`,
  campaignName: null,
  adId: key,
  hasThumbnail: false,
  ads: 1,
  spend,
  impressions: 0,
  clicks: 0,
  leads,
  meetings: 0,
  qualified: 0,
  won: 0,
  revenue: 0,
});
const keys = (ads: { key: string }[]) => ads.map((a) => a.key);
// One lead is enough data: the ranking itself under test.
const ANY = { minSpendMultiple: 2, minLeads: 1 };

describe("pickTopAndBottomAds", () => {
  it("ranks ads with at least one lead by cost per lead: the 3 cheapest on top, the 3 dearest at the bottom, worst first", () => {
    const rows = [row("a", 100, 1), row("b", 100, 4), row("c", 30, 1), row("d", 60, 2), row("e", 500, 0), row("f", 90, 1), row("g", 40, 2), row("h", 0, 3)];
    const { top, bottom } = pickTopAndBottomAds(rows, ANY, null);
    // CPL: h 0, g 20, b 25, d 30, c 30, f 90, a 100; e has no lead.
    expect(keys(top)).toEqual(["h", "g", "b"]);
    expect(keys(bottom)).toEqual(["a", "f", "c"]);
    expect(top[1].cpl).toBe(20);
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

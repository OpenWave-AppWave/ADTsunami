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
  qualified: 0,
  won: 0,
  revenue: 0,
});
const keys = (ads: { key: string }[]) => ads.map((a) => a.key);

describe("pickTopAndBottomAds", () => {
  it("ranks ads with at least one lead by cost per lead: the 3 cheapest on top, the 3 dearest at the bottom, worst first", () => {
    const rows = [row("a", 100, 1), row("b", 100, 4), row("c", 30, 1), row("d", 60, 2), row("e", 500, 0), row("f", 90, 1), row("g", 40, 2), row("h", 0, 3)];
    const { top, bottom } = pickTopAndBottomAds(rows);
    // CPL: h 0, g 20, b 25, d 30, c 30, f 90, a 100; e has no lead.
    expect(keys(top)).toEqual(["h", "g", "b"]);
    expect(keys(bottom)).toEqual(["a", "f", "c"]);
    expect(top[1].cpl).toBe(20);
  });

  it("splits a short list so no ad is both best and worst", () => {
    const { top, bottom } = pickTopAndBottomAds([row("a", 10, 1), row("b", 30, 1), row("c", 20, 1)]);
    expect(keys(top)).toEqual(["a", "c"]);
    expect(keys(bottom)).toEqual(["b"]);
    expect(pickTopAndBottomAds([row("a", 10, 1)])).toMatchObject({ top: [{ key: "a" }], bottom: [] });
    expect(pickTopAndBottomAds([row("a", 10, 0)])).toEqual({ top: [], bottom: [] });
  });

  it("breaks a tie in cost per lead by more leads first", () => {
    const { top } = pickTopAndBottomAds([row("one", 10, 1), row("two", 20, 2), row("x", 99, 1), row("y", 98, 1)]);
    expect(keys(top)).toEqual(["two", "one"]);
  });
});

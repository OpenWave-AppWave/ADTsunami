import { describe, expect, it } from "vitest";
import type { BreakdownRow } from "@/lib/stats";
import { sortBreakdown } from "./view";

const row = (key: string, spend: number, leads: number): BreakdownRow => ({ whole: true, key, name: key, campaignName: null, adId: null, hasThumbnail: false, ads: 1, spend, impressions: 0, clicks: 0, leads, meetings: 0, qualified: 0, won: 0, revenue: 0 });

describe("sortBreakdown", () => {
  const rows = [row("a", 10, 2), row("b", 30, 0), row("c", 20, 5)];

  it("sorts by a ratio and keeps rows without a value last in both directions", () => {
    expect(sortBreakdown(rows, "cpl", "asc").rows.map((r) => r.key)).toEqual(["c", "a", "b"]);
    expect(sortBreakdown(rows, "cpl", "desc").rows.map((r) => r.key)).toEqual(["a", "c", "b"]);
  });

  it("falls back to spend for an unknown column", () => {
    const sorted = sortBreakdown(rows, "drop table", "desc");
    expect(sorted.key).toBe("spend");
    expect(sorted.rows.map((r) => r.key)).toEqual(["b", "c", "a"]);
  });
});

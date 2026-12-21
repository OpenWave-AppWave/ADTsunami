// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { describe, expect, it } from "vitest";
import { averageOf, bucket, scale } from "./day-bars";

const days = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `d${i}`, value: i + 1 }));

describe("bucket", () => {
  it("keeps up to 45 days as they are", () => {
    expect(bucket(days(45), 44)).toEqual({ points: days(45), todayIndex: 44, weekly: false });
  });
  it("sums weeks past 45 days, labels each by its first day, and keeps the running day's week partial", () => {
    const b = bucket(days(60), 59);
    expect(b.weekly).toBe(true);
    expect(b.points).toHaveLength(9);
    expect(b.points[0]).toEqual({ label: "d0", value: 1 + 2 + 3 + 4 + 5 + 6 + 7 });
    expect(b.points[8]).toEqual({ label: "d56", value: 57 + 58 + 59 + 60 });
    expect(b.todayIndex).toBe(8);
  });
});

describe("averageOf", () => {
  it("leaves the running day out", () => {
    expect(averageOf([{ label: "a", value: 10 }, { label: "b", value: 20 }, { label: "c", value: 1 }], 2)).toBe(15);
  });
  it("is null when only the running day exists", () => {
    expect(averageOf([{ label: "a", value: 10 }], 0)).toBeNull();
  });
});

describe("scale", () => {
  it("rounds the top up to 1, 2, 2.5 or 5 × 10ⁿ", () => {
    expect(scale(260).top).toBe(500);
    expect(scale(180).top).toBe(200);
    expect(scale(2215).top).toBe(2500);
  });
  it("still draws a scale when everything is zero", () => {
    expect(scale(0)).toEqual({ top: 1, ticks: [0.5, 1] });
  });
});

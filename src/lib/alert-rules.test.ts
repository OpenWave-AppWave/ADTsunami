import { describe, expect, it } from "vitest";
import { costAbove, frequencyAbove, lifetimeBudgetEnding, parseRule, spendCapUsed, spendWithoutLeads } from "./alert-rules";

describe("costAbove (cost per lead and per qualified lead)", () => {
  it("fires when the cost per lead is above the threshold", () => {
    expect(costAbove(300, 2, 100)).toEqual({ value: 150, threshold: 100 });
    expect(costAbove(300, 3, 100)).toBeNull();
    expect(costAbove(300, 4, 100)).toBeNull();
  });

  it("waits until the window spent the threshold, so one early lead does not flip it", () => {
    // 80 spent, 0 leads: cost per lead unknown yet, nothing to say.
    expect(costAbove(80, 0, 100)).toBeNull();
    expect(costAbove(99.99, 0, 100)).toBeNull();
  });

  it("counts a window without a lead as at least its spend once the threshold is spent", () => {
    expect(costAbove(100, 0, 100)).toEqual({ value: 100, threshold: 100 });
    expect(costAbove(250, 0, 100)).toEqual({ value: 250, threshold: 100 });
  });

  it("never fires on zero spend", () => {
    expect(costAbove(0, 0, 0.01)).toBeNull();
    expect(costAbove(0, 5, 0.01)).toBeNull();
  });
});

describe("spendWithoutLeads", () => {
  it("fires on spend at or above the threshold with no lead", () => {
    expect(spendWithoutLeads(50, 0, 50)).toEqual({ value: 50, threshold: 50 });
    expect(spendWithoutLeads(49.99, 0, 50)).toBeNull();
    expect(spendWithoutLeads(500, 1, 50)).toBeNull();
    expect(spendWithoutLeads(0, 0, 50)).toBeNull();
  });
});

describe("frequencyAbove", () => {
  it("is impressions per person reached, above the threshold", () => {
    expect(frequencyAbove(10_000, 2_500, 3)).toEqual({ value: 4, threshold: 3 });
    expect(frequencyAbove(9_000, 3_000, 3)).toBeNull();
  });

  it("says nothing without reach (zero reach is not infinite frequency)", () => {
    expect(frequencyAbove(10_000, 0, 3)).toBeNull();
    expect(frequencyAbove(0, 0, 3)).toBeNull();
  });
});

describe("spendCapUsed", () => {
  it("is the share of the cap used, at or above the threshold percent", () => {
    expect(spendCapUsed(900, 1000, 90)).toEqual({ value: 90, threshold: 90 });
    expect(spendCapUsed(1_234_567, 1_500_000, 90)).toBeNull();
    expect(spendCapUsed(1_400_000, 1_500_000, 90)?.value).toBeCloseTo(93.33, 2);
  });

  it("ignores accounts without a cap (Meta reports 0)", () => {
    expect(spendCapUsed(5000, 0, 90)).toBeNull();
  });
});

describe("lifetimeBudgetEnding", () => {
  it("fires when less than one day of the last 3 days' average spend is left", () => {
    expect(lifetimeBudgetEnding(20, 90)).toEqual({ value: 20, threshold: 30 });
    expect(lifetimeBudgetEnding(30, 90)).toBeNull();
  });

  it("stays quiet for a campaign that spent nothing lately", () => {
    expect(lifetimeBudgetEnding(0, 0)).toBeNull();
  });
});

describe("parseRule", () => {
  const base = { kind: "cpl_above", scope: "all", threshold: 50, windowDays: 7, channels: ["email"], active: true };

  it("accepts a valid rule and splits its scope", () => {
    expect(parseRule({ ...base, scope: "campaign:9001", channels: ["email", "slack", "email"] })).toEqual({
      ok: true,
      value: { kind: "cpl_above", scope: { kind: "campaign", id: "9001" }, threshold: 50, windowDays: 7, channels: ["email", "slack"], active: true },
    });
  });

  it("refuses thresholds that are not positive, or frequency and percent above 100", () => {
    expect(parseRule({ ...base, threshold: 0 })).toEqual({ ok: false, error: "alert_threshold_invalid" });
    expect(parseRule({ ...base, threshold: Number.NaN })).toEqual({ ok: false, error: "alert_threshold_invalid" });
    // Nothing is left of it once stored.
    expect(parseRule({ ...base, threshold: 0.00001 })).toEqual({ ok: false, error: "alert_threshold_invalid" });
    expect(parseRule({ ...base, kind: "frequency_above", threshold: 101 })).toEqual({ ok: false, error: "alert_threshold_invalid" });
    expect(parseRule({ ...base, kind: "budget_ending", threshold: 150 })).toEqual({ ok: false, error: "alert_threshold_invalid" });
    expect(parseRule({ ...base, kind: "budget_ending", threshold: 90 }).ok).toBe(true);
  });

  it("refuses other windows, unknown scopes and kinds, and no channel", () => {
    expect(parseRule({ ...base, windowDays: 30 })).toEqual({ ok: false, error: "invalid" });
    expect(parseRule({ ...base, scope: "account:1; drop" })).toEqual({ ok: false, error: "invalid" });
    expect(parseRule({ ...base, kind: "roas_below" })).toEqual({ ok: false, error: "invalid" });
    expect(parseRule({ ...base, channels: [] })).toEqual({ ok: false, error: "alert_channels_required" });
    expect(parseRule({ ...base, channels: ["sms"] })).toEqual({ ok: false, error: "invalid" });
  });
});

import { describe, expect, it } from "vitest";
import { compareCsvRows, compareMetric, compareQuery, differentResults, METRICS, metricValues, parseCompareParams, poissonRate, type SideTotals, significance, twoProportion } from "@/lib/compare-view";

const TODAY = "2026-12-17";
const metric = (key: string) => METRICS.find((m) => m.key === key) as (typeof METRICS)[number];
const totals = (t: Partial<SideTotals> = {}): SideTotals => ({ spend: 0, impressions: 0, clicks: 0, results: null, reach: null, leads: 0, contacted: 0, meetings: 0, qualified: 0, won: 0, wonValued: 0, revenue: 0, days: 30, ...t });

describe("two-proportion z-test", () => {
  it("matches hand-computed z values and their verdicts", () => {
    // p = 130/2000 = 0.065, se = sqrt(0.065 · 0.935 · (1/1000 + 1/1000)) = 0.011025, z = 0.03 / se.
    const strong = twoProportion(50, 1000, 80, 1000);
    expect(strong.z).toBeCloseTo(2.7211, 3);
    expect(strong.verdict).toBe("95");
    // p = 0.1125, se = 0.014131, z = 0.025 / se = 1.769: between the 90 % and 95 % thresholds.
    const likely = twoProportion(100, 1000, 125, 1000);
    expect(likely.z).toBeCloseTo(1.7691, 3);
    expect(likely.verdict).toBe("90");
    // B lower: z is negative, the verdict the same.
    expect(twoProportion(80, 1000, 50, 1000).z).toBeCloseTo(-2.7211, 3);
    expect(twoProportion(100, 1000, 105, 1000).verdict).toBe("none");
  });

  it("says too little data under 30 trials or 5 expected successes", () => {
    expect(twoProportion(5, 29, 20, 1000)).toEqual({ z: null, verdict: "low" });
    expect(twoProportion(1, 1000, 2, 1000)).toEqual({ z: null, verdict: "low" });
    expect(twoProportion(0, 0, 0, 0)).toEqual({ z: null, verdict: "low" });
  });
});

describe("Poisson rate test (leads per amount spent)", () => {
  it("matches a hand-computed z value", () => {
    // 40 leads, equal spend: 20 expected on B, z = (30 − 20) / sqrt(40 · 0.5 · 0.5) = 3.162.
    const test = poissonRate(10, 1000, 30, 1000);
    expect(test.z).toBeCloseTo(3.1623, 3);
    expect(test.verdict).toBe("95");
    // Same leads per amount: no difference.
    expect(poissonRate(10, 500, 20, 1000)).toEqual({ z: 0, verdict: "none" });
  });

  it("says too little data without spend or with fewer than 5 expected leads a side", () => {
    expect(poissonRate(2, 100, 3, 100).verdict).toBe("low");
    expect(poissonRate(10, 0, 30, 1000).verdict).toBe("low");
  });

  it("is skipped for CPL in two currencies; rates are still tested", () => {
    const a = totals({ spend: 1000, impressions: 10000, clicks: 300, leads: 40 });
    const b = totals({ spend: 1000, impressions: 10000, clicks: 200, leads: 20 });
    expect(significance(a, b, false).cpl).toBeNull();
    expect(significance(a, b, false).ctr?.verdict).toBe("95");
    expect(significance(a, b, true).cpl?.verdict).toBe("95");
  });
});

it("a difference that is shown as none has no better side", () => {
  const cpm = METRICS.find((m) => m.key === "cpm")!;
  expect(compareMetric(cpm, 100, 100.04, true).winner).toBe("tie");
  expect(compareMetric(cpm, 100, 100.06, true).winner).toBe("a");
});

it("a side whose leads are not known wins and loses nothing by leads or their cost", () => {
  const [a, b] = [totals({ clicks: 100, impressions: 5000, spend: 1000, leads: 20 }), totals({ clicks: 300, impressions: 5000, spend: 1000, leads: 50, leadsUnknown: true })];
  expect(significance(a, b, true)).toMatchObject({ ctr: { verdict: "95" }, leadRate: null, qualifiedRate: null, cpl: null });
  expect(metricValues(b)).toMatchObject({ leads: 50, cpl: null, cpc: 1000 / 300 });
  const metric = (key: string) => METRICS.find((m) => m.key === key)!;
  expect(compareMetric(metric("leads"), 20, 50, true, [a, b])).toEqual({ diff: null, winner: null });
  expect(compareMetric(metric("clicks"), 100, 300, true, [a, b]).winner).toBe("b");
});

it("no cost of a lead or ROAS while days are missing or for a campaign for something else, and frequency is of one read", () => {
  const known = totals({ spend: 100, impressions: 5000, clicks: 50, leads: 10, reach: 2500, reachImpressions: 7500, won: 2, wonValued: 1, revenue: 500 });
  expect(metricValues(known)).toMatchObject({ frequency: 3, roas: 5, cpl: 10, cac: 50 });
  // Leads are of the whole period, spend only of its stored days.
  const partial = { ...known, partial: "end" as const };
  expect(metricValues(partial)).toMatchObject({ frequency: 3, roas: null, cpl: null, cac: null, leadRate: null, cpc: 2, reach: 2500, revenue: 500 });
  expect(significance(partial, known, true)).toMatchObject({ cpl: null, leadRate: null });
  // Part of the days against all of them is no difference; leads are all there.
  expect(compareMetric(metric("spend"), 100, 200, true, [partial, known])).toEqual({ diff: null, winner: null });
  expect(compareMetric(metric("leads"), 10, 20, true, [partial, known]).winner).toBe("b");
  expect(metricValues({ ...known, otherGoal: true })).toMatchObject({ frequency: 3, roas: null, cpl: null, leadRate: 0.2 });
  expect(metricValues({ ...known, wonValued: 0, revenue: 0 }).roas).toBeNull();
  expect(metricValues({ ...known, won: 0, wonValued: 0, revenue: 0 }).roas).toBe(0);
});

describe("Meta's results", () => {
  const leads = totals({ results: 20, resultKinds: ["lead"] });
  const results = (a: SideTotals, b: SideTotals) => compareMetric(metric("results"), a.results, b.results, true, [a, b]);
  const inCsv = (a: SideTotals, b: SideTotals) => compareCsvRows({ name: "A", account: "K", currency: "PLN", period: { since: TODAY, until: TODAY }, totals: a }, { name: "B", account: "K", currency: "PLN", period: { since: TODAY, until: TODAY }, totals: b }, false).find((r) => r[0] === "results");

  it("of two campaigns for leads are compared", () => {
    const more = totals({ results: 30, resultKinds: ["lead"] });
    expect([differentResults([leads, more]), results(leads, more)]).toEqual([false, { diff: 0.5, winner: "b" }]);
    expect(inCsv(leads, more)).toEqual(["results", 20, 30, 0.5, null]);
    // One without any is no different kind.
    expect(differentResults([leads, totals()])).toBe(false);
  });

  it("of a campaign for leads and one for traffic have no winner, nor has a side with both, and the reason is given", () => {
    const traffic = totals({ results: 300, resultKinds: ["link_click"] });
    expect([differentResults([leads, traffic]), results(leads, traffic)]).toEqual([true, { diff: "results", winner: null }]);
    expect(inCsv(leads, traffic)).toEqual(["results", 20, 300, "different_results", null]);
    const both = totals({ results: null, resultKinds: ["lead", "link_click"] });
    expect(results(both, leads)).toEqual({ diff: "results", winner: null });
    expect(inCsv(both, leads)).toEqual(["results", null, 20, "different_results", null]);
  });
});

describe("metric direction and difference", () => {
  it("lower CPL wins, higher CTR wins, spend has no winner", () => {
    expect(compareMetric(metric("cpl"), 100, 80, true)).toEqual({ diff: -0.2, winner: "b" });
    expect(compareMetric(metric("ctr"), 0.02, 0.01, true)).toEqual({ diff: -0.5, winner: "a" });
    expect(compareMetric(metric("spend"), 100, 200, true)).toEqual({ diff: 1, winner: null });
    expect(compareMetric(metric("leads"), 4, 4, true)).toEqual({ diff: 0, winner: "tie" });
    expect(compareMetric(metric("leads"), 0, 3, true)).toEqual({ diff: "new", winner: "b" });
    expect(compareMetric(metric("cpl"), null, 50, true)).toEqual({ diff: null, winner: null });
  });

  it("does not diff money in two currencies but still diffs ratios", () => {
    expect(compareMetric(metric("cpc"), 1, 2, false)).toEqual({ diff: "currency", winner: null });
    expect(compareMetric(metric("ctr"), 0.01, 0.02, false)).toEqual({ diff: 1, winner: "b" });
    expect(compareMetric(metric("roas"), 2, 3, false)).toEqual({ diff: 0.5, winner: "b" });
  });

  it("per day divides sums by the period's days, never ratios", () => {
    const t = totals({ spend: 300, impressions: 30000, clicks: 600, leads: 6, reach: 10000, reachImpressions: 30000, days: 30 });
    const perDay = metricValues(t, true);
    expect(perDay.spend).toBe(10);
    expect(perDay.leads).toBe(0.2);
    expect(perDay.ctr).toBe(0.02);
    expect(perDay.cpl).toBe(50);
    expect(perDay.reach).toBe(10000);
    expect(perDay.frequency).toBe(3);
  });
});

describe("URL state", () => {
  it("reads kind, ids, a custom range, separate periods, metric and per day", () => {
    const view = parseCompareParams(
      { kind: "adset", a: "123", b: "456", from: "2026-12-01", to: "2026-12-10", split: "1", aFrom: "2026-11-01", aTo: "2026-11-30", bFrom: "2026-12-01", bTo: "2026-12-15", metric: "ctr", per: "day" },
      TODAY,
    );
    expect(view).toEqual({
      kind: "adset",
      a: "123",
      b: "456",
      preset: "custom",
      period: { since: "2026-12-01", until: "2026-12-10" },
      split: true,
      aPeriod: { since: "2026-11-01", until: "2026-11-30" },
      bPeriod: { since: "2026-12-01", until: "2026-12-15" },
      metric: "ctr",
      perDay: true,
      rangeInvalid: false,
    });
    // The shareable query reopens the same view.
    expect(parseCompareParams(Object.fromEntries(compareQuery(view)), TODAY)).toEqual(view);
  });

  it("drops invalid ids and kinds, and keeps the default for broken ranges", () => {
    const view = parseCompareParams({ kind: "account", a: "12a", b: "1; drop table", metric: "roas", per: "week" }, TODAY);
    expect(view).toMatchObject({ kind: "campaign", a: null, b: null, preset: "30d", period: { since: "2026-11-18", until: TODAY }, metric: "cpl", perDay: false, rangeInvalid: false });
    for (const [from, to] of [
      ["2026-12-10", "2026-12-01"],
      ["2026-12-01", "2026-12-18"],
      ["2025-01-01", "2026-12-10"],
      ["2026-02-30", "2026-03-02"],
      ["0000-01-01", "0000-12-31"],
    ]) {
      expect(parseCompareParams({ from, to }, TODAY), `${from}..${to}`).toMatchObject({ preset: "custom", rangeInvalid: true, period: { since: "2026-11-18", until: TODAY } });
    }
    // A preset wins over dates left in the form; a broken side range falls back to the shared period.
    expect(parseCompareParams({ period: "7d", from: "2026-12-01", to: "2026-12-02" }, TODAY).period).toEqual({ since: "2026-12-11", until: TODAY });
    expect(parseCompareParams({ period: "14d", split: "1", aFrom: "2026-12-05", aTo: "2026-12-01" }, TODAY).aPeriod).toEqual({ since: "2026-12-04", until: TODAY });
  });
});

describe("CSV rows", () => {
  const side = (name: string, currency: string, t: Partial<SideTotals>) => ({ name, account: `${name} account`, currency, period: { since: "2026-12-01", until: "2026-12-10" }, totals: totals({ days: 10, ...t }) });

  it("lists who and when, then one row per metric with A, B, the change and the significance", () => {
    const rows = compareCsvRows(
      side("Zima", "PLN", { spend: 200, impressions: 15000, clicks: 400, leads: 3, reach: 6000, reachImpressions: 15000 }),
      side("Marka", "PLN", { spend: 30, impressions: 20000, clicks: 100, leads: 1, reach: 8000, reachImpressions: 20000 }),
      false,
    );
    expect(rows.slice(0, 7)).toEqual([
      ["metric", "a", "b", "difference", "significance"],
      ["name", "Zima", "Marka", null, null],
      ["account", "Zima account", "Marka account", null, null],
      ["currency", "PLN", "PLN", null, null],
      ["since", "2026-12-01", "2026-12-01", null, null],
      ["until", "2026-12-10", "2026-12-10", null, null],
      ["figures", "totals", "totals", null, null],
    ]);
    const row = (key: string) => rows.find((r) => r[0] === key);
    expect(row("spend")).toEqual(["spend", 200, 30, -0.85, null]);
    expect(row("ctr")).toEqual(["ctr", 0.026667, 0.005, -0.8125, "significant_95"]);
    expect(row("cpl")).toEqual(["cpl", 66.666667, 30, -0.55, "too_little_data"]);
    expect(row("frequency")).toEqual(["frequency", 2.5, 2.5, 0, null]);
    // No won lead with a value on either side: no revenue or ROAS rows.
    expect(row("revenue")).toBeUndefined();
    expect(row("roas")).toBeUndefined();
  });

  it("marks money in two currencies and writes per-day figures when asked", () => {
    const rows = compareCsvRows(side("PL", "PLN", { spend: 100, clicks: 50, impressions: 1000, won: 1, wonValued: 1, revenue: 500 }), side("DE", "EUR", { spend: 50, clicks: 50, impressions: 1000 }), true);
    expect(rows.find((r) => r[0] === "figures")).toEqual(["figures", "per_day", "per_day", null, null]);
    expect(rows.find((r) => r[0] === "spend")).toEqual(["spend", 10, 5, "different_currencies", null]);
    expect(rows.find((r) => r[0] === "ctr")).toEqual(["ctr", 0.05, 0.05, 0, "not_significant"]);
    expect(rows.find((r) => r[0] === "roas")).toEqual(["roas", 5, 0, -1, null]);
  });
});

describe("meetings (feature 017)", () => {
  it("compute the meeting rate and cost per meeting, with none when there are no meetings", () => {
    expect(metricValues(totals({ spend: 300, leads: 10, meetings: 3 }))).toMatchObject({ meetings: 3, meetingRate: 0.3, costPerMeeting: 100 });
    expect(metricValues(totals({ spend: 300, leads: 10 }))).toMatchObject({ meetings: 0, meetingRate: 0, costPerMeeting: null });
    expect(metricValues(totals({ spend: 300, leads: 10, meetings: 3, days: 3 }), true).meetings).toBe(1);
  });

  it("test the meeting rate as a proportion of leads", () => {
    const tests = significance(totals({ leads: 200, meetings: 20 }), totals({ leads: 200, meetings: 45 }), true);
    expect(tests.meetingRate).toEqual(twoProportion(20, 200, 45, 200));
    expect(tests.meetingRate?.verdict).toBe("95");
  });
});

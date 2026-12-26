import { z } from "zod";
import type { Gap } from "@/lib/ad-backfill";
import { unchanged } from "@/lib/ad-verdict";
import { daysBetween, delta, type Period, presetPeriod } from "@/lib/stats";

// Feature 016, the comparison panel: what is pure (the URL state, the metrics and their direction, the significance
// tests, the CSV rows), so the page, the export and the tests share one definition.

export const COMPARE_KINDS = ["campaign", "adset", "ad"] as const;
export type CompareKind = (typeof COMPARE_KINDS)[number];
export const COMPARE_PRESETS = ["7d", "14d", "30d", "custom"] as const;
export const TREND_METRICS = ["spend", "impressions", "clicks", "ctr", "cpc", "cpm", "leads", "cpl"] as const;
export type TrendMetric = (typeof TREND_METRICS)[number];
const MAX_DAYS = 366;
// Postgres has no year 0 (`0000-01-01` would fail the query); Meta reports nothing older anyway.
const MIN_DAY = "2000-01-01";

export type CompareParams = {
  kind: CompareKind;
  a: string | null;
  b: string | null;
  preset: (typeof COMPARE_PRESETS)[number];
  /** The shared period; with `split` each side has its own (`aPeriod`, `bPeriod`), which default to it. */
  period: Period;
  split: boolean;
  aPeriod: Period;
  bPeriod: Period;
  metric: TrendMetric;
  perDay: boolean;
  /** A custom range in the URL that does not work (shown with the default instead). */
  rangeInvalid: boolean;
};

const day = z.iso.date();
const ID = /^\d{1,32}$/;

/** A range from two URL dates: start first, at most 366 days, from 2000 on, not after `today`; null otherwise. */
function range(since: string | undefined, until: string | undefined, today: string): Period | null {
  if (!day.safeParse(since).success || !day.safeParse(until).success) return null;
  const p = { since: since as string, until: until as string };
  return MIN_DAY <= p.since && p.since <= p.until && p.until <= today && daysBetween(p.since, p.until) < MAX_DAYS ? p : null;
}

/**
 * The comparison's state from the URL (`kind`, `a`, `b`, `period` or `from`/`to`, `split` with `aFrom`…`bTo`, `metric`,
 * `per=day`), validated: unknown kinds fall back to campaigns, ids that are not Meta ids are dropped, broken ranges to
 * the default. `from`/`to` without a preset period mean a custom range (the shared link's form).
 */
export function parseCompareParams(params: Record<string, string | string[] | undefined>, today: string): CompareParams {
  const get = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : undefined);
  const id = (k: string) => (ID.test(get(k) ?? "") ? (get(k) as string) : null);
  const kind = (COMPARE_KINDS as readonly string[]).includes(get("kind") ?? "") ? (get("kind") as CompareKind) : "campaign";
  const asked = get("period") ?? (get("from") || get("to") ? "custom" : "30d");
  const preset = (COMPARE_PRESETS as readonly string[]).includes(asked) ? (asked as CompareParams["preset"]) : "30d";
  const custom = preset === "custom" ? range(get("from"), get("to"), today) : null;
  const period = custom ?? presetPeriod(preset === "custom" ? "30d" : preset, today);
  const split = get("split") === "1";
  const side = (s: "a" | "b") => (split ? range(get(`${s}From`), get(`${s}To`), today) : null) ?? period;
  const metric = (TREND_METRICS as readonly string[]).includes(get("metric") ?? "") ? (get("metric") as TrendMetric) : "cpl";
  return { kind, a: id("a"), b: id("b"), preset, period, split, aPeriod: side("a"), bPeriod: side("b"), metric, perDay: get("per") === "day", rangeInvalid: preset === "custom" && !custom && Boolean(get("from") || get("to")) };
}

/** The state as a shareable query: dates always written out, so the link shows the same days tomorrow. */
export function compareQuery(p: CompareParams): URLSearchParams {
  const q = new URLSearchParams({ kind: p.kind });
  if (p.a) q.set("a", p.a);
  if (p.b) q.set("b", p.b);
  q.set("from", p.period.since);
  q.set("to", p.period.until);
  if (p.split) {
    q.set("split", "1");
    q.set("aFrom", p.aPeriod.since);
    q.set("aTo", p.aPeriod.until);
    q.set("bFrom", p.bPeriod.since);
    q.set("bTo", p.bPeriod.until);
  }
  if (p.metric !== "cpl") q.set("metric", p.metric);
  if (p.perDay) q.set("per", "day");
  return q;
}

/** One side's totals over its period (money in its account currency). */
export type SideTotals = {
  spend: number;
  impressions: number;
  clicks: number;
  /** Meta's results; null when Meta reported none, or results of more than one kind, which do not add up. */
  results: number | null;
  /** What Meta counted as results over the period (`kindOf` of `ad_day.result_type`). */
  resultKinds?: string[];
  /** Meta's read of the whole period; null when it is not known. */
  reach: number | null;
  /** Of the same read: what is stored now is of another moment. */
  reachImpressions?: number | null;
  leads: number;
  contacted: number;
  /** Leads a meeting was ever booked with (feature 017). */
  meetings: number;
  qualified: number;
  won: number;
  /** Won leads with a value in the account currency (revenue counts only these). */
  wonValued: number;
  revenue: number;
  /** Days in the period (per-day figures divide by these). */
  days: number;
  /** Holds an ad whose leads we do not know or that come in elsewhere (`leadKnowledge`): nothing here is judged by leads. */
  leadsUnknown?: boolean;
  /** Days of the period are missing (`periodGap`): what is stored cannot stand against all of its leads, nor against the other side. */
  partial?: Gap;
  /** Its campaign is for something else than leads: its spend is not the cost of the leads it brought. */
  otherGoal?: boolean;
};

type Unit = "money" | "count" | "percent" | "decimal" | "roas";
/** The key numbers in the order they show, with their unit and which way is better (null: neither, e.g. spend). */
export const METRICS = [
  { key: "spend", unit: "money", better: null },
  { key: "impressions", unit: "count", better: "up" },
  { key: "reach", unit: "count", better: "up" },
  { key: "frequency", unit: "decimal", better: null },
  { key: "clicks", unit: "count", better: "up" },
  { key: "ctr", unit: "percent", better: "up" },
  { key: "cpc", unit: "money", better: "down" },
  { key: "cpm", unit: "money", better: "down" },
  { key: "results", unit: "count", better: "up" },
  { key: "leads", unit: "count", better: "up" },
  { key: "leadRate", unit: "percent", better: "up" },
  { key: "cpl", unit: "money", better: "down" },
  { key: "meetings", unit: "count", better: "up" },
  { key: "meetingRate", unit: "percent", better: "up" },
  { key: "costPerMeeting", unit: "money", better: "down" },
  { key: "qualifiedRate", unit: "percent", better: "up" },
  { key: "costPerQualified", unit: "money", better: "down" },
  { key: "won", unit: "count", better: "up" },
  { key: "wonRate", unit: "percent", better: "up" },
  { key: "cac", unit: "money", better: "down" },
  { key: "revenue", unit: "money", better: "up" },
  { key: "roas", unit: "roas", better: "up" },
] as const satisfies readonly { key: string; unit: Unit; better: "up" | "down" | null }[];
export type MetricKey = (typeof METRICS)[number]["key"];
// Sums over days: shown per day when the member asks (periods of different length).
const ADDITIVE = new Set<MetricKey>(["spend", "impressions", "clicks", "results", "leads", "meetings", "won", "revenue"]);

// What days are added up to.
const OF_DAYS = new Set<MetricKey>(["spend", "impressions", "clicks", "results"]);
// What rests on the number of leads, and what of that says how cheaply they came.
const OF_LEADS = new Set<MetricKey>(["leads", "leadRate", "cpl", "meetings", "meetingRate", "costPerMeeting", "qualifiedRate", "costPerQualified", "won", "wonRate", "cac", "revenue", "roas"]);
const COST_OF_LEADS = ["cpl", "costPerMeeting", "costPerQualified", "cac", "roas"] as const;

const div = (a: number | null, b: number) => (a !== null && b > 0 ? a / b : null);

/** Every key number of one side; null where it cannot be computed ("—"). Per day divides the sums by the days. */
export function metricValues(t: SideTotals, perDay = false): Record<MetricKey, number | null> {
  const values: Record<MetricKey, number | null> = {
    spend: t.spend,
    impressions: t.impressions,
    reach: t.reach,
    frequency: div(t.reachImpressions ?? null, t.reach ?? 0),
    clicks: t.clicks,
    ctr: div(t.clicks, t.impressions),
    cpc: div(t.spend, t.clicks),
    cpm: div(t.spend * 1000, t.impressions),
    results: t.results,
    leads: t.leads,
    leadRate: div(t.leads, t.clicks),
    cpl: div(t.spend, t.leads),
    meetings: t.meetings,
    meetingRate: div(t.meetings, t.leads),
    costPerMeeting: div(t.spend, t.meetings),
    qualifiedRate: div(t.qualified, t.leads),
    costPerQualified: div(t.spend, t.qualified),
    won: t.won,
    wonRate: div(t.won, t.qualified),
    cac: div(t.spend, t.won),
    revenue: t.revenue,
    roas: t.won > 0 && t.wonValued === 0 ? null : div(t.revenue, t.spend),
  };
  if (t.leadsUnknown || t.partial) values.leadRate = null;
  if (t.leadsUnknown || t.partial || t.otherGoal) for (const key of COST_OF_LEADS) values[key] = null;
  if (perDay && t.days > 0) for (const key of ADDITIVE) values[key] = values[key] === null ? null : (values[key] as number) / t.days;
  return values;
}

export type Winner = "a" | "b" | "tie" | null;
export type RowDiff = { diff: number | "new" | "currency" | "results" | null; winner: Winner };

/** Whether Meta counted different things as the results of these sides, or of one of them (leads and link clicks): no number of them is more than another. */
export const differentResults = (sides: Pick<SideTotals, "resultKinds">[]) => new Set(sides.flatMap((s) => s.resultKinds ?? [])).size > 1;

/**
 * B against A for one key number: the relative change (`delta`) and the better side by the metric's direction. Money
 * in two currencies is not compared ("currency"), nor are results of different kinds ("results"); ratios (CTR, ROAS) still are. While leads of a side are not known
 * (`leadsUnknown`), nothing that rests on them is; with days of a side missing (`partial`), nothing its days add up to.
 */
export function compareMetric(metric: (typeof METRICS)[number], a: number | null, b: number | null, sameCurrency: boolean, sides: Pick<SideTotals, "leadsUnknown" | "partial" | "resultKinds">[] = []): RowDiff {
  if (sides.some((s) => (s.leadsUnknown && OF_LEADS.has(metric.key)) || (s.partial && OF_DAYS.has(metric.key)))) return { diff: null, winner: null };
  if (metric.key === "results" && differentResults(sides)) return { diff: "results", winner: null };
  if (metric.unit === "money" && !sameCurrency) return { diff: "currency", winner: null };
  const diff = delta(b, a);
  if (a === null || b === null || metric.better === null) return { diff, winner: null };
  if (a === b || (typeof diff === "number" && unchanged(diff))) return { diff, winner: "tie" };
  return { diff, winner: (b > a) === (metric.better === "up") ? "b" : "a" };
}

/** "95": significant at 95 %; "90": likely (90 %); "none": no clear difference; "low": too little data to say. */
export type Verdict = "95" | "90" | "none" | "low";
export type Test = { z: number | null; verdict: Verdict };

const verdictOf = (z: number): Verdict => (Math.abs(z) >= 1.959964 ? "95" : Math.abs(z) >= 1.644854 ? "90" : "none");

/**
 * Two-proportion z-test (pooled) of B's rate x2/n2 against A's x1/n1; z > 0 when B's rate is higher. Too little data
 * when either side has fewer than 30 trials or fewer than 5 expected successes.
 */
export function twoProportion(x1: number, n1: number, x2: number, n2: number): Test {
  if (n1 < 30 || n2 < 30) return { z: null, verdict: "low" };
  const pooled = (x1 + x2) / (n1 + n2);
  if (n1 * pooled < 5 || n2 * pooled < 5) return { z: null, verdict: "low" };
  if (pooled >= 1) return { z: 0, verdict: "none" };
  const z = (x2 / n2 - x1 / n1) / Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  return { z, verdict: verdictOf(z) };
}

/**
 * Poisson rate test of B's count per exposure x2/e2 against A's x1/e1 (leads per unit of spend: the inverse of CPL),
 * conditional on the total (x2 ~ Binomial(x1 + x2, e2 / (e1 + e2)) under no difference), normal approximation; z > 0
 * when B's rate is higher. Too little data when a side has no exposure or fewer than 5 expected counts.
 */
export function poissonRate(x1: number, e1: number, x2: number, e2: number): Test {
  if (e1 <= 0 || e2 <= 0) return { z: null, verdict: "low" };
  const total = x1 + x2;
  const share = e2 / (e1 + e2);
  if (total * share < 5 || total * (1 - share) < 5) return { z: null, verdict: "low" };
  const z = (x2 - total * share) / Math.sqrt(total * share * (1 - share));
  return { z, verdict: verdictOf(z) };
}

export const SIGNIFICANCE_KEYS = ["ctr", "leadRate", "meetingRate", "qualifiedRate", "wonRate", "cpl"] as const;
export type SignificanceKey = (typeof SIGNIFICANCE_KEYS)[number];

/** The tests of the rates with counts behind them; CPL (leads per spend) only in one currency, and nothing by leads while a side's are not known, nor against its days while some are missing, nor the cost of a lead of a campaign for something else (null then). */
export function significance(a: SideTotals, b: SideTotals, sameCurrency: boolean): Record<SignificanceKey, Test | null> {
  const ctr = twoProportion(a.clicks, a.impressions, b.clicks, b.impressions);
  if (a.leadsUnknown || b.leadsUnknown) return { ctr, leadRate: null, meetingRate: null, qualifiedRate: null, wonRate: null, cpl: null };
  const partial = a.partial || b.partial;
  return {
    ctr,
    leadRate: partial ? null : twoProportion(a.leads, a.clicks, b.leads, b.clicks),
    meetingRate: twoProportion(a.meetings, a.leads, b.meetings, b.leads),
    qualifiedRate: twoProportion(a.qualified, a.leads, b.qualified, b.leads),
    wonRate: twoProportion(a.won, a.qualified, b.won, b.qualified),
    cpl: sameCurrency && !partial && !a.otherGoal && !b.otherGoal ? poissonRate(a.leads, a.spend, b.leads, b.spend) : null,
  };
}

/** Whether revenue and ROAS have anything to show: a won lead with a value on either side. */
export const hasRevenue = (a: SideTotals, b: SideTotals) => a.wonValued > 0 || b.wonValued > 0;

/** The key numbers shown for these two sides (revenue and ROAS only when values exist). */
export const shownMetrics = (a: SideTotals, b: SideTotals) => METRICS.filter((m) => (m.key !== "revenue" && m.key !== "roas") || hasRevenue(a, b));

export type CsvSide = { name: string; account: string; currency: string; period: Period; totals: SideTotals };
const VERDICT_CODES: Record<Verdict, string> = { "95": "significant_95", "90": "likely_90", none: "not_significant", low: "too_little_data" };

/**
 * The export: who and when first (name, account, currency, period), then one row per key number with A, B, B's change
 * against A (a fraction; `different_currencies` for money in two currencies, `different_results` for results of different kinds) and the significance where a test applies.
 */
export function compareCsvRows(a: CsvSide, b: CsvSide, perDay: boolean): (string | number | null)[][] {
  const same = a.currency === b.currency;
  const va = metricValues(a.totals, perDay);
  const vb = metricValues(b.totals, perDay);
  const tests = significance(a.totals, b.totals, same);
  const round = (v: number | null) => (v === null ? null : Math.round(v * 1e6) / 1e6);
  return [
    ["metric", "a", "b", "difference", "significance"],
    ["name", a.name, b.name, null, null],
    ["account", a.account, b.account, null, null],
    ["currency", a.currency, b.currency, null, null],
    ["since", a.period.since, b.period.since, null, null],
    ["until", a.period.until, b.period.until, null, null],
    ["figures", perDay ? "per_day" : "totals", perDay ? "per_day" : "totals", null, null],
    ...shownMetrics(a.totals, b.totals).map((m) => {
      const { diff } = compareMetric(m, va[m.key], vb[m.key], same, [a.totals, b.totals]);
      const test = (SIGNIFICANCE_KEYS as readonly string[]).includes(m.key) ? tests[m.key as SignificanceKey] : null;
      return [m.key, round(va[m.key]), round(vb[m.key]), diff === "currency" ? "different_currencies" : diff === "results" ? "different_results" : typeof diff === "number" ? round(diff) : diff, test ? VERDICT_CODES[test.verdict] : null];
    }),
  ];
}

export type DayFigures = { day: string; spend: number; impressions: number; clicks: number; leads: number; /** Nobody read this day: only its leads are known. */ unread?: true };

/** One day's value of a trend metric; null when its denominator is 0 or the day was not read. */
export function dayValue(d: DayFigures, metric: TrendMetric): number | null {
  if (d.unread && metric !== "leads") return null;
  if (metric === "ctr") return div(d.clicks, d.impressions);
  if (metric === "cpc") return div(d.spend, d.clicks);
  if (metric === "cpm") return div(d.spend * 1000, d.impressions);
  if (metric === "cpl") return div(d.spend, d.leads);
  return d[metric];
}

/** Whether both sides cover the same days (the chart then shows dates; otherwise "day 1 … n"). */
export const samePeriod = (a: Period, b: Period) => a.since === b.since && a.until === b.until;

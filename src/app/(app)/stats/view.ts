import type { NumberFormat } from "@/lib/alert-messages";
import { type BreakdownRow, ratios } from "@/lib/stats";

/** A duration in the largest unit that keeps it readable (minutes, hours up to two days, then days). */
export function duration(seconds: number | null, format: NumberFormat) {
  if (seconds === null) return "—";
  const [value, unit] = seconds < 3600 ? [seconds / 60, "minute"] : seconds < 172_800 ? [seconds / 3600, "hour"] : [seconds / 86_400, "day"];
  return format.number(value, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: unit === "minute" ? 0 : 1 });
}

/** Today in the team's time zone (YYYY-MM-DD): presets count from it. */
export const warsawToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());

export const PRESETS = ["7d", "14d", "30d", "90d", "this_month", "last_month", "custom"] as const;

/** Breakdown columns a member can sort by (URL `sort`); the page and the CSV export share the order. */
export const SORT_KEYS = ["name", "spend", "impressions", "clicks", "ctr", "cpc", "cpm", "leads", "cpl", "meetings", "costPerMeeting", "qualified", "costPerQualified", "won", "cac", "revenue", "roas"] as const;
export type SortKey = (typeof SORT_KEYS)[number];

/** A breakdown row with its FR-003 ratios; null = zero denominator ("—"). */
export type RatedRow = BreakdownRow & {
  cpm: number | null;
  ctr: number | null;
  cpc: number | null;
  cpl: number | null;
  meetingRate: number | null;
  costPerMeeting: number | null;
  costPerQualified: number | null;
  cac: number | null;
  roas: number | null;
};

/** Rows with their FR-003 ratios, sorted by `sort` (spend when unknown); "—" values (null) stay last either way. */
export function sortBreakdown(rows: BreakdownRow[], sort: string, dir: "asc" | "desc") {
  const key: SortKey = (SORT_KEYS as readonly string[]).includes(sort) ? (sort as SortKey) : "spend";
  const sign = dir === "asc" ? 1 : -1;
  const rated: RatedRow[] = rows.map((r) => ({ ...r, ...ratios({ ...r, wonValued: r.won }) }));
  rated.sort((a, b) => {
    const x = a[key];
    const y = b[key];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return sign * (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number));
  });
  return { key, rows: rated };
}

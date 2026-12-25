import type { Ratio } from "@/lib/ad-analysis";

// The statistics of the campaigns view (feature 022), pure and client-safe: what can be shown, in the order it is shown,
// and the cookies that remember a member's pick and view.

export const STAT_GROUPS = ["delivery", "clicks", "results", "video", "sales"] as const;
type Format = "money" | "count" | "percent";

/** What matters most stands first, so it is on screen before the table scrolls sideways. */
export const STATS = {
  spend: ["delivery", "money"],
  leads: ["results", "count"],
  cpl: ["results", "money"],
  maxCpl: ["results", "money"],
  verdict: ["results", null],
  qualified: ["sales", "count"],
  costPerQualified: ["sales", "money"],
  won: ["sales", "count"],
  cac: ["sales", "money"],
  results: ["results", "count"],
  costPerResult: ["results", "money"],
  impressions: ["delivery", "count"],
  cpm: ["delivery", "money"],
  clicks: ["clicks", "count"],
  ctr: ["clicks", "percent"],
  cpc: ["clicks", "money"],
  linkClicks: ["clicks", "count"],
  linkCtr: ["clicks", "percent"],
  costPerLinkClick: ["clicks", "money"],
  landingPageViews: ["clicks", "count"],
  costPerLandingPageView: ["clicks", "money"],
  hookRate: ["video", "percent"],
  holdRate: ["video", "percent"],
} as const satisfies Record<Ratio | "maxCpl" | "spend" | "leads" | "verdict" | "qualified" | "won" | "results" | "impressions" | "clicks" | "linkClicks" | "landingPageViews", readonly [(typeof STAT_GROUPS)[number], Format | null]>;
export type Stat = keyof typeof STATS;
/** A statistic with a number: every one but the verdict. */
export type FigureKey = Exclude<Stat, "verdict">;
export const STAT_KEYS = Object.keys(STATS) as Stat[];
export const FIGURE_KEYS = STAT_KEYS.filter((key): key is FigureKey => key !== "verdict");

/** The words that need a sentence of explanation. */
export const EXPLAINED = ["maxCpl", "verdict", "qualified", "cac", "results", "cpm", "ctr", "linkCtr", "landingPageViews", "hookRate", "holdRate"] as const satisfies Stat[];
export const isExplained = (key: Stat): key is (typeof EXPLAINED)[number] => (EXPLAINED as readonly Stat[]).includes(key);

export const STAT_SETS = {
  basic: ["spend", "leads", "cpl", "maxCpl", "verdict", "qualified", "results", "impressions", "cpm", "linkClicks", "linkCtr", "costPerLinkClick"],
  clicks: ["spend", "leads", "cpl", "clicks", "ctr", "cpc", "linkClicks", "linkCtr", "costPerLinkClick", "landingPageViews", "costPerLandingPageView"],
  video: ["spend", "leads", "cpl", "verdict", "impressions", "cpm", "linkClicks", "linkCtr", "hookRate", "holdRate"],
} as const satisfies Record<string, Stat[]>;
export type StatSet = keyof typeof STAT_SETS;

export const STATS_COOKIE = "campaign_stats";
export const VIEW_COOKIE = "campaign_view";
export const TREE_VIEWS = ["table", "cards"] as const;
export type TreeView = (typeof TREE_VIEWS)[number];

const NONE = "none";
export const statsCookie = (picked: readonly Stat[]) => picked.join(".") || NONE;

/** The remembered pick in the order it is shown; what is not a statistic is dropped, and a value without any is the basic set. */
export function parseStats(cookie: string | undefined): Stat[] {
  if (cookie === NONE) return [];
  const names = new Set((cookie ?? "").slice(0, 1000).split("."));
  const picked = STAT_KEYS.filter((key) => names.has(key));
  return picked.length ? picked : [...STAT_SETS.basic];
}

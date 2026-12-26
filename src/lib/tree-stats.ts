import type { Ratio } from "@/lib/ad-analysis";

// The statistics of the campaigns view (feature 022), pure and client-safe: what can be shown, in the order it is shown,
// and the cookies that remember a member's pick and view.

export const STAT_GROUPS = ["delivery", "clicks", "results", "video", "sales"] as const;
type Format = "money" | "count" | "percent" | "times";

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
  revenue: ["sales", "money"],
  roasLeads: ["sales", "times"],
  purchases: ["sales", "count"],
  purchaseValue: ["sales", "money"],
  roasMeta: ["sales", "times"],
  results: ["results", "count"],
  costPerResult: ["results", "money"],
  impressions: ["delivery", "count"],
  reach: ["delivery", "count"],
  frequency: ["delivery", "count"],
  cpm: ["delivery", "money"],
  clicks: ["clicks", "count"],
  ctr: ["clicks", "percent"],
  cpc: ["clicks", "money"],
  linkClicks: ["clicks", "count"],
  linkCtr: ["clicks", "percent"],
  costPerLinkClick: ["clicks", "money"],
  landingPageViews: ["clicks", "count"],
  costPerLandingPageView: ["clicks", "money"],
  outboundClicks: ["clicks", "count"],
  uniqueOutboundClicks: ["clicks", "count"],
  uniqueOutboundCtr: ["clicks", "percent"],
  costPerUniqueOutboundClick: ["clicks", "money"],
  hookRate: ["video", "percent"],
  holdRate: ["video", "percent"],
} as const satisfies Record<Ratio | "maxCpl" | "spend" | "leads" | "verdict" | "qualified" | "won" | "results" | "impressions" | "clicks" | "linkClicks" | "landingPageViews" | "reach" | "outboundClicks" | "uniqueOutboundClicks" | "purchases" | "purchaseValue" | "revenue", readonly [(typeof STAT_GROUPS)[number], Format | null]>;
export type Stat = keyof typeof STATS;
/** A statistic with a number: every one but the verdict. */
export type FigureKey = Exclude<Stat, "verdict">;
export const STAT_KEYS = Object.keys(STATS) as Stat[];
export const FIGURE_KEYS = STAT_KEYS.filter((key): key is FigureKey => key !== "verdict");

/** Read live from Meta for the whole period (feature 026), and only when one of them is shown, sorted by or exported. */
const PERIOD_STATS: readonly string[] = ["reach", "frequency", "uniqueOutboundClicks", "uniqueOutboundCtr", "costPerUniqueOutboundClick"] satisfies FigureKey[];
export const needsPeriod = (keys: readonly string[]) => keys.some((key) => PERIOD_STATS.includes(key));

/** The words that need a sentence of explanation. */
export const EXPLAINED = ["maxCpl", "verdict", "qualified", "cac", "results", "cpm", "ctr", "linkCtr", "landingPageViews", "hookRate", "holdRate", "reach", "frequency", "outboundClicks", "uniqueOutboundClicks", "uniqueOutboundCtr", "costPerUniqueOutboundClick", "purchases", "purchaseValue", "roasMeta", "revenue", "roasLeads"] as const satisfies Stat[];
export const isExplained = (key: Stat): key is (typeof EXPLAINED)[number] => (EXPLAINED as readonly Stat[]).includes(key);

export const STAT_SETS = {
  basic: ["spend", "leads", "cpl", "maxCpl", "verdict", "qualified", "roasLeads", "roasMeta", "reach", "frequency"],
  clicks: ["spend", "leads", "cpl", "results", "impressions", "reach", "frequency", "cpm", "clicks", "ctr", "cpc", "linkClicks", "linkCtr", "costPerLinkClick", "landingPageViews", "costPerLandingPageView", "uniqueOutboundCtr"],
  video: ["spend", "leads", "cpl", "verdict", "impressions", "cpm", "linkClicks", "linkCtr", "hookRate", "holdRate"],
  sales: ["spend", "leads", "cpl", "qualified", "costPerQualified", "won", "cac", "revenue", "roasLeads", "purchases", "purchaseValue", "roasMeta"],
} as const satisfies Record<string, Stat[]>;
export type StatSet = keyof typeof STAT_SETS;

const isBasic = (picked: readonly Stat[]) => picked.length === STAT_SETS.basic.length && STAT_SETS.basic.every((key) => picked.includes(key));
const NOT_ON_A_PHONE: readonly Stat[] = ["roasLeads", "roasMeta", "reach", "frequency"];
/** What of the picked statistics a phone shows: the basic set in a few lines, so that more than one campaign fits; any other pick whole. */
export const onPhone = <K extends Stat>(shown: readonly K[], picked: readonly Stat[]): K[] => shown.filter((key) => !isBasic(picked) || !NOT_ON_A_PHONE.includes(key));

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

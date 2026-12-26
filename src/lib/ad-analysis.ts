import { eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { adset, campaign } from "@/db/schema";
import { backfillLimit, gapOf } from "@/lib/ad-backfill";
import type { ScoreRules } from "@/lib/ad-score-rules";
import { renewedIn } from "@/lib/ad-scores";
import { type Basis, LANES, type Lane, ownBasis, verdict, type Verdict, verdictBasis } from "@/lib/ad-verdict";
import { counted, forLeads, otherObjective } from "@/lib/counted";
import { campaignMaxOf } from "@/lib/campaign-max";
import { db } from "@/lib/db";
import { fold } from "@/lib/fold";
import { type LeadKnowledge, leadsOf } from "@/lib/lead-access";
import { type Period, presetPeriod } from "@/lib/stats";

/**
 * The ad account's analysis (feature 020, phase B): every filter lives in the URL and is validated here (SR-101); rows
 * are Meta's figures from `ad_day` and the CRM's leads (cohort: created in the period, the account's time zone) per
 * campaign, ad set or ad, with the new figures' ratios over the days that carry them (FR-003).
 */

export const PERIODS = ["today", "7d", "30d", "90d", "this_month", "last_month", "custom"] as const;
export const ANALYSIS_LEVELS = ["ad", "adset", "campaign"] as const;
export const AD_STATUSES = ["active", "paused", "other"] as const;
export const FORMATS = ["image", "video", "carousel", "other"] as const;
export const SORT_KEYS = [
  "name",
  "spend",
  "impressions",
  "cpm",
  "linkClicks",
  "linkCtr",
  "ctr",
  "costPerLinkClick",
  "landingPageViews",
  "costPerLandingPageView",
  "hookRate",
  "holdRate",
  "results",
  "leads",
  "cpl",
  "qualified",
  "costPerQualified",
  "won",
  "cac",
] as const;
export type AnalysisLevel = (typeof ANALYSIS_LEVELS)[number];
export type SortKey = (typeof SORT_KEYS)[number];
/** The table shows the first rows of the sorted list; the rest are counted. */
export const ROW_LIMIT = 200;
export const CARDS_PER_PAGE = 24;

export type AnalysisFilters = {
  preset: (typeof PERIODS)[number];
  period: Period;
  /** A custom range was asked for but is not one the analysis can show (the default period applies). */
  rangeInvalid: boolean;
  level: AnalysisLevel;
  campaign: string | null;
  adset: string | null;
  status: (typeof AD_STATUSES)[number] | null;
  format: (typeof FORMATS)[number] | null;
  leads: "yes" | "no" | null;
  minSpend: number | null;
  maxCpl: number | null;
  lane: Lane | null;
  tired: boolean;
  q: string | null;
  sort: SortKey;
  dir: "asc" | "desc";
  view: "table" | "cards";
  page: number;
};

type Params = Record<string, string | string[] | undefined>;
/** The account's campaigns and ad sets (ad set → its campaign); null accepts any id of the right shape (saved views). */
export type Owned = { campaigns: Set<string>; adsets: Map<string, string> } | null;

const isoDay = z.iso.date();
const pick = <T extends string>(list: readonly T[], value: string) => ((list as readonly string[]).includes(value) ? (value as T) : null);
const idOf = (value: string) => (/^\d{1,32}$/.test(value) ? value : null);
function amount(value: string) {
  if (!value) return null;
  const n = Number(value.replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n <= 1e9 ? n : null;
}

/** The URL's filters, validated; invalid values fall back to the defaults and ids of other accounts are dropped. */
export function parseAnalysisFilters(params: Params, today: string, owned: Owned): AnalysisFilters {
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string).trim() : "");
  const preset = pick(PERIODS, one("period")) ?? "30d";
  let period = presetPeriod(preset === "custom" ? "30d" : preset, today);
  let rangeInvalid = false;
  if (preset === "custom") {
    const since = one("since");
    const until = one("until");
    // Stored days reach back at most Meta's 37 months ("Fetch older data"), and none lie after the account's today.
    if (isoDay.safeParse(since).success && isoDay.safeParse(until).success && backfillLimit(today) <= since && since <= until && until <= today) period = { since, until };
    else rangeInvalid = true;
  }
  let campaignId = idOf(one("campaign"));
  if (campaignId && owned && !owned.campaigns.has(campaignId)) campaignId = null;
  let adsetId = idOf(one("adset"));
  if (adsetId && owned && (!owned.adsets.has(adsetId) || (campaignId !== null && owned.adsets.get(adsetId) !== campaignId))) adsetId = null;
  const level = pick(ANALYSIS_LEVELS, one("level")) ?? "ad";
  const q = one("q").slice(0, 200);
  return {
    preset,
    period,
    rangeInvalid,
    level,
    campaign: campaignId,
    adset: adsetId,
    status: pick(AD_STATUSES, one("status")),
    format: pick(FORMATS, one("format")),
    leads: one("leads") === "yes" || one("leads") === "no" ? (one("leads") as "yes" | "no") : null,
    minSpend: amount(one("minSpend")),
    maxCpl: amount(one("maxCpl")),
    lane: pick(LANES, one("lane")),
    tired: one("tired") === "1",
    q: q || null,
    sort: pick(SORT_KEYS, one("sort")) ?? "spend",
    dir: one("dir") === "asc" ? "asc" : "desc",
    // Cards show ads; campaigns and ad sets have no picture.
    view: level === "ad" && one("view") === "cards" ? "cards" : "table",
    page: Math.min(Math.max(1, Math.floor(Number(one("page"))) || 1), 10_000),
  };
}

/** The filters as a URL query: only what differs from the defaults, in a fixed order (the page number never). */
export function analysisQuery(f: AnalysisFilters): URLSearchParams {
  const query = new URLSearchParams();
  if (f.preset !== "30d") query.set("period", f.preset);
  if (f.preset === "custom") {
    query.set("since", f.period.since);
    query.set("until", f.period.until);
  }
  if (f.level !== "ad") query.set("level", f.level);
  const optional: [string, string | number | null][] = [
    ["campaign", f.campaign],
    ["adset", f.adset],
    ["status", f.status],
    ["format", f.format],
    ["leads", f.leads],
    ["minSpend", f.minSpend],
    ["maxCpl", f.maxCpl],
    ["lane", f.lane],
    ["tired", f.tired ? "1" : null],
    ["q", f.q],
    ["sort", f.sort === "spend" ? null : f.sort],
    ["dir", f.dir === "asc" ? "asc" : null],
    ["view", f.view === "cards" ? "cards" : null],
  ];
  for (const [key, value] of optional) if (value !== null) query.set(key, String(value));
  return query;
}

/** Whether an address asks for the analysis: any of its filters is in it. */
export const isAnalysisQuery = (params: Params) => ["period", "since", "until", "level", "campaign", "adset", "status", "format", "leads", "minSpend", "maxCpl", "lane", "tired", "q", "sort", "dir", "view", "page"].some((key) => typeof params[key] === "string");

/** A saved view's query (SR-102): only known keys with values of the right shape; ids are checked when applied. */
export function viewQuery(raw: string, today: string) {
  return analysisQuery(parseAnalysisFilters(Object.fromEntries(new URLSearchParams(raw.slice(0, 2000))), today, null)).toString();
}

/** The account's campaigns and ad sets the filters can name. */
export async function analysisChoices(accountId: string) {
  const [campaigns, adsets] = await Promise.all([
    db.select({ id: campaign.id, name: campaign.name }).from(campaign).where(eq(campaign.adAccountId, accountId)).orderBy(campaign.name, campaign.id),
    db.select({ id: adset.id, name: adset.name, campaignId: adset.campaignId }).from(adset).where(eq(adset.adAccountId, accountId)).orderBy(adset.name, adset.id),
  ]);
  const owned: NonNullable<Owned> = { campaigns: new Set(campaigns.map((c) => c.id)), adsets: new Map(adsets.map((a) => [a.id, a.campaignId])) };
  return { campaigns, adsets, owned };
}

type Account = { id: string; timeZone: string };

/** One row's stored sums; null for figures no day reported (FR-003). */
export type RawRow = {
  key: string;
  name: string;
  parent: string | null;
  /** Its campaign is for something else than leads. */
  otherGoal: boolean;
  /** The day of the period an ad became another one (`renewedIn`). */
  changedOn?: string;
  /** Its campaign's own maximum CPL. */
  maxCpl: number | null;
  status: string | null;
  format: string | null;
  image: "media" | "thumbnail" | null;
  spend: number;
  impressions: number;
  clicks: number;
  /** Meta's results; null when it reported none, and when they are of more than one kind: leads and link clicks do not add up. */
  results: number | null;
  resultType: string | null;
  linkClicks: number | null;
  linkImpressions: number | null;
  linkSpend: number | null;
  landingPageViews: number | null;
  landingSpend: number | null;
  videoPlays: number | null;
  videoImpressions: number | null;
  thruplays: number | null;
  holdPlays: number | null;
  /** Null while a day of the period is not known (stored before it was read): part of it must not look like all. */
  outboundClicks: number | null;
  /** The same, and null when Meta reported no purchase in the whole period. */
  purchases: number | null;
  purchaseValue: number | null;
  leads: number;
  qualified: number;
  won: number;
  /** Won leads' amounts in the account's currency; null when some were won and none has one. */
  revenue: number | null;
  /** Of Meta's own read of the whole period (`periodSums`), null without it: people do not add up over days or objects. */
  reach: number | null;
  reachImpressions: number | null;
  uniqueOutboundClicks: number | null;
  uniqueOutboundSpend: number | null;
};

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const orNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** A period's sums of ads (`ad_day d`, `videoAds` as `v`) and of their leads (`lead l`), named as `sumsOf` reads them. */
export const DAY_SUMS = sql`sum(d.spend) spend, sum(d.impressions) impressions, sum(d.clicks) clicks, sum(d.results) results, case when min(d.result_type) = max(d.result_type) then max(d.result_type) end result_type, coalesce(min(d.result_type) <> max(d.result_type), false) mixed,
        sum(d.link_clicks) link_clicks, sum(d.impressions) filter (where d.link_clicks is not null) link_impressions, sum(d.spend) filter (where d.link_clicks is not null) link_spend,
        sum(d.landing_page_views) landing_page_views, sum(d.spend) filter (where d.landing_page_views is not null) landing_spend,
        sum(d.video_plays) filter (where v.id is not null) video_plays,
        sum(d.impressions) filter (where v.id is not null and d.video_plays is not null) video_impressions,
        sum(d.thruplays) filter (where v.id is not null) thruplays,
        sum(d.video_plays) filter (where v.id is not null and d.thruplays is not null) hold_plays,
        sum(d.outbound_clicks) outbound_clicks, count(*) filter (where d.outbound_clicks is null) outbound_unknown,
        sum(d.purchases) purchases, count(*) filter (where d.purchases is null) purchases_unknown,
        sum(d.purchase_value) purchase_value, count(*) filter (where d.purchase_value is null) purchase_value_unknown`;
/** The account's video ads, `v` of `DAY_SUMS`: found once, because reading the creative again for every day of every ad took half a minute with 5,000 ads. */
export const videoAds = (accountId: string) => sql`v as materialized (select x.id from ad x where (x.ad_account_id = ${accountId} or x.ad_account_id is null) and x.creative->>'format' = 'video')`;
/** Won leads' amounts in the currency of their ad account, of all or of those `of` picks. */
export const wonAmounts = (of: SQL = sql`true`) => sql`sum(l.value) filter (where l.stage = 'won' and l.currency = (select a.currency from ad_account a where a.id = l.ad_account_id) and ${of})`;
export const LEAD_SUMS = sql`count(*) leads, count(*) filter (where l.qualified_at is not null) qualified, count(*) filter (where l.stage = 'won') won,
        ${wonAmounts()} revenue`;

export type Sums = Omit<RawRow, "key" | "name" | "parent" | "otherGoal" | "changedOn" | "maxCpl" | "status" | "format" | "image" | "resultType">;

/** `prefix`: more than one set of sums in a row. `whole`: every day of the period was read (`periodGap`); days without a row do not count themselves as unknown. */
export function sumsOf(r: Record<string, unknown>, prefix = "", whole = true): Sums {
  const at = (column: string) => r[prefix + column];
  const unknown = (column: string) => !whole || num(at(column)) > 0;
  const purchases = unknown("purchases_unknown") ? null : num(at("purchases")) || null;
  return {
    spend: num(at("spend")),
    impressions: num(at("impressions")),
    clicks: num(at("clicks")),
    results: at("mixed") ? null : orNull(at("results")),
    linkClicks: orNull(at("link_clicks")),
    linkImpressions: orNull(at("link_impressions")),
    linkSpend: orNull(at("link_spend")),
    landingPageViews: orNull(at("landing_page_views")),
    landingSpend: orNull(at("landing_spend")),
    videoPlays: orNull(at("video_plays")),
    videoImpressions: orNull(at("video_impressions")),
    thruplays: orNull(at("thruplays")),
    holdPlays: orNull(at("hold_plays")),
    outboundClicks: unknown("outbound_unknown") ? null : orNull(at("outbound_clicks")),
    purchases,
    purchaseValue: purchases === null || unknown("purchase_value_unknown") ? null : num(at("purchase_value")),
    leads: num(at("leads")),
    qualified: num(at("qualified")),
    won: num(at("won")),
    revenue: num(at("won")) ? orNull(at("revenue")) : 0,
    reach: orNull(at("reach")),
    reachImpressions: orNull(at("reach_impressions")),
    uniqueOutboundClicks: orNull(at("unique_outbound_clicks")),
    uniqueOutboundSpend: orNull(at("unique_outbound_spend")),
  };
}

const FORMAT_SQL: Record<(typeof FORMATS)[number], SQL> = {
  image: sql`x.creative->>'format' = 'image'`,
  video: sql`x.creative->>'format' = 'video'`,
  carousel: sql`x.creative->>'format' = 'carousel'`,
  other: sql`(x.creative is null or coalesce(x.creative->>'format', '') not in ('image', 'video', 'carousel'))`,
};
const STATUS_SQL: Record<(typeof AD_STATUSES)[number], SQL> = {
  active: sql`x.status = 'active'`,
  paused: sql`x.status = 'paused'`,
  other: sql`(x.status is null or x.status not in ('active', 'paused'))`,
};

/**
 * Rows of one level over the period: every object with days or leads in it. Status, format and "tired" pick ads; a
 * campaign or an ad set then adds up only those ads. Hook and hold rate count video ads only.
 */
export async function analysisRows(account: Account, f: Pick<AnalysisFilters, "period" | "level" | "campaign" | "adset" | "status" | "format" | "tired">, whole?: boolean): Promise<RawRow[]> {
  const { since, until } = f.period;
  const complete = whole ?? (await gapOf(account.id, f.period)) === null;
  const adFilters = [f.status && STATUS_SQL[f.status], f.format && FORMAT_SQL[f.format], f.tired && sql`exists (select 1 from ad_score s where s.ad_id = x.id and s.tired)`].filter((p): p is SQL => Boolean(p));
  const picked = adFilters.length ? sql`(select x.id from ad x where x.ad_account_id = ${account.id} and ${sql.join(adFilters, sql` and `)})` : null;
  const column = { ad: "ad_id", adset: "adset_id", campaign: "campaign_id" }[f.level];
  const where = (alias: "d" | "l") =>
    sql.join(
      [
        f.campaign ? sql`${sql.raw(alias)}.campaign_id = ${f.campaign}` : null,
        f.adset ? sql`${sql.raw(alias)}.adset_id = ${f.adset}` : null,
        picked ? sql`${sql.raw(alias)}.ad_id in ${picked}` : null,
      ]
        .filter((p) => p !== null)
        .map((p) => sql` and ${p}`),
      sql``,
    );
  const names = {
    ad: sql`coalesce(o.name, k.k) name, coalesce(c.name, o.campaign_name) parent, o.status, o.creative->>'format' format, o.thumbnail is not null has_thumbnail,
      exists (select 1 from ad_media m where m.ad_id = k.k and m.position = 0) has_media
      from k left join ad o on o.id = k.k left join campaign c on c.id = o.campaign_id`,
    adset: sql`coalesce(o.name, k.k) name, c.name parent, null status, null format, false has_thumbnail, false has_media
      from k left join adset o on o.id = k.k left join campaign c on c.id = o.campaign_id`,
    campaign: sql`coalesce(c.name, k.k) name, null parent, c.status, null format, false has_thumbnail, false has_media
      from k left join campaign c on c.id = k.k`,
  }[f.level];
  const { rows } = await db.execute<Record<string, string | boolean | null>>(sql`
    with ${videoAds(account.id)}, d as (
      select d.${sql.raw(column)} k, ${DAY_SUMS}
      from ad_day d left join v on v.id = d.ad_id
      where d.ad_account_id = ${account.id} and d.day between ${since} and ${until}${where("d")}
      group by 1
    ), l as (
      select l.${sql.raw(column)} k, ${LEAD_SUMS}
      from lead l
      where l.ad_account_id = ${account.id} and ${counted} and (l.created_time at time zone 'UTC' at time zone ${account.timeZone})::date between ${since} and ${until}${where("l")}
      group by 1
    ), k as (select k from d union select k from l)
    select k.k key, d.spend, d.impressions, d.clicks, d.results, d.result_type, d.mixed, d.link_clicks, d.link_impressions, d.link_spend, d.landing_page_views, d.landing_spend,
      d.video_plays, d.video_impressions, d.thruplays, d.hold_plays, d.outbound_clicks, d.outbound_unknown, d.purchases, d.purchases_unknown, d.purchase_value, d.purchase_value_unknown,
      l.leads, l.qualified, l.won, l.revenue, ${otherObjective("c")} other_goal, (select g.max_cpl from campaign_goal g where g.campaign_id = c.id) max_cpl, ${names}
      left join d on d.k = k.k left join l on l.k = k.k
    where k.k is not null`);
  return rows.map((r) => ({
    key: r.key as string,
    name: r.name as string,
    parent: r.parent as string | null,
    otherGoal: r.other_goal as boolean,
    maxCpl: orNull(r.max_cpl),
    status: r.status as string | null,
    format: r.format as string | null,
    image: r.has_media ? "media" : r.has_thumbnail ? "thumbnail" : null,
    ...sumsOf(r, "", complete),
    resultType: r.result_type as string | null,
  }));
}

/**
 * The whole account over the period, what of it leads were bought with as far as they are known (`basis`: the average and
 * cost per qualified lead), and its target CPL, if set.
 */
export async function accountTotals(account: Account, period: Period, leads?: LeadKnowledge) {
  const { unsure } = leads ?? (await leadsOf(account.id, period));
  const { rows } = await db.execute<Record<string, string | null>>(sql`
    select d.*, (select target_cpl from ad_account_goal where ad_account_id = ${account.id}) target, l.*
    from (
      select coalesce(sum(d.spend), 0) spend, coalesce(sum(d.spend) filter (where ${forLeads("d", unsure)}), 0) basis_spend
      from ad_day d where d.ad_account_id = ${account.id} and d.day between ${period.since} and ${period.until}
    ) d, (
      select count(*) leads, count(*) filter (where ${forLeads("l", unsure)}) basis_leads, count(*) filter (where l.qualified_at is not null and ${forLeads("l", unsure)}) basis_qualified
      from lead l where l.ad_account_id = ${account.id} and ${counted} and (l.created_time at time zone 'UTC' at time zone ${account.timeZone})::date between ${period.since} and ${period.until}
    ) l`);
  const [r] = rows;
  return { spend: num(r.spend), leads: num(r.leads), basis: { spend: num(r.basis_spend), leads: num(r.basis_leads), qualified: num(r.basis_qualified) }, target: orNull(r.target) };
}

const div = (a: number | null, b: number | null) => (a === null || b === null || b <= 0 ? null : a / b);

/** Every ratio as [amount, by what, times]; null without the second figure. */
export const RATIOS = {
  cpm: ["spend", "impressions", 1000],
  linkCtr: ["linkClicks", "linkImpressions", 1],
  ctr: ["clicks", "impressions", 1],
  cpc: ["spend", "clicks", 1],
  costPerLinkClick: ["linkSpend", "linkClicks", 1],
  costPerLandingPageView: ["landingSpend", "landingPageViews", 1],
  hookRate: ["videoPlays", "videoImpressions", 1],
  holdRate: ["thruplays", "holdPlays", 1],
  costPerResult: ["spend", "results", 1],
  cpl: ["spend", "leads", 1],
  costPerQualified: ["spend", "qualified", 1],
  cac: ["spend", "won", 1],
  frequency: ["reachImpressions", "reach", 1],
  uniqueOutboundCtr: ["uniqueOutboundClicks", "reach", 1],
  costPerUniqueOutboundClick: ["uniqueOutboundSpend", "uniqueOutboundClicks", 1],
  roasMeta: ["purchaseValue", "spend", 1],
  roasLeads: ["revenue", "spend", 1],
} as const satisfies Record<string, readonly [keyof Sums, keyof Sums, number]>;
export type Ratio = keyof typeof RATIOS;

/** What no ratio may stand on: `cost`: it is for something else than leads of forms, or days of the spend are missing; `roas`: some of its leads may not have reached us as well. */
type Unknown = { cost?: boolean; roas?: boolean };

export function ratiosOf(s: Sums, unknown: Unknown = {}) {
  const ratios = Object.fromEntries(
    Object.entries(RATIOS).map(([key, [amount, by, times]]) => {
      const value = s[amount];
      return [key, div(value === null ? null : value * times, s[by])];
    }),
  ) as Record<Ratio, number | null>;
  return { ...ratios, ...(unknown.cost && { cpl: null, costPerQualified: null, cac: null }), ...((unknown.cost || unknown.roas) && { roasLeads: null }) };
}

/** A row with its ratios (null: "—") and its verdict. */
export type AnalysisRow = RawRow & Record<Ratio, number | null> & { verdict: Verdict };

export function rateRow(r: RawRow, basis: Basis, accountCpq: number | null, rules: ScoreRules, unread = false, whole = true): AnalysisRow {
  return { ...r, ...ratiosOf(r, { cost: r.otherGoal || !whole, roas: unread }), verdict: verdict({ ...r, leadsUnread: unread, daysMissing: !whole }, ownBasis(r.maxCpl, basis), accountCpq, rules) };
}

/** The row filters that need the sums: has leads, min spend, max CPL (rows without a CPL do not pass) and the name. */
export function matchesRow(r: AnalysisRow, f: Pick<AnalysisFilters, "leads" | "minSpend" | "maxCpl" | "q">) {
  if (f.leads === "yes" && r.leads === 0) return false;
  if (f.leads === "no" && r.leads > 0) return false;
  if (f.minSpend !== null && r.spend < f.minSpend) return false;
  if (f.maxCpl !== null && (r.cpl === null || r.cpl > f.maxCpl)) return false;
  return !f.q || fold(r.name).includes(fold(f.q));
}

/** Sorted by `sort`; rows without the figure ("—") stay last either way, then by spend and key so the order is stable. */
export function sortRows(rows: AnalysisRow[], sort: SortKey, dir: "asc" | "desc") {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[sort];
    const y = b[sort];
    if (x === null || y === null) {
      if (x !== y) return x === null ? 1 : -1;
    } else if (x !== y) return sign * (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number));
    return b.spend - a.spend || a.key.localeCompare(b.key);
  });
}

/** What an account's period is judged by; no average while days are missing (`gap`): it would be part of the spend over all the leads. */
export async function judgingOf(account: Account, period: Period, leads?: LeadKnowledge, now?: Date) {
  const known = leads ?? (await leadsOf(account.id, period, { now }));
  const [totals, gap] = await Promise.all([accountTotals(account, period, known), gapOf(account.id, period, now)]);
  const { spend, leads: count, qualified } = gap ? { spend: 0, leads: 0, qualified: 0 } : totals.basis;
  return { known, gap, target: totals.target, basis: verdictBasis(totals.target, { spend, leads: count }), accountCpq: div(spend, qualified) };
}

/**
 * The analysis of one account for its filters: the basis, the four lanes (counts and their top rows by spend, over every
 * row the other filters let through), the quadrant's rows and the listed rows (the lane filter applied), sorted. `unread`:
 * why the leads of some ads are not known; no row that holds one is judged by those that may be missing. `gap`: which days
 * are missing; nothing is judged then.
 */
export async function adAnalysis(account: Account, f: AnalysisFilters, rules: ScoreRules, judging?: Awaited<ReturnType<typeof judgingOf>>) {
  const { known: leads, gap, basis: average, accountCpq } = judging ?? (await judgingOf(account, f.period));
  const open = f.campaign ? { type: "campaign" as const, id: f.campaign } : f.adset ? { type: "adset" as const, id: f.adset } : null;
  const [raw, max, renewed] = await Promise.all([analysisRows(account, f, gap === null), open && campaignMaxOf(db, open), f.level === "ad" ? renewedIn(account, f.period, true) : null]);
  // One campaign open: everything in it is judged by its maximum, if it has one.
  const basis = ownBasis(max, average);
  const rated = raw.map((r) => rateRow({ ...r, changedOn: renewed?.get(r.key), otherGoal: r.otherGoal || leads.elsewhere[f.level].has(r.key) }, basis, accountCpq, rules, leads.unknown[f.level].has(r.key), gap === null)).filter((r) => matchesRow(r, f));
  const lanes = LANES.map((lane) => {
    const rows = rated.filter((r) => r.verdict.lane === lane);
    return { lane, count: rows.length, top: sortRows(rows, "spend", "desc").slice(0, 3) };
  });
  const listed = sortRows(f.lane ? rated.filter((r) => r.verdict.lane === f.lane) : rated, f.sort, f.dir);
  return { basis, gap, unread: leads.unread, accountCpq, lanes, judged: rated, rows: listed };
}

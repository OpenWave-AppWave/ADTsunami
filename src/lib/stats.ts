import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { ad, adAccount, adset, campaign } from "@/db/schema";
import { storedWhole } from "@/lib/ad-backfill";
import { counted } from "@/lib/counted";
import { db } from "@/lib/db";
import { addDays } from "@/lib/report-period";

/** Which ad accounts the panel adds up: one account, or every tracked account in one currency (never mixed). */
export type Scope = { kind: "account"; id: string } | { kind: "currency"; currency: string };
export type Period = { since: string; until: string };
export const LEVELS = ["campaign", "adset", "ad", "creative"] as const;
export type Level = (typeof LEVELS)[number];
const MAX_DAYS = 366;

const day = z.iso.date();

/** Scope, period and options from the URL, validated (SR-001); null when the scope names nothing we track. */
export async function parseStatsParams(params: Record<string, string | string[] | undefined>, today: string) {
  const get = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : undefined);
  const scopes = await statsScopes();
  const scope = parseScope(scopes, get("scope"));
  const preset = get("period") ?? "30d";
  let period = presetPeriod(preset, today);
  const since = day.safeParse(get("since"));
  const until = day.safeParse(get("until"));
  // Postgres has no year 0: dates before 2000 are refused like any other broken range.
  if (preset === "custom" && since.success && until.success && "2000-01-01" <= since.data && since.data <= until.data && daysBetween(since.data, until.data) < MAX_DAYS) period = { since: since.data, until: until.data };
  const level = (LEVELS as readonly string[]).includes(get("level") ?? "") ? (get("level") as Level) : "campaign";
  return { scopes, scope, preset, period, level, includeOrganic: get("organic") === "1", sort: get("sort") ?? "spend", dir: get("dir") === "asc" ? ("asc" as const) : ("desc" as const) };
}

/** The URL's `scope` when it names a tracked account or currency, else the currency with the most spend; null when nothing is tracked. */
export function parseScope(scopes: StatsScopes, param: string | undefined): Scope | null {
  if (param?.startsWith("account:") && scopes.accounts.some((a) => a.id === param.slice(8))) return { kind: "account", id: param.slice(8) };
  if (param?.startsWith("currency:") && scopes.currencies.some((c) => c.currency === param.slice(9))) return { kind: "currency", currency: param.slice(9) };
  return scopes.currencies[0] ? { kind: "currency", currency: scopes.currencies[0].currency } : null;
}

/** The scope as its URL value (`account:<id>` or `currency:<code>`). */
export const scopeParam = (scope: Scope) => (scope.kind === "account" ? `account:${scope.id}` : `currency:${scope.currency}`);

export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** A preset as dates (inclusive), relative to `today` (YYYY-MM-DD). */
export function presetPeriod(preset: string, today: string): Period {
  const n = { "7d": 7, "14d": 14, "30d": 30, "90d": 90 }[preset];
  if (n) return { since: addDays(today, -(n - 1)), until: today };
  if (preset === "today") return { since: today, until: today };
  if (preset === "this_month") return { since: `${today.slice(0, 7)}-01`, until: today };
  if (preset === "last_month") {
    const first = `${today.slice(0, 7)}-01`;
    const lastDay = addDays(first, -1);
    return { since: `${lastDay.slice(0, 7)}-01`, until: lastDay };
  }
  return { since: addDays(today, -29), until: today };
}

/** The period of the same length right before. */
export const previousPeriod = (p: Period): Period => {
  const len = daysBetween(p.since, p.until) + 1;
  return { since: addDays(p.since, -len), until: addDays(p.since, -1) };
};

export type StatsScopes = { accounts: { id: string; name: string; currency: string; timeZone: string; spend: string }[]; currencies: { currency: string }[] };

/** Tracked ad accounts and the currencies they use, by spend in the last 30 days. */
export async function statsScopes(): Promise<StatsScopes> {
  const accounts = await db
    .select({ id: adAccount.id, name: adAccount.name, currency: adAccount.currency, timeZone: adAccount.timeZone, spend: sql<string>`coalesce((select sum(spend) from ad_day d where d.ad_account_id = ${adAccount.id} and d.day >= current_date - 30), 0)` })
    .from(adAccount)
    .where(eq(adAccount.tracked, true))
    .orderBy(desc(sql`5`), adAccount.name);
  const byCurrency = new Map<string, number>();
  for (const a of accounts) byCurrency.set(a.currency, (byCurrency.get(a.currency) ?? 0) + Number(a.spend));
  const currencies = [...byCurrency.entries()].sort((a, b) => b[1] - a[1]).map(([currency]) => ({ currency }));
  return { accounts, currencies };
}

const scopeAccounts = (scope: Scope): SQL =>
  scope.kind === "account" ? sql`(${scope.id})` : sql`(select id from ad_account where tracked and currency = ${scope.currency})`;
/** Whether every day of the scope's accounts was read: won leads cover all of a period, so over part of its spend they would look like more than they are. */
const wholeScope = async (scope: Scope, p: Period) =>
  storedWhole(scope.kind === "account" ? scope.id : (await db.select({ id: adAccount.id }).from(adAccount).where(and(eq(adAccount.tracked, true), eq(adAccount.currency, scope.currency)))).map((a) => a.id), p.since);
const scopeCurrency = (scope: Scope): SQL => (scope.kind === "account" ? sql`(select currency from ad_account where id = ${scope.id})` : sql`${scope.currency}`);

/** Leads that count, of the scope and created in the period, by the day of their ad account's time zone (cohort). */
function leadCohort(scope: Scope, p: Period, includeOrganic: boolean): SQL {
  const paid = sql`l.ad_account_id in ${scopeAccounts(scope)} and (l.created_time at time zone 'UTC' at time zone a.time_zone)::date between ${p.since} and ${p.until}`;
  const organic = includeOrganic ? sql` or (l.organic and l.ad_account_id is null and (l.created_time at time zone 'UTC' at time zone 'Europe/Warsaw')::date between ${p.since} and ${p.until})` : sql``;
  return sql`(${paid}${organic}) and ${counted}`;
}

export type Totals = {
  /** Every day of the period was read; else ROAS is not known. */
  whole: boolean;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  contacted: number;
  /** Leads a meeting was ever booked with, and those of them that did not come (feature 017). */
  meetings: number;
  noShows: number;
  qualified: number;
  inCrm: number;
  won: number;
  /** Won leads with a value in the scope's currency (the average deal divides by these). */
  wonValued: number;
  unreachable: number;
  disqualified: number;
  lost: number;
  revenue: number;
  otherCurrencyValues: number;
  medianFirstContactS: number | null;
  medianToWonS: number | null;
};

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Every total of the panel for one period (FR-003 formulas apply on top, see `ratios`). */
export async function periodTotals(scope: Scope, p: Period, includeOrganic: boolean): Promise<Totals> {
  const [ads] = (
    await db.execute<{ spend: string; impressions: string; clicks: string }>(
      sql`select coalesce(sum(spend), 0) spend, coalesce(sum(impressions), 0) impressions, coalesce(sum(clicks), 0) clicks from ad_day where ad_account_id in ${scopeAccounts(scope)} and day between ${p.since} and ${p.until}`,
    )
  ).rows;
  const [leads] = (
    await db.execute<Record<string, string | null>>(sql`
      select count(*) leads,
        count(*) filter (where l.first_contact_at is not null) contacted,
        count(*) filter (where l.meeting_booked_at is not null) meetings,
        count(*) filter (where l.meeting_booked_at is not null and l.no_show_at is not null) no_shows,
        count(*) filter (where l.qualified_at is not null) qualified,
        count(*) filter (where l.in_crm) in_crm,
        count(*) filter (where l.stage = 'won') won,
        count(*) filter (where l.stage = 'won' and l.value is not null and l.currency = ${scopeCurrency(scope)}) won_valued,
        count(*) filter (where l.stage = 'unreachable') unreachable,
        count(*) filter (where l.stage = 'disqualified') disqualified,
        count(*) filter (where l.stage = 'lost') lost,
        coalesce(sum(l.value) filter (where l.stage = 'won' and l.currency = ${scopeCurrency(scope)}), 0) revenue,
        count(*) filter (where l.stage = 'won' and l.value is not null and l.currency <> ${scopeCurrency(scope)}) other_currency,
        percentile_cont(0.5) within group (order by extract(epoch from l.first_contact_at - l.created_time)) filter (where l.first_contact_at is not null) median_first_contact,
        percentile_cont(0.5) within group (order by extract(epoch from l.won_at - l.created_time)) filter (where l.stage = 'won' and l.won_at is not null) median_to_won
      from lead l left join ad_account a on a.id = l.ad_account_id
      where ${leadCohort(scope, p, includeOrganic)}`)
  ).rows;
  return {
    whole: await wholeScope(scope, p),
    spend: num(ads.spend),
    impressions: num(ads.impressions),
    clicks: num(ads.clicks),
    leads: num(leads.leads),
    contacted: num(leads.contacted),
    meetings: num(leads.meetings),
    noShows: num(leads.no_shows),
    qualified: num(leads.qualified),
    inCrm: num(leads.in_crm),
    won: num(leads.won),
    wonValued: num(leads.won_valued),
    unreachable: num(leads.unreachable),
    disqualified: num(leads.disqualified),
    lost: num(leads.lost),
    revenue: num(leads.revenue),
    otherCurrencyValues: num(leads.other_currency),
    medianFirstContactS: numOrNull(leads.median_first_contact),
    medianToWonS: numOrNull(leads.median_to_won),
  };
}

export type Compared = Pick<Totals, "whole" | "spend" | "impressions" | "clicks" | "leads" | "meetings" | "qualified" | "won" | "wonValued" | "revenue">;

/**
 * Yesterday up to this time of day (feature 011), to compare with today so far: leads created yesterday (account time
 * zone) no later than 24 hours ago, counted as with a meeting, qualified or won only if they were by then; spend is yesterday's total
 * times the share of today already gone in each account's time zone (Meta reports spend per whole day).
 */
export async function sameTimeYesterday(scope: Scope, today: string, now: Date): Promise<Compared> {
  const yesterday = addDays(today, -1);
  // Stored times are UTC without a zone: the ISO text cast to `timestamp` keeps the UTC wall time.
  const cutoff = new Date(now.getTime() - 86_400_000).toISOString();
  const [ads] = (
    await db.execute<{ spend: string }>(sql`
      select coalesce(sum(d.spend * extract(epoch from (${now.toISOString()}::timestamptz at time zone a.time_zone)::time) / 86400), 0) spend
      from ad_day d join ad_account a on a.id = d.ad_account_id
      where d.ad_account_id in ${scopeAccounts(scope)} and d.day = ${yesterday}`)
  ).rows;
  const won = sql`l.stage = 'won' and l.won_at <= ${cutoff}::timestamp`;
  const [leads] = (
    await db.execute<Record<string, string | null>>(sql`
      select count(*) leads,
        count(*) filter (where l.meeting_booked_at <= ${cutoff}::timestamp) meetings,
        count(*) filter (where l.qualified_at <= ${cutoff}::timestamp) qualified,
        count(*) filter (where ${won}) won,
        count(*) filter (where ${won} and l.value is not null and l.currency = ${scopeCurrency(scope)}) won_valued,
        coalesce(sum(l.value) filter (where ${won} and l.currency = ${scopeCurrency(scope)}), 0) revenue
      from lead l join ad_account a on a.id = l.ad_account_id
      where ${leadCohort(scope, { since: yesterday, until: yesterday }, false)} and l.created_time <= ${cutoff}::timestamp`)
  ).rows;
  return { whole: await wholeScope(scope, { since: yesterday, until: yesterday }), spend: num(ads.spend), impressions: 0, clicks: 0, leads: num(leads.leads), meetings: num(leads.meetings), qualified: num(leads.qualified), won: num(leads.won), wonValued: num(leads.won_valued), revenue: num(leads.revenue) };
}

const div = (a: number, b: number) => (b > 0 ? a / b : null);

/** FR-003: derived metrics; null when the denominator is 0, and ROAS also while days of the spend are missing (shown as "—"). */
export function ratios(t: Compared) {
  return {
    cpm: div(t.spend * 1000, t.impressions),
    ctr: div(t.clicks, t.impressions),
    cpc: div(t.spend, t.clicks),
    cpl: div(t.spend, t.leads),
    meetingRate: div(t.meetings, t.leads),
    costPerMeeting: div(t.spend, t.meetings),
    costPerQualified: div(t.spend, t.qualified),
    cac: div(t.spend, t.won),
    roas: t.whole ? div(t.revenue, t.spend) : null,
    averageDeal: div(t.revenue, t.wonValued),
  };
}

/** Share of booked meetings the lead came to (feature 017); null without meetings. */
export const showRate = (t: Pick<Totals, "meetings" | "noShows">) => div(t.meetings - t.noShows, t.meetings);

/** Change against the previous period: a fraction, "new" when there was nothing before, null when both are empty. */
export function delta(current: number | null, previous: number | null): number | "new" | null {
  if (current === null || previous === null) return null;
  if (previous === 0) return current === 0 ? null : "new";
  return (current - previous) / previous;
}

export type BreakdownRow = {
  /** As in `Totals`: one answer for every row. */
  whole: boolean;
  key: string;
  name: string;
  campaignName: string | null;
  adId: string | null;
  hasThumbnail: boolean;
  ads: number;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  meetings: number;
  qualified: number;
  won: number;
  revenue: number;
};

/** Ads and leads grouped by campaign, ad set, ad or creative (ads sharing a creative), top 200 by spend (FR-005). */
export async function breakdown(level: Level, scope: Scope, p: Period): Promise<BreakdownRow[]> {
  const key = { campaign: sql`d.campaign_id`, adset: sql`d.adset_id`, ad: sql`d.ad_id`, creative: sql`coalesce(ad.creative_id, 'ad:' || d.ad_id)` }[level];
  const leadKey = { campaign: sql`l.campaign_id`, adset: sql`l.adset_id`, ad: sql`l.ad_id`, creative: sql`coalesce(ad.creative_id, 'ad:' || l.ad_id)` }[level];
  const rows = await db.execute<Record<string, string | null>>(sql`
    with spend as (
      select ${key} k, sum(d.spend) spend, sum(d.impressions) impressions, sum(d.clicks) clicks, count(distinct d.ad_id) ads, min(d.ad_id) any_ad
      from ad_day d left join ad on ad.id = d.ad_id
      where d.ad_account_id in ${scopeAccounts(scope)} and d.day between ${p.since} and ${p.until}
      group by 1
    ), leads as (
      select ${leadKey} k, count(*) leads, count(*) filter (where l.meeting_booked_at is not null) meetings,
        count(*) filter (where l.qualified_at is not null) qualified, count(*) filter (where l.stage = 'won') won,
        coalesce(sum(l.value) filter (where l.stage = 'won' and l.currency = ${scopeCurrency(scope)}), 0) revenue
      from lead l join ad_account a on a.id = l.ad_account_id left join ad on ad.id = l.ad_id
      where ${leadCohort(scope, p, false)}
      group by 1
    )
    select coalesce(s.k, le.k) k, s.spend, s.impressions, s.clicks, s.ads, coalesce(s.any_ad, le.k) any_ad, le.leads, le.meetings, le.qualified, le.won, le.revenue
    from spend s full join leads le on le.k = s.k
    where coalesce(s.k, le.k) is not null
    order by s.spend desc nulls last
    limit 200`);
  const keys = rows.rows.map((r) => r.k as string);
  const [names, whole] = await Promise.all([namesFor(level, keys), wholeScope(scope, p)]);
  return rows.rows.map((r) => {
    const k = r.k as string;
    const n = names.get(k);
    return {
      whole,
      key: k,
      name: n?.name ?? k,
      campaignName: n?.campaignName ?? null,
      adId: level === "ad" ? k : (r.any_ad as string | null),
      hasThumbnail: n?.hasThumbnail ?? false,
      ads: num(r.ads),
      spend: num(r.spend),
      impressions: num(r.impressions),
      clicks: num(r.clicks),
      leads: num(r.leads),
      meetings: num(r.meetings),
      qualified: num(r.qualified),
      won: num(r.won),
      revenue: num(r.revenue),
    };
  });
}

async function namesFor(level: Level, keys: string[]) {
  const names = new Map<string, { name: string; campaignName: string | null; hasThumbnail: boolean }>();
  if (!keys.length) return names;
  const list = sql.join(keys.map((k) => sql`${k}`), sql`, `);
  if (level === "campaign") {
    for (const r of await db.select({ id: campaign.id, name: campaign.name }).from(campaign).where(sql`${campaign.id} in (${list})`)) names.set(r.id, { name: r.name, campaignName: null, hasThumbnail: false });
  } else if (level === "adset") {
    for (const r of await db.select({ id: adset.id, name: adset.name, campaignName: campaign.name }).from(adset).leftJoin(campaign, eq(campaign.id, adset.campaignId)).where(sql`${adset.id} in (${list})`)) {
      names.set(r.id, { name: r.name, campaignName: r.campaignName, hasThumbnail: false });
    }
  } else {
    const rows = await db
      .select({ id: ad.id, creativeId: ad.creativeId, name: ad.name, campaignName: sql<string | null>`coalesce(${campaign.name}, ${ad.campaignName})`, hasThumbnail: sql<boolean>`${ad.thumbnail} is not null` })
      .from(ad)
      .leftJoin(campaign, eq(campaign.id, ad.campaignId))
      .where(level === "ad" ? sql`${ad.id} in (${list})` : sql`coalesce(${ad.creativeId}, 'ad:' || ${ad.id}) in (${list})`);
    for (const r of rows) {
      const k = level === "ad" ? r.id : (r.creativeId ?? `ad:${r.id}`);
      if (!names.has(k) || (r.hasThumbnail && !names.get(k)?.hasThumbnail)) names.set(k, { name: r.name ?? r.id, campaignName: r.campaignName, hasThumbnail: r.hasThumbnail });
    }
  }
  return names;
}

/** Spend and leads per day of the period (US4). */
export async function trend(scope: Scope, p: Period): Promise<{ day: string; spend: number; leads: number }[]> {
  const rows = await db.execute<{ day: string; spend: string; leads: string }>(sql`
    with s as (
      select d.day, sum(d.spend) spend from ad_day d where d.ad_account_id in ${scopeAccounts(scope)} and d.day between ${p.since} and ${p.until} group by 1
    ), n as (
      select (l.created_time at time zone 'UTC' at time zone a.time_zone)::date as day, count(*) leads
      from lead l join ad_account a on a.id = l.ad_account_id
      where l.ad_account_id in ${scopeAccounts(scope)} and ${counted} group by 1
    )
    select g.day::date::text as day, coalesce(s.spend, 0) spend, coalesce(n.leads, 0) leads
    from generate_series(${p.since}::date, ${p.until}::date, interval '1 day') g(day) left join s on s.day = g.day::date left join n on n.day = g.day::date
    order by 1`);
  return rows.rows.map((r) => ({ day: r.day, spend: num(r.spend), leads: num(r.leads) }));
}


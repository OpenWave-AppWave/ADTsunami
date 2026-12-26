import { eq, sql } from "drizzle-orm";
import { campaign } from "@/db/schema";
import type { ObjectSetup } from "@/lib/ad-object";
import { dayRead, gapOf } from "@/lib/ad-backfill";
import { type CompareKind, type DayFigures, parseCompareParams, type SideTotals } from "@/lib/compare-view";
import { counted, createdOn, otherObjective } from "@/lib/counted";
import { db } from "@/lib/db";
import { leadsOf as knowledgeOf } from "@/lib/lead-access";
import { kindOf } from "@/lib/meta-insights";
import { majorToMetaAmount } from "@/lib/meta-currency";
import { readObject } from "@/lib/period-figures";
import { type Period, todayIn } from "@/lib/stats";

// Feature 016, the comparison panel: the figures of one campaign, ad set or ad of a tracked ad account over a period,
// counted as `/stats` counts them with that account as the scope (ad days by day of the account's time zone; leads by
// the day they were created there).

/** A campaign, ad set or ad of a tracked ad account, with what the page shows about it. */
export type CompareObject = {
  kind: CompareKind;
  id: string;
  name: string;
  accountId: string;
  accountName: string;
  currency: string;
  timeZone: string;
  campaignName: string | null;
  /** The ad set an ad runs in (its setup is what an ad comparison reads). */
  adsetId: string | null;
  /** Campaign status (CAMPAIGN_STATUSES) or ad delivery status (AdStatus); null for ad sets and before the first read. */
  status: string | null;
};

const COLUMN = { campaign: sql.raw("campaign_id"), adset: sql.raw("adset_id"), ad: sql.raw("ad_id") } as const;

/** The object's row joined to its tracked ad account, as one select per kind. */
function objectSelect(kind: CompareKind) {
  if (kind === "campaign") {
    return sql`select o.id, o.name, null::text campaign_name, null::text adset_id, o.status, a.id account_id, a.name account_name, a.currency, a.time_zone
      from campaign o join ad_account a on a.id = o.ad_account_id and a.tracked`;
  }
  if (kind === "adset") {
    return sql`select o.id, o.name, c.name campaign_name, o.id adset_id, null::text status, a.id account_id, a.name account_name, a.currency, a.time_zone
      from adset o join ad_account a on a.id = o.ad_account_id and a.tracked left join campaign c on c.id = o.campaign_id`;
  }
  return sql`select o.id, coalesce(o.name, o.id) name, coalesce(c.name, o.campaign_name) campaign_name, o.adset_id, o.status, a.id account_id, a.name account_name, a.currency, a.time_zone
    from ad o join ad_account a on a.id = o.ad_account_id and a.tracked left join campaign c on c.id = o.campaign_id`;
}

type ObjectRow = { id: string; name: string; campaign_name: string | null; adset_id: string | null; status: string | null; account_id: string; account_name: string; currency: string; time_zone: string };
const toObject = (kind: CompareKind, r: ObjectRow): CompareObject => ({
  kind,
  id: r.id,
  name: r.name,
  accountId: r.account_id,
  accountName: r.account_name,
  currency: r.currency,
  timeZone: r.time_zone,
  campaignName: r.campaign_name,
  adsetId: r.adset_id,
  status: r.status,
});

/** One object of a tracked ad account; null when it is unknown, deleted or its account is no longer tracked. */
export async function compareObject(kind: CompareKind, id: string): Promise<CompareObject | null> {
  const { rows } = await db.execute<ObjectRow>(sql`${objectSelect(kind)} where o.id = ${id}`);
  return rows[0] ? toObject(kind, rows[0]) : null;
}

/** What an address compares: the state, by the days where both objects are (the team's while those differ), and the objects. */
export async function comparison(params: Record<string, string | string[] | undefined>, now = new Date()) {
  const { kind, a: idA, b: idB } = parseCompareParams(params, todayIn([], now));
  const [a, b] = await Promise.all([idA ? compareObject(kind, idA) : null, idB ? compareObject(kind, idB) : null]);
  const today = todayIn([a, b].flatMap((o) => (o ? [o.timeZone] : [])), now);
  return { view: parseCompareParams(params, today), today, a, b };
}

export type CompareOption = CompareObject & { spend30: number };
const OPTIONS = 500;

/**
 * What the pickers list for a kind: the tracked accounts' objects with their 30-day spend, most spend first.
 * shortcut: the top 500 by spend go to the browser, the search runs there; search on the server if accounts grow past that.
 */
export async function compareOptions(kind: CompareKind): Promise<CompareOption[]> {
  const { rows } = await db.execute<ObjectRow & { spend30: string }>(sql`
    with s as (select ad_account_id a, ${COLUMN[kind]} k, sum(spend) spend from ad_day where day >= current_date - 29 group by 1, 2)
    select x.*, coalesce(s.spend, 0) spend30 from (${objectSelect(kind)}) x left join s on s.k = x.id and s.a = x.account_id
    order by spend30 desc, x.name limit ${OPTIONS}`);
  return rows.map((r) => ({ ...toObject(kind, r), spend30: Number(r.spend30) }));
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Leads by stage and how fast they were first contacted (feature 009 data). Seconds; null when nobody was contacted. */
export type SideFunnel = { medianFirstContactS: number | null; p75FirstContactS: number | null; within5m: number; within1h: number; within24h: number };
export type SideFigures = { totals: Omit<SideTotals, "reach">; funnel: SideFunnel; days: (DayFigures & { results: number | null })[] };

/** Ad days and leads of one object over a period, and whether its leads are known; reach is read apart (`sideReach`). */
export async function sideFigures(o: CompareObject, p: Period): Promise<SideFigures> {
  const column = COLUMN[o.kind];
  const leadsOf = sql`from lead l join ad_account a on a.id = l.ad_account_id
    where l.ad_account_id = ${o.accountId} and l.${column} = ${o.id} and ${counted} and ${createdOn(sql`a.time_zone`, p.since, p.until)}`;
  const firstContact = sql`extract(epoch from l.first_contact_at - l.created_time)`;
  const campaignOf = { campaign: sql`${o.id}`, adset: sql`(select campaign_id from adset where id = ${o.id})`, ad: sql`(select campaign_id from ad where id = ${o.id})` }[o.kind];
  const [known, gap, goal, days, leads] = await Promise.all([
    knowledgeOf(o.accountId, p),
    gapOf(o.accountId, p),
    db.execute<{ other: boolean }>(sql`select ${otherObjective("g")} other from campaign g where g.id = ${campaignOf}`),
    db.execute<Record<string, string | boolean | null> & { kinds: (string | null)[] | null }>(sql`
      with d as (
        select day, sum(spend) spend, sum(impressions) impressions, sum(clicks) clicks, sum(results) results, array_agg(distinct result_type) filter (where result_type is not null or results > 0) kinds from ad_day
        where ad_account_id = ${o.accountId} and ${column} = ${o.id} and day between ${p.since} and ${p.until} group by 1
      ), le as (
        select (l.created_time at time zone 'UTC' at time zone a.time_zone)::date as day, count(*) leads ${leadsOf} group by 1
      )
      select g.day::date::text as day, d.spend, d.impressions, d.clicks, d.results, d.kinds, le.leads, not exists (select 1 from ad_account a where a.id = ${o.accountId} and ${dayRead(sql`g.day::date`)}) unread
      from generate_series(${p.since}::date, ${p.until}::date, interval '1 day') g(day)
      left join d on d.day = g.day::date left join le on le.day = g.day::date
      order by 1`),
    db.execute<Record<string, string | null>>(sql`
      select count(*) leads,
        count(*) filter (where l.first_contact_at is not null) contacted,
        count(*) filter (where l.meeting_booked_at is not null) meetings,
        count(*) filter (where l.qualified_at is not null) qualified,
        count(*) filter (where l.stage = 'won') won,
        count(*) filter (where l.stage = 'won' and l.value is not null and l.currency = ${o.currency}) won_valued,
        coalesce(sum(l.value) filter (where l.stage = 'won' and l.currency = ${o.currency}), 0) revenue,
        percentile_cont(0.5) within group (order by ${firstContact}) filter (where l.first_contact_at is not null) median_first_contact,
        percentile_cont(0.75) within group (order by ${firstContact}) filter (where l.first_contact_at is not null) p75_first_contact,
        count(*) filter (where ${firstContact} <= 300) within_5m,
        count(*) filter (where ${firstContact} <= 3600) within_1h,
        count(*) filter (where ${firstContact} <= 86400) within_24h
      ${leadsOf}`),
  ]);
  const kindsOf = (rows: typeof days.rows) => [...new Set(rows.flatMap((r) => r.kinds ?? []).map(kindOf))];
  const dayRows = days.rows.map((r) => ({ day: r.day as string, spend: num(r.spend), impressions: num(r.impressions), clicks: num(r.clicks), results: kindsOf([r]).length > 1 ? null : numOrNull(r.results), leads: num(r.leads), ...(r.unread === true && { unread: true as const }) }));
  const [l] = leads.rows;
  const resultKinds = kindsOf(days.rows);
  const results = resultKinds.length < 2 && dayRows.some((d) => d.results !== null) ? dayRows.reduce((s, d) => s + (d.results ?? 0), 0) : null;
  return {
    totals: {
      spend: dayRows.reduce((s, d) => s + d.spend, 0),
      impressions: dayRows.reduce((s, d) => s + d.impressions, 0),
      clicks: dayRows.reduce((s, d) => s + d.clicks, 0),
      results,
      resultKinds,
      leads: num(l.leads),
      contacted: num(l.contacted),
      meetings: num(l.meetings),
      qualified: num(l.qualified),
      won: num(l.won),
      wonValued: num(l.won_valued),
      revenue: num(l.revenue),
      days: dayRows.length,
      ...((known.unknown[o.kind].has(o.id) || known.elsewhere[o.kind].has(o.id)) && { leadsUnknown: true }),
      ...(gap && { partial: gap }),
      ...(goal.rows[0]?.other && { otherGoal: true }),
    },
    funnel: {
      medianFirstContactS: numOrNull(l.median_first_contact),
      p75FirstContactS: numOrNull(l.p75_first_contact),
      within5m: num(l.within_5m),
      within1h: num(l.within_1h),
      within24h: num(l.within_24h),
    },
    days: dayRows,
  };
}

/** How many people the object reached over the period, with the impressions of the same read (`readObject`); null when it is not known. */
export async function sideReach(o: CompareObject, p: Period, memberId: string): Promise<Pick<SideTotals, "reach" | "reachImpressions">> {
  const { figures } = await readObject(memberId, o.accountId, p, o.kind, o.id);
  return { reach: figures?.reach ?? null, reachImpressions: figures?.impressions ?? null };
}

/**
 * Our stored copy of a campaign's setup (objective and budget, as the sync keeps them), shown when Meta cannot be read
 * now; null for ad sets and ads (nothing of their setup is stored).
 */
export async function storedSetup(o: CompareObject): Promise<ObjectSetup | null> {
  if (o.kind !== "campaign") return null;
  const [row] = await db.select({ objective: campaign.objective, daily: campaign.dailyBudget, lifetime: campaign.lifetimeBudget }).from(campaign).where(eq(campaign.id, o.id));
  if (!row) return null;
  const units = (major: string | null) => (major ? majorToMetaAmount(major.replace(/\.0+$/, ""), o.currency) : null);
  return {
    accountId: o.accountId,
    objective: row.objective && /^[A-Z0-9_]{1,64}$/.test(row.objective) ? row.objective : null,
    buyingType: null,
    bidStrategy: null,
    optimizationGoal: null,
    billingEvent: null,
    dailyBudget: units(row.daily),
    lifetimeBudget: units(row.lifetime),
    start: null,
    end: null,
    targeting: null,
  };
}

export type BestAd = { id: string; name: string; spend: number; leads: number; cpl: number | null; hasThumbnail: boolean; known: boolean };

/**
 * The best ads of a campaign or ad set over a period: up to 3 by cost per lead among those for leads of forms that spent and brought one, then
 * by spend to fill the rest; by spend alone, without costs, while days of the period are missing.
 */
export async function bestAds(o: CompareObject, p: Period, n = 3): Promise<BestAd[]> {
  const column = COLUMN[o.kind];
  const [gap, known] = await Promise.all([gapOf(o.accountId, p), knowledgeOf(o.accountId, p)]);
  const ranked = sql`(${gap === null} and for_leads and leads > 0 and spend > 0)`;
  const { rows } = await db.execute<Record<string, string | boolean | null>>(sql`
    with s as (
      select ad_id, sum(spend) spend from ad_day where ad_account_id = ${o.accountId} and ${column} = ${o.id} and day between ${p.since} and ${p.until} group by 1
    ), le as (
      select l.ad_id, count(*) leads from lead l join ad_account a on a.id = l.ad_account_id
      where l.ad_account_id = ${o.accountId} and l.${column} = ${o.id} and ${counted} and l.ad_id is not null
        and ${createdOn(sql`a.time_zone`, p.since, p.until)}
      group by 1
    )
    select * from (select coalesce(s.ad_id, le.ad_id) id, coalesce(ad.name, coalesce(s.ad_id, le.ad_id)) name, coalesce(s.spend, 0) spend, coalesce(le.leads, 0) leads,
      ad.thumbnail is not null has_thumbnail, ad.id is not null known,
      not coalesce(${otherObjective("g")}, false) and not coalesce(s.ad_id, le.ad_id) = any(${sql.param([...known.elsewhere.ad])}::text[]) for_leads
    from s full join le on le.ad_id = s.ad_id left join ad on ad.id = coalesce(s.ad_id, le.ad_id) left join campaign g on g.id = ad.campaign_id) a
    order by ${ranked} desc,
      case when ${ranked} then spend / leads end asc,
      spend desc, 1
    limit ${n}`);
  return rows.map((r) => {
    const spend = num(r.spend);
    const leads = num(r.leads);
    return { id: r.id as string, name: r.name as string, spend, leads, cpl: gap === null && r.for_leads === true && leads > 0 && spend > 0 ? spend / leads : null, hasThumbnail: Boolean(r.has_thumbnail), known: Boolean(r.known) };
  });
}

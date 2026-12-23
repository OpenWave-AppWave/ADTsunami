import { type SQL, sql } from "drizzle-orm";
import { accountTotals, parseAnalysisFilters, type PERIODS } from "@/lib/ad-analysis";
import type { ScoreRules } from "@/lib/ad-score-rules";
import { otherGoal } from "@/lib/ad-goals";
import { verdict, type Verdict, verdictBasis } from "@/lib/ad-verdict";
import { counted, forLeads } from "@/lib/counted";
import { db } from "@/lib/db";
import { majorToMetaAmount } from "@/lib/meta-currency";
import type { Period } from "@/lib/stats";

/**
 * The campaigns view (feature 022): every campaign, ad set and ad of one ad account from our tables, also one that spent
 * nothing, with its switch, budget and the period's figures (counted as `analysisRows` counts them).
 */

export const TREE_LEVELS = ["campaign", "adset", "ad"] as const;
export type TreeLevel = (typeof TREE_LEVELS)[number];
/** null = everything except archived and deleted; `archived` lists both, so nothing that spent is out of reach. */
export const TREE_STATES = ["on", "off", "archived"] as const;
export const TREE_SORTS = ["name", "budget", "spend", "leads", "cpl", "results", "ctr"] as const;
export const TREE_PAGE = 50;

export type TreeFilters = {
  preset: (typeof PERIODS)[number];
  period: Period;
  /** A custom range was asked for but is not one the view can show (the default period applies). */
  rangeInvalid: boolean;
  level: TreeLevel;
  campaign: string | null;
  adset: string | null;
  state: (typeof TREE_STATES)[number] | null;
  q: string | null;
  sort: (typeof TREE_SORTS)[number];
  dir: "asc" | "desc";
  page: number;
};

/** The URL's filters, validated; invalid values fall back to the defaults (30 days, campaigns, most spend first). */
export function parseTreeFilters(params: Record<string, string | string[] | undefined>, today: string): TreeFilters {
  const { preset, period, rangeInvalid, campaign, adset, q, dir, page } = parseAnalysisFilters(params, today, null);
  return {
    preset,
    period,
    rangeInvalid,
    level: TREE_LEVELS.find((l) => l === params.level) ?? "campaign",
    campaign,
    adset,
    state: TREE_STATES.find((s) => s === params.state) ?? null,
    q,
    sort: TREE_SORTS.find((s) => s === params.sort) ?? "spend",
    dir,
    page,
  };
}

/** The filters as a URL query: only what differs from the defaults, in a fixed order (the page number never). */
export function treeQuery(f: TreeFilters): URLSearchParams {
  const custom = f.preset === "custom";
  const values: [string, string | null][] = [
    ["period", f.preset === "30d" ? null : f.preset],
    ["since", custom ? f.period.since : null],
    ["until", custom ? f.period.until : null],
    ["level", f.level === "campaign" ? null : f.level],
    ["campaign", f.campaign],
    ["adset", f.adset],
    ["state", f.state],
    ["q", f.q],
    ["sort", f.sort === "spend" ? null : f.sort],
    ["dir", f.dir === "asc" ? "asc" : null],
  ];
  return new URLSearchParams(values.filter((v): v is [string, string] => v[1] !== null));
}

/** What Meta does with the object now. `parent_off`: its own switch is on, but its campaign or ad set is paused. */
export type Delivery = "active" | "off" | "parent_off" | "review" | "rejected" | "issues" | "archived" | "deleted" | "unknown";

type Named = { id: string; name: string };
export type TreeRow = {
  id: string;
  name: string;
  campaign: Named | null;
  adset: Named | null;
  /** Its own switch; null when unknown or not switchable (archived, deleted). */
  on: boolean | null;
  delivery: Delivery;
  /** Offset units, as ChangeControls takes them; null when it holds no budget of its own. */
  budget: { field: "daily_budget" | "lifetime_budget"; units: string } | null;
  spend: number;
  impressions: number;
  clicks: number;
  ctr: number | null;
  results: number | null;
  resultType: string | null;
  leads: number;
  qualified: number;
  cpl: number | null;
  verdict: Verdict;
  image: "media" | "thumbnail" | null;
  /** Ad sets of a campaign, ads of an ad set (without archived and deleted ones), 0 for an ad. */
  children: number;
};
export type Tree = {
  rows: TreeRow[];
  total: number;
  counts: Record<TreeLevel, number>;
  campaign: Named | null;
  adset: Named | null;
  /**
   * The open scope's whole period (the account's when none is open), whatever the state, search and level. The cost per
   * lead leaves out `otherSpend`, what went to campaigns for something else than leads, and their leads.
   */
  totals: { spend: number; leads: number; cpl: number | null; otherSpend: number; target: number | null };
};

// The columns every level shares: own switch, Meta's effective_status and the switches above (`above_c`, `above_s`).
const OBJECTS: Record<TreeLevel, SQL> = {
  campaign: sql`select c.id, c.name, null::text campaign_id, null::text campaign_name, null::text adset_id, null::text adset_name, c.daily_budget, c.lifetime_budget,
      case when c.status = 'with_issues' then 'active' when c.status <> 'in_process' then c.status end own, upper(c.status) effective, null::text above_c, null::text above_s,
      c.ad_account_id account_id, c.id scope_c, null::text scope_s
    from campaign c`,
  adset: sql`select s.id, s.name, s.campaign_id, coalesce(c.name, s.campaign_id) campaign_name, null::text adset_id, null::text adset_name, s.daily_budget, s.lifetime_budget,
      s.own_status own, s.effective_status effective, c.status above_c, null::text above_s,
      s.ad_account_id account_id, s.campaign_id scope_c, s.id scope_s
    from adset s left join campaign c on c.id = s.campaign_id`,
  ad: sql`select x.id, coalesce(x.name, x.id) name, x.campaign_id, coalesce(c.name, x.campaign_name, x.campaign_id) campaign_name, x.adset_id, coalesce(s.name, x.adset_name, x.adset_id) adset_name,
      null::numeric daily_budget, null::numeric lifetime_budget, x.own_status own, x.effective_status effective, c.status above_c, s.own_status above_s,
      x.ad_account_id account_id, x.campaign_id scope_c, x.adset_id scope_s
    from ad x left join campaign c on c.id = x.campaign_id left join adset s on s.id = x.adset_id`,
};

// The switches above come from our own rows, which a confirmed change updates at once: a CAMPAIGN_PAUSED or ADSET_PAUSED
// read before the parent was resumed counts only while the parent's own state is not known.
const DELIVERY = sql`case
    when o.own = 'deleted' or o.effective = 'DELETED' or o.above_c = 'deleted' or o.above_s = 'deleted' then 'deleted'
    when o.own = 'archived' or o.effective = 'ARCHIVED' or o.above_c = 'archived' or o.above_s = 'archived' then 'archived'
    when o.effective = 'DISAPPROVED' then 'rejected'
    when o.own = 'paused' then 'off'
    when o.own = 'active' and (o.above_c = 'paused' or o.above_s = 'paused' or (o.effective = 'CAMPAIGN_PAUSED' and o.above_c is null) or (o.effective = 'ADSET_PAUSED' and o.above_s is null)) then 'parent_off'
    when o.effective in ('PENDING_REVIEW', 'IN_PROCESS', 'PREAPPROVED') then 'review'
    when o.effective in ('WITH_ISSUES', 'PENDING_BILLING_INFO') then 'issues'
    when o.own = 'active' and o.effective is not null then 'active'
    else 'unknown' end`;

type Scope = { campaign: Named | null; adset: Named | null };

/** The level's objects inside the scope, the search and the state, with their delivery and switch (`on` in SQL is `is_on`). */
function listed(accountId: string, level: TreeLevel, scope: Scope, f: Pick<TreeFilters, "q" | "state">): SQL {
  const like = f.q && `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const state = f.state === "archived" ? sql`delivery in ('archived', 'deleted')` : f.state ? sql`is_on = ${f.state === "on"}` : sql`delivery not in ('archived', 'deleted')`;
  return sql`select * from (
      select r.*, case when r.delivery not in ('archived', 'deleted') then r.own = 'active' end is_on from (
        select o.*, ${DELIVERY} delivery from (${OBJECTS[level]}) o
        where o.account_id = ${accountId}
          ${scope.campaign ? sql`and o.scope_c = ${scope.campaign.id}` : sql``}
          ${scope.adset && level !== "campaign" ? sql`and o.scope_s = ${scope.adset.id}` : sql``}
          ${like ? sql`and o.name ilike ${like}` : sql``}
      ) r
    ) t where ${state}`;
}

/** The open campaign and ad set of the account; null when the URL names one that is not the account's (or not together). */
async function openScope(accountId: string, f: Pick<TreeFilters, "campaign" | "adset">): Promise<Scope | null> {
  if (f.adset) {
    const { rows } = await db.execute<Record<string, string>>(sql`
      select s.id, s.name, s.campaign_id, coalesce(c.name, s.campaign_id) campaign_name from adset s left join campaign c on c.id = s.campaign_id
      where s.id = ${f.adset} and s.ad_account_id = ${accountId} ${f.campaign ? sql`and s.campaign_id = ${f.campaign}` : sql``}`);
    return rows[0] ? { campaign: { id: rows[0].campaign_id, name: rows[0].campaign_name }, adset: { id: rows[0].id, name: rows[0].name } } : null;
  }
  if (!f.campaign) return { campaign: null, adset: null };
  const { rows } = await db.execute<Named>(sql`select id, name from campaign where id = ${f.campaign} and ad_account_id = ${accountId}`);
  return rows[0] ? { campaign: { id: rows[0].id, name: rows[0].name }, adset: null } : null;
}

const SORT: Record<TreeFilters["sort"], SQL> = {
  name: sql`t.name`,
  budget: sql`coalesce(t.daily_budget, t.lifetime_budget)`,
  spend: sql`coalesce(d.spend, 0)`,
  leads: sql`coalesce(l.leads, 0)`,
  cpl: sql`coalesce(d.spend, 0) / nullif(l.leads, 0)`,
  results: sql`d.results`,
  ctr: sql`d.clicks / nullif(d.impressions, 0)`,
};

/** One page of the view (of `limit` rows), the counts of its three tabs, the open scope and its totals. */
export async function adsTree(account: { id: string; timeZone: string; currency: string }, f: TreeFilters, rules: ScoreRules, limit = TREE_PAGE): Promise<Tree> {
  const { since, until } = f.period;
  const [scope, totals] = await Promise.all([openScope(account.id, f), accountTotals(account, f.period)]);
  if (!scope) return { rows: [], total: 0, counts: { campaign: 0, adset: 0, ad: 0 }, campaign: null, adset: null, totals: { spend: 0, leads: 0, cpl: null, otherSpend: 0, target: totals.target } };
  const days = sql`d.ad_account_id = ${account.id} and d.day between ${since} and ${until}`;
  const leads = sql`l.ad_account_id = ${account.id} and ${counted} and (l.created_time at time zone 'UTC' at time zone ${account.timeZone})::date between ${since} and ${until}`;
  const column = sql.raw(`${f.level}_id`);
  const children = (parent: SQL, table: SQL) => sql`select ${parent} k, count(*) n from ${table} where ad_account_id = ${account.id} and coalesce(own_status, '') not in ('archived', 'deleted') group by 1`;
  const childCounts = { campaign: children(sql`campaign_id`, sql`adset`), adset: children(sql`adset_id`, sql`ad`), ad: sql`select null::text k, 0 n` }[f.level];
  const inScope = scope.adset ? sql`adset_id = ${scope.adset.id}` : sql`campaign_id = ${scope.campaign?.id ?? null}`;
  const [page, counts, scoped] = await Promise.all([
    db.execute<Record<string, string | boolean | null>>(sql`
      with t as (${listed(account.id, f.level, scope, f)}), d as (
        select d.${column} k, sum(d.spend) spend, sum(d.impressions) impressions, sum(d.clicks) clicks, sum(d.results) results, max(d.result_type) result_type
        from ad_day d where ${days} group by 1
      ), l as (
        select l.${column} k, count(*) leads, count(*) filter (where l.qualified_at is not null) qualified from lead l where ${leads} group by 1
      ), n as (${childCounts})
      select t.id, t.name, t.campaign_id, t.campaign_name, t.adset_id, t.adset_name, t.is_on, t.delivery, t.daily_budget, t.lifetime_budget,
        d.spend, d.impressions, d.clicks, d.results, d.result_type, l.leads, l.qualified, n.n children, c.objective,
        ${f.level === "ad" ? sql`exists (select 1 from ad_media m where m.ad_id = t.id and m.position = 0) has_media, exists (select 1 from ad x where x.id = t.id and x.thumbnail is not null) has_thumbnail` : sql`false has_media, false has_thumbnail`}
      from t left join d on d.k = t.id left join l on l.k = t.id left join n on n.k = t.id left join campaign c on c.id = coalesce(t.campaign_id, t.id)
      order by ${SORT[f.sort]} ${sql.raw(f.dir)} nulls last, t.name, t.id
      limit ${limit} offset ${(f.page - 1) * limit}`),
    db.execute<Record<TreeLevel, string>>(sql`select ${sql.join(TREE_LEVELS.map((level) => sql`(select count(*) from (${listed(account.id, level, scope, f)}) v) ${sql.raw(level)}`), sql`, `)}`),
    scope.campaign
      ? db.execute<{ spend: string; leads: string; other: boolean }>(sql`
          select (select coalesce(sum(d.spend), 0) from ad_day d where ${days} and d.${inScope}) spend, (select count(*) from lead l where ${leads} and l.${inScope}) leads,
            not ${forLeads("d")} other from (select ${scope.campaign.id}::text campaign_id) d`)
      : null,
  ]);
  const basis = verdictBasis(totals.target, totals.basis);
  const accountCpq = totals.basis.qualified ? totals.basis.spend / totals.basis.qualified : null;
  const shown = scoped ? { spend: Number(scoped.rows[0].spend), leads: Number(scoped.rows[0].leads) } : { spend: totals.spend, leads: totals.leads };
  const bought = scoped ? (scoped.rows[0].other ? { spend: 0, leads: 0 } : shown) : totals.basis;
  const tabs = { campaign: Number(counts.rows[0].campaign), adset: Number(counts.rows[0].adset), ad: Number(counts.rows[0].ad) };
  return {
    rows: page.rows.map((r) => {
      const figures = { spend: Number(r.spend ?? 0), impressions: Number(r.impressions ?? 0), clicks: Number(r.clicks ?? 0), leads: Number(r.leads ?? 0), qualified: Number(r.qualified ?? 0) };
      const major = (r.daily_budget ?? r.lifetime_budget) as string | null;
      // Stored with two decimals, which a currency without them does not take.
      const units = major && majorToMetaAmount(major.replace(/\.0+$/, ""), account.currency);
      return {
        id: r.id as string,
        name: r.name as string,
        campaign: r.campaign_id ? { id: r.campaign_id as string, name: r.campaign_name as string } : null,
        adset: r.adset_id ? { id: r.adset_id as string, name: r.adset_name as string } : null,
        on: r.is_on as boolean | null,
        delivery: r.delivery as Delivery,
        budget: units ? { field: r.daily_budget ? "daily_budget" : "lifetime_budget", units: units.toString() } : null,
        ...figures,
        ctr: figures.impressions ? figures.clicks / figures.impressions : null,
        results: r.results === null ? null : Number(r.results),
        resultType: r.result_type as string | null,
        cpl: figures.leads ? figures.spend / figures.leads : null,
        verdict: verdict({ ...figures, otherGoal: otherGoal(r.objective as string | null) }, basis, accountCpq, rules),
        image: r.has_media ? "media" : r.has_thumbnail ? "thumbnail" : null,
        children: Number(r.children ?? 0),
      };
    }),
    total: tabs[f.level],
    counts: tabs,
    ...scope,
    totals: { ...shown, cpl: bought.leads ? bought.spend / bought.leads : null, otherSpend: shown.spend - bought.spend, target: totals.target },
  };
}

import { type SQL, sql } from "drizzle-orm";
import type { PeriodFigures } from "@/db/schema";
import { DAY_SUMS, judgingOf, LEAD_SUMS, FORMATS, parseAnalysisFilters, type PERIODS, type Ratio, RATIOS, ratiosOf, type Sums, sumsOf, videoAds, wonAmounts } from "@/lib/ad-analysis";
import type { Gap } from "@/lib/ad-backfill";
import type { ScoreRules } from "@/lib/ad-score-rules";
import { renewedIn } from "@/lib/ad-scores";
import { ownBasis, verdict, type Verdict } from "@/lib/ad-verdict";
import { counted, createdOn, forLeads, otherObjective } from "@/lib/counted";
import { db, foldedLike } from "@/lib/db";
import { leadsOf as knowledgeOf, type LeadsUnread } from "@/lib/lead-access";
import { majorToMetaAmount } from "@/lib/meta-currency";
import { type PeriodReads, periodSums } from "@/lib/period-figures";
import { type Cell, cellsOf, type CompareNote, compareNote, delta, type Period, previousPeriod, scopePeriod, tells } from "@/lib/stats";
import { FIGURE_KEYS, type FigureKey, TREE_VIEWS, type TreeView } from "@/lib/tree-stats";

/**
 * The campaigns view (feature 022): every campaign, ad set and ad of one ad account from our tables, also one that spent
 * nothing, with its switch, budget and the period's figures (counted as `analysisRows` counts them).
 */

export const TREE_LEVELS = ["campaign", "adset", "ad"] as const;
export type TreeLevel = (typeof TREE_LEVELS)[number];
/** null = everything except archived and deleted; `archived` lists both, so nothing that spent is out of reach. */
export const TREE_STATES = ["on", "off", "archived"] as const;
export const TREE_SORTS = ["name", "budget", ...FIGURE_KEYS] as const satisfies ("name" | "budget" | FigureKey)[];
export const TREE_PAGE = 50;
/** The most rows one CSV of the view holds; more are refused, never left out. */
export const EXPORT_MAX = 10_000;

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
  view: TreeView;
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
    view: TREE_VIEWS.find((v) => v === params.view) ?? "table",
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
    ["view", f.view === "cards" ? "cards" : null],
  ];
  return new URLSearchParams(values.filter((v): v is [string, string] => v[1] !== null));
}

/** What Meta does with the object now. `parent_off`: its own switch is on, but its campaign or ad set is paused. */
export type Delivery = "active" | "off" | "parent_off" | "review" | "rejected" | "issues" | "archived" | "deleted" | "unknown";

type Named = { id: string; name: string };
type Image = "media" | "thumbnail" | null;
export type Creative = Named & { image: Image };
/** The main figures of the period of the same length right before, up to the same hour (`cellsOf`); a cost only with leads. */
type Before = { spend: number; leads: number; cpl: number | null };
/** Each main figure against it, as `delta` says it. */
type Change = Record<keyof Before, ReturnType<typeof delta>>;
type Figures = Sums & Record<Ratio, number | null> & {
  /** Null while days of this period or of the one before are missing: figures of some days would say nothing. */
  before: Before | null;
  /** Null then as well; each of its figures null where it cannot be told (`tells`). */
  change: Change | null;
};
export type TreeRow = Figures & {
  id: string;
  name: string;
  campaign: Named | null;
  adset: Named | null;
  /** Its own switch; null when unknown or not switchable (archived, deleted). */
  on: boolean | null;
  delivery: Delivery;
  /** An ad whose ad set or campaign is off, whatever its own switch says. */
  aboveOff: boolean;
  /** Offset units, as ChangeControls takes them; null when it holds no budget of its own. */
  budget: { field: "daily_budget" | "lifetime_budget"; units: string } | null;
  resultType: string | null;
  /** The most a lead of its campaign may cost, where a member set it: judged by instead of the account's target. */
  maxCpl: number | null;
  verdict: Verdict;
  /** An ad's own picture and format. */
  image: Image;
  format: "image" | "video" | "carousel" | "other" | null;
  /** The best spending ads of a campaign or an ad set, for its card. */
  creatives: Creative[];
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
   * The open scope's whole period (the account's when none is open), whatever the state, search and level. What a lead,
   * a qualified and a won one cost leaves out `otherSpend`, what went to campaigns for something else than leads, and
   * their leads; its target (`maxCpl`: the open campaign's own) is null while leads are missing and it is over it. Results of more than one kind do not add up and stay null.
   */
  totals: Figures & { otherSpend: number; target: number | null; maxCpl: number | null };
  /** Which days of the period are missing. Costs of leads, verdicts, changes, purchases, outbound clicks, ROAS and the total of people are not known then. */
  gap: Gap | null;
  /** What there is to say of the changes. */
  note: CompareNote | null;
  /** Why the leads of some ads are not known: no row that holds one is judged by those that may be missing. */
  unread: LeadsUnread | null;
  /**
   * The same of the listed rows, all pages of them; null without any. What does not add up is Meta's row of the scope,
   * unknown in a searched or filtered list and while the list leaves out something that was shown (an archived campaign).
   */
  listed: (Sums & Record<Ratio, number | null> & { maxCpl: null }) | null;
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

const ABOVE_OFF = sql`coalesce(o.above_c = 'paused', o.effective = 'CAMPAIGN_PAUSED', false) or coalesce(o.above_s = 'paused', o.effective = 'ADSET_PAUSED', false)`;

const orNull = (v: string | null) => (v === null ? null : Number(v));
type Scope = { campaign: Named | null; adset: Named | null; maxCpl: number | null };

/** The level's objects inside the scope, the search and the state, with their delivery and switch (`on` in SQL is `is_on`). */
function listed(accountId: string, level: TreeLevel, scope: Scope, f: Pick<TreeFilters, "q" | "state">): SQL {
  const state = f.state === "archived" ? sql`delivery in ('archived', 'deleted')` : f.state ? sql`is_on = ${f.state === "on"}` : sql`delivery not in ('archived', 'deleted')`;
  return sql`select * from (
      select r.*, case when r.delivery not in ('archived', 'deleted') then r.own = 'active' end is_on from (
        select o.*, ${ABOVE_OFF} above_off, ${DELIVERY} delivery from (${OBJECTS[level]}) o
        where o.account_id = ${accountId}
          ${scope.campaign ? sql`and o.scope_c = ${scope.campaign.id}` : sql``}
          ${scope.adset && level !== "campaign" ? sql`and o.scope_s = ${scope.adset.id}` : sql``}
          ${f.q ? sql`and ${foldedLike(sql`o.name`, f.q)}` : sql``}
      ) r
    ) t where ${state}`;
}

/** Ads Meta rejected, with neither them nor anything above them switched off. */
export async function rejectedAds(accountId: string): Promise<{ id: string; name: string; campaign: string | null }[]> {
  const { rows } = await db.execute<{ id: string; name: string; campaign: string | null }>(sql`
    select r.id, r.name, r.campaign_name campaign from (${listed(accountId, "ad", { campaign: null, adset: null, maxCpl: null }, { q: null, state: null })}) r
    where r.delivery = 'rejected' and r.own is distinct from 'paused' and r.above_c is distinct from 'paused' and r.above_s is distinct from 'paused' order by r.name, r.id`);
  return rows;
}

/** The open campaign and ad set of the account; null when the URL names one that is not the account's (or not together). */
async function openScope(accountId: string, f: Pick<TreeFilters, "campaign" | "adset">): Promise<Scope | null> {
  if (f.adset) {
    const { rows } = await db.execute<Record<string, string>>(sql`
      select s.id, s.name, s.campaign_id, coalesce(c.name, s.campaign_id) campaign_name, (select g.max_cpl from campaign_goal g where g.campaign_id = s.campaign_id) max_cpl from adset s left join campaign c on c.id = s.campaign_id
      where s.id = ${f.adset} and s.ad_account_id = ${accountId} ${f.campaign ? sql`and s.campaign_id = ${f.campaign}` : sql``}`);
    return rows[0] ? { campaign: { id: rows[0].campaign_id, name: rows[0].campaign_name }, adset: { id: rows[0].id, name: rows[0].name }, maxCpl: orNull(rows[0].max_cpl) } : null;
  }
  if (!f.campaign) return { campaign: null, adset: null, maxCpl: null };
  const { rows } = await db.execute<Record<string, string>>(sql`select id, name, (select g.max_cpl from campaign_goal g where g.campaign_id = campaign.id) max_cpl from campaign where id = ${f.campaign} and ad_account_id = ${accountId}`);
  return rows[0] ? { campaign: { id: rows[0].id, name: rows[0].name }, adset: null, maxCpl: orNull(rows[0].max_cpl) } : null;
}

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const PERIOD_KEYS = Object.keys(periodSums(undefined)) as (keyof ReturnType<typeof periodSums>)[];
const SUM_KEYS = (Object.keys(sumsOf({})) as (keyof Sums)[]).filter((key) => !(PERIOD_KEYS as string[]).includes(key));
// Days that did not say, counted so that `sumsOf` takes no part of a period for all of it.
const UNKNOWN = ["outbound_unknown", "purchases_unknown", "purchase_value_unknown"];
// Without a day or a lead these are 0, the others unknown (as `sumsOf` reads them).
const ZERO: (keyof Sums)[] = ["spend", "impressions", "clicks", "leads", "qualified", "won"];
const LEAD_KEYS = ["leads", "qualified", "won"] as const satisfies (keyof Sums)[];
const columns = (list: string[]) => sql.raw(list.join(", "));

/** A sum as `sumsOf` reads it, where that is more than the column. */
const READ_AS: Partial<Record<keyof Sums, string>> = {
  outboundClicks: "case when f.outbound_unknown = 0 then f.outbound_clicks end",
  results: "case when not f.mixed then f.results end",
  purchases: "case when f.purchases_unknown = 0 then nullif(f.purchases, 0) end",
  purchaseValue: "case when f.purchases_unknown = 0 and f.purchase_value_unknown = 0 and f.purchases > 0 then f.purchase_value end",
  revenue: "case when f.won = 0 then 0 else f.revenue end",
};
const columnOf = (key: keyof Sums) => `(${READ_AS[key] ?? `f.${snake(key)}`})`;

/** What a period with missing days would show as if it were all of it. */
const OF_ALL_DAYS: TreeFilters["sort"][] = ["outboundClicks", "purchases", "purchaseValue", "roasMeta", "roasLeads", "cpl", "costPerQualified", "cac"];
/** What only says something of leads of forms. */
const OF_LEADS: TreeFilters["sort"][] = ["roasLeads", "cpl", "costPerQualified", "cac"];

function orderBy(sort: TreeFilters["sort"], whole: boolean): SQL {
  if (!whole && OF_ALL_DAYS.includes(sort)) return sql`null::numeric`;
  if (sort === "name") return sql`f.name`;
  if (sort === "budget") return sql`coalesce(f.daily_budget, f.lifetime_budget)`;
  if (sort === "maxCpl") return sql`f.max_cpl`;
  if (!(sort in RATIOS)) return sql.raw(columnOf(sort as keyof Sums));
  const [amount, by] = RATIOS[sort as Ratio];
  const ratio = `${columnOf(amount)}::numeric / nullif(${columnOf(by)}, 0)`;
  return sql.raw(OF_LEADS.includes(sort) ? `case when f.for_leads${sort === "roasLeads" ? " and not f.leads_unread" : ""} then ${ratio} end` : ratio);
}

/**
 * Totals of many campaigns: `bought_` columns hold what leads were bought with; `people` is Meta's own row of all of it, the only total of what does not add up; `whole`: no day is missing.
 */
function totalled(r: Record<string, unknown>, { prefix = "", people, leadsUnread = false, whole = true }: { prefix?: string; people?: PeriodFigures; leadsUnread?: boolean; whole?: boolean } = {}) {
  const all = sumsOf(r, prefix, whole);
  const sums = { ...all, ...periodSums(people) };
  const bought = sumsOf(r, `${prefix}bought_`);
  const { cpl, costPerQualified, cac, roasLeads } = ratiosOf(bought, { cost: !whole, roas: leadsUnread });
  return { sums: { ...sums, ...ratiosOf(sums), cpl, costPerQualified, cac, roasLeads }, otherSpend: all.spend - bought.spend };
}

const imageOf = (r: Record<string, unknown>): Image => (r.has_media ? "media" : r.has_thumbnail ? "thumbnail" : null);
const hasImage = (id: SQL) => sql`exists (select 1 from ad_media m where m.ad_id = ${id} and m.position = 0) has_media, exists (select 1 from ad y where y.id = ${id} and y.thumbnail is not null) has_thumbnail`;

/** Up to four ads of each parent, most spend first. */
async function bestAds(column: SQL, parents: string[], days: SQL): Promise<Map<string, Creative[]>> {
  const best = new Map<string, Creative[]>();
  if (!parents.length) return best;
  const ids = sql.join(parents.map((id) => sql`${id}`), sql`, `);
  const { rows } = await db.execute<Record<string, string | boolean>>(sql`
    select r.k, r.id, r.name, ${hasImage(sql`r.id`)} from (
      select x.${column} k, x.id, coalesce(x.name, x.id) name, row_number() over (partition by x.${column} order by s.spend desc nulls last, x.id) n
      from ad x left join (select d.ad_id, sum(d.spend) spend from ad_day d where ${days} group by 1) s on s.ad_id = x.id
      where x.${column} in (${ids})
    ) r where r.n <= 4 order by r.k, r.n`);
  for (const r of rows) best.set(r.k as string, [...(best.get(r.k as string) ?? []), { id: r.id as string, name: r.name as string, image: imageOf(r) }]);
  return best;
}

/**
 * One page of the view (of `limit` rows), the counts of its three tabs, the open scope and its totals. `period`: what was
 * read of the levels `periodLevels` names; without it those figures are unknown.
 */
export async function adsTree(account: { id: string; timeZone: string; currency: string }, f: TreeFilters, rules: ScoreRules, limit = TREE_PAGE, period: PeriodReads = {}, at = new Date()): Promise<Tree> {
  const earlier = previousPeriod(f.period);
  const daysOf = (p: Period) => sql`d.ad_account_id = ${account.id} and d.day between ${p.since} and ${p.until}`;
  const leadsOf = (p: Period) => sql`l.ad_account_id = ${account.id} and ${counted} and ${createdOn(account.timeZone, p.since, p.until)}`;
  const sp = await scopePeriod({ kind: "account", id: account.id }, f.period, at);
  const [known, cells] = await Promise.all([knowledgeOf(account.id, f.period, { now: at, earlier: earlier.since }), sp.same.length ? cellsOf(sp, { of: "before" }) : []]);
  const [scope, judging] = await Promise.all([openScope(account.id, f), judgingOf(account, f.period, known, at)]);
  const { gap } = judging;
  const whole = gap === null;
  const comparable = sp.same.length > 0;
  const { unread } = known;
  if (!scope) return { rows: [], total: 0, counts: { campaign: 0, adset: 0, ad: 0 }, campaign: null, adset: null, totals: { ...totalled({}).sums, before: null, change: null, otherSpend: 0, target: judging.target, maxCpl: null }, gap, note: null, unread, listed: null };
  const elsewhere = [...known.elsewhere.ad];
  /** Its figures against those of the cells before; `unread`: leads of it may be missing now. */
  const against = (now: Before, own: Cell[], unread: boolean) => {
    if (!comparable) return { before: null, change: null };
    const bought = own.filter((c) => !c.otherGoal && !known.sinceEarlier.elsewhere.has(c.ad ?? ""));
    const sum = (of: Cell[], key: "spend" | "leads") => Math.round(of.reduce((all, c) => all + c[key], 0) * 1e6) / 1e6;
    const before: Before = { spend: sum(own, "spend"), leads: sum(own, "leads"), cpl: sum(bought, "leads") ? sum(bought, "spend") / sum(bought, "leads") : null };
    const can = tells(sp.runs, !unread && !own.some((c) => known.sinceEarlier.unknown.has(c.ad ?? "")));
    const told = (can: boolean, key: keyof Before) => (can ? delta(now[key], before[key]) : null);
    return { before, change: { spend: told(can.days, "spend"), leads: told(can.leads, "leads"), cpl: told(can.costs, "cpl") } };
  };

  const column = sql.raw(`${f.level}_id`);
  const children = (parent: SQL, table: SQL) => sql`select ${parent} k, count(*) n from ${table} where ad_account_id = ${account.id} and coalesce(own_status, '') not in ('archived', 'deleted') group by 1`;
  const childCounts = { campaign: children(sql`campaign_id`, sql`adset`), adset: children(sql`adset_id`, sql`ad`), ad: sql`select null::text k, 0 n` }[f.level];
  const inScope = (alias: "d" | "l") => (scope.adset ? sql` and ${sql.raw(alias)}.adset_id = ${scope.adset.id}` : scope.campaign ? sql` and ${sql.raw(alias)}.campaign_id = ${scope.campaign.id}` : sql``);
  const people = scope.adset ? period.adset?.[scope.adset.id] : scope.campaign ? period.campaign?.[scope.campaign.id] : period.account?.[account.id];
  // The campaign of an open ad set shows the figures of that ad set alone, as its days and leads do.
  const own = scope.adset && scope.campaign && f.level === "campaign" ? { [scope.campaign.id]: people } : (period[f.level] ?? {});
  // With leads missing a cost is at most what it says: under the target it is, over it nobody knows.
  const inside = scope.adset ? known.unknown.adset.has(scope.adset.id) : scope.campaign ? known.unknown.campaign.has(scope.campaign.id) : unread !== null;
  const scopeTotals = async () =>
    totalled(
      (
        await db.execute(sql`
          with ${videoAds(account.id)}
          select * from (
            select ${DAY_SUMS}, sum(d.spend) filter (where ${forLeads("d", elsewhere)}) bought_spend
            from ad_day d left join v on v.id = d.ad_id where ${daysOf(f.period)}${inScope("d")}
          ) a, (
            select ${LEAD_SUMS}, count(*) filter (where ${forLeads("l", elsewhere)}) bought_leads, count(*) filter (where l.qualified_at is not null and ${forLeads("l", elsewhere)}) bought_qualified,
              count(*) filter (where l.stage = 'won' and ${forLeads("l", elsewhere)}) bought_won,
              ${wonAmounts(forLeads("l", elsewhere))} bought_revenue
            from lead l where ${leadsOf(f.period)}${inScope("l")}
          ) b`)
      ).rows[0],
      { people, leadsUnread: inside, whole },
    );
  const before = cells.filter((c) => (scope.adset ? c.adset === scope.adset.id : !scope.campaign || c.campaign === scope.campaign.id));
  const cellsBefore = Map.groupBy(before, (c) => c[f.level]);
  const [page, counts, now, renewed] = await Promise.all([
    db.execute<Record<string, string | boolean | null>>(sql`
      with ${videoAds(account.id)}, t as (${listed(account.id, f.level, scope, f)}), s as (
        select d.${column} k, ${DAY_SUMS} from ad_day d left join v on v.id = d.ad_id where ${daysOf(f.period)}${inScope("d")} group by 1
      ), p as (
        select l.${column} k, ${LEAD_SUMS} from lead l where ${leadsOf(f.period)}${inScope("l")} group by 1
      ), n as (${childCounts}), u as (
        select e.key k, ${sql.join(PERIOD_KEYS.map((key) => sql`(e.value->>${sql.raw(`'${key}'`)})::numeric ${sql.raw(snake(key))}`), sql`, `)}
        from jsonb_each(${JSON.stringify(Object.fromEntries(Object.entries(own).map(([id, p]) => [id, periodSums(p)])))}::jsonb) e
      ), f as (
        select t.id, t.name, t.campaign_id, t.campaign_name, t.adset_id, t.adset_name, t.is_on, t.delivery, t.above_off, t.daily_budget, t.lifetime_budget, n.n children, s.result_type, cg.max_cpl,
          ${columns(SUM_KEYS.map((key) => `${ZERO.includes(key) ? `coalesce(${snake(key)}, 0)` : snake(key)} ${snake(key)}`))},
          ${columns(UNKNOWN.map((key) => `coalesce(${key}, 0) ${key}`))}, coalesce(mixed, false) mixed, ${columns(PERIOD_KEYS.map(snake))}, coalesce(t.id = any(${sql.param([...known.unknown[f.level]])}::text[]), false) leads_unread,
          not coalesce(${otherObjective("c")}, false) and not coalesce(t.id = any(${sql.param([...known.elsewhere[f.level]])}::text[]), false) for_leads
        from t left join campaign c on c.id = coalesce(t.campaign_id, t.id) left join campaign_goal cg on cg.campaign_id = c.id left join s on s.k = t.id left join p on p.k = t.id left join n on n.k = t.id left join u on u.k = t.id
      )
      select g.*, ${f.level === "ad" ? sql`(select y.creative->>'format' from ad y where y.id = g.id) format, ${hasImage(sql`g.id`)}` : sql`null format, false has_media, false has_thumbnail`}
      from (
        select f.*, a.*, row_number() over (order by ${orderBy(f.sort, whole)} ${sql.raw(f.dir)} nulls last, f.name, f.id) n
        from f, (
          select ${columns(SUM_KEYS.map((key) => `sum(${snake(key)}) all_${snake(key)}`))}, bool_or(mixed) or min(result_type) <> max(result_type) all_mixed, bool_or(leads_unread) all_leads_unread,
            ${columns(UNKNOWN.map((key) => `sum(${key}) all_${key}`))},
            ${columns((["spend", ...LEAD_KEYS, "revenue"] as const).map((key) => `sum(${key}) filter (where for_leads) all_bought_${key}`))}
          from f
        ) a
        order by n limit ${limit} offset ${(f.page - 1) * limit}
      ) g order by g.n`),
    db.execute<Record<TreeLevel, string>>(sql`select ${sql.join(TREE_LEVELS.map((level) => sql`(select count(*) from (${listed(account.id, level, scope, f)}) v) ${sql.raw(level)}`), sql`, `)}`),
    scopeTotals(),
    f.level === "ad" ? renewedIn(account, f.period, true) : null,
  ]);
  // Meta's row holds everything of the scope; a list that leaves out what was shown (archived, deleted) has other sums.
  const covers = whole && !f.q && !f.state && Number(page.rows[0]?.all_impressions ?? 0) === now.sums.impressions;
  const creatives = f.view === "cards" && f.level !== "ad" ? await bestAds(column, page.rows.map((r) => r.id as string), daysOf(f.period)) : null;
  const wanted = scope.maxCpl ?? judging.target;
  const target = inside && !(now.sums.cpl !== null && wanted !== null && now.sums.cpl <= wanted) ? null : wanted;
  const compared = against(now.sums, before, inside);
  const tabs = { campaign: Number(counts.rows[0].campaign), adset: Number(counts.rows[0].adset), ad: Number(counts.rows[0].ad) };
  return {
    rows: page.rows.map((r) => {
      const sums = sumsOf(r, "", whole);
      const leadsUnread = r.leads_unread === true;
      const figures = { ...sums, ...ratiosOf(sums, { cost: r.for_leads === false || !whole, roas: leadsUnread }) };
      const major = (r.daily_budget ?? r.lifetime_budget) as string | null;
      // Stored with two decimals, which a currency without them does not take.
      const own = orNull(r.max_cpl as string | null);
      const units = major && majorToMetaAmount(major.replace(/\.0+$/, ""), account.currency);
      return {
        id: r.id as string,
        name: r.name as string,
        campaign: r.campaign_id ? { id: r.campaign_id as string, name: r.campaign_name as string } : null,
        adset: r.adset_id ? { id: r.adset_id as string, name: r.adset_name as string } : null,
        on: r.is_on as boolean | null,
        delivery: r.delivery as Delivery,
        aboveOff: f.level === "ad" && r.above_off === true,
        budget: units ? { field: r.daily_budget ? "daily_budget" : "lifetime_budget", units: units.toString() } : null,
        ...figures,
        ...against(figures, cellsBefore.get(r.id as string) ?? [], leadsUnread),
        resultType: r.result_type as string | null,
        maxCpl: own,
        verdict: verdict({ ...figures, otherGoal: r.for_leads === false, leadsUnread, changedOn: renewed?.get(r.id as string), daysMissing: !whole }, ownBasis(own, judging.basis), judging.accountCpq, rules),
        image: imageOf(r),
        format: f.level === "ad" && r.format ? (FORMATS.find((v) => v === r.format) ?? "other") : null,
        creatives: creatives?.get(r.id as string) ?? [],
        children: Number(r.children ?? 0),
      };
    }),
    total: tabs[f.level],
    counts: tabs,
    campaign: scope.campaign,
    adset: scope.adset,
    totals: { ...now.sums, ...compared, otherSpend: now.otherSpend, target, maxCpl: scope.maxCpl },
    gap,
    note: whole ? compareNote(compared.before, sp.runs) : null,
    unread,
    listed: page.rows[0] ? { ...totalled(page.rows[0], { prefix: "all_", people: covers ? people : undefined, leadsUnread: page.rows[0].all_leads_unread === true, whole }).sums, maxCpl: null } : null,
  };
}

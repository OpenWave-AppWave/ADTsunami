import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { ad, adAccount, adset, campaign } from "@/db/schema";
import { dayRead, gapsIn, type MissingDays, periodGap } from "@/lib/ad-backfill";
import { counted, createdOn, otherObjective } from "@/lib/counted";
import { db } from "@/lib/db";
import { leadKnowledge, type LeadKnowledge, type LeadsUnread } from "@/lib/lead-access";
import { addDays, DEFAULT_TEAM_TIME_ZONE, localTime } from "@/lib/report-period";

/** Which ad accounts the panel adds up: one account, or every tracked account in one currency (never mixed). */
export type Scope = { kind: "account"; id: string } | { kind: "currency"; currency: string };
export type Period = { since: string; until: string };
export const LEVELS = ["campaign", "adset", "ad", "creative"] as const;
export type Level = (typeof LEVELS)[number];
const MAX_DAYS = 366;

const day = z.iso.date();

/** Scope, period and options from the URL, validated (SR-001); null when the scope names nothing we track. `today`: where the scope is. */
export async function parseStatsParams(params: Record<string, string | string[] | undefined>, now = new Date()) {
  const get = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : undefined);
  const scopes = await statsScopes();
  const scope = parseScope(scopes, get("scope"));
  const today = scopeToday(scopes, scope, now);
  const preset = get("period") ?? "30d";
  let period = presetPeriod(preset, today);
  const since = day.safeParse(get("since"));
  const until = day.safeParse(get("until"));
  // Postgres has no year 0: dates before 2000 are refused like any other broken range.
  if (preset === "custom" && since.success && until.success && "2000-01-01" <= since.data && since.data <= until.data && daysBetween(since.data, until.data) < MAX_DAYS) period = { since: since.data, until: until.data };
  const level = (LEVELS as readonly string[]).includes(get("level") ?? "") ? (get("level") as Level) : "campaign";
  return { scopes, scope, today, preset, period, level, includeOrganic: get("organic") === "1", sort: get("sort") ?? "spend", dir: get("dir") === "asc" ? ("asc" as const) : ("desc" as const) };
}

/** The URL's `scope` when it names a tracked account or currency, else the currency with the most spend; null when nothing is tracked. */
export function parseScope(scopes: StatsScopes, param: string | undefined): Scope | null {
  if (param?.startsWith("account:") && scopes.accounts.some((a) => a.id === param.slice(8))) return { kind: "account", id: param.slice(8) };
  if (param?.startsWith("currency:") && scopes.currencies.some((c) => c.currency === param.slice(9))) return { kind: "currency", currency: param.slice(9) };
  return scopes.currencies[0] ? { kind: "currency", currency: scopes.currencies[0].currency } : null;
}

/** The day it is in these time zones when they agree on it (one ad account always does), else in the team's. */
export function todayIn(timeZones: string[], now = new Date()): string {
  const days = new Set(timeZones.map((zone) => localTime(now, zone).date));
  return days.size === 1 ? [...days][0] : localTime(now, DEFAULT_TEAM_TIME_ZONE).date;
}

/** Today for a scope's periods. */
export const scopeToday = (scopes: StatsScopes, scope: Scope | null, now?: Date) =>
  todayIn(scopes.accounts.filter((a) => (scope?.kind === "account" ? a.id === scope.id : a.currency === scope?.currency)).map((a) => a.timeZone), now);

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
    .select({ id: adAccount.id, name: adAccount.name, currency: adAccount.currency, timeZone: adAccount.timeZone, spend: sql<string>`coalesce((select sum(spend) from campaign_day d where d.ad_account_id = ${adAccount.id} and d.day >= current_date - 29), 0)` })
    .from(adAccount)
    .where(eq(adAccount.tracked, true))
    .orderBy(desc(sql`5`), adAccount.name);
  const byCurrency = new Map<string, number>();
  for (const a of accounts) byCurrency.set(a.currency, (byCurrency.get(a.currency) ?? 0) + Number(a.spend));
  const currencies = [...byCurrency.entries()].sort((a, b) => b[1] - a[1]).map(([currency]) => ({ currency }));
  return { accounts, currencies };
}

type Account = { id: string; name: string; currency: string; timeZone: string; storedSince: string | null; lastSyncedAt: Date | null };
/** Whether a period runs into today, so the one before is counted up to the same hour: `short` of a week, only its leads are, because a part of a day's spend is too rough to be held against. */
export type Runs = "over" | "today" | "short";
export const runsInto = ({ since, until }: Period, running: boolean): Runs => (!running ? "over" : daysBetween(since, until) + 1 < 7 ? "short" : "today");

/** A scope over a period: which of its accounts the figures are of, and which of those have the period before as well. */
export type ScopePeriod = {
  scope: Scope;
  period: Period;
  now: Date;
  currency: string;
  /** Those with every day of the period; all of them while none has: then costs are not known, and spend is only what was read. */
  accounts: Account[];
  whole: boolean;
  /** Left out, because days of the period are missing (of all accounts while `whole` is false). */
  missing: MissingDays[];
  /** Those of `accounts` whose period before is whole too: a change compares the same accounts on both sides. */
  same: Account[];
  runs: Runs;
};
export async function scopePeriod(scope: Scope, period: Period, now = new Date()): Promise<ScopePeriod> {
  const all = await db
    .select({ id: adAccount.id, name: adAccount.name, currency: adAccount.currency, timeZone: adAccount.timeZone, storedSince: adAccount.storedSince, lastSyncedAt: adAccount.lastSyncedAt })
    .from(adAccount)
    .where(scope.kind === "account" ? eq(adAccount.id, scope.id) : and(eq(adAccount.tracked, true), eq(adAccount.currency, scope.currency)))
    .orderBy(adAccount.name);
  const known = all.filter((a) => periodGap(a, period, now) === null);
  const whole = known.length > 0;
  const accounts = whole ? known : all;
  const same = known.filter((a) => periodGap(a, previousPeriod(period), now) === null);
  const running = accounts.some((a) => period.until >= clock(now, a.timeZone).day);
  return { scope, period, now, currency: scope.kind === "currency" ? scope.currency : (all[0]?.currency ?? ""), accounts, whole, missing: gapsIn(all, period, now), same, runs: runsInto(period, running) };
}

/** The local day and how much of it has gone at `at`. */
export function clock(at: Date, timeZone: string) {
  const [day, time] = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium" }).format(at).split(" ");
  const [h, m, s] = time.split(":").map(Number);
  return { day, gone: (h * 3600 + m * 60 + s) / 86_400 };
}

const DAY_COUNTS = ["spend", "impressions", "clicks", "linkClicks", "linksUnknown"] as const;
const LEAD_COUNTS = ["leads", "contacted", "meetings", "noShows", "qualified", "inCrm", "won", "wonValued", "revenue", "unreachable", "disqualified", "lost", "otherCurrencyValues"] as const;
type Counts = Record<(typeof DAY_COUNTS)[number] | (typeof LEAD_COUNTS)[number], number>;
/** What one ad did and brought in the period (`now`) or the one before. No account: an organic lead. `otherGoal`: its campaign is for something else than leads. */
export type Cell = { account: string | null; campaign: string | null; adset: string | null; ad: string | null; now: boolean; otherGoal: boolean } & Counts;
const NO_COUNTS = Object.fromEntries([...DAY_COUNTS, ...LEAD_COUNTS].map((key) => [key, 0])) as Counts;

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const list = (values: string[]) => sql`${sql.param(values)}::text[]`;

/** The period, the one before it, or both. */
type CellOptions = { of?: "now" | "before" | "both"; organic?: boolean };
const daysOf = (p: Period, of: CellOptions["of"]): Period => (of === "before" ? previousPeriod(p) : of === "both" ? { since: previousPeriod(p).since, until: p.until } : p);

/**
 * Leads (`l`) of the period and of the one before it, up to the same hour of the clock where the ad account is; `had`
 * says what had happened to one by then: the leads before had a whole period more to get anywhere, and every newer one would look worse.
 */
function leadsIn(ids: string[], currency: string, p: Period, now: Date, { of = "now", organic = false }: CellOptions = {}) {
  const { since, until } = daysOf(p, of);
  const length = daysBetween(p.since, p.until) + 1;
  const then = (zone: SQL) => sql`((${now.toISOString()}::timestamptz at time zone ${zone}) - ${length}::int * interval '1 day') at time zone ${zone} at time zone 'UTC'`;
  // Organic leads have no ad account: their days are the team's.
  const team = sql`${DEFAULT_TEAM_TIME_ZONE}::text`;
  return sql`(
      select l.*, (l.created_time at time zone 'UTC' at time zone a.time_zone)::date >= ${p.since}::date is_now, a.then, a.currency = l.currency own_currency
      from lead l join (
        select id, time_zone, currency, ${then(sql`time_zone`)} "then" from ad_account where id = any(${list(ids)})
        ${organic ? sql`union all select null, ${team}, ${currency}, ${then(team)}` : sql``}
      ) a on a.id = l.ad_account_id ${organic ? sql`or (a.id is null and l.ad_account_id is null and l.organic)` : sql``}
      where ${counted} and ${createdOn(sql`a.time_zone`, since, until)}
    ) l where (l.is_now or l.created_time <= l.then)`;
}
const had = (at: "first_contact_at" | "meeting_booked_at" | "no_show_at" | "qualified_at" | "won_at") => sql`(${sql.raw(`l.${at}`)} is not null and (l.is_now or ${sql.raw(`l.${at}`)} <= l.then))`;

/**
 * Every ad's figures over the period, and over the one of the same length right before it as it stood at the same hour:
 * the one comparison of every page (Home, Statistics, Campaigns, the analysis panel, digests). Meta reports whole days, so of
 * the days of the period before that only stand against a part of one, that part is taken: an estimate, too rough for a `short` period.
 */
export async function cellsOf({ accounts, currency, period: p, now }: Pick<ScopePeriod, "accounts" | "currency" | "period" | "now">, { of = "now", organic = false }: CellOptions = {}): Promise<Cell[]> {
  const ids = accounts.map((a) => a.id);
  const { since, until } = daysOf(p, of);
  const length = daysBetween(p.since, p.until) + 1;
  // Spend is as old as the last sync, so of the days before that stand against one not read to its end, only the part up to
  // the same hour counts. Two days at most: an older sync leaves days missing, and nothing is compared.
  const days = of === "now" ? [] : [addDays(p.since, -2), addDays(p.since, -1)].filter((day) => day >= since);
  const partOf = new Map(
    accounts.map((a) => {
      const read = a.lastSyncedAt && clock(a.lastSyncedAt, a.timeZone);
      return [a.id, days.map((day) => (read ? Math.min(1, Math.max(0, daysBetween(addDays(day, length), read.day) + read.gone)) : 1))];
    }),
  );
  const partly = accounts.flatMap((a) => (partOf.get(a.id)?.some((part) => part < 1) ? [a.id] : []));
  const won = sql`l.stage = 'won' and (l.is_now or l.won_at <= l.then)`;
  // An ad keeps its account, campaign and ad set for life: grouped by all of them, a large account took three times as long.
  const added = (by: SQL, where: SQL) => sql`
    select any_value(d.ad_account_id) account, any_value(d.campaign_id) campaign, any_value(d.adset_id) adset, d.ad_id ad, ${by} by,
      sum(d.spend) spend, sum(d.impressions) impressions, sum(d.clicks) clicks, sum(d.link_clicks) "linkClicks", count(*) filter (where d.link_clicks is null) "linksUnknown"
    from ad_day d where ${where} group by d.ad_id, 5`;
  type Row = Record<string, string | boolean | null>;
  const [others, whole, ends, leads] = await Promise.all([
    db.execute<{ id: string }>(sql`select g.id from campaign g where g.ad_account_id = any(${list(ids)}) and ${otherObjective("g")}`),
    db.execute<Row>(added(sql`d.day >= ${p.since}`, sql`d.ad_account_id = any(${list(ids)}) and d.day between ${since} and ${until}`)),
    partly.length ? db.execute<Row>(added(sql`(d.day - ${days[0]}::date)::int`, sql`d.ad_account_id = any(${list(partly)}) and d.day between ${days[0]} and ${days[days.length - 1]}`)) : null,
    db.execute<Row>(sql`
      select l.ad_account_id account, l.campaign_id campaign, l.adset_id adset, l.ad_id ad, l.is_now by, count(*) leads, count(*) filter (where ${had("first_contact_at")}) contacted,
        count(*) filter (where ${had("meeting_booked_at")}) meetings, count(*) filter (where ${had("meeting_booked_at")} and ${had("no_show_at")}) "noShows", count(*) filter (where ${had("qualified_at")}) qualified,
        count(*) filter (where l.in_crm) "inCrm", count(*) filter (where ${won}) won, count(*) filter (where ${won} and l.value is not null and l.own_currency) "wonValued",
        sum(l.value) filter (where ${won} and l.own_currency) revenue, count(*) filter (where l.stage = 'unreachable') unreachable, count(*) filter (where l.stage = 'disqualified') disqualified,
        count(*) filter (where l.stage = 'lost') lost, count(*) filter (where l.stage = 'won' and l.value is not null and not l.own_currency) "otherCurrencyValues"
      from ${leadsIn(ids, currency, p, now, { of, organic })} group by 1, 2, 3, 4, 5`),
  ]);
  const otherGoals = new Set(others.rows.map((g) => g.id));
  const cell = (r: Row, now: boolean, counts: Partial<Counts>) => ({ account: r.account, campaign: r.campaign, adset: r.adset, ad: r.ad, now, otherGoal: otherGoals.has(r.campaign as string), ...NO_COUNTS, ...counts }) as Cell;
  const pick = <K extends keyof Counts>(r: Row, keys: readonly K[], part = 1) => Object.fromEntries(keys.map((key) => [key, num(r[key]) * part])) as Pick<Counts, K>;
  return [
    ...whole.rows.map((r) => cell(r, r.by === true, pick(r, DAY_COUNTS))),
    // The rest of those days is taken off again.
    ...(ends?.rows ?? []).map((r) => cell(r, false, { ...pick(r, DAY_COUNTS, (partOf.get(r.account as string)?.[Number(r.by)] ?? 1) - 1), linksUnknown: 0 })),
    ...leads.rows.map((r) => cell(r, r.by === true, pick(r, LEAD_COUNTS))),
  ];
}

const sumOf = (cells: Cell[]): Counts => {
  const all = { ...NO_COUNTS };
  for (const c of cells) for (const key in all) all[key as keyof Counts] += c[key as keyof Counts];
  // Added up as floats, amounts of hundredths drift past the last of them.
  return { ...all, spend: Math.round(all.spend * 1e6) / 1e6, revenue: Math.round(all.revenue * 1e6) / 1e6 };
};

/** What was spent on leads of forms and what they became: every cost divides this. */
export type Bought = { spend: number; leads: number; meetings: number; qualified: number; won: number; /** Null: not known, and so is ROAS. */ revenue: number | null };
/** Where no cost of a lead can be told: days are missing, or it is for something else. */
export const NOTHING_BOUGHT: Bought = { spend: 0, leads: 0, meetings: 0, qualified: 0, won: 0, revenue: null };

/** Half of the leads were contacted, or won, within this many seconds. */
type Waits = { medianFirstContactS: number | null; medianToWonS: number | null };
export type Totals = Omit<Counts, "revenue"> & Waits & {
  bought: Bought;
  /** What went to something else than leads of forms. */
  otherSpend: number;
  /** Null while leads were won and none has a value in the scope's currency (the average deal divides by those that have one, `wonValued`). */
  revenue: number | null;
};
const NO_WAITS: Waits = { medianFirstContactS: null, medianToWonS: null };

/** Won leads without an amount say nothing of what they brought. */
const revenueOf = (c: Pick<Counts, "won" | "wonValued" | "revenue">) => (c.won > 0 && c.wonValued === 0 ? null : c.revenue);

/** Ads by what is known of their leads: `elsewhere` they have no part in a cost, `unknown` they leave ROAS unknown and are not judged. */
type Leads = { elsewhere: ReadonlySet<string>; unknown: ReadonlySet<string> };
/** Organic leads cost nothing: they have no part in what the others cost. */
const isBought = (c: Cell, leads: Leads) => c.account !== null && !c.otherGoal && !leads.elsewhere.has(c.ad ?? "");
function boughtOf(cells: Cell[], leads: Leads): Bought {
  const all = sumOf(cells.filter((c) => isBought(c, leads)));
  const { spend, leads: count, meetings, qualified, won } = all;
  return { spend, leads: count, meetings, qualified, won, revenue: cells.some((c) => leads.unknown.has(c.ad ?? "")) ? null : revenueOf(all) };
}
function totalsOf(cells: Cell[], leads: Leads, whole: boolean, waits = NO_WAITS): Totals {
  const all = sumOf(cells);
  return { ...all, ...waits, revenue: revenueOf(all), bought: whole ? boughtOf(cells, leads) : NOTHING_BOUGHT, otherSpend: sumOf(cells.filter((c) => c.account !== null && !isBought(c, leads))).spend };
}

/** The waits of the period, of the accounts it is compared by, and of those in the period before. */
async function waitsOf({ accounts, same, currency, period, now }: ScopePeriod, options: CellOptions): Promise<Record<"now" | "sameNow" | "before", Waits>> {
  const compared = sql`(l.ad_account_id is null or l.ad_account_id = any(${list(same.map((a) => a.id))}))`;
  const median = (until: "first_contact_at" | "won_at", of: SQL) =>
    sql`percentile_cont(0.5) within group (order by extract(epoch from ${sql.raw(`l.${until}`)} - l.created_time)) filter (where ${until === "won_at" ? sql`l.stage = 'won' and ` : sql``}${had(until)} and ${of})`;
  const both = (name: string, of: SQL) => sql`${median("first_contact_at", of)} ${sql.raw(`${name}_contact`)}, ${median("won_at", of)} ${sql.raw(`${name}_won`)}`;
  const [r] = (
    await db.execute<Record<string, string | null>>(sql`select ${both("now", sql`l.is_now`)}, ${both("same", sql`l.is_now and ${compared}`)}, ${both("before", sql`not l.is_now and ${compared}`)} from ${leadsIn(accounts.map((a) => a.id), currency, period, now, options)}`)
  ).rows;
  const of = (name: string): Waits => ({ medianFirstContactS: numOrNull(r[`${name}_contact`]), medianToWonS: numOrNull(r[`${name}_won`]) });
  return { now: of("now"), sameNow: of("same"), before: of("before") };
}

const div = (a: number | null, b: number) => (a !== null && b > 0 ? a / b : null);

/** FR-003: derived metrics; null when the denominator is 0 (shown as "—"). What a lead and what became of it cost is of what was `bought`. */
export function ratios(t: Pick<Totals, "bought" | "spend" | "impressions" | "clicks" | "leads" | "meetings" | "wonValued" | "revenue">) {
  return {
    cpm: div(t.spend * 1000, t.impressions),
    ctr: div(t.clicks, t.impressions),
    cpc: div(t.spend, t.clicks),
    cpl: div(t.bought.spend, t.bought.leads),
    meetingRate: div(t.meetings, t.leads),
    costPerMeeting: div(t.bought.spend, t.bought.meetings),
    costPerQualified: div(t.bought.spend, t.bought.qualified),
    cac: div(t.bought.spend, t.bought.won),
    roas: div(t.bought.revenue, t.bought.spend),
    averageDeal: div(t.revenue, t.wonValued),
  };
}

/** Share of booked meetings the lead came to (feature 017); null without meetings. */
export const showRate = (t: Pick<Totals, "meetings" | "noShows">) => div(t.meetings - t.noShows, t.meetings);

/** Every figure a page shows of a period. */
const shownOf = (t: Totals) => ({ ...t, ...ratios(t), showRate: showRate(t) });
export type Figures = ReturnType<typeof shownOf>;
export type Change = number | "new" | null;
// Figures of the days of ads, which a `short` period does not compare; the others are of leads, compared only while all of them are known.
const OF_DAYS = ["spend", "impressions", "clicks", "cpm", "ctr", "cpc"] as const;
const COSTS = ["cpl", "costPerMeeting", "costPerQualified", "cac", "roas"] as const;
const OF_LEADS = ["leads", "contacted", "meetings", "meetingRate", "showRate", "qualified", "won", "revenue", "averageDeal", "medianFirstContactS", "medianToWonS"] as const;
export type Changes = Record<(typeof OF_DAYS)[number] | (typeof COSTS)[number] | (typeof OF_LEADS)[number], Change>;

/** What of a comparison can be told: a `short` period says nothing of spend, leads that may be missing nothing of leads. One rule for every page. */
export const tells = (runs: Runs, leadsKnown: boolean) => ({ days: runs !== "short", leads: leadsKnown, costs: runs !== "short" && leadsKnown });
type Sides = { now: Figures; before: Figures } | null;
/** `days`: of the accounts both periods are stored of; `leads`: of those of them whose leads are all known in both. */
function changesOf(days: Sides, leads: Sides, runs: Runs): Changes {
  const can = tells(runs, leads !== null);
  const of = <K extends keyof Changes>(keys: readonly K[], sides: Sides, told: boolean) => keys.map((key) => [key, sides && told ? delta(sides.now[key], sides.before[key]) : null]);
  return Object.fromEntries([...of(OF_DAYS, days, can.days), ...of(COSTS, leads, can.costs), ...of(OF_LEADS, leads, can.leads)]) as Changes;
}

export type CompareNote = "noBefore" | "empty" | "sameHour" | "sameHourLeads";
/** What a page says of the comparison with the period before (null: its days are missing): why there is none, or up to which hour it is made. */
export function compareNote(before: Pick<Totals, "spend" | "leads"> | null, runs: Runs): CompareNote | null {
  if (!before) return "noBefore";
  if (before.spend === 0 && before.leads === 0) return "empty";
  return { over: null, today: "sameHour", short: "sameHourLeads" }[runs] as CompareNote | null;
}

/** What a page says beside the figures of a period (`PeriodNotes`). */
export type Notes = {
  missing: MissingDays[];
  /** The figures are of the other accounts; false: none has every day, and they are of what was read. */
  whole: boolean;
  /** Accounts in the figures but not in their changes: days of the period before are missing. */
  withoutBefore: string[];
  compare: CompareNote | null;
  unread: { account: string; unread: LeadsUnread }[];
  /** Accounts the changes of leads and costs leave out: not all of their leads are known, in this period or the one before. */
  withoutLeads: string[];
  /** Some account is left whose leads can be compared. */
  leadsCompared: boolean;
};
export type ScopeFigures = {
  figures: Figures;
  /** Of the accounts both periods are stored of. */
  before: Figures | null;
  changes: Changes;
  notes: Notes;
  /** The period's own cells, and what is known of their leads: what `breakdown` lists. */
  cells: Cell[];
  leads: Leads;
};

/** The figures of a scope's period with their changes, once for all of a request. `waits`: with the medians. Without `before` nothing is compared. */
export async function scopeFigures(sp: ScopePeriod, { before = true, organic = false, waits = false } = {}): Promise<ScopeFigures> {
  const { accounts, same, whole, period, now, runs } = sp;
  const of = before ? "both" : "now";
  const [known, cells, times] = await Promise.all([
    leadKnowledge(accounts.map((a) => a.id), period, { now, ...(before && { earlier: previousPeriod(period).since }) }),
    cellsOf(sp, { of, organic }),
    waits ? waitsOf(sp, { of, organic }) : null,
  ]);
  const every = (of: (k: LeadKnowledge) => ReadonlySet<string>, from: Account[]) => new Set(from.flatMap((a) => [...of(known.get(a.id) as LeadKnowledge)]));
  const leads: Leads = { elsewhere: every((k) => k.elsewhere.ad, accounts), unknown: every((k) => k.unknown.ad, accounts) };
  const own = cells.filter((c) => c.now);
  const figures = shownOf(totalsOf(own, leads, whole, times?.now));
  const then: Leads = { elsewhere: every((k) => k.sinceEarlier.elsewhere, same), unknown: every((k) => k.sinceEarlier.unknown, same) };
  /** The same accounts on both sides. */
  const sidesOf = (of: Account[], waits: typeof times): Sides => {
    if (!before || !of.length) return null;
    const ids = new Set(of.map((a) => a.id));
    const mine = cells.filter((c) => c.account === null || ids.has(c.account));
    return { now: of.length === accounts.length ? figures : shownOf(totalsOf(mine.filter((c) => c.now), leads, true, waits?.sameNow)), before: shownOf(totalsOf(mine.filter((c) => !c.now), then, true, waits?.before)) };
  };
  // One ad whose leads are not known hides no other account's leads.
  const sure = same.filter((a) => known.get(a.id)?.sinceEarlier.unknown.size === 0);
  const stored = sidesOf(same, times);
  const compared = sure.length === same.length ? stored : sidesOf(sure, waits && sure.length ? await waitsOf({ ...sp, same: sure }, { of, organic }) : null);
  const unread = accounts.flatMap(({ id, name }) => {
    const k = known.get(id)?.unread;
    return k ? [{ account: name, unread: k }] : [];
  });
  const namesOf = (from: Account[], without: Account[]) => (stored ? from.filter((a) => !without.includes(a)).map((a) => a.name) : []);
  return {
    figures,
    before: stored?.before ?? null,
    changes: changesOf(stored, compared, runs),
    notes: {
      missing: sp.missing,
      whole,
      withoutBefore: namesOf(accounts, same),
      compare: before && whole ? compareNote(stored?.before ?? null, runs) : null,
      unread,
      withoutLeads: namesOf(same, sure),
      leadsCompared: compared !== null,
    },
    cells: own,
    leads,
  };
}

/** Change against the previous period: a fraction, "new" when there was nothing before, null when both are empty. */
export function delta(current: number | null, previous: number | null): number | "new" | null {
  if (current === null || previous === null) return null;
  if (previous === 0) return current === 0 ? null : "new";
  return (current - previous) / previous;
}

export type BreakdownRow = {
  /** What its costs divide; nothing for a row that holds an ad for something else than leads of forms. */
  bought: Bought;
  /** It may be judged by the cost of its leads: they come through forms, all of them are known and so is every day. */
  judged: boolean;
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
  wonValued: number;
  revenue: number | null;
};

/** The ads of a breakdown that may be judged by the cost of a lead, and the spend and leads their average is of: `total` without the others. */
export function judgedAds(rows: BreakdownRow[], total: Pick<Totals, "spend" | "leads">) {
  const others = rows.filter((r) => !r.judged);
  return { rows: rows.filter((r) => r.judged), ...others.reduce((left, r) => ({ spend: left.spend - r.spend, leads: left.leads - r.leads }), { spend: total.spend, leads: total.leads }) };
}

/** Ads and leads grouped by campaign, ad set, ad or creative (ads sharing a creative), top 200 by spend (FR-005). */
export async function breakdown(level: Level, { cells, leads, notes }: Pick<ScopeFigures, "cells" | "leads" | "notes">): Promise<BreakdownRow[]> {
  const creatives = level === "creative" ? await creativesOf([...new Set(cells.flatMap((c) => c.ad ?? []))]) : null;
  const keyOf = (c: Cell) => (level === "creative" ? c.ad && (creatives?.get(c.ad) ?? `ad:${c.ad}`) : c[level]);
  const groups = Map.groupBy(cells.filter((c) => keyOf(c)), (c) => keyOf(c) as string);
  const rows = [...groups].map(([key, own]) => ({ key, own, sums: sumOf(own) })).sort((a, b) => b.sums.spend - a.sums.spend || a.key.localeCompare(b.key)).slice(0, 200);
  const names = await namesFor(level, rows.map((r) => r.key));
  return rows.map(({ key, own, sums }) => {
    const n = names.get(key);
    const forLeads = notes.whole && own.every((c) => isBought(c, leads));
    // A cell of leads has at least one: the others are of days, so of ads that were delivered.
    const ads = [...new Set(own.flatMap((c) => (c.leads === 0 && c.ad) || []))].sort();
    const { spend, impressions, clicks, leads: count, meetings, qualified, won, wonValued } = sums;
    return {
      bought: forLeads ? boughtOf(own, leads) : NOTHING_BOUGHT,
      judged: forLeads && !own.some((c) => leads.unknown.has(c.ad ?? "")),
      key,
      name: n?.name ?? key,
      campaignName: n?.campaignName ?? null,
      adId: level === "ad" ? key : (ads[0] ?? own[0].ad),
      hasThumbnail: n?.hasThumbnail ?? false,
      ads: ads.length,
      spend,
      impressions,
      clicks,
      leads: count,
      meetings,
      qualified,
      won,
      wonValued,
      revenue: revenueOf(sums),
    };
  });
}

async function creativesOf(ads: string[]): Promise<Map<string, string | null>> {
  const rows = await db.select({ id: ad.id, creativeId: ad.creativeId }).from(ad).where(sql`${ad.id} = any(${list(ads)})`);
  return new Map(rows.map((r) => [r.id, r.creativeId]));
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

export type TrendDay = { day: string; /** Null on a day nobody read. */ spend: number | null; leads: number };

/** Spend and leads per day (US4) of the accounts the figures are of; `p`: other days than their period. */
export async function trend({ accounts, period }: Pick<ScopePeriod, "accounts" | "period">, p = period): Promise<TrendDay[]> {
  const ids = list(accounts.map((a) => a.id));
  const rows = await db.execute<{ day: string; spend: string | null; leads: string }>(sql`
    with s as (
      select d.day, sum(d.spend) spend from ad_day d where d.ad_account_id = any(${ids}) and d.day between ${p.since} and ${p.until} group by 1
    ), n as (
      select (l.created_time at time zone 'UTC' at time zone a.time_zone)::date as day, count(*) leads
      from lead l join ad_account a on a.id = l.ad_account_id
      where l.ad_account_id = any(${ids}) and ${counted} and ${createdOn(sql`a.time_zone`, p.since, p.until)} group by 1
    )
    -- A day one of the accounts was not read on would show a part of the spend as all of it.
    select g.day::date::text as day, case when not exists (select 1 from ad_account a where a.id = any(${ids}) and ${dayRead(sql`g.day::date`)} is not true) then coalesce(s.spend, 0) end spend, coalesce(n.leads, 0) leads
    from generate_series(${p.since}::date, ${p.until}::date, interval '1 day') g(day) left join s on s.day = g.day::date left join n on n.day = g.day::date
    order by 1`);
  return rows.rows.map((r) => ({ day: r.day, spend: numOrNull(r.spend), leads: num(r.leads) }));
}

/** The days that were read: what a chart draws, because the others are not known, not 0. */
export const readDays = (days: TrendDay[]) => days.flatMap(({ spend, ...d }) => (spend === null ? [] : [{ ...d, spend }]));

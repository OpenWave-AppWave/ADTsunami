import { and, desc, eq, sql } from "drizzle-orm";
import { ad, adAccount, adScore, campaign } from "@/db/schema";
import { adAnalysis, type AnalysisLevel, type AnalysisRow, parseAnalysisFilters } from "@/lib/ad-analysis";
import { improvement, type ScoreReason, type ScoreRules } from "@/lib/ad-score-rules";
import { type Basis, type Lane, NOTABLE, ownBasis } from "@/lib/ad-verdict";
import { syncWindow } from "@/lib/ads-sync";
import { rejectedAds } from "@/lib/ads-tree";
import { counted, otherObjective } from "@/lib/counted";
import { db, withoutQueryValues } from "@/lib/db";
import { leadsOf } from "@/lib/lead-access";
import { type PeriodReads, periodSums } from "@/lib/period-figures";
import { daysBetween, delta, type Period, previousPeriod, trend } from "@/lib/stats";

/**
 * The analysis panel (feature 027): one ad account over a period against the same length right before, as one plain
 * object the page draws. What is not known is null, never 0. Judgments are those of `ad-verdict.ts`, `ad-scores.ts` and
 * `lead-access.ts`.
 */

/** `change`: a fraction, "new" when there was nothing before, null when it cannot be told. */
export type PanelFigure = { value: number | null; previous: number | null; change: number | "new" | null };

/** What ads did and brought. `linksUnknown`: days that did not say how many link clicks; `valued`: won leads with an amount in the account's currency. */
export type Cell = { spend: number; impressions: number; linkClicks: number; linksUnknown: number; leads: number; meetings: number; qualified: number; won: number; valued: number; revenue: number };
const EMPTY: Cell = { spend: 0, impressions: 0, linkClicks: 0, linksUnknown: 0, leads: 0, meetings: 0, qualified: 0, won: 0, valued: 0, revenue: 0 };
const KEYS = Object.keys(EMPTY) as (keyof Cell)[];
type Both<T = Cell> = { now: T; before: T };
/** One ad's cell in one of the two periods. */
export type AdCell = { campaign: string | null; ad: string | null; now: boolean } & Cell;

const sum = (cells: Cell[]): Cell => Object.fromEntries(KEYS.map((key) => [key, cells.reduce((all, c) => all + c[key], 0)])) as Cell;
const both = (cells: AdCell[]): Both => ({ now: sum(cells.filter((c) => c.now)), before: sum(cells.filter((c) => !c.now)) });
const div = (a: number | null, b: number | null) => (a === null || b === null || b <= 0 ? null : a / b);
const total = <T>(list: T[], of: (item: T) => number) => list.reduce((all, item) => all + of(item), 0);

type Bought = Pick<Cell, "spend" | "leads">;
export type CostPart = { own: number; moved: number };

/**
 * Splits the change of the account's cost per lead into its campaigns, so that the parts add up to it exactly.
 *
 * Method: leads per unit of money, E = leads / spend, is the sum over campaigns of (share of the spend u) × (the
 * campaign's own leads per unit e), and unlike a cost it is defined for a campaign without leads. `own` = min(u₀, u₁) × Δe:
 * it got dearer or cheaper on the share of the money it had in both periods. `moved` = Δu × (e − mean(E)), with the e of the
 * period with the larger share: the money that came or went, at what it bought there, against the account (the shares'
 * changes add up to 0, so subtracting mean(E) changes no total). A period in which a campaign barely spent, or not at all,
 * so counts for little or nothing: a new or stopped one is all `moved`; leads that came without spend are `own`.
 * Cost = 1 / E, so ΔCPL = −ΔE × CPL₀ × CPL₁, and each part is multiplied by the same −CPL₀ × CPL₁.
 *
 * Null when either period has no cost per lead to compare.
 */
export function splitCost(campaigns: Both<Bought>[]): CostPart[] | null {
  const [s0, s1, l0, l1] = [total(campaigns, (c) => c.before.spend), total(campaigns, (c) => c.now.spend), total(campaigns, (c) => c.before.leads), total(campaigns, (c) => c.now.leads)];
  if (!(s0 > 0 && s1 > 0 && l0 > 0 && l1 > 0)) return null;
  const average = (l0 / s0 + l1 / s1) / 2;
  const toCost = -(s0 / l0) * (s1 / l1);
  return campaigns.map(({ now, before }) => {
    const moved = now.spend / s1 - before.spend / s0;
    const larger = moved > 0 ? now : before;
    const e = div(larger.leads, larger.spend) ?? 0;
    // `+ 0`: no minus zero.
    return { own: toCost * (now.leads / s1 - before.leads / s0 - moved * e) + 0, moved: toCost * moved * (e - average) + 0 };
  });
}

export type ChangeRow = {
  /** Null: leads that came without a campaign. */
  id: string | null;
  name: string | null;
  /** `new`: without spend in the period before, `stopped`: without any in this one; whatever it did at other times. */
  kind: "new" | "stopped" | "running";
  /** For something else than leads, or its leads come in elsewhere: its leads count, but it has no part in their cost. */
  otherGoal: boolean;
  /** What it spent on leads of forms and how many came; its leads below are all of them. */
  bought: Both<Bought>;
  leads: Both<number> & { part: number };
  cpl: (Both<number | null> & CostPart & { part: number }) | null;
};
/** The rows' `part`s add up to `change`, and `own` with `moved` to a row's part. */
export type Changes = {
  leads: Both<number> & { change: number };
  cpl: (Both<number> & CostPart & { change: number }) | null;
  /** Most of the change first. */
  rows: ChangeRow[];
};

/** `cells` without the ads whose leads are not known; `bought`: whether a cell belongs to what leads of forms are bought with. */
export function changesOf(cells: AdCell[], bought: (c: AdCell) => boolean, names: Map<string, string>): Changes {
  const groups = [...Map.groupBy(cells, (c) => c.campaign)].map(([id, own]) => ({ id, all: both(own), cost: both(own.filter(bought)), otherGoal: !own.some(bought) }));
  const costs = splitCost(groups.map((g) => g.cost));
  const spent = both(cells.filter(bought));
  const rows = groups
    .map(({ id, all, cost, otherGoal }, i): ChangeRow => {
      const parts = costs && !otherGoal ? costs[i] : null;
      const idle = (c: Cell) => c.spend === 0 && c.leads === 0;
      return {
        id,
        name: id === null ? null : (names.get(id) ?? id),
        kind: id !== null && idle(all.before) ? "new" : id !== null && all.now.spend === 0 && all.before.spend > 0 ? "stopped" : "running",
        otherGoal,
        bought: { now: { spend: cost.now.spend, leads: cost.now.leads }, before: { spend: cost.before.spend, leads: cost.before.leads } },
        leads: { now: all.now.leads, before: all.before.leads, part: all.now.leads - all.before.leads },
        cpl: parts && { now: div(cost.now.spend, cost.now.leads), before: div(cost.before.spend, cost.before.leads), ...parts, part: parts.own + parts.moved },
      };
    })
    .filter((r) => r.cpl || r.leads.now || r.leads.before);
  const weight = (of: (r: ChangeRow) => number) => {
    const all = total(rows, (r) => Math.abs(of(r)));
    return (r: ChangeRow) => (all > 0 ? Math.abs(of(r)) / all : 0);
  };
  const [byCost, byLeads] = [weight((r) => r.cpl?.part ?? 0), weight((r) => r.leads.part)];
  rows.sort((a, b) => Math.max(byCost(b), byLeads(b)) - Math.max(byCost(a), byLeads(a)) || b.bought.now.spend - a.bought.now.spend || (a.id ?? "").localeCompare(b.id ?? ""));
  const leads = { now: total(rows, (r) => r.leads.now), before: total(rows, (r) => r.leads.before) };
  const cpl = costs && { now: spent.now.spend / spent.now.leads, before: spent.before.spend / spent.before.leads };
  return {
    leads: { ...leads, change: leads.now - leads.before },
    cpl: cpl && costs && { ...cpl, change: cpl.now - cpl.before, own: total(costs, (c) => c.own), moved: total(costs, (c) => c.moved) },
    rows,
  };
}

export const FUNNEL_STEPS = ["impressions", "linkClicks", "leads", "meetings", "qualified", "won"] as const;
export type FunnelStep = {
  step: (typeof FUNNEL_STEPS)[number];
  /** Null: nobody counts it (days that did not say, or a step nobody records while later ones have leads). */
  count: number | null;
  previous: number | null;
  /** The share of `of`: of the leads for what comes after them (a lead is qualified or won without a meeting too), else of the last step before it that has data. */
  rate: number | null;
  of: "impressions" | "linkClicks" | "leads" | null;
  /** The change of that share; null as well while it rests on too few. */
  change: number | "new" | null;
  /** Its share fell the most, and by enough to say so. */
  worst: boolean;
};

/** `minimum`: the fewest of a step, and of what it is a share of, that are compared. `whole`: every day was read, and to the same hour; leads are there for all days, what was shown and clicked is not. */
export function funnelOf({ now, before, whole }: { now: Cell; before: Cell | null; whole: Both<boolean> }, minimum: number): FunnelStep[] {
  const read = (c: Cell, i: number, shown: boolean) => ((i < 2 && !shown) || (FUNNEL_STEPS[i] === "linkClicks" && c.linksUnknown > 0) ? null : c[FUNNEL_STEPS[i]]);
  const unused = (i: number) => i > 2 && !now[FUNNEL_STEPS[i]] && !before?.[FUNNEL_STEPS[i]] && FUNNEL_STEPS.slice(i + 1).some((later) => now[later] || before?.[later]);
  const steps = FUNNEL_STEPS.map((step, i) => ({ step, count: unused(i) ? null : read(now, i, whole.now), previous: unused(i) || !before ? null : read(before, i, whole.before) }));
  const rows = steps.map((s, i) => {
    const from = i > 2 ? steps[2] : steps.slice(0, i).findLast((p) => p.count !== null);
    const rate = div(s.count, from?.count ?? null);
    const enough = Math.min(from?.count ?? 0, from?.previous ?? 0) >= minimum && Math.max(s.count ?? 0, s.previous ?? 0) >= minimum;
    return { ...s, rate, of: (from?.step ?? null) as FunnelStep["of"], change: enough ? delta(rate, div(s.previous, from?.previous ?? null)) : null };
  });
  const lowest = Math.min(...rows.map((r) => (typeof r.change === "number" ? r.change : 0)));
  return rows.map((r) => ({ ...r, worst: lowest <= -NOTABLE && r.change === lowest }));
}

type Direction = "up" | "down" | "same";
/** The one campaign that moved the cost (or the leads of forms) most in the direction it went, and what about it did. The others together: `change` − `part`. */
export type Cause = {
  figure: "cpl" | "leads";
  direction: "up" | "down";
  name: string;
  /** None moved it more. False when a larger part was passed over, because that campaign did nothing itself. */
  largest: boolean;
  how: "new" | "stopped" | "dried" | "started" | "own" | "more" | "less" | "leads";
  part: number;
  change: number;
  before: number | null;
  now: number | null;
};
/** The one sentence at the top. `few`: too few leads to call it better or worse; `budget`: leads went with the spend, at the same cost; `notYet`: nothing of today is there; `tooEarly`: see `Until`. */
export type Summary = {
  state: "incomplete" | "notYet" | "noSpend" | "otherGoals" | "leadsUnknown" | "noBefore" | "tooEarly" | "started" | "few" | "noLeads" | "first" | "better" | "worse" | "mixed" | "budget" | "same";
  cost: Direction;
  leads: Direction;
  /** Leads and their cost are those of forms. `spendChange`: of the money spent on them. */
  figures: { spend: number; spendChange: number | null; leads: Both<number>; cpl: Both<number | null> };
  /** The period runs into today, so the period before is counted up to the same hour and its spend is an estimate. */
  estimated: boolean;
  cause: Cause | null;
};

// One or two leads more or fewer is chance.
const FEW_LEADS = 2;
const directionOf = (change: PanelFigure["change"]): Direction => (typeof change !== "number" || Math.abs(change) < NOTABLE ? "same" : change > 0 ? "up" : "down");

function causeOf(changes: Changes | null, cost: Direction, leads: Direction): Cause | null {
  // With one campaign there is nothing to point at.
  if (!changes || changes.rows.length < 2) return null;
  const figure = cost !== "same" && changes.cpl ? "cpl" : "leads";
  const direction = figure === "cpl" ? cost : leads;
  if (direction === "same") return null;
  const sign = direction === "up" ? 1 : -1;
  // Leads of forms alone, as in the sentence: a campaign for something else brings its own.
  const bought = (r: ChangeRow) => ({ before: r.bought.before.leads, now: r.bought.now.leads, part: r.bought.now.leads - r.bought.before.leads });
  const spent = (when: "now" | "before") => total(changes.rows, (r) => r.bought[when].spend);
  const partOf = (r: ChangeRow) => (figure === "cpl" ? (r.cpl?.part ?? 0) : bought(r).part);
  const howOf = ({ kind, cpl, bought: { now, before } }: ChangeRow): Cause["how"] | null => {
    if (kind !== "running") return kind;
    if (figure === "leads" || !cpl) return "leads";
    if (Math.abs(cpl.own) >= Math.abs(cpl.moved)) return cpl.now === null ? "dried" : cpl.before === null ? "started" : "own";
    // Its share moved only because the others spent more or less: it did nothing.
    const more = now.spend / spent("now") > before.spend / spent("before");
    return (more ? now.spend > before.spend : now.spend < before.spend) ? (more ? "more" : "less") : null;
  };
  for (const r of changes.rows.filter((r) => r.id !== null && partOf(r) * sign > 0).sort((a, b) => sign * (partOf(b) - partOf(a)))) {
    const how = howOf(r);
    if (!how) continue;
    const { part, before, now } = figure === "cpl" && r.cpl ? r.cpl : bought(r);
    return { figure, direction, name: r.name as string, largest: !changes.rows.some((other) => partOf(other) * sign > partOf(r) * sign), how, part, change: figure === "cpl" && changes.cpl ? changes.cpl.change : total(changes.rows, (row) => bought(row).part), before, now };
  }
  return null;
}

/**
 * Where a period ends: before today, or in it. `tooEarly`: in it and short, so today weighs too much. Ads do not spend evenly
 * over a day, so the part of the earlier day's spend taken for the same hours is far off, and with it every cost. `notYet`: it is
 * today alone, and the sync has not run since midnight.
 */
type Until = "past" | "today" | "tooEarly" | "notYet";
// Of a week, a day is little enough.
const WEEK = 7;
// Below the fewest leads that are judged, a count still says something against one this many times that.
const CLEARLY_MORE = 4;

export function summaryOf(all: Both, bought: Both, known: { now: boolean; before: boolean; leads: boolean }, changes: Changes | null, minLeads: number, until: Until = "past"): Summary {
  const comparable = known.before && until !== "tooEarly" && until !== "notYet";
  const cpl = { now: div(bought.now.spend, bought.now.leads), before: comparable ? div(bought.before.spend, bought.before.leads) : null };
  const leads = { now: bought.now.leads, before: bought.before.leads };
  const spendChange = comparable && bought.before.spend > 0 ? bought.now.spend / bought.before.spend - 1 : null;
  // A cost that moved only by the chance of one or two leads did not move: the money has to say the same.
  const chance = Math.abs(leads.now - leads.before) <= FEW_LEADS;
  const moved = directionOf(delta(cpl.now, cpl.before));
  const cost = chance && directionOf(spendChange) !== moved ? "same" : moved;
  const count = chance ? "same" : directionOf(delta(leads.now, leads.before));
  const state = ((): Summary["state"] => {
    if (!known.now) return "incomplete";
    if (until === "notYet") return "notYet";
    if (all.now.spend === 0) return "noSpend";
    if (bought.now.spend === 0) return "otherGoals";
    if (!known.leads) return "leadsUnknown";
    if (!known.before) return "noBefore";
    if (until === "tooEarly") return "tooEarly";
    if (bought.before.spend === 0) return "started";
    if (leads.now === 0 && leads.before >= minLeads) return "noLeads";
    if (leads.before === 0 && leads.now >= minLeads) return "first";
    if (Math.min(leads.now, leads.before) < minLeads && Math.max(leads.now, leads.before) < CLEARLY_MORE * minLeads) return "few";
    if (cost === "same" && count === "same") return "same";
    if (cost === "same" && count === directionOf(spendChange)) return "budget";
    if (cost !== "up" && count !== "down") return "better";
    return cost !== "down" && count !== "up" ? "worse" : "mixed";
  })();
  const compared = state === "better" || state === "worse" || state === "mixed";
  return { state, cost, leads: count, figures: { spend: all.now.spend, spendChange, leads, cpl }, estimated: until !== "past", cause: compared ? causeOf(changes, cost, count) : null };
}

export type PanelAd = { id: string; name: string; campaign: string | null; image: AnalysisRow["image"]; spend: number; leads: number; cpl: number | null; base: number | null; basis: Basis["kind"]; reason: AnalysisRow["verdict"]["reasons"][number] | null; verdict: Lane };
type Named = { type: "campaign" | "ad"; id: string; name: string; campaign: string | null };
/** `stake`: the money that went over the cost it is judged by, or all of it without a lead. */
export type Attention = Named &
  (
    | { kind: "over"; cpl: number; base: number; basis: Basis["kind"]; stake: number }
    | { kind: "noLeads"; spend: number; stake: number }
    | { kind: "rejected" }
    | { kind: "tired"; reasons: ScoreReason[] }
  );

const MOST_ADS = 6;
const baseOf = (r: AnalysisRow, basis: Basis) => ownBasis(r.maxCpl, basis);
const stakeOf = (r: AnalysisRow, basis: Basis) => r.spend - r.leads * (baseOf(r, basis).cpl ?? 0);

/** Best and weakest by the verdicts alone: an ad with too little data is in neither. */
export function rankedAds(rows: AnalysisRow[], basis: Basis, accountCpq: number | null) {
  const shown = (r: AnalysisRow): PanelAd => {
    const { cpl, kind } = baseOf(r, basis);
    return { id: r.key, name: r.name, campaign: r.parent, image: r.image, spend: r.spend, leads: r.leads, cpl: r.cpl, base: cpl, basis: kind, reason: r.verdict.reasons[0] ?? null, verdict: r.verdict.lane };
  };
  const gain = (r: AnalysisRow) => improvement({ cpl: r.cpl, baselineCpl: baseOf(r, basis).cpl, cpq: r.costPerQualified, baselineCpq: accountCpq });
  const lane = (name: Lane) => rows.filter((r) => r.verdict.lane === name);
  return {
    best: lane("scale").sort((a, b) => gain(b) - gain(a) || b.leads - a.leads || a.key.localeCompare(b.key)).slice(0, MOST_ADS).map(shown),
    weakest: lane("stop").sort((a, b) => stakeOf(b, basis) - stakeOf(a, basis) || a.key.localeCompare(b.key)).slice(0, MOST_ADS).map(shown),
    /** Ads with a verdict. */
    judged: rows.filter((r) => r.verdict.lane !== "unknown").length,
  };
}

/**
 * What costs too much: campaigns over their maximum or the account's target (over its average only once the verdict is
 * "Stop"), and ads to stop in campaigns not named already. Only what still runs: nothing is left to do about the rest.
 */
export function costly(campaigns: AnalysisRow[], ads: AnalysisRow[], campaignOf: Map<string, string | null>, basis: Basis): Attention[] {
  const line = (r: AnalysisRow, type: Named["type"]): Attention[] => {
    const [reason] = r.verdict.reasons;
    const { kind } = baseOf(r, basis);
    const named = { type, id: r.key, name: r.name, campaign: r.parent };
    if (reason?.kind === "noLeads") return [{ kind: "noLeads", ...named, spend: r.spend, stake: r.spend }];
    if (reason?.kind !== "cpl" || reason.value <= reason.base || r.verdict.lane === "scale" || (r.verdict.lane !== "stop" && (type === "ad" || kind === "average"))) return [];
    return [{ kind: "over", ...named, cpl: reason.value, base: reason.base, basis: kind, stake: stakeOf(r, basis) }];
  };
  const running = (r: AnalysisRow) => r.status === null || r.status === "active" || r.status === "with_issues";
  const over = campaigns.filter(running).flatMap((r) => line(r, "campaign"));
  const named = new Set(over.map((a) => a.id));
  const inside = ads.filter((r) => running(r) && !named.has(campaignOf.get(r.key) ?? "")).flatMap((r) => line(r, "ad"));
  const stake = (a: Attention) => ("stake" in a ? a.stake : 0);
  return [...over, ...inside].sort((a, b) => stake(b) - stake(a) || a.id.localeCompare(b.id));
}

type Account = { id: string; name: string; currency: string; timeZone: string };

/**
 * Every ad's figures in both periods; its leads' meetings, qualifications and wins of the period before as they stood after
 * the same time as now. `share`: how much of the last day has gone when the period runs into today, else null; the period
 * before then ends at the same hour (Meta reports whole days, so that much of its last day's figures: an estimate).
 */
async function cellsOf(account: Account, period: Period, previous: Period, now: Date, share: number | null): Promise<AdCell[]> {
  const day = sql`(l.created_time at time zone 'UTC' at time zone ${account.timeZone})::date`;
  // Leads of the period before had a whole period more to get anywhere: without this every newer one would look worse.
  const then = new Date(now.getTime() - (daysBetween(previous.since, previous.until) + 1) * 86_400_000).toISOString();
  const reached = (at: "meeting_booked_at" | "qualified_at" | "won_at") => sql`(${sql.raw(`l.${at}`)} is not null and (${day} >= ${period.since} or ${sql.raw(`l.${at}`)} <= ${then}::timestamp))`;
  const won = sql`l.stage = 'won' and (${day} >= ${period.since} or l.won_at <= ${then}::timestamp)`;
  const part = sql`case when d.day = ${previous.until} then ${share ?? 1}::numeric else 1 end`;
  const sameHour = share === null ? sql`` : sql` and (${day} >= ${period.since} or l.created_time <= ${then}::timestamp)`;
  const [days, leads] = await Promise.all([
    db.execute<Record<string, string | boolean | null>>(sql`
      select d.campaign_id campaign, d.ad_id ad, d.day >= ${period.since} is_now, sum(d.spend * ${part}) spend, sum(d.impressions * ${part}) impressions, sum(d.link_clicks * ${part}) "linkClicks", count(*) filter (where d.link_clicks is null) "linksUnknown"
      from ad_day d where d.ad_account_id = ${account.id} and d.day between ${previous.since} and ${period.until} group by 1, 2, 3`),
    db.execute<Record<string, string | boolean | null>>(sql`
      select l.campaign_id campaign, l.ad_id ad, ${day} >= ${period.since} is_now, count(*) leads, count(*) filter (where ${reached("meeting_booked_at")}) meetings, count(*) filter (where ${reached("qualified_at")}) qualified,
        count(*) filter (where ${won}) won, count(*) filter (where ${won} and l.value is not null and l.currency = ${account.currency}) valued, sum(l.value) filter (where ${won} and l.currency = ${account.currency}) revenue
      from lead l where l.ad_account_id = ${account.id} and ${counted} and ${day} between ${previous.since} and ${period.until}${sameHour} group by 1, 2, 3`),
  ]);
  return [...days.rows, ...leads.rows].map((r) => ({ campaign: r.campaign as string | null, ad: r.ad as string | null, now: r.is_now as boolean, ...(Object.fromEntries(KEYS.map((key) => [key, Number(r[key] ?? 0)])) as Cell) }));
}

const tiredAds = (accountId: string) =>
  db
    .select({ id: ad.id, name: ad.name, campaign: sql<string | null>`coalesce(${campaign.name}, ${ad.campaignName})`, reasons: adScore.reasons })
    .from(adScore)
    .innerJoin(ad, eq(ad.id, adScore.adId))
    .leftJoin(campaign, eq(campaign.id, ad.campaignId))
    .where(and(eq(adScore.adAccountId, accountId), eq(adScore.tired, true), eq(ad.status, "active")))
    .orderBy(desc(adScore.spend), ad.id);

/** The local day and how much of it has gone at `at`. */
function clock(at: Date, timeZone: string) {
  const [date, time] = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium" }).format(at).split(" ");
  const [h, m, s] = time.split(":").map(Number);
  return { day: date, gone: (h * 3600 + m * 60 + s) / 86_400 };
}
// The sync runs hourly and waits up to 6 hours after failures: longer without one, and leads have come whose spend has not.
const FRESH_MS = 6 * 60 * 60_000;

export async function analysisPanel(account: Account, period: Period, rules: ScoreRules, now = new Date()) {
  const previous = previousPeriod(period);
  const today = syncWindow(account.timeZone, now).until;
  const [stored] = await db.select({ since: adAccount.storedSince, at: adAccount.lastSyncedAt }).from(adAccount).where(eq(adAccount.id, account.id));
  const untilNow = period.until === today;
  const synced = stored?.at ? clock(stored.at, account.timeZone) : null;
  // A day is whole once a sync ran after it ended; today while the last one is fresh.
  const upTo = (day: string) => synced !== null && (synced.day > day || (day === today && now.getTime() - (stored.at as Date).getTime() <= FRESH_MS));
  const since = (day: string) => stored?.since != null && stored.since <= day;
  const whole = { now: since(period.since) && upTo(period.until), before: since(previous.since) && upTo(previous.until) };
  // Spend is as old as the last sync: the last day before counts up to the hour of it.
  const share = untilNow ? (synced?.day === today ? synced.gone : 0) : null;
  const tooEarly = untilNow && daysBetween(period.since, period.until) + 1 < WEEK;
  const until: Until = !untilNow ? "past" : period.since === today && synced !== null && synced.day < today ? "notYet" : tooEarly ? "tooEarly" : "today";
  const storedUntil = since(period.since) && !upTo(period.until) ? (stored.at?.toISOString() ?? null) : null;
  const rowsOf = async (level: AnalysisLevel) => adAnalysis(account, { ...parseAnalysisFilters({ level }, today, null), period }, rules, await leadsKnowledge);
  const failed: ("rejected" | "tired" | "trend")[] = [];
  // Parts nothing else rests on: one that cannot be read is empty and named, and the rest stands.
  const alone = <T>(part: (typeof failed)[number], work: Promise<T[]>): Promise<T[]> =>
    withoutQueryValues(work).catch((error: Error) => {
      console.error(`analysis panel, ${part}: ${error.message}`);
      failed.push(part);
      return [];
    });
  const leadsKnowledge = leadsOf(account.id, period, { now, earlier: previous.since });
  const [known, cells, campaigns, ads, byCampaign, rejected, tired, days] = await Promise.all([
    leadsKnowledge,
    cellsOf(account, period, previous, now, share),
    db.execute<{ id: string; name: string; other: boolean }>(sql`select c.id, c.name, ${otherObjective("c")} other from campaign c where c.ad_account_id = ${account.id}`),
    rowsOf("ad"),
    rowsOf("campaign"),
    alone("rejected", rejectedAds(account.id)),
    alone("tired", tiredAds(account.id)),
    alone("trend", trend({ kind: "account", id: account.id }, period)),
  ]);

  const names = new Map(campaigns.rows.map((c) => [c.id, c.name]));
  const others = new Set(campaigns.rows.filter((c) => c.other).map((c) => c.id));
  const { elsewhere } = known.sinceEarlier;
  const unknown = whole.before ? known.sinceEarlier.unknown : known.unknown.ad;
  const isBought = (c: AdCell) => !others.has(c.campaign ?? "") && !elsewhere.has(c.ad ?? "");
  const isKnown = (c: AdCell) => !unknown.has(c.ad ?? "");
  const [all, bought, judged] = [both(cells), both(cells.filter(isBought)), both(cells.filter((c) => isBought(c) && isKnown(c)))];
  // Leads of the period, or of the one before, that may be missing: what they number and cost is not compared.
  const leadsKnown = { now: known.unread === null, both: unknown.size === 0 };

  const figure = (value: (when: "now" | "before") => number | null, comparable = true): PanelFigure => {
    const [current, before] = [value("now"), whole.now && whole.before && comparable ? value("before") : null];
    return { value: current, previous: before, change: delta(current, before) };
  };
  const cost = (when: "now" | "before") => (whole.now ? div(bought[when].spend, bought[when].leads) : null);
  const roas = (when: "now" | "before") => (whole.now && leadsKnown.now && (bought[when].won === 0 || bought[when].valued > 0) ? div(bought[when].revenue, bought[when].spend) : null);
  const changes = whole.now && whole.before && !tooEarly ? changesOf(cells.filter(isKnown), isBought, names) : null;
  const ranked = rankedAds(whole.now ? ads.rows : [], ads.basis, ads.accountCpq);

  const costs = costly(whole.now ? byCampaign.rows : [], whole.now ? ads.rows : [], new Map(cells.map((c) => [c.ad ?? "", c.campaign])), ads.basis);
  const named = new Set([...costs, ...rejected].map((a) => a.id));

  return {
    account: { id: account.id, name: account.name, currency: account.currency },
    period,
    previous,
    /** Whether every day of the period, and of the one before, is stored: a cost over part of the spend is no cost. */
    whole,
    /** The period runs into today: the one before is counted up to the same hour, its last day's spend and views by estimate. */
    untilNow,
    /** It runs into today and is short: leads are compared up to the same hour, but nothing that rests on the spend. */
    tooEarly,
    /** When the figures end, if they end before the period does. */
    storedUntil,
    /** Parts that could not be read. */
    failed,
    /** Nothing was spent and no lead came in either period, as far as a sync could tell. */
    empty: until !== "notYet" && storedUntil === null && KEYS.every((key) => all.now[key] === 0 && all.before[key] === 0),
    leadsComplete: leadsKnown.both,
    unread: known.unread,
    /** What went to campaigns and ads for something else than leads of forms. */
    otherSpend: all.now.spend - bought.now.spend,
    headline: {
      spend: figure((when) => all[when].spend, !tooEarly),
      leads: figure((when) => all[when].leads, leadsKnown.both),
      cpl: figure(cost, leadsKnown.both && !tooEarly),
      qualified: figure((when) => all[when].qualified, leadsKnown.both),
      won: figure((when) => all[when].won, leadsKnown.both),
      roasLeads: figure(roas, leadsKnown.both && !tooEarly),
      /** Unknown while leads were won and none has an amount in the account's currency. */
      revenue: figure((when) => (all[when].won === 0 || all[when].valued > 0 ? all[when].revenue : null), leadsKnown.both),
    },
    summary: summaryOf(all, bought, { ...whole, leads: leadsKnown.both }, changes, rules.minLeads, until),
    /** Without the ads whose leads are not known. Null when either period is not stored whole, or it is too early. */
    changes,
    attention: [
      ...costs,
      ...rejected.map((r): Attention => ({ kind: "rejected", type: "ad", ...r })),
      ...tired.filter((r) => !named.has(r.id)).map(({ name, ...r }): Attention => ({ kind: "tired", type: "ad", ...r, name: name ?? r.id })),
    ],
    /** Of campaigns for leads only, without the ads whose leads are not known. */
    funnel: funnelOf({ now: judged.now, before: whole.now && whole.before ? judged.before : null, whole: { now: whole.now, before: !tooEarly } }, rules.minLeads),
    /** Every campaign that spent or brought a lead, the largest spend first (feature 028). */
    campaigns: byCampaign.rows.map((r) => ({ name: r.name, spend: r.spend, leads: r.leads, cpl: r.cpl, qualified: r.qualified, won: r.won, maxCpl: r.maxCpl, verdict: r.verdict.lane, why: r.verdict.reasons[0]?.kind ?? null })),
    basis: ads.basis,
    bestAds: ranked.best,
    weakestAds: ranked.weakest,
    /** Ads with a verdict, of those that can get one: for leads of forms, all of them known, and not changed within the period. */
    judgedAds: ranked.judged,
    judgeableAds: ads.rows.filter((r) => !["otherGoal", "leadsUnread", "changed"].includes(r.verdict.reasons[0]?.kind)).length,
    /** Ads left without a verdict because they were changed: whatever they cost, nothing here says it. */
    changedAds: ads.rows.filter((r) => r.verdict.reasons[0]?.kind === "changed").length,
    /** Only days that were read: the others are not known, not 0. */
    series: { unit: "day" as const, points: days.filter(({ day }) => since(day) && synced !== null && day <= synced.day).map(({ day, spend, leads }) => ({ date: day, spend, leads })) },
  };
}
export type AnalysisPanel = Awaited<ReturnType<typeof analysisPanel>>;

/** Reach and frequency of both periods, from Meta's own reads of the whole account (`period-figures.ts`). */
export function reachFigures(accountId: string, now: PeriodReads, before: PeriodReads): Record<"reach" | "frequency", PanelFigure> {
  const [a, b] = [periodSums(now.account?.[accountId]), periodSums(before.account?.[accountId])];
  const figure = (value: number | null, previous: number | null) => ({ value, previous, change: delta(value, previous) });
  return { reach: figure(a.reach, b.reach), frequency: figure(div(a.reachImpressions, a.reach), div(b.reachImpressions, b.reach)) };
}

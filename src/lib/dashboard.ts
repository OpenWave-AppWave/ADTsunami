import { asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { ad, adAccount, invite, metaConnection, user } from "@/db/schema";
import type { AdStatus } from "@/lib/ad-preview";
import { enoughData, type ScoreRules } from "@/lib/ad-score-rules";
import { type AdScoreView, scoreRules, scoresFor } from "@/lib/ad-scores";
import { db } from "@/lib/db";
import { addDays } from "@/lib/report-period";
import { type BreakdownRow, breakdown, type Compared, daysBetween, parseScope, type Period, periodTotals, presetPeriod, previousPeriod, ratios, sameTimeYesterday, type Scope, type StatsScopes, statsScopes, type Totals, trend } from "@/lib/stats";

export const DASHBOARD_PERIODS = ["today", "7d", "30d", "90d", "this_month", "last_month", "custom"] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];
const MAX_DAYS = 366;
const isoDay = z.iso.date();

/**
 * The URL's period, validated: a preset, or a custom range of at most 366 days that starts first and ends by today.
 * A custom range that does not work shows the last 7 days and says so (`rangeInvalid`); one not filled in yet too.
 */
export function parseDashboardPeriod(params: { period?: string; since?: string; until?: string }, today: string): { key: DashboardPeriod; period: Period; rangeInvalid: boolean } {
  const key = (DASHBOARD_PERIODS as readonly string[]).includes(params.period ?? "") ? (params.period as DashboardPeriod) : "7d";
  if (key === "today") return { key, period: { since: today, until: today }, rangeInvalid: false };
  if (key !== "custom") return { key, period: presetPeriod(key, today), rangeInvalid: false };
  const since = isoDay.safeParse(params.since);
  const until = isoDay.safeParse(params.until);
  // Postgres has no year 0: dates before 2000 are refused like any other broken range.
  if (since.success && until.success && "2000-01-01" <= since.data && since.data <= until.data && until.data <= today && daysBetween(since.data, until.data) < MAX_DAYS) {
    return { key, period: { since: since.data, until: until.data }, rangeInvalid: false };
  }
  return { key, period: presetPeriod("7d", today), rangeInvalid: Boolean(params.since || params.until) };
}

export type RankedAd = BreakdownRow & { cpl: number };

/**
 * The best and worst ads of a period by cost per lead (features 011 and 012). Eligible: at least one lead and enough
 * data by the team's rules against the scope's cost per lead in the period (`baseCpl`). The better half (at most `n`)
 * is the top, the rest (at most `n`, worst first) the bottom, so no ad shows in both.
 */
export function pickTopAndBottomAds(rows: BreakdownRow[], rules: Pick<ScoreRules, "minSpendMultiple" | "minLeads">, baseCpl: number | null, n = 3): { top: RankedAd[]; bottom: RankedAd[] } {
  const ranked = rows
    .filter((r) => r.leads >= 1 && enoughData(r.spend, r.leads, baseCpl, rules))
    .map((r) => ({ ...r, cpl: r.spend / r.leads }))
    .sort((a, b) => a.cpl - b.cpl || b.leads - a.leads || a.key.localeCompare(b.key));
  const tops = Math.min(n, Math.ceil(ranked.length / 2));
  return { top: ranked.slice(0, tops), bottom: ranked.slice(tops).reverse().slice(0, n) };
}

export type DashboardFigures = {
  period: Period;
  current: Totals;
  before: Compared;
  days: { day: string; spend: number; leads: number }[];
  top: RankedAd[];
  bottom: RankedAd[];
  /** Delivery status of the shown ads the team has (only those link to the ad page). */
  statuses: Map<string, AdStatus | null>;
  /** Winner, loser and fatigue badges of the shown ads (feature 012). */
  scores: Map<string, AdScoreView>;
  rules: ScoreRules;
};

/**
 * Everything the home page shows for a scope, its queries in parallel: totals of the period against yesterday at this
 * time (today) or the period of the same length right before, the daily trend (the period, at least its last 14 days)
 * and the best and worst ads of the period.
 */
async function figures(scope: Scope, periodKey: DashboardPeriod, period: Period, today: string, now: Date): Promise<DashboardFigures> {
  const trendSince = addDays(period.until, -13);
  const [current, before, days, rows, rules] = await Promise.all([
    periodTotals(scope, period, false),
    periodKey === "today" ? sameTimeYesterday(scope, today, now) : periodTotals(scope, previousPeriod(period), false),
    trend(scope, { since: period.since < trendSince ? period.since : trendSince, until: period.until }),
    breakdown("ad", scope, period),
    scoreRules(),
  ]);
  const { top, bottom } = pickTopAndBottomAds(rows, rules, ratios(current).cpl);
  const ids = [...top, ...bottom].map((r) => r.key);
  const [found, scores] = await Promise.all([
    ids.length ? db.select({ id: ad.id, status: ad.status }).from(ad).innerJoin(adAccount, eq(adAccount.id, ad.adAccountId)).where(inArray(ad.id, ids)) : [],
    scoresFor(ids),
  ]);
  return { period, current, before, days, top, bottom, statuses: new Map(found.map((c) => [c.id, c.status])), scores, rules };
}

/** The tracked accounts, the scope the URL names (as `/stats` reads it) and, when there is one, its figures. */
export async function dashboardView(scopeValue: string | undefined, periodKey: DashboardPeriod, period: Period, today: string, now: Date): Promise<{ scopes: StatsScopes; scope: Scope | null; figures: DashboardFigures | null }> {
  const scopes = await statsScopes();
  const scope = parseScope(scopes, scopeValue);
  return { scopes, scope, figures: scope ? await figures(scope, periodKey, period, today, now) : null };
}

/** Each connection with its state and the last successful sync of the tracked accounts it supplies; never a secret. */
export function syncOverview() {
  return db
    .select({
      id: metaConnection.id,
      kind: metaConnection.kind,
      label: metaConnection.label,
      status: metaConnection.status,
      lastSyncedAt: sql<Date | null>`(select max(a.last_synced_at) from ad_account a where a.connection_id = "meta_connection"."id" and a.tracked)`.mapWith(adAccount.lastSyncedAt),
    })
    .from(metaConnection)
    .orderBy(asc(metaConnection.createdAt));
}

/** True while the first member is alone: nobody else has joined and nobody was invited (the "invite your team" card). */
export async function teamIsAlone() {
  const [members, invites] = await Promise.all([db.$count(user), db.$count(invite)]);
  return members <= 1 && invites === 0;
}

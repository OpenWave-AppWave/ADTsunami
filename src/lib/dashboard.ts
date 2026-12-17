import { asc, eq, inArray, sql } from "drizzle-orm";
import { ad, adAccount, invite, metaConnection, user } from "@/db/schema";
import type { AdStatus } from "@/lib/ad-preview";
import { enoughData, type ScoreRules } from "@/lib/ad-score-rules";
import { type AdScoreView, scoreRules, scoresFor } from "@/lib/ad-scores";
import { db } from "@/lib/db";
import { type BreakdownRow, breakdown, type Compared, parseScope, type Period, periodTotals, presetPeriod, previousPeriod, ratios, sameTimeYesterday, type Scope, type StatsScopes, statsScopes, type Totals, trend } from "@/lib/stats";

export const DASHBOARD_PERIODS = ["today", "7d"] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];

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
 * Everything the home page shows for a scope, its queries in parallel: totals of today or the last 7 days against
 * yesterday at this time or the 7 days before, the 14-day trend and the best and worst ads of the period.
 */
async function figures(scope: Scope, periodKey: DashboardPeriod, today: string, now: Date): Promise<DashboardFigures> {
  const period = periodKey === "today" ? { since: today, until: today } : presetPeriod("7d", today);
  const [current, before, days, rows, rules] = await Promise.all([
    periodTotals(scope, period, false),
    periodKey === "today" ? sameTimeYesterday(scope, today, now) : periodTotals(scope, previousPeriod(period), false),
    trend(scope, presetPeriod("14d", today)),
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
export async function dashboardView(scopeValue: string | undefined, period: DashboardPeriod, today: string, now: Date): Promise<{ scopes: StatsScopes; scope: Scope | null; figures: DashboardFigures | null }> {
  const scopes = await statsScopes();
  const scope = parseScope(scopes, scopeValue);
  return { scopes, scope, figures: scope ? await figures(scope, period, today, now) : null };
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

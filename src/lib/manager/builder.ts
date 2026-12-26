import { and, eq, gt, inArray, or, sql } from "drizzle-orm";
import { adAccount, adAccountGoal, adset, campaign, managerBuild } from "@/db/schema";
import { gapOf } from "@/lib/ad-backfill";
import type { Flow } from "@/lib/ad-generator/steps";
import { type Goal, OBJECTIVES } from "@/lib/ad-goals";
import { syncWindow } from "@/lib/ads-sync";
import { counted, forLeads } from "@/lib/counted";
import { db } from "@/lib/db";
import { leadsOf } from "@/lib/lead-access";
import { allEnded } from "@/lib/manager/budgets";
import { costBasis } from "@/lib/manager/engine";
import { builderBudget, daysInMonth, leftBudget } from "@/lib/manager/offer-rules";
import { addDays } from "@/lib/report-period";
import type { Tx } from "@/lib/team";

// Feature 019 B2 as feature 024 uses it: the budget worked back from the account's own numbers, in code, and what the
// former campaign builder's drafts said about their briefs.

/**
 * Why this much a day: `goal` for the month's leads beside what `running` lead campaigns spend already (`covered`: they
 * take nearly all of it, so this is the least that makes sense), `one` for about one a day, `last` what the last campaign
 * for the same has, `other` what the last campaign for something else has.
 */
export type Suggestion = { amount: number; capped: boolean } & ({ why: "goal"; leads: number; running: number; covered: boolean; cpl: number; basis: "target" | "average" } | { why: "one"; cpl: number; basis: "target" | "average" } | { why: "last" | "other" });

/** The budget of the newest campaign for a goal that holds a daily one, or of its newest ad set that does (Meta's ids grow); only without one, and not for leads, of any other campaign. */
async function lastBudget(accountId: string, goal: Goal): Promise<{ daily: number; same: boolean } | null> {
  const same = inArray(campaign.objective, [...OBJECTIVES[goal]]);
  const [row] = await db
    .select({ daily: sql<string>`coalesce(${campaign.dailyBudget}, ${adset.dailyBudget})`, same: sql<boolean>`coalesce(${same}, false)` })
    .from(adset)
    .innerJoin(campaign, eq(campaign.id, adset.campaignId))
    .where(and(eq(adset.adAccountId, accountId), goal === "leads" ? same : undefined, or(gt(campaign.dailyBudget, "0"), gt(adset.dailyBudget, "0"))))
    .orderBy(sql`coalesce(${same}, false) desc, length(${adset.id}) desc, ${adset.id} desc`)
    .limit(1);
  return row ? { ...row, daily: Number(row.daily) } : null;
}

/** The daily budgets of an account's running lead campaigns, their own or those of their running ad sets (our synced copy), without what has ended, and without those whose leads all come in `elsewhere`: they bring none of the month's. */
async function runningBudgets(accountId: string, elsewhere: Set<string>): Promise<number> {
  const { rows } = await db.execute<{ daily: string }>(sql`
    select coalesce(sum(coalesce(c.daily_budget, (select sum(s.daily_budget) from adset s where s.campaign_id = c.id and s.own_status = 'active' and coalesce(s.end_time > now(), true)))), 0) daily
    from campaign c where c.ad_account_id = ${accountId} and c.status = 'active' and not ${allEnded(sql`c.id`)} and c.objective in ('OUTCOME_LEADS', 'LEAD_GENERATION') and not c.id = any(${sql.param([...elsewhere])}::text[])`);
  return Number(rows[0].daily);
}

/**
 * The daily budget to start with: what the month's lead goal needs at the target cost per lead, else at the account's own
 * 30-day average, less what its running lead campaigns have already; without a goal a lead a day; without a cost what its
 * last campaign has. For another goal always what the last campaign has: the cost of a lead says nothing about a visit, a
 * sale or a message. The account's daily spend cap holds for all of it together.
 */
export async function suggestedBudget(accountId: string, goal: Goal = "leads", now = new Date()): Promise<Suggestion | null> {
  const [account] = await db
    .select({ timeZone: adAccount.timeZone, target: adAccountGoal.targetCpl, leads: adAccountGoal.monthlyLeadGoal, cap: adAccountGoal.dailySpendCap })
    .from(adAccount)
    .leftJoin(adAccountGoal, eq(adAccountGoal.adAccountId, adAccount.id))
    .where(eq(adAccount.id, accountId));
  if (!account) return null;
  const dailyCap = account.cap === null ? null : Number(account.cap);
  const fromLast = async (): Promise<Suggestion | null> => {
    const last = await lastBudget(accountId, goal);
    if (!last) return null;
    const capped = dailyCap !== null && dailyCap > 0 && last.daily > dailyCap;
    return { why: last.same ? "last" : "other", amount: capped ? dailyCap : last.daily, capped };
  };
  if (goal !== "leads") return fromLast();
  const today = syncWindow(account.timeZone, now).until;
  const since = addDays(today, -29);
  const [known, gap] = await Promise.all([leadsOf(accountId, { since, until: today }, { now }), gapOf(accountId, { since, until: today }, now)]);
  const { rows } = await db.execute<{ spend: string; leads: string }>(sql`select
    (select coalesce(sum(d.spend), 0) from ad_day d where d.ad_account_id = ${accountId} and d.day between ${since} and ${today} and ${forLeads("d", known.unsure)}) spend,
    (select count(*) from lead l where l.ad_account_id = ${accountId} and ${counted} and ${forLeads("l", known.unsure)} and (l.created_time at time zone 'UTC' at time zone ${account.timeZone})::date between ${since} and ${today}) leads`);
  const cost = costBasis({ target: account.target === null ? null : Number(account.target), spend30: Number(rows[0].spend), leads30: gap ? 0 : Number(rows[0].leads) });
  if (!cost) return fromLast();
  const [year, month] = today.split("-").map(Number);
  const days = daysInMonth(year, month);
  const { daily, capped } = builderBudget({ monthlyLeads: account.leads ?? days, targetCpl: cost.cpl, days, dailyCap });
  if (!account.leads) return { why: "one", amount: daily, capped, ...cost };
  const running = await runningBudgets(accountId, known.elsewhereOnly);
  const { amount, covered } = leftBudget({ daily, running, cpl: cost.cpl });
  return { why: "goal", amount, capped: capped && !covered, leads: account.leads, running, covered, ...cost };
}

/** What the draft that made a brief knew: its account, and the budget and audience to start from. */
export async function buildOf(briefId: string, tx: Tx | typeof db = db): Promise<{ accountId: string | null; start: Flow["start"] } | null> {
  const [row] = await tx.select({ accountId: managerBuild.adAccountId, inputs: managerBuild.inputs }).from(managerBuild).where(sql`${managerBuild.inputs}->>'briefId' = ${briefId}`);
  if (!row) return null;
  const { budget, countries, ageMin, ageMax } = row.inputs as { budget?: { daily?: number }; countries?: string[]; ageMin?: number; ageMax?: number };
  return { accountId: row.accountId, start: budget?.daily && countries && ageMin && ageMax ? { dailyBudget: String(budget.daily), countries, ageMin, ageMax } : null };
}

/** The brief of a draft (an address of the former builder tab); null when there is none. */
export async function briefOfBuild(id: string): Promise<string | null> {
  const [row] = await db.select({ briefId: sql<string | null>`${managerBuild.inputs}->>'briefId'` }).from(managerBuild).where(sql`${managerBuild.id}::text = ${id}`);
  return row?.briefId ?? null;
}

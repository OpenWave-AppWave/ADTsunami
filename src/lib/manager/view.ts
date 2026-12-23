import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { ad, adAccount, adAccountGoal, adChange, managerAutopilot, managerRecommendation, managerTest, user } from "@/db/schema";
import { accessFor, applyChange, type ChangeAccess, type ChangeOutcome, type ChangeRequest } from "@/lib/ad-changes";
import { compareObject, sideFigures } from "@/lib/compare";
import { significance, type SideTotals, type Test } from "@/lib/compare-view";
import { counted } from "@/lib/counted";
import { db } from "@/lib/db";
import { accountPhase, FAILED_TESTS_TO_MOVE, nextVariable, type Phase, type Variable } from "@/lib/manager/engine";
import { latestRuns, type PlanRun } from "@/lib/manager/plan";
import { planDay } from "@/lib/manager/settings";
import type { Result } from "@/lib/team";

// Feature 019: what the Manager page shows, and a member's decision on a recommendation.

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

export type ManagerAccount = {
  id: string;
  name: string;
  currency: string;
  goal: typeof adAccountGoal.$inferSelect | null;
  autopilot: typeof managerAutopilot.$inferSelect | null;
  access: ChangeAccess;
  target: number | null;
  phase: Phase;
  cpl7: number | null;
  /** The suggestion for a target CPL. */
  cpl30: number | null;
  weekSpend: number;
  /** Won / leads over 90 days in %, when at least 3 were won. */
  closeRate90: number | null;
};

/** Tracked ad accounts with their goals, autopilot, access and the figures the plan's header shows. */
export async function managerAccounts(): Promise<ManagerAccount[]> {
  const accounts = await db
    .select({ id: adAccount.id, name: adAccount.name, currency: adAccount.currency, goal: adAccountGoal, autopilot: managerAutopilot })
    .from(adAccount)
    .leftJoin(adAccountGoal, eq(adAccountGoal.adAccountId, adAccount.id))
    .leftJoin(managerAutopilot, eq(managerAutopilot.adAccountId, adAccount.id))
    .where(eq(adAccount.tracked, true))
    .orderBy(asc(adAccount.name));
  const { monday } = planDay();
  return Promise.all(
    accounts.map(async (a) => {
      const { rows } = await db.execute<Record<string, string | null>>(sql`
        with t as (select time_zone tz from ad_account where id = ${a.id}), today as (select (now() at time zone 'UTC' at time zone (select tz from t))::date d)
        select
          (select coalesce(sum(spend), 0) from ad_day where ad_account_id = ${a.id} and day > (select d from today) - 7) spend7,
          (select coalesce(sum(spend), 0) from ad_day where ad_account_id = ${a.id} and day > (select d from today) - 14) spend14,
          (select coalesce(sum(spend), 0) from ad_day where ad_account_id = ${a.id} and day > (select d from today) - 30) spend30,
          (select coalesce(sum(spend), 0) from ad_day where ad_account_id = ${a.id} and day >= ${monday}) week_spend,
          count(*) filter (where (l.created_time at time zone 'UTC' at time zone (select tz from t))::date > (select d from today) - 7) leads7,
          count(*) filter (where (l.created_time at time zone 'UTC' at time zone (select tz from t))::date > (select d from today) - 14) leads14,
          count(*) leads30
        from lead l where l.ad_account_id = ${a.id} and ${counted} and l.created_time > now() - interval '31 days'
          and (l.created_time at time zone 'UTC' at time zone (select tz from t))::date > (select d from today) - 30`);
      const r = rows[0];
      const target = a.goal?.targetCpl ? Number(a.goal.targetCpl) : null;
      const f = { spend7: num(r.spend7), leads7: num(r.leads7), spend30: num(r.spend30), leads30: num(r.leads30), weekSpend: num(r.week_spend) };
      const phase: Phase = accountPhase({ target, spend14: num(r.spend14), leads14: num(r.leads14), leads30: f.leads30 });
      return {
        id: a.id,
        name: a.name,
        currency: a.currency,
        goal: a.goal,
        autopilot: a.autopilot,
        access: await accessFor(a.id),
        target,
        phase,
        cpl7: f.leads7 ? f.spend7 / f.leads7 : null,
        cpl30: f.leads30 ? Math.round((f.spend30 / f.leads30) * 100) / 100 : null,
        weekSpend: f.weekSpend,
        closeRate90: await closeRate90(a.id),
      };
    }),
  );
}

/** Won / leads over 90 days in %, when at least 3 were won (the close rate when none is set). */
async function closeRate90(accountId: string) {
  const { rows } = await db.execute<{ won: string; leads: string }>(sql`
    select count(*) filter (where l.stage = 'won') won, count(*) leads from lead l where l.ad_account_id = ${accountId} and ${counted} and l.created_time > now() - interval '90 days'`);
  const won = num(rows[0].won);
  return won >= 3 ? Math.round((won / num(rows[0].leads)) * 10_000) / 100 : null;
}

export type PlanRow = typeof managerRecommendation.$inferSelect & { decidedByName: string | null };

/** The plan: open rows and today's decided ones, per account, with each account's latest run. */
export async function planRows(accountIds: string[]): Promise<{ rows: PlanRow[]; runs: Map<string, PlanRun> }> {
  if (!accountIds.length) return { rows: [], runs: new Map() };
  const { date } = planDay();
  const [rows, runs] = await Promise.all([
    db
      .select({ row: managerRecommendation, decidedBy: user.name })
      .from(managerRecommendation)
      .leftJoin(user, eq(user.id, managerRecommendation.decidedById))
      .where(
        and(
          inArray(managerRecommendation.adAccountId, accountIds),
          or(eq(managerRecommendation.status, "open"), and(inArray(managerRecommendation.status, ["applied", "dismissed"]), eq(managerRecommendation.planDate, date))),
        ),
      )
      .orderBy(asc(managerRecommendation.priority)),
    latestRuns(accountIds),
  ]);
  return { rows: rows.map((r) => ({ ...r.row, decidedByName: r.decidedBy })), runs };
}

/**
 * Confirms a recommendation's change through feature 014 (the member saw the live preview in its dialog, perhaps with
 * another amount): on success the row is `applied` and points at the `ad_change`.
 */
export async function applyRecommendation(memberId: string, id: string, request: ChangeRequest): Promise<ChangeOutcome> {
  const [row] = await db.select().from(managerRecommendation).where(and(eq(managerRecommendation.id, id), eq(managerRecommendation.status, "open")));
  if (!row) return { ok: false, error: "not_found" };
  const p = row.proposed;
  const matches =
    request.id === row.objectId &&
    ((p.type === "pause" && request.type === "ad" && request.field === "status" && request.after === "paused") || (p.type === "budget" && request.type === p.objectType && request.field === "daily_budget"));
  if (!matches || !row.snapshot.writable) return { ok: false, error: "invalid" };
  const result = await applyChange(memberId, request);
  if (!result.ok) return result;
  const [change] = await db.select({ id: adChange.id }).from(adChange).where(eq(adChange.idempotencyKey, request.key));
  await db
    .update(managerRecommendation)
    .set({ status: "applied", adChangeId: change?.id ?? null, decidedById: memberId, decidedAt: new Date(), errorCode: null })
    .where(and(eq(managerRecommendation.id, id), eq(managerRecommendation.status, "open")));
  return result;
}

export async function dismissRecommendation(memberId: string, id: string, reason: string | null): Promise<Result> {
  const [row] = await db
    .update(managerRecommendation)
    .set({ status: "dismissed", dismissReason: reason || null, decidedById: memberId, decidedAt: new Date() })
    .where(and(eq(managerRecommendation.id, id), eq(managerRecommendation.status, "open")))
    .returning({ id: managerRecommendation.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

// ---- Test log

export type TestSide = { id: string; name: string; spend: number; leads: number; clicks: number; impressions: number };
export type TestView = typeof managerTest.$inferSelect & { a: TestSide; b: TestSide; tests: { ctr: Test | null; cpl: Test | null } | null };

/** Each account's tests (this week first), the live comparison of running ones (016 figures and test) and the next variable. */
export type TestLog = { tests: TestView[]; suggestions: Record<string, Variable | null>; ads: { id: string; name: string; accountId: string }[] };

export async function testLog(accountIds: string[]): Promise<TestLog> {
  if (!accountIds.length) return { tests: [], suggestions: {}, ads: [] };
  const { date } = planDay();
  const [rows, failed, ads] = await Promise.all([
    db.select().from(managerTest).where(inArray(managerTest.adAccountId, accountIds)).orderBy(desc(managerTest.startedOn), desc(managerTest.createdAt)).limit(200),
    db
      .select({ accountId: managerTest.adAccountId, variable: managerTest.variable, n: sql<number>`count(*)::int` })
      .from(managerTest)
      .where(and(inArray(managerTest.adAccountId, accountIds), eq(managerTest.status, "no_winner")))
      .groupBy(managerTest.adAccountId, managerTest.variable),
    db
      .select({ id: ad.id, name: sql<string>`coalesce(${ad.name}, ${ad.id})`, accountId: sql<string>`${ad.adAccountId}` })
      .from(ad)
      .where(and(inArray(ad.adAccountId, accountIds), sql`(${ad.status} = 'active' or exists (select 1 from ad_day d where d.ad_id = ${ad.id} and d.day > current_date - 30))`))
      .orderBy(asc(ad.name)),
  ]);
  const names = new Map(ads.map((a) => [a.id, a.name]));
  const tests: TestView[] = [];
  for (const t of rows) {
    const side = async (id: string): Promise<{ side: TestSide; totals: SideTotals | null }> => {
      const o = t.status === "running" ? await compareObject("ad", id) : null;
      if (!o) return { side: { id, name: names.get(id) ?? id, spend: 0, leads: 0, clicks: 0, impressions: 0 }, totals: null };
      const f = await sideFigures(o, { since: t.startedOn, until: t.endsOn < date ? t.endsOn : date });
      return { side: { id, name: o.name, spend: f.totals.spend, leads: f.totals.leads, clicks: f.totals.clicks, impressions: f.totals.impressions }, totals: { ...f.totals, reach: null } };
    };
    const [a, b] = await Promise.all([side(t.adAId), side(t.adBId)]);
    const s = a.totals && b.totals ? significance(a.totals, b.totals, true) : null;
    tests.push({ ...t, a: a.side, b: b.side, tests: s && { ctr: s.ctr, cpl: s.cpl } });
  }
  const suggestions: Record<string, Variable | null> = {};
  for (const id of accountIds) {
    const counts: Partial<Record<Variable, number>> = {};
    for (const f of failed) if (f.accountId === id) counts[f.variable as Variable] = f.n;
    const stuck = (Object.entries(counts) as [Variable, number][]).find(([, n]) => n >= FAILED_TESTS_TO_MOVE);
    suggestions[id] = stuck ? nextVariable(stuck[0], counts) : null;
  }
  return { tests, suggestions, ads };
}

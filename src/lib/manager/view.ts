import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { ad, adAccount, adAccountGoal, adChange, managerAutopilot, managerRecommendation, managerTest, user } from "@/db/schema";
import { gapOf } from "@/lib/ad-backfill";
import { accessFor, applyChange, byKey, type ChangeAccess, type ChangeOutcome, type ChangeRequest } from "@/lib/ad-changes";
import { compareObject, sideFigures } from "@/lib/compare";
import { metricValues, significance, type SideTotals, type Test } from "@/lib/compare-view";
import { counted, forLeads } from "@/lib/counted";
import { campaignMaxOf } from "@/lib/campaign-max";
import { db } from "@/lib/db";
import { type LeadKnowledge, leadKnowledge, type LeadsUnread } from "@/lib/lead-access";
import { raiseWithinCaps } from "@/lib/manager/budgets";
import { byStake, costBasis, FAILED_TESTS_TO_MOVE, nextVariable, type Variable } from "@/lib/manager/engine";
import { latestRuns, type PlanRun } from "@/lib/manager/plan";
import { planDay } from "@/lib/manager/settings";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import { addDays } from "@/lib/report-period";
import { statsScopes } from "@/lib/stats";
import { actorIsActive, type Allowed, type Result } from "@/lib/team";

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
  /** The account's own 30-day cost per lead: what the plan compares with, and suggests, without a target (from 5 leads up). */
  average30: number | null;
  /** Won / leads over 90 days in %, when at least 3 were won. */
  closeRate90: number | null;
  /** Why the leads of some of its ads are not known: the plan proposes nothing for these and what holds them by their leads. */
  leadsUnread: LeadsUnread | null;
  /** Some of its campaigns are judged by their own maximum CPL. */
  ownMax: boolean;
};

/** Tracked ad accounts with their goals, autopilot, access and the figures their goals are suggested from. */
export async function managerAccounts(): Promise<ManagerAccount[]> {
  const accounts = await db
    .select({ id: adAccount.id, name: adAccount.name, currency: adAccount.currency, goal: adAccountGoal, autopilot: managerAutopilot })
    .from(adAccount)
    .leftJoin(adAccountGoal, eq(adAccountGoal.adAccountId, adAccount.id))
    .leftJoin(managerAutopilot, eq(managerAutopilot.adAccountId, adAccount.id))
    .where(eq(adAccount.tracked, true))
    .orderBy(asc(adAccount.name));
  const { date } = planDay();
  // The plan's 30 days, whatever the account's time zone.
  const leads = await leadKnowledge(accounts.map((a) => a.id), { since: addDays(date, -29), until: date });
  return Promise.all(
    accounts.map(async (a) => {
      const { unsure, unread } = leads.get(a.id) as LeadKnowledge;
      const { rows } = await db.execute<Record<string, string | null>>(sql`
        with t as (select time_zone tz from ad_account where id = ${a.id}), today as (select (now() at time zone 'UTC' at time zone (select tz from t))::date d)
        select (select coalesce(sum(d.spend), 0) from ad_day d where d.ad_account_id = ${a.id} and d.day > (select today.d from today) - 30 and ${forLeads("d", unsure)}) spend30, count(*) leads30,
          (select count(*) from campaign_goal g join campaign c on c.id = g.campaign_id where c.ad_account_id = ${a.id}) own_max
        from lead l where l.ad_account_id = ${a.id} and ${counted} and ${forLeads("l", unsure)} and l.created_time > now() - interval '31 days'
          and (l.created_time at time zone 'UTC' at time zone (select tz from t))::date > (select d from today) - 30`);
      return {
        ...a,
        access: await accessFor(a.id),
        target: a.goal?.targetCpl ? Number(a.goal.targetCpl) : null,
        average30: (await gapOf(a.id, { since: addDays(date, -29), until: date })) ? null : (costBasis({ target: null, spend30: num(rows[0].spend30), leads30: num(rows[0].leads30) })?.cpl ?? null),
        closeRate90: await closeRate90(a.id),
        leadsUnread: unread,
        ownMax: num(rows[0].own_max) > 0,
      };
    }),
  );
}

/** Won / leads over 90 days in %, of the account or of one campaign, when at least 3 were won (the close rate when none is set). */
export async function closeRate90(accountId: string, campaignId?: string) {
  const { rows } = await db.execute<{ won: string; leads: string }>(sql`
    select count(*) filter (where l.stage = 'won') won, count(*) leads from lead l where l.ad_account_id = ${accountId} and ${counted} ${campaignId ? sql`and l.campaign_id = ${campaignId}` : sql``} and l.created_time > now() - interval '90 days'`);
  const won = num(rows[0].won);
  return won >= 3 ? Math.round((won / num(rows[0].leads)) * 10_000) / 100 : null;
}

/** `instead`: the cut autopilot may make while this pause is not made (`Snapshot.covered`). */
export type PlanRow = typeof managerRecommendation.$inferSelect & { decidedByName: string | null; instead?: typeof managerRecommendation.$inferSelect };

/** The plan: open rows and today's decided ones of all these accounts, most money at stake first, with each account's latest run. */
export async function planRows(accountIds: string[]): Promise<{ rows: PlanRow[]; runs: Map<string, PlanRun> }> {
  if (!accountIds.length) return { rows: [], runs: new Map() };
  const { date } = planDay();
  const [rows, runs, { currencies }] = await Promise.all([
    db
      .select({ row: managerRecommendation, decidedBy: user.name })
      .from(managerRecommendation)
      .leftJoin(user, eq(user.id, managerRecommendation.decidedById))
      .where(
        and(
          inArray(managerRecommendation.adAccountId, accountIds),
          or(eq(managerRecommendation.status, "open"), and(inArray(managerRecommendation.status, ["applied", "dismissed"]), eq(managerRecommendation.planDate, date))),
        ),
      ),
    latestRuns(accountIds),
    statsScopes(),
  ]);
  const hidden = rows.flatMap(({ row }) => (row.status === "open" && row.snapshot.covered ? [row] : []));
  const insteadOf = (r: typeof managerRecommendation.$inferSelect) => (r.status === "open" ? hidden.find((h) => h.snapshot.covered?.by.some((o) => o.id === r.objectId)) : undefined);
  return { rows: byStake(rows.filter((r) => !hidden.includes(r.row)).map((r) => ({ ...r.row, decidedByName: r.decidedBy, instead: insteadOf(r.row) })), currencies.map((c) => c.currency)), runs };
}

/**
 * Confirms a recommendation's change through feature 014 (the member saw the live preview in its dialog, perhaps with
 * another amount): on success the row is `applied` and points at the `ad_change`. A budget that is no longer the one the
 * plan saw is refused, because the proposal's amount may then raise what it meant to cut; a raise keeps the account's caps.
 */
export async function applyRecommendation(memberId: string, id: string, request: ChangeRequest, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<ChangeOutcome> {
  const [row] = await db.select().from(managerRecommendation).where(eq(managerRecommendation.id, id));
  if (!row) return { ok: false, error: "not_found" };
  // Pressed again after a lost answer: what became of the first press, as in every change dialog.
  if (row.status !== "open") return (await byKey(request.key, request, memberId)) ?? { ok: false, error: "not_open" };
  const p = row.proposed;
  if (p.type === "link" || p.type === "info") return { ok: false, error: "invalid" };
  const asked = p.type === "budget" ? request.field === "daily_budget" : request.field === "status" && request.after === (p.type === "pause" ? "paused" : "active");
  if (!asked || request.id !== row.objectId || request.type !== p.objectType || !row.snapshot.writable) return { ok: false, error: "invalid" };
  let caps: Awaited<ReturnType<typeof raiseWithinCaps>> | undefined;
  if (p.type === "budget") {
    const { currency } = row.snapshot;
    if (request.before !== majorToMetaAmount(String(p.before), currency)?.toString()) return { ok: false, error: "plan_outdated" };
    if (BigInt(request.after) > BigInt(request.before)) caps = await raiseWithinCaps(row.adAccountId, row.objectId, Number(metaAmountToMajor(BigInt(request.after), currency)), currency);
  }
  // What still fits the caps, beside the code that refuses.
  const fits: { most?: number | null } = {};
  const result = await applyChange(memberId, request, allowed, async (tx) => {
    // The lock under which a member saves a campaign's maximum: it cannot change between this look and the recorded row.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`manager_autopilot:${row.adAccountId}`}))`);
    // Judged by another maximum of the campaign than it has now: what it proposes may no longer hold.
    if (p.type !== "resume" && (await campaignMaxOf(tx, { type: p.objectType, id: row.objectId })) !== (row.snapshot.maxCpl ?? null)) return "max_cpl_changed";
    const refused = await caps?.(tx);
    if (refused?.most !== undefined) fits.most = refused.most;
    return refused?.error ?? null;
  });
  if (!result.ok) return { ...result, ...fits };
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
  return row ? { ok: true } : { ok: false, error: "not_open" };
}

// ---- Test log

/** `cpl`: null while it is not known, or where the ad is not for leads of forms. */
export type TestSide = { id: string; name: string; spend: number; leads: number; cpl: number | null; clicks: number; impressions: number; leadsUnknown?: boolean };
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
      if (!o) return { side: { id, name: names.get(id) ?? id, spend: 0, leads: 0, cpl: null, clicks: 0, impressions: 0 }, totals: null };
      const f = await sideFigures(o, { since: t.startedOn, until: t.endsOn < date ? t.endsOn : date });
      const totals = { ...f.totals, reach: null };
      return { side: { id, name: o.name, spend: f.totals.spend, leads: f.totals.leads, cpl: metricValues(totals).cpl, clicks: f.totals.clicks, impressions: f.totals.impressions, leadsUnknown: f.totals.leadsUnknown }, totals };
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

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { adAccount, adAccountGoal, adChange, appSetting, AUTOPILOT_ACTIONS, type AutopilotAction, managerAutopilot, managerRecommendation } from "@/db/schema";
import { accessFor, applyAutopilotChange, STALE } from "@/lib/ad-changes";
import { db } from "@/lib/db";
import { activeDailyBudgets, weekSoFar } from "@/lib/manager/budgets";
import { budgetStep, weekRoom } from "@/lib/manager/engine";
import { leadsProblem } from "@/lib/manager/leads-known";
import { managerRules, MANAGER_TIME_ZONE, planDay } from "@/lib/manager/settings";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import type { Tx } from "@/lib/team";

// Feature 019, constitution IV: an account's autopilot carries out today's open pause / scale / cut rows of the actions
// it was given, within its hard caps, through the same `ad_change` + `adsWrite` path as a member. It never resumes,
// activates, creates or deletes. A cap that refuses leaves the row open with its code; any other failure also stops the
// account's autopilot for the rest of the day.

/** Refusals by a cap: the row waits (open, with the code), autopilot goes on with the next one. */
const CAP_CODES: Record<string, true> = { action_off: true, change_in_progress: true, cooldown: true, step_too_large: true, daily_cap: true, budgets_unknown: true, weekly_cap: true, spend_unknown: true, already_set: true, not_open: true, leads_unknown: true, leads_newer: true, site_leads: true };
const STOP_CODES: Record<string, true> = { autopilot_off: true, autopilot_daily_limit: true };

export type AutopilotSummary = { applied: number; refused: number; stopped: string | null };

// A read of the account's budgets older than this is made again before the next increase.
const BUDGETS_FRESH_MS = 2 * 60_000;
/** A write whose outcome nobody knows counts like one that landed, and so does an edit Meta took but did not keep whole. */
const MAY_HAVE_LANDED = sql`(${adChange.state} <> 'failed' or ${adChange.errorCode} like '%\\_unavailable' or ${adChange.errorCode} in ('interrupted', 'edit_not_kept'))`;

/** The switches, the policy and the goal's caps as they are now; null when autopilot may not act (kill switch: stops at once). */
async function stillAllowed(tx: Tx | typeof db, accountId: string, today: string) {
  const [global] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "manager_autopilot_global"));
  if (global && JSON.parse(global.value).enabled === false) return null;
  const [policy] = (await tx.select({ policy: managerAutopilot }).from(managerAutopilot).innerJoin(adAccount, and(eq(adAccount.id, managerAutopilot.adAccountId), eq(adAccount.tracked, true))).where(eq(managerAutopilot.adAccountId, accountId))).map((r) => r.policy);
  const [goal] = await tx.select({ dailyCap: adAccountGoal.dailySpendCap, weeklyCap: adAccountGoal.weeklySpendCap }).from(adAccountGoal).where(eq(adAccountGoal.adAccountId, accountId));
  if (!policy?.enabled || policy.stoppedOn === today || !goal?.dailyCap || !goal.weeklyCap) return null;
  return { policy, dailyCap: Number(goal.dailyCap), weeklyCap: Number(goal.weeklyCap) };
}

/** What all daily budgets of the account may come to within its weekly cap; null when the results were not synced today. */
async function roomThisWeek(tx: Tx | typeof db, accountId: string, cap: number, now: Date): Promise<number | null> {
  const { week, today, daysLeft } = await weekSoFar(tx, accountId, now);
  return today === null ? null : weekRoom(cap, week, today, daysLeft);
}

/**
 * Whether anything else on the account may spend more than `since` read: a budget changed, or an object switched on, by
 * anyone since then or on its way now. What the read did not see must not make room for an increase.
 */
async function movedSince(tx: Tx | typeof db, accountId: string, objectId: string, since: Date) {
  const { rows } = await tx.execute(sql`
    select 1 from ad_change c
    where c.ad_account_id = ${accountId} and c.object_id <> ${objectId}
      and (c.field in ('daily_budget', 'lifetime_budget') or (c.field = 'status' and c.after = 'active'))
      and ((c.state = 'pending' and c.requested_at > now() - ${STALE}::interval) or c.requested_at >= ${since.toISOString()}::timestamptz at time zone 'UTC' or c.applied_at >= ${since.toISOString()}::timestamptz at time zone 'UTC')
    limit 1`);
  return rows.length > 0;
}

export async function runAutopilot(accountId: string, now = new Date()): Promise<AutopilotSummary> {
  const summary: AutopilotSummary = { applied: 0, refused: 0, stopped: null };
  const { date: today } = planDay(now);
  // A run may cross midnight: the day's rows, count and stop are the day's it started on, so it ends with it.
  const started = Date.now();
  const clock = () => new Date(now.getTime() + Date.now() - started);
  const dayOver = () => planDay(clock()).date !== today;
  const start = await stillAllowed(db, accountId, today);
  // Only these, whatever the stored policy says: every other kind waits for a member (constitution IV).
  const actions = AUTOPILOT_ACTIONS.filter((a) => start?.policy.actions.includes(a));
  if (!start || !actions.length) return summary;
  const [account] = await db.select({ currency: adAccount.currency }).from(adAccount).where(and(eq(adAccount.id, accountId), eq(adAccount.tracked, true)));
  if (!account || (await accessFor(accountId)) !== "ok") return summary;
  const rules = await managerRules();
  const rows = await db
    .select()
    .from(managerRecommendation)
    .where(and(eq(managerRecommendation.adAccountId, accountId), eq(managerRecommendation.status, "open"), eq(managerRecommendation.planDate, today), inArray(managerRecommendation.kind, actions)))
    .orderBy(asc(managerRecommendation.priority));
  const toMajor = (units: string | number) => Number(metaAmountToMajor(BigInt(units), account.currency));
  let budgets: { at: Date; byObject: Map<string, number> | null } | null = null;

  for (const row of rows) {
    const p = row.proposed;
    if (p.type !== "pause" && p.type !== "budget") continue;
    const up = row.kind === "scale_budget";
    if (dayOver()) break;
    if (up && (!budgets || Date.now() - budgets.at.getTime() > BUDGETS_FRESH_MS)) {
      const at = new Date();
      budgets = { at, byObject: await activeDailyBudgets(accountId) };
    }
    const seen = budgets;
    if (up && !seen?.byObject?.has(row.objectId)) {
      summary.refused++;
      await db.update(managerRecommendation).set({ errorCode: "budgets_unknown" }).where(and(eq(managerRecommendation.id, row.id), eq(managerRecommendation.status, "open")));
      continue;
    }
    /** What everything else on the account may spend in a day. */
    const others = up ? [...(seen?.byObject ?? [])].reduce((sum, [id, daily]) => (id === row.objectId ? sum : sum + daily), 0) : 0;
    const fresh = await stillAllowed(db, accountId, today);
    const week = up && fresh ? await roomThisWeek(db, accountId, fresh.weeklyCap, clock()) : null;
    const decide = (live: string): string | { error: string } => {
      if (p.type === "pause") return "paused";
      if (!fresh) return { error: "autopilot_off" };
      const before = toMajor(live);
      const stepped = budgetStep(before, Math.min(rules.stepPct, fresh.policy.maxStepPct), up ? 1 : -1);
      if (up && week === null) return { error: "spend_unknown" };
      const after = up ? Math.min(stepped, Math.floor(Math.min(fresh.dailyCap, week ?? 0) - others)) : stepped;
      if (up ? after <= before : after >= before) return { error: up && stepped > before ? ((week ?? 0) < fresh.dailyCap ? "weekly_cap" : "daily_cap") : "already_set" };
      return majorToMetaAmount(String(after), account.currency)?.toString() ?? { error: "budget_invalid" };
    };
    /** Every cap on this change that must still hold, from the policy, the goal and the row as they are now. */
    const within = async (tx: Tx | typeof db, before: string, after: string): Promise<string | null> => {
      const caps = dayOver() ? null : await stillAllowed(tx, accountId, today);
      if (!caps) return "autopilot_off";
      if (!caps.policy.actions.includes(row.kind as AutopilotAction)) return "action_off";
      const [current] = await tx.select({ status: managerRecommendation.status }).from(managerRecommendation).where(eq(managerRecommendation.id, row.id)).for("update");
      if (current?.status !== "open") return "not_open";
      const unsure = await leadsProblem(tx, accountId, { type: p.objectType, id: row.objectId }, { at: row.createdAt, leads: row.snapshot.leads, window: row.snapshot.window }, clock());
      if (unsure) return unsure;
      if (p.type === "pause") return null;
      const [b, a] = [toMajor(before), toMajor(after)];
      if (Math.abs(a - b) > (b * caps.policy.maxStepPct) / 100 + 1e-9) return "step_too_large";
      if (!up) return null;
      if (!seen || (await movedSince(tx, accountId, row.objectId, seen.at))) return "change_in_progress";
      if (others + a > caps.dailyCap + 1e-9) return "daily_cap";
      const room = await roomThisWeek(tx, accountId, caps.weeklyCap, clock());
      return room === null ? "spend_unknown" : others + a > room + 1e-9 ? "weekly_cap" : null;
    };
    let recorded: [before: string, after: string] | null = null;
    // Under the account's lock, before the change is recorded: also how many there were, and how recently.
    const check = async (tx: Tx, before: string, after: string): Promise<string | null> => {
      const refused = await within(tx, before, after);
      if (refused) return refused;
      const [policy] = await tx.select().from(managerAutopilot).where(eq(managerAutopilot.adAccountId, accountId));
      const [{ done }] = await tx
        .select({ done: sql<number>`count(*)::int` })
        .from(adChange)
        .where(
          and(
            eq(adChange.adAccountId, accountId),
            eq(adChange.actor, "autopilot"),
            MAY_HAVE_LANDED,
            sql`(${adChange.requestedAt} at time zone 'UTC' at time zone ${MANAGER_TIME_ZONE})::date = ${today}::date`,
            // A member switching the autopilot on again (confirming its caps) starts a new count for the day.
            policy.enabledAt ? sql`${adChange.requestedAt} >= ${policy.enabledAt}` : undefined,
          ),
        );
      if (done >= policy.maxChangesPerDay) return "autopilot_daily_limit";
      const [recent] = await tx
        .select({ id: adChange.id })
        .from(adChange)
        .where(and(eq(adChange.objectId, row.objectId), MAY_HAVE_LANDED, sql`${adChange.requestedAt} > now() - make_interval(days => ${policy.cooldownDays})`))
        .limit(1);
      if (recent) return "cooldown";
      recorded = [before, after];
      return null;
    };
    // Once more right before the write: a member may have dismissed the row or lowered a cap during the live read.
    const guard = async () => (recorded ? within(db, ...recorded) : "not_open");
    const result = await applyAutopilotChange({
      recommendationId: row.id,
      target: { type: p.objectType, id: row.objectId },
      field: p.type === "pause" ? "status" : "daily_budget",
      decide,
      check,
      guard,
    });
    // What this run changed is read again before the next increase.
    if (p.type === "budget") budgets = null;
    if (result.ok) {
      summary.applied++;
      await db
        .update(managerRecommendation)
        .set({ status: "applied", adChangeId: result.changeId ?? null, decidedAt: new Date(), errorCode: null })
        // Dismissed in the instant of the write: what happened is what the row says.
        .where(and(eq(managerRecommendation.id, row.id), inArray(managerRecommendation.status, ["open", "dismissed"])));
      continue;
    }
    summary.refused++;
    await db.update(managerRecommendation).set({ errorCode: result.error }).where(and(eq(managerRecommendation.id, row.id), eq(managerRecommendation.status, "open")));
    if (CAP_CODES[result.error]) continue;
    if (STOP_CODES[result.error]) {
      summary.stopped = result.error;
      break;
    }
    // A failed change: nothing more today on this account (the row keeps its code for the members).
    await db.update(managerAutopilot).set({ stoppedOn: today, stopReason: result.error, updatedAt: new Date() }).where(eq(managerAutopilot.adAccountId, accountId));
    summary.stopped = result.error;
    break;
  }
  return summary;
}

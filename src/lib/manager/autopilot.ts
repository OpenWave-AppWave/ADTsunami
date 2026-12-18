import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { adAccount, adAccountGoal, adChange, appSetting, type AutopilotAction, managerAutopilot, managerRecommendation } from "@/db/schema";
import { accessFor, applyAutopilotChange } from "@/lib/ad-changes";
import { db } from "@/lib/db";
import { budgetStep } from "@/lib/manager/engine";
import { managerRules, MANAGER_TIME_ZONE, planDay } from "@/lib/manager/settings";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import type { Tx } from "@/lib/team";

// Feature 019, constitution IV: an account's autopilot carries out today's open pause / scale / cut rows of the actions
// it was given, within its hard caps, through the same `ad_change` + `adsWrite` path as a member. It never resumes,
// activates, creates or deletes. A cap that refuses leaves the row open with its code; any other failure also stops the
// account's autopilot for the rest of the day.

/** Refusals by a cap: the row waits (open, with the code), autopilot goes on with the next one. */
const CAP_CODES: Record<string, true> = { action_off: true, change_in_progress: true, cooldown: true, step_too_large: true, daily_cap: true, weekly_cap: true, already_set: true, not_open: true };
const STOP_CODES: Record<string, true> = { autopilot_off: true, autopilot_daily_limit: true };

export type AutopilotSummary = { applied: number; refused: number; stopped: string | null };

/** The switches, the policy and the goal's caps as they are now; null when autopilot may not act (kill switch: stops at once). */
async function stillAllowed(tx: Tx | typeof db, accountId: string, today: string) {
  const [global] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "manager_autopilot_global"));
  if (global && JSON.parse(global.value).enabled === false) return null;
  const [policy] = await tx.select().from(managerAutopilot).where(eq(managerAutopilot.adAccountId, accountId));
  const [goal] = await tx.select({ dailyCap: adAccountGoal.dailySpendCap, weeklyCap: adAccountGoal.weeklySpendCap }).from(adAccountGoal).where(eq(adAccountGoal.adAccountId, accountId));
  if (!policy?.enabled || policy.stoppedOn === today || !goal?.dailyCap || !goal.weeklyCap) return null;
  return { policy, dailyCap: Number(goal.dailyCap), weeklyCap: Number(goal.weeklyCap) };
}

/**
 * How much the account's daily budgets moved since the recommendation was computed, apart from its own object (any
 * actor, pending or applied), in offset units: the plan's snapshot does not know these, the daily cap must.
 */
async function budgetDrift(tx: Tx | typeof db, accountId: string, recommendationId: string, objectId: string) {
  const { rows } = await tx.execute<{ drift: string }>(sql`
    select coalesce(sum(c.after::numeric - c.before::numeric), 0)::text drift from ad_change c
    where c.ad_account_id = ${accountId} and c.field = 'daily_budget' and c.state <> 'failed' and c.object_id <> ${objectId}
      and c.requested_at >= (select created_at from manager_recommendation where id = ${recommendationId})`);
  return Number(rows[0].drift);
}

export async function runAutopilot(accountId: string, now = new Date()): Promise<AutopilotSummary> {
  const summary: AutopilotSummary = { applied: 0, refused: 0, stopped: null };
  const { date: today, monday } = planDay(now);
  const start = await stillAllowed(db, accountId, today);
  if (!start || !start.policy.actions.length) return summary;
  const [account] = await db.select({ currency: adAccount.currency }).from(adAccount).where(and(eq(adAccount.id, accountId), eq(adAccount.tracked, true)));
  if (!account || (await accessFor(accountId)) !== "ok") return summary;
  const rules = await managerRules();
  const rows = await db
    .select()
    .from(managerRecommendation)
    .where(and(eq(managerRecommendation.adAccountId, accountId), eq(managerRecommendation.status, "open"), eq(managerRecommendation.planDate, today), inArray(managerRecommendation.kind, start.policy.actions)))
    .orderBy(asc(managerRecommendation.priority));
  const toMajor = (units: string | number) => Number(metaAmountToMajor(BigInt(units), account.currency));
  const unit = toMajor(1);

  for (const row of rows) {
    const p = row.proposed;
    if (p.type !== "pause" && p.type !== "budget") continue;
    const up = row.kind === "scale_budget";
    // The day's other budgets: as the plan saw them, plus what changed on other objects since (this run included).
    const othersFrom = async (tx: Tx | typeof db) => (row.snapshot.budgetsTotal ?? 0) - (row.snapshot.budgetBefore ?? 0) + (await budgetDrift(tx, accountId, row.id, row.objectId)) * unit;
    const fresh = await stillAllowed(db, accountId, today);
    const others = await othersFrom(db);
    const decide = (live: string): string | { error: string } => {
      if (p.type === "pause") return "paused";
      if (!fresh) return { error: "autopilot_off" };
      const before = toMajor(live);
      const stepped = budgetStep(before, Math.min(rules.stepPct, fresh.policy.maxStepPct), up ? 1 : -1);
      const after = up ? Math.min(stepped, Math.floor(fresh.dailyCap - others)) : stepped;
      if (up ? after <= before : after >= before) return { error: up && stepped > before ? "daily_cap" : "already_set" };
      return majorToMetaAmount(String(after), account.currency)?.toString() ?? { error: "budget_invalid" };
    };
    // Every cap from the policy and the goal as they are now, under the account's lock.
    const check = async (tx: Tx, before: string, after: string): Promise<string | null> => {
      const caps = await stillAllowed(tx, accountId, today);
      if (!caps) return "autopilot_off";
      if (!caps.policy.actions.includes(row.kind as AutopilotAction)) return "action_off";
      const [current] = await tx.select({ status: managerRecommendation.status }).from(managerRecommendation).where(eq(managerRecommendation.id, row.id)).for("update");
      if (current?.status !== "open") return "not_open";
      const [{ done }] = await tx
        .select({ done: sql<number>`count(*)::int` })
        .from(adChange)
        .where(
          and(
            eq(adChange.adAccountId, accountId),
            eq(adChange.actor, "autopilot"),
            sql`${adChange.state} <> 'failed'`,
            sql`(${adChange.requestedAt} at time zone 'UTC' at time zone ${MANAGER_TIME_ZONE})::date = ${today}::date`,
            // A member switching the autopilot on again (confirming its caps) starts a new count for the day.
            caps.policy.enabledAt ? sql`${adChange.requestedAt} >= ${caps.policy.enabledAt}` : undefined,
          ),
        );
      if (done >= caps.policy.maxChangesPerDay) return "autopilot_daily_limit";
      const [recent] = await tx
        .select({ id: adChange.id })
        .from(adChange)
        .where(and(eq(adChange.objectId, row.objectId), sql`${adChange.state} <> 'failed'`, sql`${adChange.requestedAt} > now() - make_interval(days => ${caps.policy.cooldownDays})`))
        .limit(1);
      if (recent) return "cooldown";
      if (p.type === "pause") return null;
      const [b, a] = [toMajor(before), toMajor(after)];
      if (Math.abs(a - b) > (b * caps.policy.maxStepPct) / 100 + 1e-9) return "step_too_large";
      if (!up) return null;
      if ((await othersFrom(tx)) + a > caps.dailyCap + 1e-9) return "daily_cap";
      const [{ spent }] = (
        await tx.execute<{ spent: string }>(sql`select coalesce(sum(spend), 0) spent from ad_day where ad_account_id = ${accountId} and day >= ${monday}`)
      ).rows;
      return Number(spent) >= caps.weeklyCap ? "weekly_cap" : null;
    };
    const guard = async () => {
      const caps = await stillAllowed(db, accountId, today);
      return !caps ? "autopilot_off" : caps.policy.actions.includes(row.kind as AutopilotAction) ? null : "action_off";
    };
    const result = await applyAutopilotChange({
      recommendationId: row.id,
      target: { type: p.type === "pause" ? "ad" : p.objectType, id: row.objectId },
      field: p.type === "pause" ? "status" : "daily_budget",
      decide,
      check,
      guard,
    });
    if (result.ok) {
      summary.applied++;
      await db
        .update(managerRecommendation)
        .set({ status: "applied", adChangeId: result.changeId ?? null, decidedAt: new Date(), errorCode: null })
        .where(and(eq(managerRecommendation.id, row.id), eq(managerRecommendation.status, "open")));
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

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { adAccount, adAccountGoal, adChange, appSetting, managerAutopilot, managerRecommendation } from "@/db/schema";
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
const CAP_CODES: Record<string, true> = { change_in_progress: true, cooldown: true, step_too_large: true, daily_cap: true, weekly_cap: true, already_set: true, not_open: true };
const STOP_CODES: Record<string, true> = { autopilot_off: true, autopilot_daily_limit: true };

export type AutopilotSummary = { applied: number; refused: number; stopped: string | null };

/** The switches and caps, read again inside the write's transaction (kill switch: stops at once). */
async function stillAllowed(tx: Tx, accountId: string, today: string) {
  const [global] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "manager_autopilot_global"));
  if (global && JSON.parse(global.value).enabled === false) return null;
  const [policy] = await tx.select().from(managerAutopilot).where(eq(managerAutopilot.adAccountId, accountId));
  return policy?.enabled && policy.stoppedOn !== today ? policy : null;
}

export async function runAutopilot(accountId: string, now = new Date()): Promise<AutopilotSummary> {
  const summary: AutopilotSummary = { applied: 0, refused: 0, stopped: null };
  const { date: today, monday } = planDay(now);
  const policy = await db.transaction((tx) => stillAllowed(tx, accountId, today));
  if (!policy || !policy.actions.length) return summary;
  const [account] = await db.select({ currency: adAccount.currency, timeZone: adAccount.timeZone }).from(adAccount).where(and(eq(adAccount.id, accountId), eq(adAccount.tracked, true)));
  const [goal] = await db.select().from(adAccountGoal).where(eq(adAccountGoal.adAccountId, accountId));
  if (!account || !goal?.dailySpendCap || !goal.weeklySpendCap || (await accessFor(accountId)) !== "ok") return summary;
  const dailyCap = Number(goal.dailySpendCap);
  const weeklyCap = Number(goal.weeklySpendCap);
  const rules = await managerRules();
  const step = Math.min(rules.stepPct, policy.maxStepPct);
  const rows = await db
    .select()
    .from(managerRecommendation)
    .where(and(eq(managerRecommendation.adAccountId, accountId), eq(managerRecommendation.status, "open"), eq(managerRecommendation.planDate, today), inArray(managerRecommendation.kind, policy.actions)))
    .orderBy(asc(managerRecommendation.priority));

  for (const row of rows) {
    const p = row.proposed;
    if (p.type !== "pause" && p.type !== "budget") continue;
    const up = row.kind === "scale_budget";
    const toMajor = (units: string) => Number(metaAmountToMajor(BigInt(units), account.currency));
    // The day's other budgets as the plan saw them: the daily cap counts them with this one's new value.
    const others = (row.snapshot.budgetsTotal ?? 0) - (row.snapshot.budgetBefore ?? 0);
    const decide = (live: string): string | { error: string } => {
      if (p.type === "pause") return "paused";
      const before = toMajor(live);
      const stepped = budgetStep(before, step, up ? 1 : -1);
      const after = up ? Math.min(stepped, Math.floor(dailyCap - others)) : stepped;
      if (up ? after <= before : after >= before) return { error: up && stepped > before ? "daily_cap" : "already_set" };
      return majorToMetaAmount(String(after), account.currency)?.toString() ?? { error: "budget_invalid" };
    };
    const check = async (tx: Tx, before: string, after: string): Promise<string | null> => {
      if (!(await stillAllowed(tx, accountId, today))) return "autopilot_off";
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
          ),
        );
      if (done >= policy.maxChangesPerDay) return "autopilot_daily_limit";
      const [recent] = await tx
        .select({ id: adChange.id })
        .from(adChange)
        .where(and(eq(adChange.objectId, row.objectId), sql`${adChange.state} <> 'failed'`, sql`${adChange.requestedAt} > now() - make_interval(days => ${policy.cooldownDays})`))
        .limit(1);
      if (recent) return "cooldown";
      if (p.type === "pause") return null;
      const [b, a] = [toMajor(before), toMajor(after)];
      if (Math.abs(a - b) > (b * policy.maxStepPct) / 100 + 1e-9) return "step_too_large";
      if (!up) return null;
      if (others + a > dailyCap + 1e-9) return "daily_cap";
      const [{ spent }] = (
        await tx.execute<{ spent: string }>(sql`select coalesce(sum(spend), 0) spent from ad_day where ad_account_id = ${accountId} and day >= ${monday}`)
      ).rows;
      return Number(spent) >= weeklyCap ? "weekly_cap" : null;
    };
    const result = await applyAutopilotChange({
      recommendationId: row.id,
      target: { type: p.type === "pause" ? "ad" : p.objectType, id: row.objectId },
      field: p.type === "pause" ? "status" : "daily_budget",
      decide,
      check,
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

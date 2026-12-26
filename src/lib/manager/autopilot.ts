import { and, asc, eq, inArray, not, or, sql } from "drizzle-orm";
import { ad, adAccount, adAccountGoal, adChange, adset, appSetting, AUTOPILOT_ACTIONS, type AutopilotAction, campaign, managerAutopilot, managerRecommendation } from "@/db/schema";
import { accessFor, applyAutopilotChange, MAY_HAVE_LANDED } from "@/lib/ad-changes";
import { campaignMaxOf } from "@/lib/campaign-max";
import { db } from "@/lib/db";
import { activeDailyBudgets, movedSince, roomThisWeek, UNSURE_PAUSE } from "@/lib/manager/budgets";
import { budgetStep } from "@/lib/manager/engine";
import { leadsProblem } from "@/lib/manager/leads-known";
import { adsProblem } from "@/lib/manager/running-ads";
import { dismissedLately, managerRules, MANAGER_TIME_ZONE, planDay } from "@/lib/manager/settings";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import type { Tx } from "@/lib/team";

// Feature 019, constitution IV: an account's autopilot carries out today's open pause / scale / cut rows of the actions
// it was given, within its hard caps, through the same `ad_change` + `adsWrite` path as a member. It never resumes,
// activates, creates or deletes. A cap that refuses leaves the row open with its code; any other failure also stops the
// account's autopilot for the rest of the day.

/** Refusals by a cap: the row waits (open, with the code), autopilot goes on with the next one. */
const CAP_CODES: Record<string, true> = { action_off: true, change_in_progress: true, cooldown: true, step_too_large: true, daily_cap: true, budgets_unknown: true, weekly_cap: true, spend_unknown: true, already_set: true, not_open: true, leads_unknown: true, leads_newer: true, site_leads: true, own_max_cpl: true, dismissed: true, covered: true, adset_waits: true, last_ad: true, no_running_ad: true, ads_unread: true, changed_meanwhile: true };
// `provider_limit`: every further call would only add to it; the next run tries again.
const STOP_CODES: Record<string, true> = { provider_limit: true, autopilot_off: true, autopilot_daily_limit: true };

export type AutopilotSummary = { applied: number; refused: number; stopped: string | null };

// A read of the account's budgets older than this is made again before the next increase.
const BUDGETS_FRESH_MS = 2 * 60_000;

/** The switches, the policy and the goal's caps as they are now; null when autopilot may not act (kill switch: stops at once). */
async function stillAllowed(tx: Tx | typeof db, accountId: string, today: string) {
  const [global] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "manager_autopilot_global"));
  if (global && JSON.parse(global.value).enabled === false) return null;
  const [policy] = (await tx.select({ policy: managerAutopilot }).from(managerAutopilot).innerJoin(adAccount, and(eq(adAccount.id, managerAutopilot.adAccountId), eq(adAccount.tracked, true))).where(eq(managerAutopilot.adAccountId, accountId))).map((r) => r.policy);
  const [goal] = await tx.select({ dailyCap: adAccountGoal.dailySpendCap, weeklyCap: adAccountGoal.weeklySpendCap }).from(adAccountGoal).where(eq(adAccountGoal.adAccountId, accountId));
  if (!policy?.enabled || policy.stoppedOn === today || !goal?.dailyCap || !goal.weeklyCap) return null;
  return { policy, dailyCap: Number(goal.dailyCap), weeklyCap: Number(goal.weeklyCap) };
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
    /**
     * A campaign with its own maximum CPL is left to a member: autopilot was confirmed for the account's target. So is a
     * proposal judged by one that was taken away since. Else what
     * we do not know of the object's leads, or whether they changed since the proposal.
     */
    const unsureOf = async (tx: Tx | typeof db) => (row.snapshot.basis === "campaign" || (await campaignMaxOf(tx, { type: p.objectType, id: row.objectId })) !== null ? "own_max_cpl" : leadsProblem(tx, accountId, { type: p.objectType, id: row.objectId }, { at: row.createdAt, leads: row.snapshot.leads, window: row.snapshot.window, raise: up }, clock()));
    // First of all, so that the row names this reason and nothing is tried in vain; asked again before the write.
    const early = (await unsureOf(db)) ?? (await adsProblem(p.objectType, row.objectId, row.snapshot));
    // Nothing is left to save: no refusal to tell anybody of.
    if (early === "covered") continue;
    if (early) {
      summary.refused++;
      await db.update(managerRecommendation).set({ errorCode: early }).where(and(eq(managerRecommendation.id, row.id), eq(managerRecommendation.status, "open")));
      if (STOP_CODES[early]) {
        summary.stopped = early;
        break;
      }
      continue;
    }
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
      const [dismissed] = await tx
        .select({ id: managerRecommendation.id })
        .from(managerRecommendation)
        .where(and(eq(managerRecommendation.adAccountId, accountId), eq(managerRecommendation.kind, row.kind), eq(managerRecommendation.objectId, row.objectId), dismissedLately(clock())))
        .limit(1);
      if (dismissed) return "dismissed";
      // What a member kept on, or is still to decide on, as a whole: autopilot takes none of it apart.
      const adsetId = p.objectType === "ad" ? sql`(select ${ad.adsetId} from ${ad} where ${ad.id} = ${row.objectId})` : p.objectType === "adset" ? sql`${row.objectId}` : null;
      const [whole] = adsetId
        ? await tx
            .select({ status: managerRecommendation.status })
            .from(managerRecommendation)
            .where(and(eq(managerRecommendation.adAccountId, accountId), eq(managerRecommendation.kind, "pause_adset"), eq(managerRecommendation.objectId, adsetId), or(dismissedLately(clock()), eq(managerRecommendation.status, "open"))))
            .orderBy(asc(managerRecommendation.status))
            .limit(1)
        : [];
      if (whole) return whole.status === "open" ? "adset_waits" : "dismissed";
      const unsure = await unsureOf(tx);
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
        .where(and(eq(adChange.objectId, row.objectId), MAY_HAVE_LANDED, p.type === "pause" ? not(UNSURE_PAUSE) : undefined, sql`${adChange.requestedAt} > now() - make_interval(days => ${policy.cooldownDays})`))
        .limit(1);
      const table = { campaign, adset, ad }[p.objectType];
      const [elsewhere] = await tx.select({ id: table.id }).from(table).where(and(eq(table.id, row.objectId), sql`${table.changedAt} > now() - make_interval(days => ${policy.cooldownDays})`));
      if (recent || elsewhere) return "cooldown";
      recorded = [before, after];
      return null;
    };
    // Once more right before the write: somebody may have paused the other ads in Ads Manager, and a member dismissed the
    // row or lowered a cap during the live reads.
    const last = async () => (recorded ? within(db, ...recorded) : "not_open");
    const tell = (waiting: string[]) =>
      db.update(managerRecommendation).set({ snapshot: { ...row.snapshot, covered: row.snapshot.covered && { ...row.snapshot.covered, waiting } } }).where(eq(managerRecommendation.id, row.id));
    const guard = async () => (await adsProblem(p.objectType, row.objectId, row.snapshot, tell)) ?? (await last());
    const result = await applyAutopilotChange({
      recommendationId: row.id,
      target: { type: p.objectType, id: row.objectId },
      field: p.type === "pause" ? "status" : "daily_budget",
      decide,
      check,
      guard,
      last,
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

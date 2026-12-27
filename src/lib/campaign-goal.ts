import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, adAccount, alertRule, campaign, campaignGoal } from "@/db/schema";
import { alertCount, amountsByHand, campaignRule, keepCampaignRule, lockRule, ruleSeen } from "@/lib/alerts";
import { db } from "@/lib/db";
import { closeRate90 } from "@/lib/manager/view";
import { maxCpl } from "@/lib/max-cpl";
import type { Result } from "@/lib/team";

// The most a lead of one campaign may cost (feature 025), from what a member assumes about its customers. It takes the
// place of the account's target CPL for the campaign and what is in it. Nothing here is sent to Meta.

const pct = z.number().min(0.01).max(100);
const goalInput = z
  .object({ customerValue: z.number().positive().max(1e9), marketingPct: pct, closeRate: pct, notify: z.boolean() })
  .refine((g) => maxCpl(g.customerValue, g.marketingPct, g.closeRate) > 0);
export type CampaignGoalInput = z.input<typeof goalInput>;
/** What a member saw when asked about removing a maximum: as it was last saved, and its own rule. */
export const goalSeen = z.object({ at: z.number(), rule: ruleSeen.nullable() });
export type GoalSeen = z.infer<typeof goalSeen>;

async function trackedCampaign(id: unknown) {
  if (typeof id !== "string" || !/^\d{1,32}$/.test(id)) return null;
  const [row] = await db
    .select({ id: campaign.id, name: campaign.name, accountId: campaign.adAccountId })
    .from(campaign)
    .innerJoin(adAccount, and(eq(adAccount.id, campaign.adAccountId), eq(adAccount.tracked, true)))
    .where(eq(campaign.id, id));
  return row ?? null;
}

/** The campaign's assumptions, its maximum and its own alert rule (`notify`: that one is on); null without any. */
export async function campaignGoalOf(campaignId: string) {
  const [row] = await db
    .select({ customerValue: campaignGoal.customerValue, marketingPct: campaignGoal.marketingPct, closeRate: campaignGoal.closeRate, maxCpl: campaignGoal.maxCpl, at: campaignGoal.updatedAt, ruleId: alertRule.id, ruleAt: alertRule.updatedAt, alerts: alertCount, notify: sql<boolean>`coalesce(${alertRule.active}, false)` })
    .from(campaignGoal)
    .leftJoin(alertRule, and(eq(alertRule.id, campaignGoal.alertRuleId), campaignRule(campaignId, campaignGoal.maxCpl)))
    .where(eq(campaignGoal.campaignId, campaignId));
  if (!row) return null;
  const rule = row.ruleId && row.ruleAt ? { id: row.ruleId, at: row.ruleAt.getTime(), alerts: row.alerts } : null;
  return { customerValue: Number(row.customerValue), marketingPct: Number(row.marketingPct), closeRate: Number(row.closeRate), maxCpl: Number(row.maxCpl), at: row.at.getTime(), rule, notify: row.notify };
}

/** What the dialog starts from: what is set, the amounts rules made by hand watch at, and the share of leads won in the last 90 days as a hint (the campaign's, else its account's). */
export async function campaignGoalForm(id: unknown) {
  const found = await trackedCampaign(id);
  if (!found) return { ok: false, error: "not_found" } as const;
  const [goal, own, account] = await Promise.all([campaignGoalOf(found.id), closeRate90(found.accountId, found.id), closeRate90(found.accountId)]);
  const byHand = await amountsByHand(db, found.accountId, found.id, goal?.rule?.id ?? null);
  return { ok: true, goal, byHand, won: own !== null ? { rate: own, from: "campaign" as const } : account !== null ? { rate: account, from: "account" as const } : null } as const;
}

/** Sets the campaign's maximum, or takes it away (`input` null; with `seen` only while that still holds), with its alert rule and an event, in one transaction. */
export async function saveCampaignGoal(memberId: string, id: unknown, input: unknown, seen?: GoalSeen): Promise<Result> {
  const found = await trackedCampaign(id);
  if (!found) return { ok: false, error: "not_found" };
  const parsed = goalInput.nullable().safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const goal = parsed.data;
  return db.transaction(async (tx) => {
    // Autopilot asks for it under the same lock before it writes.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`manager_autopilot:${found.accountId}`}))`);
    const [before] = await tx.select({ ruleId: campaignGoal.alertRuleId, max: campaignGoal.maxCpl, at: campaignGoal.updatedAt }).from(campaignGoal).where(eq(campaignGoal.campaignId, found.id));
    if (!goal && !before) return { ok: true };
    if (!goal && seen) {
      const rule = before.ruleId ? (await lockRule(tx, and(eq(alertRule.id, before.ruleId), campaignRule(found.id, before.max))))?.seen : null;
      if (before.at.getTime() !== seen.at || rule?.at !== seen.rule?.at || rule?.alerts !== seen.rule?.alerts) return { ok: false, error: "max_cpl_limit_changed" };
    }
    const max = goal && maxCpl(goal.customerValue, goal.marketingPct, goal.closeRate);
    const alertRuleId = await keepCampaignRule(tx, memberId, { rule: before?.ruleId ? { id: before.ruleId, threshold: before.max } : null, accountId: found.accountId, campaignId: found.id, threshold: max, active: goal?.notify ?? false });
    if (goal) {
      const values = { customerValue: String(goal.customerValue), marketingPct: String(goal.marketingPct), closeRate: String(goal.closeRate), maxCpl: String(max), alertRuleId, updatedById: memberId, updatedAt: new Date() };
      await tx.insert(campaignGoal).values({ campaignId: found.id, ...values }).onConflictDoUpdate({ target: campaignGoal.campaignId, set: values });
    } else await tx.delete(campaignGoal).where(eq(campaignGoal.campaignId, found.id));
    // The winner badges ask for the maximum too: scored again at the worker's next tick.
    await tx.update(adAccount).set({ scoredAt: null }).where(eq(adAccount.id, found.accountId));
    await tx.insert(accountEvent).values({ type: "campaign_goal_set", actorId: memberId, detail: `${found.name.slice(0, 80)} · max CPL ${max ?? "—"}` });
    return { ok: true };
  });
}

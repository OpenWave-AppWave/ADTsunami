import { z } from "zod";
import { ALERT_CHANNELS, ALERT_KINDS, ALERT_WINDOWS, type AlertKind } from "@/db/schema";

// When each alert kind holds (feature 010), as pure functions: the worker feeds them the window's figures. Each returns
// the figures the alert shows (value against threshold) while its condition holds, else null.

export type Firing = { value: number; threshold: number };

/**
 * cpl_above, cost_per_qualified_above and cost_per_meeting_above: cost per lead (or qualified lead, or lead with a
 * meeting) above the threshold, judged only once the
 * window spent at least the threshold, so one early lead does not flip it. No lead yet: the cost is at least the spend.
 */
export function costAbove(spend: number, count: number, threshold: number): Firing | null {
  if (spend <= 0 || spend < threshold) return null;
  if (count <= 0) return { value: spend, threshold };
  const cost = spend / count;
  return cost > threshold ? { value: cost, threshold } : null;
}

/** spend_no_leads: at least the threshold spent in the window and no lead. */
export const spendWithoutLeads = (spend: number, leads: number, threshold: number): Firing | null => (leads === 0 && spend > 0 && spend >= threshold ? { value: spend, threshold } : null);

/** frequency_above: impressions per person reached over the window; unknown (null) without reach. */
export function frequencyAbove(impressions: number, reach: number, threshold: number): Firing | null {
  if (reach <= 0) return null;
  const frequency = impressions / reach;
  return frequency > threshold ? { value: frequency, threshold } : null;
}

/** budget_ending on an ad account: share of the spend cap used (percent) at or above the threshold percent; 0 = no cap. */
export function spendCapUsed(amountSpent: number, spendCap: number, thresholdPercent: number): Firing | null {
  if (spendCap <= 0) return null;
  const used = (amountSpent / spendCap) * 100;
  return used >= thresholdPercent ? { value: used, threshold: thresholdPercent } : null;
}

/** budget_ending on a campaign: lifetime budget left below one day of its average spend over the last 3 days. */
export function lifetimeBudgetEnding(remaining: number, lastThreeDaysSpend: number): Firing | null {
  const daily = lastThreeDaysSpend / 3;
  if (daily <= 0) return null;
  return remaining < daily ? { value: remaining, threshold: daily } : null;
}

/** What a member may set: frequency is ×, budget a percent of the spend cap, the rest money. */
export const DEFAULT_THRESHOLDS: Partial<Record<AlertKind, number>> = { frequency_above: 3, budget_ending: 90 };
const MAX_THRESHOLD: Record<AlertKind, number> = { cpl_above: 1e12, spend_no_leads: 1e12, cost_per_qualified_above: 1e12, cost_per_meeting_above: 1e12, frequency_above: 100, budget_ending: 100 };

/** A budget is judged as it stands: the window a rule of it has says nothing. */
const BUDGET_WINDOW = 7;

const ruleInput = z.object({
  kind: z.enum(ALERT_KINDS),
  scope: z.string().regex(/^(all|account:\d{1,32}|campaign:\d{1,32})$/),
  threshold: z.number().finite(),
  windowDays: z.literal(ALERT_WINDOWS),
  channels: z.array(z.enum(ALERT_CHANNELS)).max(10),
  active: z.boolean(),
});
export type RuleInput = z.input<typeof ruleInput>;
export type ParsedRule = { kind: AlertKind; scope: { kind: "all" } | { kind: "account" | "campaign"; id: string }; threshold: number; windowDays: number; channels: ("email" | "slack")[]; active: boolean };

/** Validates a rule from the form; the error codes are translated (`errors.*`). */
export function parseRule(input: unknown): { ok: true; value: ParsedRule } | { ok: false; error: "invalid" | "alert_threshold_invalid" | "alert_channels_required" } {
  const parsed = ruleInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.some((i) => i.path[0] === "threshold") ? "alert_threshold_invalid" : "invalid" };
  const { kind, scope, channels, active } = parsed.data;
  // As the database keeps it.
  const threshold = Number(parsed.data.threshold.toFixed(4));
  const windowDays = kind === "budget_ending" ? BUDGET_WINDOW : parsed.data.windowDays;
  if (threshold <= 0 || threshold > MAX_THRESHOLD[kind]) return { ok: false, error: "alert_threshold_invalid" };
  if (!channels.length) return { ok: false, error: "alert_channels_required" };
  const [scopeKind, id] = scope.split(":") as ["all" | "account" | "campaign", string | undefined];
  return {
    ok: true,
    value: { kind, scope: scopeKind === "all" ? { kind: "all" } : { kind: scopeKind, id: id as string }, threshold, windowDays, channels: [...new Set(channels)], active },
  };
}

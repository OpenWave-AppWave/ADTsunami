import { z } from "zod";

// Winners and creative fatigue (feature 012): the team's rules and how one ad is judged against its ad account.
// Pure, so the settings form, the dashboard and the worker share it.

export const AD_BADGES = ["winner", "loser", "neutral", "learning"] as const;
export type AdBadge = (typeof AD_BADGES)[number];
export const SCORE_WINDOWS = [7, 14, 30] as const;

const ratio = (min: number, max: number, value: number) => z.number().min(min).max(max).default(value);
const count = (value: number) => z.number().int().min(1).max(1000).default(value);

/** Team rules on `/settings/leads` ("Ocena reklam"); multipliers apply to the ad account's average in the window. */
export const scoreRulesSchema = z.object({
  windowDays: z.literal(SCORE_WINDOWS).default(14),
  minSpendMultiple: ratio(0.1, 20, 2),
  minLeads: count(5),
  winnerRatio: ratio(0.05, 1, 0.8),
  winnerMinLeads: count(3),
  winnerMinQualified: count(2),
  loserRatio: ratio(1, 20, 1.5),
  loserNoLeadsMultiple: ratio(0.1, 50, 3),
  tiredFrequency: ratio(1, 50, 3),
  tiredCtrRatio: ratio(0.05, 1, 0.7),
  tiredCplRatio: ratio(1, 20, 1.4),
});
export type ScoreRules = z.infer<typeof scoreRulesSchema>;
export const DEFAULT_SCORE_RULES: ScoreRules = scoreRulesSchema.parse({});

/** Why an ad has its badge; amounts in the ad account's currency, rendered by `AdScoreBadges`. */
export type ScoreReason =
  | { kind: "cpl"; value: number; base: number }
  | { kind: "cpq"; value: number; base: number }
  | { kind: "noLeads"; spend: number; base: number }
  | { kind: "learning"; spend: number; leads: number; minSpend: number | null; minLeads: number }
  | { kind: "otherGoal" }
  | { kind: "leadsUnread" }
  /** Days of the period are missing (`periodGap`). */
  | { kind: "daysMissing" }
  /** It would be a winner, but a lead costs more than its campaign's own maximum. */
  | { kind: "overMax"; value: number; base: number }
  | { kind: "frequency"; value: number }
  | { kind: "ctrDrop"; recent: number; before: number }
  | { kind: "cplRise"; recent: number; before: number };

/**
 * One ad's figures: `spend`, `leads` and `qualified` over the window; `frequency` over the last 7 days (null without a
 * reach reading); CTR of the last 3 days and of the 7 days before; CPL of the last 7 days and of the 7 days before.
 */
export type AdFigures = {
  /** Its campaign is for something else than leads: their number and cost say nothing about it. */
  otherGoal?: boolean;
  /** Some of its leads may not have reached us (`LeadKnowledge.unknown`): it cost at most what it says, and only that is judged. */
  leadsUnread?: boolean;
  spend: number;
  leads: number;
  qualified: number;
  frequency: number | null;
  ctrRecent: number | null;
  ctrBefore: number | null;
  cplRecent: number | null;
  cplBefore: number | null;
};
/** The ad account's cost per lead and per qualified lead over the same window; null when it has none. */
export type Baseline = { cpl: number | null; cpq: number | null };
export type Score = { badge: AdBadge; tired: boolean; cpl: number | null; cpq: number | null; reasons: ScoreReason[] };

// Amounts are floats: a value exactly on a threshold (CPL 48.80 at 0.8 × 61.00) must count as on it.
const EPSILON = 1e-9;
const atMost = (value: number, limit: number) => value <= limit * (1 + EPSILON);
const atLeast = (value: number, limit: number) => value >= limit * (1 - EPSILON);
const positive = (v: number | null): v is number => v !== null && v > 0;

/** Enough data to judge an ad: spend of at least `minSpendMultiple` × the account's CPL, or `minLeads` leads. */
export function enoughData(spend: number, leads: number, baseCpl: number | null, rules: Pick<ScoreRules, "minSpendMultiple" | "minLeads">) {
  return leads >= rules.minLeads || (positive(baseCpl) && atLeast(spend, rules.minSpendMultiple * baseCpl));
}

/**
 * Winner, loser, neutral or learning (not enough data), and whether its creative is tired. A winner by cost per
 * qualified lead stays a winner even when its CPL alone would make it a loser. Tired needs a judged ad (not learning).
 * An ad of a campaign that is not for leads is never judged (feature 022). One whose leads are not all known is judged only
 * when it does well without the missing ones, and never tired by the cost of a lead.
 */
export function classifyAd(f: AdFigures, base: Baseline, rules: ScoreRules): Score {
  const cpl = f.leads > 0 ? f.spend / f.leads : null;
  const cpq = f.qualified > 0 ? f.spend / f.qualified : null;
  if (f.otherGoal) return { badge: "learning", tired: false, cpl, cpq, reasons: [{ kind: "otherGoal" }] };
  if (f.leadsUnread && !(positive(cpl) && positive(base.cpl) && atMost(cpl, base.cpl))) return { badge: "learning", tired: false, cpl, cpq, reasons: [{ kind: "leadsUnread" }] };
  if (!enoughData(f.spend, f.leads, base.cpl, rules)) {
    const minSpend = positive(base.cpl) ? rules.minSpendMultiple * base.cpl : null;
    return { badge: "learning", tired: false, cpl, cpq, reasons: [{ kind: "learning", spend: f.spend, leads: f.leads, minSpend, minLeads: rules.minLeads }] };
  }
  const reasons: ScoreReason[] = [];
  const cplReason = cpl !== null && positive(base.cpl) ? ({ kind: "cpl", value: cpl, base: base.cpl } as const) : null;
  const cpqReason = cpq !== null && positive(base.cpq) ? ({ kind: "cpq", value: cpq, base: base.cpq } as const) : null;
  // Leads without spend are no cheap ones: their figures are missing.
  const winByCpl = f.spend > 0 && cplReason !== null && f.leads >= rules.winnerMinLeads && atMost(cplReason.value, rules.winnerRatio * cplReason.base);
  const winByCpq = f.spend > 0 && cpqReason !== null && f.qualified >= rules.winnerMinQualified && atMost(cpqReason.value, rules.winnerRatio * cpqReason.base);
  const loseByCpl = cplReason !== null && atLeast(cplReason.value, rules.loserRatio * cplReason.base);
  const loseByNoLeads = f.leads === 0 && positive(base.cpl) && atLeast(f.spend, rules.loserNoLeadsMultiple * base.cpl);
  let badge: AdBadge = "neutral";
  if (winByCpl || winByCpq) {
    badge = "winner";
    if (winByCpl) reasons.push(cplReason);
    if (winByCpq) reasons.push(cpqReason);
  } else if (loseByCpl || loseByNoLeads) {
    badge = "loser";
    reasons.push(loseByCpl ? cplReason : { kind: "noLeads", spend: f.spend, base: base.cpl as number });
  } else if (cplReason) reasons.push(cplReason);

  const ctrDrop = f.ctrRecent !== null && positive(f.ctrBefore) && atMost(f.ctrRecent, rules.tiredCtrRatio * f.ctrBefore);
  const cplRise = !f.leadsUnread && f.cplRecent !== null && positive(f.cplBefore) && atLeast(f.cplRecent, rules.tiredCplRatio * f.cplBefore);
  const tired = f.frequency !== null && atLeast(f.frequency, rules.tiredFrequency) && (ctrDrop || cplRise);
  if (tired) {
    reasons.push({ kind: "frequency", value: f.frequency as number });
    if (ctrDrop) reasons.push({ kind: "ctrDrop", recent: f.ctrRecent as number, before: f.ctrBefore as number });
    if (cplRise) reasons.push({ kind: "cplRise", recent: f.cplRecent as number, before: f.cplBefore as number });
  }
  return { badge, tired, cpl, cpq, reasons };
}

/** How much better than the account a winner is (0.3 = 30 % cheaper), by CPL or cost per qualified, whichever is more. */
export function improvement(s: { cpl: number | null; baselineCpl: number | null; cpq: number | null; baselineCpq: number | null }) {
  const gains = [s.cpl !== null && positive(s.baselineCpl) ? 1 - s.cpl / s.baselineCpl : null, s.cpq !== null && positive(s.baselineCpq) ? 1 - s.cpq / s.baselineCpq : null];
  return Math.max(...gains.filter((g): g is number => g !== null), Number.NEGATIVE_INFINITY);
}

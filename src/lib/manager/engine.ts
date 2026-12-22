import { z } from "zod";

// The AI campaign manager's rules (feature 019): pure and deterministic, so every recommendation is computed in code
// with the numbers it used, and the settings form, the plan and the worker share them. The AI only explains.
// Money is in the ad account's currency (major units).

export const KIND_ORDER = ["pause_ad", "cut_budget", "scale_budget", "fix_nurture", "refresh_creative", "more_ads", "new_test", "spend_ceiling"] as const;
export type Kind = (typeof KIND_ORDER)[number];
/** Constraints in the order Hormozi's "better" moves through them after 4 tests without a winner. */
export const VARIABLE_ORDER = ["hook", "callout", "offer", "image", "form", "audience"] as const;
export type Variable = (typeof VARIABLE_ORDER)[number] | "other";
export const FAILED_TESTS_TO_MOVE = 4;

const ratio = (min: number, max: number, value: number) => z.number().min(min).max(max).default(value);
const whole = (min: number, max: number, value: number) => z.number().int().min(min).max(max).default(value);

/** The team's thresholds (`manager_rules`); multipliers apply to the account's target CPL. */
export const managerRulesSchema = z.object({
  pauseNoLeadsSpend: ratio(1, 10, 2),
  pauseHighSpend: ratio(1, 20, 3),
  pauseHighCpl: ratio(1, 10, 2),
  minDeliveryDays: whole(1, 14, 3),
  quietDays: whole(1, 14, 3),
  cutCpl: ratio(1, 10, 1.5),
  cutSpend: ratio(1, 20, 3),
  scaleCpl: ratio(0.1, 1, 0.8),
  scaleMinLeads: whole(1, 100, 5),
  scaleSpentShare: ratio(0.1, 1, 0.8),
  scaleDays: whole(1, 7, 4),
  stepPct: whole(5, 50, 20),
  nurtureMedianMinutes: whole(1, 1440, 5),
  nurtureUncontacted: whole(1, 100, 3),
  moreAdsMin: whole(1, 20, 3),
  ceilingShare: ratio(0.5, 1, 0.9),
  ctrDrop: ratio(0.1, 1, 0.8),
});
export type ManagerRules = z.infer<typeof managerRulesSchema>;
export const DEFAULT_MANAGER_RULES: ManagerRules = managerRulesSchema.parse({});

// ---- Facts the plan loads per account

export type AdFact = {
  id: string;
  name: string;
  active: boolean;
  /** Over the ad window (012's, 14 days by default): the ad's own spend and leads only (the breakdown effect). */
  spend: number;
  leads: number;
  /** Days with spend in the window. */
  deliveryDays: number;
  /** Days since its ad set or campaign was last changed through ADTsunami; null: never. */
  adsetChangedDaysAgo: number | null;
  tired: boolean;
};

/** A campaign or ad set holding a daily budget, over the last 7 days. */
export type BudgetFact = {
  type: "campaign" | "adset";
  id: string;
  name: string;
  daily: number;
  spend7: number;
  leads7: number;
  /** Days of the 7 it spent at least `scaleSpentShare` of its budget. */
  daysNearBudget: number;
  changedDaysAgo: number | null;
};

export type AccountFacts = {
  currency: string;
  /** False when the connection only reads: rows are advice only. */
  writable: boolean;
  target: number | null;
  dailyCap: number | null;
  weeklyCap: number | null;
  window: number;
  spend14: number;
  leads14: number;
  leads30: number;
  /** Spend since Monday (Europe/Warsaw week). */
  weekSpend: number;
  /** Today's part of it; null when the results were not synced today, so nobody knows what yesterday came to. */
  todaySpend: number | null;
  /** Whole days after today until Monday. */
  daysLeft: number;
  /** Every daily budget of the account's active campaigns and ad sets. */
  budgetsTotal: number;
  /** Whether every active budget is in it. */
  budgetsKnown: boolean;
  ads: AdFact[];
  budgets: BudgetFact[];
  medianContactMinutes: number | null;
  uncontactedOver24h: number;
  testThisWeek: boolean;
  ctr7: number | null;
  ctr30: number | null;
  /** Finished tests without a winner, per variable. */
  failedTests: Partial<Record<Variable, number>>;
};

/** Every number a recommendation used, stored with it (the UI shows only these). */
export type Snapshot = {
  currency: string;
  target: number | null;
  window?: number;
  spend?: number;
  leads?: number;
  cpl?: number | null;
  deliveryDays?: number;
  budgetBefore?: number;
  budgetAfter?: number;
  stepPct?: number;
  daysNearBudget?: number;
  budgetsTotal?: number;
  dailyCap?: number | null;
  weekSpend?: number;
  weeklyCap?: number | null;
  medianContactMinutes?: number | null;
  uncontacted?: number;
  activeAds?: number;
  ctr7?: number | null;
  ctr30?: number | null;
  variable?: Variable;
  reasons: string[];
  writable: boolean;
};

export type Proposed =
  | { type: "pause"; objectType: "ad" }
  | { type: "budget"; objectType: "campaign" | "adset"; before: number; after: number }
  | { type: "link"; href: string }
  | { type: "info" };

export type Recommendation = {
  kind: Kind;
  level: "account" | "campaign" | "adset" | "ad";
  objectId: string;
  objectName: string;
  snapshot: Snapshot;
  proposed: Proposed;
  priority: number;
};

// ---- Pure helpers

// Amounts are floats: a value exactly on a threshold must count as on it.
const EPSILON = 1e-9;
const atLeast = (value: number, limit: number) => value >= limit * (1 - EPSILON);
const atMost = (value: number, limit: number) => value <= limit * (1 + EPSILON);
const round2 = (v: number) => Math.round(v * 100) / 100;
const cplOf = (spend: number, leads: number) => (leads > 0 ? spend / leads : null);

/**
 * A budget one step up or down in whole units of the currency: up rounds down and down rounds up, so the change never
 * exceeds the step; never below 1 unit (Meta's per-account minimum is not known to us).
 */
export function budgetStep(before: number, pct: number, direction: 1 | -1): number {
  const raw = before * (1 + (direction * pct) / 100);
  return Math.max(1, direction > 0 ? Math.floor(raw + EPSILON) : Math.ceil(raw - EPSILON));
}

/**
 * The most an account may have in daily budgets now without passing its weekly cap: they may still spend what today has
 * not, and all of it on each day until Monday.
 */
export function weekRoom(cap: number, weekSpend: number, todaySpend: number, daysLeft: number): number {
  const left = cap - weekSpend;
  if (left < daysLeft * todaySpend || left < 0) return daysLeft ? Math.max(0, left / daysLeft) : 0;
  return (left + todaySpend) / (1 + daysLeft);
}

/** Hormozi (acquisition.com CFA): 30-day gross profit ≥ 2 × CAC, so max CAC = profit / 2; max CPL = max CAC × close rate. */
export function hormozi(profit30d: number | null, closeRatePct: number | null): { maxCac: number; maxCpl: number | null } | null {
  if (profit30d === null || !(profit30d > 0)) return null;
  const maxCac = round2(profit30d / 2);
  return { maxCac, maxCpl: closeRatePct !== null && closeRatePct > 0 ? round2((maxCac * closeRatePct) / 100) : null };
}

export type Phase = "track" | "lose" | "print";

/** track: no leads in 30 days or no target; lose: 14-day CPL above target; print: at or below it with ≥ 5 leads. */
export function accountPhase(f: Pick<AccountFacts, "target" | "spend14" | "leads14" | "leads30">): Phase {
  if (f.target === null || f.leads30 === 0) return "track";
  const cpl = cplOf(f.spend14, f.leads14);
  if (cpl === null ? f.spend14 > 0 : !atMost(cpl, f.target)) return "lose";
  return f.leads14 >= 5 ? "print" : "track";
}

/** The variable to test next: after 4 tests without a winner on one, the next in the order. */
export function nextVariable(start: Variable, failed: Partial<Record<Variable, number>>): Variable {
  if (start === "other") return start;
  let i = VARIABLE_ORDER.indexOf(start);
  for (let n = 0; n < VARIABLE_ORDER.length && (failed[VARIABLE_ORDER[i]] ?? 0) >= FAILED_TESTS_TO_MOVE; n++) i = (i + 1) % VARIABLE_ORDER.length;
  return VARIABLE_ORDER[i];
}

/** The account's recommendations in the order they are shown; none without a target CPL (the plan asks for one). */
export function recommend(accountId: string, f: AccountFacts, rules: ManagerRules = DEFAULT_MANAGER_RULES): Recommendation[] {
  const target = f.target;
  if (target === null || !(target > 0)) return [];
  const base = { currency: f.currency, target, writable: f.writable };
  const out: Omit<Recommendation, "priority">[] = [];

  // Safety: ads that spent their test budget without paying back.
  for (const ad of f.ads) {
    if (!ad.active || ad.deliveryDays < rules.minDeliveryDays) continue;
    if (ad.adsetChangedDaysAgo !== null && ad.adsetChangedDaysAgo < rules.quietDays) continue;
    const cpl = cplOf(ad.spend, ad.leads);
    const noLeads = ad.leads === 0 && atLeast(ad.spend, rules.pauseNoLeadsSpend * target);
    const tooDear = cpl !== null && atLeast(ad.spend, rules.pauseHighSpend * target) && atLeast(cpl, rules.pauseHighCpl * target);
    if (!noLeads && !tooDear) continue;
    out.push({
      kind: "pause_ad",
      level: "ad",
      objectId: ad.id,
      objectName: ad.name,
      snapshot: { ...base, window: f.window, spend: round2(ad.spend), leads: ad.leads, cpl: cpl === null ? null : round2(cpl), deliveryDays: ad.deliveryDays, reasons: [noLeads ? "no_leads" : "cpl_high"] },
      proposed: { type: "pause", objectType: "ad" },
    });
  }

  const ceiling = f.weeklyCap !== null && atLeast(f.weekSpend, rules.ceilingShare * f.weeklyCap);
  for (const b of f.budgets) {
    const cpl = cplOf(b.spend7, b.leads7);
    const figures = { ...base, window: 7, spend: round2(b.spend7), leads: b.leads7, cpl: cpl === null ? null : round2(cpl), budgetBefore: b.daily, stepPct: rules.stepPct, budgetsTotal: round2(f.budgetsTotal), dailyCap: f.dailyCap };
    if ((cpl === null || atLeast(cpl, rules.cutCpl * target)) && atLeast(b.spend7, rules.cutSpend * target)) {
      const after = budgetStep(b.daily, rules.stepPct, -1);
      if (after < b.daily) {
        out.push({ kind: "cut_budget", level: b.type, objectId: b.id, objectName: b.name, snapshot: { ...figures, budgetAfter: after, reasons: [cpl === null ? "no_leads" : "cpl_high"] }, proposed: { type: "budget", objectType: b.type, before: b.daily, after } });
      }
      continue;
    }
    if (ceiling || cpl === null || !atMost(cpl, rules.scaleCpl * target) || b.leads7 < rules.scaleMinLeads || b.daysNearBudget < rules.scaleDays) continue;
    if (b.changedDaysAgo !== null && b.changedDaysAgo < rules.quietDays) continue;
    if ((f.dailyCap !== null || f.weeklyCap !== null) && !f.budgetsKnown) continue;
    if (f.weeklyCap !== null && f.todaySpend === null) continue;
    let after = budgetStep(b.daily, rules.stepPct, 1);
    // Never above what the caps leave for this object.
    const room = Math.min(f.dailyCap ?? Infinity, f.weeklyCap === null || f.todaySpend === null ? Infinity : weekRoom(f.weeklyCap, f.weekSpend, f.todaySpend, f.daysLeft));
    after = Math.min(after, Math.floor(room - (f.budgetsTotal - b.daily) + EPSILON));
    if (after <= b.daily) continue;
    out.push({ kind: "scale_budget", level: b.type, objectId: b.id, objectName: b.name, snapshot: { ...figures, daysNearBudget: b.daysNearBudget, budgetAfter: after, reasons: ["cpl_low"] }, proposed: { type: "budget", objectType: b.type, before: b.daily, after } });
  }

  const slow = f.medianContactMinutes !== null && f.medianContactMinutes > rules.nurtureMedianMinutes;
  if (slow || f.uncontactedOver24h >= rules.nurtureUncontacted) {
    out.push({
      kind: "fix_nurture",
      level: "account",
      objectId: accountId,
      objectName: "",
      snapshot: { ...base, medianContactMinutes: f.medianContactMinutes === null ? null : round2(f.medianContactMinutes), uncontacted: f.uncontactedOver24h, reasons: [slow ? "slow_contact" : "uncontacted"] },
      proposed: { type: "link", href: "/leads?view=uncontacted" },
    });
  }

  for (const ad of f.ads) {
    if (!ad.active || !ad.tired) continue;
    out.push({ kind: "refresh_creative", level: "ad", objectId: ad.id, objectName: ad.name, snapshot: { ...base, window: f.window, spend: round2(ad.spend), leads: ad.leads, reasons: ["tired"] }, proposed: { type: "link", href: `/generator/new?winner=${ad.id}&refresh=1` } });
  }

  const phase = accountPhase(f);
  const activeAds = f.ads.filter((a) => a.active).length;
  const spendingAds = f.ads.filter((a) => a.active && a.spend > 0).length;
  if (phase === "print" && spendingAds < rules.moreAdsMin) {
    out.push({ kind: "more_ads", level: "account", objectId: accountId, objectName: "", snapshot: { ...base, activeAds: spendingAds, reasons: ["print_few_ads"] }, proposed: { type: "link", href: "/generator/new" } });
  }

  if (!f.testThisWeek && activeAds >= 2) {
    const weakHook = f.ctr7 !== null && f.ctr30 !== null && f.ctr30 > 0 && f.ctr7 < rules.ctrDrop * f.ctr30;
    const variable = nextVariable(weakHook ? "hook" : "offer", f.failedTests);
    out.push({
      kind: "new_test",
      level: "account",
      objectId: accountId,
      objectName: "",
      snapshot: { ...base, activeAds, ctr7: f.ctr7, ctr30: f.ctr30, variable, reasons: [weakHook ? "ctr_drop" : "no_test"] },
      proposed: { type: "link", href: `/manager?tab=tests&account=${accountId}&variable=${variable}` },
    });
  }

  if (ceiling) {
    out.push({ kind: "spend_ceiling", level: "account", objectId: accountId, objectName: "", snapshot: { ...base, weekSpend: round2(f.weekSpend), weeklyCap: f.weeklyCap, reasons: ["week_cap"] }, proposed: { type: "info" } });
  }

  return out
    .map((r, i) => ({ r, i }))
    .sort((a, b) => KIND_ORDER.indexOf(a.r.kind) - KIND_ORDER.indexOf(b.r.kind) || a.i - b.i)
    .map(({ r }, i) => ({ ...r, priority: i + 1 }));
}

// ---- The AI's answer (untrusted: validated, capped, never a number for a write)

const capped = (max: number) => z.string().transform((v) => v.replace(/\s+/g, " ").trim().slice(0, max));
export const explanationSchema = z.object({
  focus: capped(400),
  items: z.array(z.object({ id: z.string().max(64), text: capped(300) })).max(100),
});
export type Explanation = z.infer<typeof explanationSchema>;

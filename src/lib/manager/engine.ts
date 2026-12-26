import { z } from "zod";
import { toStorable } from "@/lib/storable";

// The AI campaign manager's rules (feature 019): pure and deterministic, so every recommendation is computed in code
// with the numbers it used, and the settings form, the plan and the worker share them. The AI only explains.
// Money is in the ad account's currency (major units).

export const KIND_ORDER = ["pause_adset", "pause_ad", "cut_budget", "scale_budget", "fix_rejected", "fix_nurture", "swap_creative", "refresh_creative", "more_ads", "new_test", "spend_ceiling"] as const;
export type Kind = (typeof KIND_ORDER)[number];
/** Constraints in the order Hormozi's "better" moves through them after 4 tests without a winner. */
export const VARIABLE_ORDER = ["hook", "callout", "offer", "image", "form", "audience"] as const;
export type Variable = (typeof VARIABLE_ORDER)[number] | "other";
export const FAILED_TESTS_TO_MOVE = 4;

const ratio = (min: number, max: number, value: number) => z.number().min(min).max(max).default(value);
const whole = (min: number, max: number, value: number) => z.number().int().min(min).max(max).default(value);

/** Leads the account needs in 30 days before its own average cost per lead may stand in for a missing target. */
export const AVERAGE_MIN_LEADS = 5;

/** How long a member's "dismiss" holds for the same kind of proposal about the same object. */
export const DISMISSED_DAYS = 7;

/** The team's thresholds (`manager_rules`); multipliers apply to the account's cost basis (`costBasis`). */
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
  /** Its campaign is for something else than leads, or they come in elsewhere than through a form: no proposal by their cost. */
  otherGoal?: boolean;
  /** Its campaign's own maximum CPL (feature 025): judged by instead of the account's basis. */
  maxCpl?: number | null;
  /** "Unknown", not "zero": some of its leads may not have reached us (`LeadKnowledge.unknown`), so nothing is proposed by them. */
  leadsUnread?: boolean;
  adsetId: string | null;
  campaignId?: string | null;
  active: boolean;
  /** Meta rejected it, and neither it nor anything above it is switched off. */
  rejected: boolean;
  /** Switched off itself, not rejected, and without spend or leads in our data: ready to replace a tired one. */
  spare: boolean;
  /** Days it is judged by, when it was edited or switched on within the ad window: only those after that day. */
  window?: number;
  /** Over the ad window (012's, 14 days by default) or its own: the ad's own spend and leads only (the breakdown effect). */
  spend: number;
  leads: number;
  /** Days with spend in the window. */
  deliveryDays: number;
  /** Over the last 7 days, and how many of them had spend. */
  spend7: number;
  days7: number;
  /** Days since it, its ad set or its campaign was last changed here, or its switch or budget in Ads Manager; null: not that we know. */
  adsetChangedDaysAgo: number | null;
  tired: boolean;
  /** Over 7 days (012); null without a reach reading. */
  frequency: number | null;
  /** Days since another ad of its ad set was last switched on through ADTsunami; null: never. */
  freshAdDaysAgo: number | null;
};

/** An active ad set of an active campaign: its active ads together, over the ad window and the last 7 days. */
export type AdsetFact = {
  id: string;
  name: string;
  otherGoal?: boolean;
  maxCpl?: number | null;
  leadsUnread?: boolean;
  /** Days its ads are judged by, when all of them were edited or switched on within the ad window. */
  window?: number;
  campaignId: string;
  spend: number;
  leads: number;
  deliveryDays: number;
  spend7: number;
  days7: number;
  /** Days since it, its campaign or one of its ads was last changed, as on the ad. */
  changedDaysAgo: number | null;
};

/** A campaign or ad set holding a daily budget, over the last 7 days. */
export type BudgetFact = {
  type: "campaign" | "adset";
  id: string;
  name: string;
  otherGoal?: boolean;
  maxCpl?: number | null;
  leadsUnread?: boolean;
  daily: number;
  spend7: number;
  /** Days of the 7 with spend. */
  days7: number;
  leads7: number;
  /** Days of the 7 it spent at least `scaleSpentShare` of its budget. */
  daysNearBudget: number;
  /** Days since it or anything in or above it was last changed, as on the ad. */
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
  /** These four of the ads whose leads are known. */
  spend14: number;
  leads14: number;
  spend30: number;
  leads30: number;
  /** Spend since Monday (Europe/Warsaw week). */
  weekSpend: number;
  /** Today's part of it; null when the results were not synced today, so nobody knows what yesterday came to. */
  todaySpend: number | null;
  /** Whole days after today until Monday. */
  daysLeft: number;
  /** Every daily budget of whatever on the account may spend now. */
  budgetsTotal: number;
  /** Whether every active budget is in it. */
  budgetsKnown: boolean;
  ads: AdFact[];
  adsets: AdsetFact[];
  budgets: BudgetFact[];
  medianContactMinutes: number | null;
  uncontactedOver24h: number;
  testThisWeek: boolean;
  ctr7: number | null;
  ctr30: number | null;
  /** Finished tests without a winner, per variable. */
  failedTests: Partial<Record<Variable, number>>;
};

/**
 * What a proposal is expected to change, always an estimate ("about"), in the account's currency. `saves`: a day stops
 * being spent; `leads`: more leads a week at the current cost; `tired`: what the tired ad spends a day (these three
 * from the last 7 days); `waiting`: what the waiting leads cost at the account's 30-day average.
 */
export type Effect =
  | { kind: "saves"; amount: number }
  | { kind: "leads"; leads: number; cpl: number }
  | { kind: "tired"; amount: number }
  | { kind: "waiting"; amount: number };

/** Every number a recommendation used, stored with it (the UI shows only these). */
export type Snapshot = {
  currency: string;
  target: number | null;
  /** What the cost per lead was judged against (rows before feature 023 have none: the target); null: nothing. */
  basis?: CostBasis["basis"] | null;
  /** The account's 30-day average cost per lead, when it was the basis. */
  average?: number;
  effect?: Effect;
  /** Money a day the proposal is about: the plan shows the most first. */
  stake?: number;
  /** The campaign's own maximum CPL, when that was the basis. */
  maxCpl?: number;
  /**
   * A cut whose saving the pauses proposed beside it bring already (`stillCovered`): what was spent a day, and by what they
   * pause. Members do not see it, or one saving would stand there twice; autopilot makes it when the pauses are not made, and
   * keeps the names of those that still waited then (`waiting`).
   */
  covered?: { spent: number; by: { id: string; name: string; spent: number }[]; waiting?: string[] };
  /** The tired ad a `swap_creative` replaces. */
  tired?: { id: string; name: string };
  frequency?: number | null;
  /** Active ads of the ad set to pause. */
  ads?: number;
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
  | { type: "pause"; objectType: "ad" | "adset" }
  | { type: "resume"; objectType: "ad" }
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
/** An estimate as it is shown: whole units from 10 up. */
const about = (v: number) => (v >= 10 ? Math.round(v) : round2(v));
/** What an object spends on a day it runs, over the last 7 days; 0 when it spent nothing. */
const perDay = (o: { spend7: number; days7: number }) => (o.days7 > 0 ? o.spend7 / o.days7 : 0);

/** Whether what is off (`paused`) brings a covered cut's saving: without it no more is spent than the lower budget. */
export function stillCovered({ covered, budgetAfter }: Pick<Snapshot, "covered" | "budgetAfter">, paused: Set<string>) {
  const made = covered?.by.filter((o) => paused.has(o.id)) ?? [];
  return covered !== undefined && made.length > 0 && atMost(made.reduce((left, o) => left - o.spent, covered.spent), budgetAfter ?? 0);
}

export type CostBasis = { basis: "campaign" | "target" | "average"; cpl: number };

/** What a lead may cost on the account: the target, else its own 30-day average from 5 leads up, else nobody knows. */
export function costBasis(f: Pick<AccountFacts, "target" | "spend30" | "leads30">): (CostBasis & { basis: "target" | "average" }) | null {
  if (f.target !== null && f.target > 0) return { basis: "target", cpl: f.target };
  const average = f.leads30 >= AVERAGE_MIN_LEADS ? round2(f.spend30 / f.leads30) : 0;
  return average > 0 ? { basis: "average", cpl: average } : null;
}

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
 * not, and all of it on each day until Monday. Never more than a seventh of the cap: they go on after Monday.
 */
export function weekRoom(cap: number, weekSpend: number, todaySpend: number, daysLeft: number): number {
  const left = cap - weekSpend;
  const room = left < daysLeft * todaySpend || left < 0 ? (daysLeft ? Math.max(0, left / daysLeft) : 0) : (left + todaySpend) / (1 + daysLeft);
  return Math.min(room, cap / 7);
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

export const cardKey = (r: { kind: string; objectId: string }) => `${r.kind}:${r.objectId}`;

/**
 * The account's recommendations in the engine's order. The rules about cost work against the campaign's own maximum CPL,
 * else `costBasis`, and stay silent without one, for campaigns that are not for leads, and for what holds an ad whose leads are not known; those that would spend more money (scale, more ads) need a real
 * target. One object gets one card, and an ad set to pause takes its ads' and its own budget's cards with it. `decided`
 * (`cardKey`): cards a member dismissed or that were applied; one of them takes no other card's place.
 */
export function recommend(accountId: string, f: AccountFacts, rules: ManagerRules = DEFAULT_MANAGER_RULES, decided: Set<string> = new Set()): Recommendation[] {
  const isDecided = (kind: Kind, objectId: string) => decided.has(cardKey({ kind, objectId }));
  const cost = costBasis(f);
  /** What an object is judged by: the maximum of its campaign, else the account's. */
  const costOf = (o: { maxCpl?: number | null }): CostBasis | null => (o.maxCpl ? { basis: "campaign", cpl: o.maxCpl } : cost);
  const baseOf = (by: CostBasis | null) => ({ currency: f.currency, target: f.target, basis: by?.basis ?? null, ...(by?.basis === "average" && { average: by.cpl }), ...(by?.basis === "campaign" && { maxCpl: by.cpl }), writable: f.writable });
  const base = baseOf(cost);
  const out: Omit<Recommendation, "priority">[] = [];
  const stake = (value: number) => (value > 0 && { stake: about(value) });
  const saves = (amount: number) => (about(amount) > 0 && { effect: { kind: "saves" as const, amount: about(amount) } });

  /** Why an ad, or an ad set's ads together, spent the test budget without paying back; null: it did not. */
  const losing = (o: Pick<AdFact, "otherGoal" | "maxCpl" | "leadsUnread" | "spend" | "leads" | "deliveryDays">, changedDaysAgo: number | null) => {
    const cost = costOf(o);
    if (!cost || o.otherGoal || o.leadsUnread || o.deliveryDays < rules.minDeliveryDays || (changedDaysAgo !== null && changedDaysAgo < rules.quietDays)) return null;
    const cpl = cplOf(o.spend, o.leads);
    if (cpl === null) return atLeast(o.spend, rules.pauseNoLeadsSpend * cost.cpl) ? "no_leads" : null;
    return atLeast(o.spend, rules.pauseHighSpend * cost.cpl) && atLeast(cpl, rules.pauseHighCpl * cost.cpl) ? "cpl_high" : null;
  };
  const judged = (o: AdFact | AdsetFact, reason: string) => {
    const cpl = cplOf(o.spend, o.leads);
    return { ...baseOf(costOf(o)), window: o.window ?? f.window, spend: round2(o.spend), leads: o.leads, cpl: cpl === null ? null : round2(cpl), deliveryDays: o.deliveryDays, reasons: [reason], ...saves(perDay(o)), ...stake(perDay(o)) };
  };

  // Safety: whole ad sets first, while their campaign keeps another active one. An ad set of one ad is that ad's card.
  const stopped = new Set<string>();
  const adsIn = (id: string) => f.ads.filter((a) => a.active && a.adsetId === id).length;
  for (const campaignId of new Set(f.adsets.map((s) => s.campaignId))) {
    // An ad set without a running ad keeps no campaign going.
    const siblings = f.adsets.map((adset) => ({ adset, ads: adsIn(adset.id) })).filter((s) => s.adset.campaignId === campaignId && s.ads > 0);
    const losers = siblings.flatMap(({ adset, ads }) => {
      const reason = losing(adset, adset.changedDaysAgo);
      return reason && ads > 1 && !isDecided("pause_adset", adset.id) ? [{ adset, ads, reason }] : [];
    });
    // Fewest leads for the money first: when all of them lose, the best one stays on and its ads are judged one by one.
    losers.sort((a, b) => a.adset.leads / a.adset.spend - b.adset.leads / b.adset.spend || b.adset.spend - a.adset.spend);
    for (const { adset, ads, reason } of losers.slice(0, siblings.length - 1)) {
      stopped.add(adset.id);
      out.push({ kind: "pause_adset", level: "adset", objectId: adset.id, objectName: adset.name, snapshot: { ...judged(adset, reason), ads }, proposed: { type: "pause", objectType: "adset" } });
    }
  }
  const ads = f.ads.filter((a) => a.adsetId === null || !stopped.has(a.adsetId));

  // Then ads that spent their own test budget.
  const paused = new Set<string>();
  for (const ad of ads) {
    const reason = ad.active ? losing(ad, ad.adsetChangedDaysAgo) : null;
    if (!reason || isDecided("pause_ad", ad.id)) continue;
    paused.add(ad.id);
    out.push({ kind: "pause_ad", level: "ad", objectId: ad.id, objectName: ad.name, snapshot: judged(ad, reason), proposed: { type: "pause", objectType: "ad" } });
  }

  /** What the pauses proposed above take of a budget, by the last 7 days. */
  const pausedOf = (b: BudgetFact) =>
    [...f.ads.filter((a) => paused.has(a.id) && (b.type === "campaign" ? a.campaignId : a.adsetId) === b.id), ...f.adsets.filter((s) => stopped.has(s.id) && s.campaignId === b.id)].filter((o) => o.spend7 > 0).map((o) => ({ id: o.id, name: o.name, spent: o.spend7 / b.days7 }));

  const ceiling = f.weeklyCap !== null && atLeast(f.weekSpend, rules.ceilingShare * f.weeklyCap);
  // Raised one after another: a member may accept all of them, so each leaves less room for the next.
  let total = f.budgetsTotal;
  for (const b of f.budgets) {
    const cost = costOf(b);
    if (!cost || b.otherGoal || b.leadsUnread || stopped.has(b.id)) continue;
    // The last 7 days are still those before the change: judged again too soon, a budget would be cut every day.
    if (b.changedDaysAgo !== null && b.changedDaysAgo < rules.quietDays) continue;
    const cpl = cplOf(b.spend7, b.leads7);
    const figures = { ...baseOf(cost), window: 7, spend: round2(b.spend7), leads: b.leads7, cpl: cpl === null ? null : round2(cpl), budgetBefore: b.daily, stepPct: rules.stepPct, budgetsTotal: round2(f.budgetsTotal), dailyCap: f.dailyCap };
    if ((cpl === null || atLeast(cpl, rules.cutCpl * cost.cpl)) && atLeast(b.spend7, rules.cutSpend * cost.cpl)) {
      const after = budgetStep(b.daily, rules.stepPct, -1);
      if (after < b.daily) {
        // One saving, one card: what the pauses leave may already spend no more than the lower budget.
        const covered = { spent: perDay(b), by: pausedOf(b) };
        const isCovered = stillCovered({ covered, budgetAfter: after }, new Set(covered.by.map((o) => o.id)));
        // It saves only what is really spent above the new budget.
        const less = Math.min(b.daily, perDay(b)) - after;
        out.push({ kind: "cut_budget", level: b.type, objectId: b.id, objectName: b.name, snapshot: { ...figures, budgetAfter: after, reasons: [cpl === null ? "no_leads" : "cpl_high"], ...(isCovered ? { covered } : { ...saves(less), ...stake(b.daily - after) }) }, proposed: { type: "budget", objectType: b.type, before: b.daily, after } });
      }
      continue;
    }
    // More money only against a target somebody set.
    if (cost.basis === "average" || ceiling || cpl === null || !atMost(cpl, rules.scaleCpl * cost.cpl) || b.leads7 < rules.scaleMinLeads || b.daysNearBudget < rules.scaleDays) continue;
    if ((f.dailyCap !== null || f.weeklyCap !== null) && !f.budgetsKnown) continue;
    // Without today's sync days of spend are missing beside leads that keep coming, and every lead looks cheap.
    if (f.todaySpend === null) continue;
    let after = budgetStep(b.daily, rules.stepPct, 1);
    // Never above what the caps leave for this object.
    const room = Math.min(f.dailyCap ?? Infinity, f.weeklyCap === null ? Infinity : weekRoom(f.weeklyCap, f.weekSpend, f.todaySpend, f.daysLeft));
    after = Math.min(after, Math.floor(room - (total - b.daily) + EPSILON));
    if (after <= b.daily || isDecided("scale_budget", b.id)) continue;
    total += after - b.daily;
    // The share of the budget that is really spent, at the cost of the last 7 days.
    const more = cpl > 0 ? Math.round(((after - b.daily) * Math.min(1, perDay(b) / b.daily) * 7) / cpl) : 0;
    out.push({
      kind: "scale_budget",
      level: b.type,
      objectId: b.id,
      objectName: b.name,
      snapshot: { ...figures, daysNearBudget: b.daysNearBudget, budgetAfter: after, reasons: ["cpl_low"], ...(more > 0 && { effect: { kind: "leads", leads: more, cpl: round2(cpl) } }), ...stake(after - b.daily) },
      proposed: { type: "budget", objectType: b.type, before: b.daily, after },
    });
  }

  for (const ad of ads) {
    if (ad.rejected) out.push({ kind: "fix_rejected", level: "ad", objectId: ad.id, objectName: ad.name, snapshot: { ...base, reasons: ["rejected"] }, proposed: { type: "link", href: `/ads/${ad.id}` } });
  }

  const slow = f.medianContactMinutes !== null && f.medianContactMinutes > rules.nurtureMedianMinutes;
  if (slow || f.uncontactedOver24h >= rules.nurtureUncontacted) {
    const waiting = about(f.uncontactedOver24h * (cplOf(f.spend30, f.leads30) ?? 0));
    out.push({
      kind: "fix_nurture",
      level: "account",
      objectId: accountId,
      objectName: "",
      snapshot: { ...base, medianContactMinutes: f.medianContactMinutes === null ? null : round2(f.medianContactMinutes), uncontacted: f.uncontactedOver24h, reasons: [slow ? "slow_contact" : "uncontacted"], ...(waiting > 0 && { effect: { kind: "waiting", amount: waiting } }) },
      proposed: { type: "link", href: "/leads?view=uncontacted" },
    });
  }

  // Tired ads: a ready one from the same ad set (each replaces one), else a new version from the generator.
  const spares = ads.filter((a) => a.spare && !isDecided("swap_creative", a.id));
  for (const ad of ads) {
    // An ad switched on beside it lately gets its quiet days first.
    if (!ad.active || !ad.tired || (ad.freshAdDaysAgo !== null && ad.freshAdDaysAgo < rules.quietDays)) continue;
    const spend = about(perDay(ad));
    const snapshot = { ...base, window: ad.window ?? f.window, spend: round2(ad.spend), leads: ad.leads, frequency: ad.frequency, ...(spend > 0 && { effect: { kind: "tired" as const, amount: spend }, stake: spend }) };
    const i = ad.adsetId === null ? -1 : spares.findIndex((s) => s.adsetId === ad.adsetId);
    if (i >= 0) {
      const [spare] = spares.splice(i, 1);
      out.push({ kind: "swap_creative", level: "ad", objectId: spare.id, objectName: spare.name, snapshot: { ...snapshot, tired: { id: ad.id, name: ad.name }, reasons: ["tired_swap"] }, proposed: { type: "resume", objectType: "ad" } });
    } else if (!paused.has(ad.id)) {
      out.push({ kind: "refresh_creative", level: "ad", objectId: ad.id, objectName: ad.name, snapshot: { ...snapshot, reasons: ["tired"] }, proposed: { type: "link", href: `/generator/new?winner=${ad.id}&refresh=1` } });
    }
  }

  const phase = accountPhase(f);
  const leadAds = f.ads.filter((a) => a.active && !a.otherGoal);
  const activeAds = leadAds.length;
  // One edited or switched on lately has no spend of its own yet.
  const spendingAds = leadAds.filter((a) => a.spend > 0 || a.window !== undefined).length;
  if (phase === "print" && spendingAds < rules.moreAdsMin) {
    out.push({ kind: "more_ads", level: "account", objectId: accountId, objectName: "", snapshot: { ...base, activeAds: spendingAds, reasons: ["print_few_ads"] }, proposed: { type: "link", href: `/generator/new?account=${accountId}&goal=leads` } });
  }

  // A test is decided by its cost per lead, so it waits for something to compare with.
  if (cost && !f.testThisWeek && activeAds >= 2) {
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
    .filter((r) => !decided.has(cardKey(r)))
    .map((r, i) => ({ r, i }))
    .sort((a, b) => KIND_ORDER.indexOf(a.r.kind) - KIND_ORDER.indexOf(b.r.kind) || a.i - b.i)
    .map(({ r }, i) => ({ ...r, priority: i + 1 }));
}

/**
 * The plan's order over several accounts: most money at stake first, then the engine's. Amounts in different currencies
 * are never compared: one currency after another, as `currencies` lists them. Cards without an amount come last.
 */
export function byStake<T extends { id: string; kind: Kind; priority: number; snapshot: Pick<Snapshot, "currency" | "stake"> }>(rows: T[], currencies: string[]): T[] {
  const at = (r: T) => r.snapshot.stake ?? 0;
  return [...rows].sort(
    (a, b) =>
      Number(at(b) > 0) - Number(at(a) > 0) ||
      (at(a) > 0 ? currencies.indexOf(a.snapshot.currency) - currencies.indexOf(b.snapshot.currency) : 0) ||
      at(b) - at(a) ||
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.priority - b.priority ||
      a.id.localeCompare(b.id),
  );
}

// ---- The AI's answer (untrusted: validated, capped, never a number for a write)

const capped = (max: number) => z.string().transform((v) => toStorable(v.replace(/\s+/g, " ").trim(), max));
export const explanationSchema = z.object({
  focus: capped(400),
  items: z.array(z.object({ id: z.string().max(64), text: capped(300) })).max(100),
});
export type Explanation = z.infer<typeof explanationSchema>;

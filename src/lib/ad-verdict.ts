import { type AdBadge, classifyAd, type ScoreReason, type ScoreRules } from "@/lib/ad-score-rules";

// Ad analysis verdicts (feature 020, FR-104–FR-107): pure, computed at request time, nothing stored. The floors and
// ratios are the team's "Ad scoring" rules (feature 012); only the basis differs: the AI manager's target CPL when
// set, else the account's own CPL over the analysed period.

export const LANES = ["scale", "watch", "stop", "unknown"] as const;
export type Lane = (typeof LANES)[number];

/** A smaller change is not worth calling better or worse. */
export const NOTABLE = 0.05;
/** Whether a change is shown as 0% with so many digits after the point: then it is none, neither up nor down, better nor worse. */
export const unchanged = (change: number, digits = 1) => Math.abs(change) * 100 * 10 ** digits < 0.5;

/** What a verdict compares with: the campaign's own maximum CPL, the target CPL, or the account average (null when the account has no leads). */
export type Basis = { kind: "campaign" | "target" | "average"; cpl: number | null };

/** A campaign with its own maximum CPL (feature 025), and what is in it, is judged by that instead of the account's basis. */
export const ownBasis = (maxCpl: number | null | undefined, account: Basis): Basis => (maxCpl ? { kind: "campaign", cpl: maxCpl } : account);

export function verdictBasis(targetCpl: number | null, account: { spend: number; leads: number }): Basis {
  if (targetCpl !== null && targetCpl > 0) return { kind: "target", cpl: targetCpl };
  return { kind: "average", cpl: account.leads > 0 ? account.spend / account.leads : null };
}

const LANE: Record<AdBadge, Lane> = { winner: "scale", neutral: "watch", loser: "stop", learning: "unknown" };

/** `changed`: the ad became another one on that day of the period (`renewedIn`), so its sums are of two ads. `noSpend`: leads in the period but no stored spend (days older than "Fetch older data" reached, or none). */
export type Verdict = { lane: Lane; reasons: (ScoreReason | { kind: "noSpend"; leads: number } | { kind: "changed"; on: string })[] };

/**
 * One row's lane: under the floor (spend under `minSpendMultiple` × basis and fewer than `minLeads` leads) "not enough
 * data"; else Scale (CPL ≤ `winnerRatio` × basis with `winnerMinLeads` leads, or cost per qualified lead ≤
 * `winnerRatio` × the account's with `winnerMinQualified` qualified), Stop (CPL ≥ `loserRatio` × basis, or no lead
 * after `loserNoLeadsMultiple` × basis), otherwise Watch. Scale wins over Stop. A row without spend is never judged:
 * its leads alone (say, over days whose figures are not stored) would make it look free. Neither is one whose campaign
 * is for something else than leads (`otherGoal`): having none is no failure there; nor one that may only lack leads
 * (`leadsUnread`), nor an ad changed within the period (`changedOn`); nor any while days of the period are missing (`daysMissing`),
 * which is said first: no other period judges the ad until they are there.
 */
export function verdict(f: { spend: number; leads: number; qualified: number; otherGoal?: boolean; leadsUnread?: boolean; changedOn?: string; daysMissing?: boolean }, basis: Basis, accountCpq: number | null, rules: ScoreRules): Verdict {
  if (f.daysMissing && !f.otherGoal) return { lane: "unknown", reasons: [{ kind: "daysMissing" }] };
  if (!f.otherGoal && !f.leadsUnread && !(f.spend > 0)) return { lane: "unknown", reasons: [{ kind: "noSpend", leads: f.leads }] };
  const score = classifyAd({ ...f, frequency: null, ctrRecent: null, ctrBefore: null, cplRecent: null, cplBefore: null }, { cpl: basis.cpl, cpq: accountCpq }, rules);
  // One that does well even without the leads it may lack would be judged, if its sums were of one ad.
  if (f.changedOn && !f.otherGoal && (!f.leadsUnread || score.badge !== "learning")) return { lane: "unknown", reasons: [{ kind: "changed", on: f.changedOn }] };
  return { lane: LANE[score.badge], reasons: score.reasons };
}

/**
 * Segments of a breakdown (feature 027), judged by Meta's cost per result against the average of all of them, under the
 * same floors and ratios as an ad's cost per lead. One whose results are not known (`unnamed`) is no part of either.
 */
export function judgeSegments<S extends { spend: number; results: number | null; unnamed?: boolean }>(segments: S[], rules: ScoreRules) {
  const known = segments.filter((s) => !s.unnamed);
  const [spend, results] = [known.reduce((all, s) => all + s.spend, 0), known.reduce((all, s) => all + (s.results ?? 0), 0)];
  const average = results > 0 ? spend / results : null;
  return segments.map((s) => {
    const costPerResult = s.results ? s.spend / s.results : null;
    return { ...s, costPerResult, change: costPerResult === null || average === null ? null : costPerResult / average - 1, lane: s.unnamed ? ("unknown" as const) : verdict({ spend: s.spend, leads: s.results ?? 0, qualified: 0 }, { kind: "average", cpl: average }, null, rules).lane };
  });
}

/** FR-107: built-in shortcuts, each the filter it sets (period and level stay). */
export const SHORTCUTS = {
  toScale: { lane: "scale" },
  toStop: { lane: "stop" },
  tired: { tired: "1" },
  video: { format: "video" },
  noLeads: { leads: "no" },
} as const satisfies Record<string, Record<string, string>>;
export type Shortcut = keyof typeof SHORTCUTS;

/** The smallest 1, 2, 2.5 or 5 × 10^n at or above `value` (an axis end); 1 for nothing to show. */
export function niceCeil(value: number) {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * power >= value * (1 - 1e-9)) as number;
  return step * power;
}

export type QuadrantPoint = { key: string; spend: number; cpl: number | null; lane: Lane };

/**
 * FR-106: where each judged row sits on the spend-vs-CPL chart, as fractions of the plot (x from the left, y from the
 * bottom). The CPL axis always shows the basis with room above it; rows without leads sit on a band above the axis
 * (`y` null). Rows under the floor are left out.
 */
export function quadrantScale(points: QuadrantPoint[], basisCpl: number | null) {
  const judged = points.filter((p) => p.lane !== "unknown");
  const maxSpend = niceCeil(Math.max(0, ...judged.map((p) => p.spend)));
  const maxCpl = niceCeil(Math.max(0, (basisCpl ?? 0) * 2, ...judged.map((p) => p.cpl ?? 0)));
  return {
    maxSpend,
    maxCpl,
    target: basisCpl === null ? null : basisCpl / maxCpl,
    points: judged.map((p) => ({ ...p, x: p.spend / maxSpend, y: p.cpl === null ? null : p.cpl / maxCpl })),
  };
}

import type { ChangeFormat, ChangeT } from "@/lib/ad-change-text";
import { unchanged } from "@/lib/ad-verdict";
// Types only: the server module stays out of whoever writes these sentences.
import type { AnalysisPanel, Attention, PanelAd } from "@/lib/analysis-panel";

// Feature 027: the analysis panel's sentences, composed from its numbers (no AI). `t` is of the namespace `analysis`.

type Say = { t: ChangeT; format: ChangeFormat; currency: string };
const words = ({ format, currency }: Say) => ({
  money: (v: number) => format.number(v, { style: "currency", currency }),
  share: (v: number) => format.number(Math.abs(v), { style: "percent", maximumFractionDigits: Math.abs(v) < 0.01 ? 1 : 0 }),
});

/** What happened, in one sentence. */
export function summaryText(say: Say, { state, cost, leads, figures, estimated }: AnalysisPanel["summary"]): string {
  const { money, share } = words(say);
  const change = (v: number) => (estimated ? say.t("estimated", { change: share(v) }) : share(v));
  const { spend, leads: count, cpl } = figures;
  return say.t(`summary.${state}`, {
    spend: money(spend),
    count: count.now,
    countBefore: count.before,
    difference: Math.abs(count.now - count.before),
    cpl: cpl.now === null ? "—" : money(cpl.now),
    change: cpl.now === null || !cpl.before ? "" : change(cpl.now / cpl.before - 1),
    spendChange: figures.spendChange === null ? "" : change(figures.spendChange),
    cost,
    leads,
  });
}

/** Which campaign moved it the most, and how; null when none stands out. */
export function causeText(say: Say, { cause }: AnalysisPanel["summary"]): string | null {
  if (!cause) return null;
  const { money } = words(say);
  const { figure, direction, name, largest, how, part, change, before, now } = cause;
  const amount = (v: number) => (figure === "cpl" ? money(Math.abs(v)) : say.format.number(Math.abs(v)));
  // What the others did, when they pulled the other way: else the part is larger than the whole and reads as a mistake.
  const others = Math.abs(part) > Math.abs(change) && amount(part - change) !== amount(0) ? ` ${say.t(`cause.others.${figure}`, { direction, rest: amount(part - change) })}` : "";
  const why = figure === "cpl" ? ` ${say.t(`cause.how.${how}`, { now: now === null ? "—" : money(now), before: before === null ? "—" : money(before) })}` : "";
  return `${say.t(`cause.${figure}`, { direction, name, rank: largest ? "most" : "some", part: amount(part), change: amount(change) })}${why}${others}`;
}

const against = (say: Say, cpl: number, base: number, basis: string) => {
  const { money, share } = words(say);
  return say.t("versus", { cpl: money(cpl), base: money(base), change: share(cpl / base - 1), direction: unchanged(cpl / base - 1) ? "same" : cpl > base ? "over" : "under", basis });
};

/** Why an object needs attention, with its number; `reason` words a tired ad's reasons (`useReasonText`). */
export function attentionText(say: Say, a: Exclude<Attention, { kind: "tired" }>): string {
  if (a.kind === "over") return against(say, a.cpl, a.base, a.basis);
  if (a.kind === "noLeads") return say.t("attention.noLeads", { spend: words(say).money(a.spend) });
  return say.t("attention.rejected");
}

/** Why an ad is among the best or the weakest. */
export function adText(say: Say, { reason, basis }: PanelAd): string {
  const { money, share } = words(say);
  if (reason?.kind === "cpl") return against(say, reason.value, reason.base, basis);
  if (reason?.kind === "cpq") return say.t("ads.cpq", { cpq: money(reason.value), base: money(reason.base), change: share(reason.value / reason.base - 1) });
  return reason?.kind === "noLeads" ? say.t("attention.noLeads", { spend: money(reason.spend) }) : "";
}

import type { ChangeFormat, ChangeT } from "@/lib/ad-change-text";
import type { ScoreReason } from "@/lib/ad-score-rules";

/** A score's reason as a sentence, e.g. "CPL 42 zł vs średnia konta 61 zł (−31%)". `t` is of the namespace `scores.reasons`. */
export function reasonText({ t, format, currency }: { t: ChangeT; format: ChangeFormat; currency: string }, r: ScoreReason): string {
  const money = (v: number) => format.number(v, { style: "currency", currency });
  const change = (value: number, base: number) => format.number(value / base - 1, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 });
  const ctr = (v: number) => format.number(v, { style: "percent", maximumFractionDigits: 2 });
  switch (r.kind) {
    case "cpl":
    case "cpq":
    case "overMax":
      return t(r.kind, { value: money(r.value), base: money(r.base), change: change(r.value, r.base) });
    case "noLeads":
      return t("noLeads", { spend: money(r.spend), base: money(r.base) });
    case "learning":
      return r.minSpend === null ? t("noBaseline") : t("learning", { spend: money(r.spend), leads: r.leads, minSpend: money(r.minSpend), minLeads: r.minLeads });
    case "otherGoal":
      return t("otherGoal");
    case "leadsUnread":
      return t("leadsUnread");
    case "daysMissing":
      return t("daysMissing");
    case "frequency":
      return t("frequency", { value: format.number(r.value, { maximumFractionDigits: 1 }) });
    case "ctrDrop":
      return t("ctrDrop", { recent: ctr(r.recent), before: ctr(r.before), change: change(r.recent, r.before) });
    case "cplRise":
      return t("cplRise", { recent: money(r.recent), before: money(r.before), change: change(r.recent, r.before) });
  }
}

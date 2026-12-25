"use client";

import { useFormatter, useTranslations } from "next-intl";
import { cn } from "cn";
import { Badge, badgeVariants } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AdBadge, ScoreReason } from "@/lib/ad-score-rules";

/** What a badge needs: the stored score (feature 012) and the ad account's currency for the amounts in its reasons. */
export type ScoreForBadges = { badge: AdBadge; tired: boolean; reasons: ScoreReason[]; currency: string };

const VARIANT: Record<Exclude<AdBadge, "neutral"> | "tired", "success" | "danger" | "warning" | "neutral"> = {
  winner: "success",
  loser: "danger",
  tired: "warning",
  learning: "neutral",
};
const FATIGUE: ScoreReason["kind"][] = ["frequency", "ctrDrop", "cplRise"];

/** Each reason as a sentence, e.g. "CPL 42 zł vs średnia konta 61 zł (−31%)". */
export function useReasonText(currency: string) {
  const t = useTranslations("scores.reasons");
  const format = useFormatter();
  const money = (v: number) => format.number(v, { style: "currency", currency });
  const change = (value: number, base: number) => format.number(value / base - 1, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 });
  const ctr = (v: number) => format.number(v, { style: "percent", maximumFractionDigits: 2 });
  return (r: ScoreReason) => {
    switch (r.kind) {
      case "cpl":
      case "cpq":
        return t(r.kind, { value: money(r.value), base: money(r.base), change: change(r.value, r.base) });
      case "noLeads":
        return t("noLeads", { spend: money(r.spend), base: money(r.base) });
      case "learning":
        return r.minSpend === null ? t("noBaseline") : t("learning", { spend: money(r.spend), leads: r.leads, minSpend: money(r.minSpend), minLeads: r.minLeads });
      case "otherGoal":
        return t("otherGoal");
      case "leadsUnread":
        return t("leadsUnread");
      case "frequency":
        return t("frequency", { value: format.number(r.value, { maximumFractionDigits: 1 }) });
      case "ctrDrop":
        return t("ctrDrop", { recent: ctr(r.recent), before: ctr(r.before), change: change(r.recent, r.before) });
      case "cplRise":
        return t("cplRise", { recent: money(r.recent), before: money(r.before), change: change(r.recent, r.before) });
    }
  };
}

/**
 * An ad's winner, loser, tired or "not enough data" badges: the DS status badge (square mark and the word, never colour
 * alone), as a button so the reasons show on hover and keyboard focus. A neutral, untired ad shows nothing.
 */
export function AdScoreBadges({ score, className }: { score: ScoreForBadges | null | undefined; className?: string }) {
  const t = useTranslations("scores.badges");
  const text = useReasonText(score?.currency ?? "PLN");
  if (!score || (score.badge === "neutral" && !score.tired)) return null;
  const shown = [...(score.badge === "neutral" ? [] : [score.badge]), ...(score.tired ? (["tired"] as const) : [])];
  // The root layout's TooltipProvider groups these with every other tooltip (one wait, then the next opens at once).
  return (
    <span className={cn("flex flex-wrap gap-1.5", className)}>
      {shown.map((key) => {
        const reasons = score.reasons.filter((r) => FATIGUE.includes(r.kind) === (key === "tired"));
        const why = reasons[0]?.kind;
        const label = t(why === "otherGoal" || why === "leadsUnread" ? why : key);
        // No reason stored: the badge alone, never an empty tooltip.
        if (reasons.length === 0) {
          return (
            <Badge key={key} data-score={key} variant={VARIANT[key]}>
              {label}
            </Badge>
          );
        }
        return (
          <Tooltip key={key}>
            <TooltipTrigger asChild>
              {/* min-h-0: a label, not a control, so it keeps its 20 px on touch screens (the base layer raises buttons to 44 px). */}
              <button type="button" data-score={key} className={cn(badgeVariants({ variant: VARIANT[key] }), "min-h-0 cursor-default")}>
                <span aria-hidden="true" className="size-1.5 bg-current" />
                {label}
              </button>
            </TooltipTrigger>
            <TooltipContent className="grid gap-1">
              {reasons.map((r) => (
                <p key={r.kind}>{text(r)}</p>
              ))}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </span>
  );
}

/** Why an ad is tired, in one line. */
export function TiredReasons({ reasons, currency }: { reasons: ScoreReason[]; currency: string }) {
  const text = useReasonText(currency);
  return reasons
    .filter((r) => FATIGUE.includes(r.kind))
    .map(text)
    .join(". ");
}

/** Every reason of a score as a list (the ad page shows them in full). */
export function AdScoreReasons({ score }: { score: ScoreForBadges }) {
  const text = useReasonText(score.currency);
  return (
    <ul className="grid list-[square] gap-1 pl-5 text-sm text-text-secondary marker:text-muted-foreground">
      {score.reasons.map((r) => (
        <li key={r.kind}>{text(r)}</li>
      ))}
    </ul>
  );
}

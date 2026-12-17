"use client";

import { BatteryLow, Hourglass, type LucideIcon, TrendingDown, Trophy } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { cn } from "cn";
import { badgeVariants } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { AdBadge, ScoreReason } from "@/lib/ad-score-rules";

/** What a badge needs: the stored score (feature 012) and the ad account's currency for the amounts in its reasons. */
export type ScoreForBadges = { badge: AdBadge; tired: boolean; reasons: ScoreReason[]; currency: string };

const BADGES: Record<Exclude<AdBadge, "neutral"> | "tired", { variant: "success" | "danger" | "warning" | "neutral"; icon: LucideIcon }> = {
  winner: { variant: "success", icon: Trophy },
  loser: { variant: "danger", icon: TrendingDown },
  tired: { variant: "warning", icon: BatteryLow },
  learning: { variant: "neutral", icon: Hourglass },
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
 * An ad's winner, loser, tired or "not enough data" badges (text and icon, never colour alone); the reasons show on
 * hover and keyboard focus. A neutral, untired ad shows nothing.
 */
export function AdScoreBadges({ score, className }: { score: ScoreForBadges | null | undefined; className?: string }) {
  const t = useTranslations("scores.badges");
  const text = useReasonText(score?.currency ?? "PLN");
  if (!score || (score.badge === "neutral" && !score.tired)) return null;
  const shown = [...(score.badge === "neutral" ? [] : [score.badge]), ...(score.tired ? (["tired"] as const) : [])];
  return (
    <TooltipProvider>
      <span className={cn("flex flex-wrap gap-1.5", className)}>
        {shown.map((key) => {
          const { variant, icon: Icon } = BADGES[key];
          const reasons = score.reasons.filter((r) => FATIGUE.includes(r.kind) === (key === "tired"));
          return (
            <Tooltip key={key}>
              <TooltipTrigger asChild>
                <button type="button" data-score={key} className={cn(badgeVariants({ variant }), "h-5 cursor-default")}>
                  <Icon aria-hidden />
                  {t(key)}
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
    </TooltipProvider>
  );
}

/** Every reason of a score as a list (the ad page shows them in full). */
export function AdScoreReasons({ score }: { score: ScoreForBadges }) {
  const text = useReasonText(score.currency);
  return (
    <ul className="grid list-disc gap-1 pl-5 text-sm text-text-secondary">
      {score.reasons.map((r) => (
        <li key={r.kind}>{text(r)}</li>
      ))}
    </ul>
  );
}

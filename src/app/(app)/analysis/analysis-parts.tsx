import { CircleDashed, CircleStop, Eye, type LucideIcon, TrendingUp } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { hitClass } from "@/components/ui/control";
import type { Lane, Verdict } from "@/lib/ad-verdict";

/**
 * A shortcut or saved view as a chip (DESIGN.md §5): ruled like a filter chip; the one that is on carries the active
 * filter mark (ink boundary, label in 500), under the pointer the accent fill only. 28 px to see, 40 px to hit.
 */
export const chip = (current: boolean) =>
  cn(
    hitClass,
    "press inline-flex h-7 max-w-full items-center gap-1.5 rounded-sm px-2.5 text-xs hover:bg-accent hover:text-foreground",
    current ? "font-medium text-foreground shadow-[inset_0_0_0_1px_var(--foreground)]" : "text-text-secondary shadow-[inset_0_0_0_1px_var(--input)]",
  );

/** Each verdict lane's tone and icon (status tints: positive success, attention info, failure danger, not judged neutral). */
export const LANE_STYLE: Record<Lane, { variant: "success" | "info" | "danger" | "neutral"; icon: LucideIcon }> = {
  scale: { variant: "success", icon: TrendingUp },
  watch: { variant: "info", icon: Eye },
  stop: { variant: "danger", icon: CircleStop },
  unknown: { variant: "neutral", icon: CircleDashed },
};

/** Whether an ad or campaign with this status stands still; an ad set's is not known in the analysis. */
export const standsStill = (status: string | null) => status === "paused" || status === "archived" || status === "deleted";

/** A row's verdict as a badge: its own icon tells it apart from the ad's status badge beside it, and the word says it, also why a campaign for another goal, or one with leads or days missing, has none. */
export function LaneBadge({ verdict: { lane, reasons }, off = false }: { verdict: Verdict; /** Switched off: nothing is to be done with it, so how it did is told in words. */ off?: boolean }) {
  const t = useTranslations("adAccount.analysis.lanes");
  const format = useFormatter();
  const { variant, icon: Icon } = LANE_STYLE[lane];
  const [reason] = reasons;
  const why = reason?.kind;
  const badge =
    off && lane !== "unknown" ? (
      <Badge variant="neutral">{t(`past.${lane}`)}</Badge>
    ) : (
      <Badge variant={variant} icon={<Icon aria-hidden />}>
        {t(why === "otherGoal" ? why : why === "leadsUnread" || why === "daysMissing" || why === "changed" ? "leadsUnread" : lane)}
      </Badge>
    );
  // The cost of a lead stands beside it and may be above the target: a good verdict that comes from qualified leads alone says so.
  const note = reason?.kind === "changed" ? t("changed", { date: format.dateTime(new Date(reason.on), { day: "numeric", month: "short", timeZone: "UTC" }) }) : why === "cpq" && t("byQualified");
  if (!note) return badge;
  return (
    <span className="inline-grid justify-items-start gap-0.5">
      {badge}
      <span className="text-xs font-normal text-text-secondary">{note}</span>
    </span>
  );
}

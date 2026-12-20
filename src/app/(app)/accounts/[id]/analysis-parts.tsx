import { CircleStop, Eye, Hourglass, type LucideIcon, TrendingUp } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import type { Lane } from "@/lib/ad-verdict";

/** A filter chip's look, shared by chips, shortcuts and saved views (selected: ink border and weight, never colour alone). */
export const chip = (current: boolean) =>
  cn(
    "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border px-3 text-xs font-medium outline-none transition-colors duration-120 focus-visible:ring-[3px] focus-visible:ring-ring/50",
    current ? "border-brand-ink bg-accent font-semibold text-foreground" : "border-border text-text-secondary hover:bg-accent hover:text-foreground",
  );

/** Each verdict lane's tone and icon (DESIGN.md: positive mint, attention info, failure coral, not judged neutral). */
export const LANE_STYLE: Record<Lane, { variant: "success" | "info" | "danger" | "neutral"; icon: LucideIcon }> = {
  scale: { variant: "success", icon: TrendingUp },
  watch: { variant: "info", icon: Eye },
  stop: { variant: "danger", icon: CircleStop },
  unknown: { variant: "neutral", icon: Hourglass },
};

/** A row's verdict as a badge: icon and word, never colour alone. */
export function LaneBadge({ lane }: { lane: Lane }) {
  const t = useTranslations("adAccount.analysis.lanes");
  const { variant, icon: Icon } = LANE_STYLE[lane];
  return (
    <Badge variant={variant} icon={<Icon aria-hidden />}>
      {t(lane)}
    </Badge>
  );
}

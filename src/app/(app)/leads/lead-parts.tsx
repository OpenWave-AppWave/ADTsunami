import { ImageOff, Sprout } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import type { LeadStage } from "@/db/schema";
import { Badge } from "@/components/ui/badge";

const STAGE_TONE: Record<LeadStage, "success" | "danger" | "warning" | "info" | "neutral" | "violet"> = {
  new: "info",
  contacted: "neutral",
  meeting_booked: "violet",
  qualified: "neutral",
  won: "success",
  no_show: "warning",
  unreachable: "warning",
  disqualified: "neutral",
  lost: "danger",
};

/** The stage as a status badge: the square legend mark and the stage's name, so the tint is never the only cue. */
export function StageBadge({ stage }: { stage: LeadStage }) {
  const t = useTranslations("leads.stages");
  return <Badge variant={STAGE_TONE[stage]}>{t(stage)}</Badge>;
}

/** The name shown for a lead: "Deleted lead" once erased, "No content" when Zernio kept none. Rendered as text only. */
export function LeadName({ lead }: { lead: { fullName: string | null; email: string | null; erased: boolean; contentMissing: boolean } }) {
  const t = useTranslations("leads");
  return lead.erased ? t("deleted") : lead.fullName || lead.email || (lead.contentMissing ? t("noContent") : t("unnamed"));
}

/** "czeka 2 h 13 min" for a lead nobody has contacted yet. */
export function WaitingTime({ since, now }: { since: Date; now: Date }) {
  const t = useTranslations("leads.waiting");
  const minutes = Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
  if (minutes < 60) return t("minutes", { minutes });
  if (minutes < 1440) return t("hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  return t("days", { days: Math.floor(minutes / 1440), hours: Math.floor((minutes % 1440) / 60) });
}

/**
 * The ad's stored creative (served by the app, never hotlinked), or a blank tile when there is none. The tile's one mark
 * says which blank it is (an organic lead has no ad; an ad without a stored creative has no preview), since the source
 * column that says it in words steps aside on narrow tables.
 */
export function LeadThumb({ adId, adName, hasThumbnail, organic, size }: { adId: string | null; adName: string | null; hasThumbnail: boolean; organic: boolean; size: 40 | 160 }) {
  const t = useTranslations("leads");
  const box = cn("max-w-none shrink-0 overflow-hidden rounded-xs bg-muted shadow-[inset_0_0_0_1px_var(--border)]", size === 40 ? "size-10" : "size-40");
  if (adId && hasThumbnail) {
    return (
      // The thumbnail route needs the member's session cookie and serves fixed image bytes; next/image adds nothing.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={`/api/ads/${adId}/thumbnail`}
        alt={adName ? t("thumbAlt", { name: adName }) : t("thumbAltUnnamed")}
        width={size}
        height={size}
        loading="lazy"
        className={cn(box, "object-cover")}
      />
    );
  }
  const Mark = organic ? Sprout : ImageOff;
  return (
    <span role="img" aria-label={organic ? t("organic") : t("noPreview")} className={cn(box, "grid place-items-center text-muted-foreground")}>
      <Mark aria-hidden className={size === 40 ? "size-4" : "size-6"} />
    </span>
  );
}

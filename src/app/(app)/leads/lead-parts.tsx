import { CalendarCheck, CalendarX, ImageOff, Sprout } from "lucide-react";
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

// The meeting stages carry an icon, so they never rely on their tint alone (feature 017).
const STAGE_ICON: Partial<Record<LeadStage, typeof CalendarCheck>> = { meeting_booked: CalendarCheck, no_show: CalendarX };

export function StageBadge({ stage }: { stage: LeadStage }) {
  const t = useTranslations("leads.stages");
  const Icon = STAGE_ICON[stage];
  return (
    <Badge variant={STAGE_TONE[stage]} icon={Icon && <Icon aria-hidden />}>
      {t(stage)}
    </Badge>
  );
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
 * The ad's stored creative (served by the app, never hotlinked), a neutral placeholder when there is none, or
 * "Organic" for leads without an ad.
 */
export function LeadThumb({ adId, adName, hasThumbnail, organic, size }: { adId: string | null; adName: string | null; hasThumbnail: boolean; organic: boolean; size: 40 | 160 }) {
  const t = useTranslations("leads");
  const box = cn("max-w-none shrink-0 overflow-hidden rounded-md border border-border bg-muted", size === 40 ? "size-10" : "size-40");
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
  if (organic) {
    return size === 40 ? (
      <span role="img" aria-label={t("organic")} className={cn(box, "grid place-items-center text-text-secondary")}>
        <Sprout aria-hidden className="size-4" />
      </span>
    ) : (
      <span className={cn(box, "grid place-items-center gap-1 text-sm font-medium text-text-secondary")}>
        <span className="grid justify-items-center gap-1">
          <Sprout aria-hidden className="size-6" />
          {t("organic")}
        </span>
      </span>
    );
  }
  return (
    <span role="img" aria-label={t("noPreview")} className={cn(box, "grid place-items-center text-muted-foreground")}>
      <ImageOff aria-hidden className={size === 40 ? "size-4" : "size-6"} />
    </span>
  );
}

import { ImageOff, Sprout } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "cn";
import type { LeadStage } from "@/db/schema";
import { Badge } from "@/components/ui/badge";
import { StagePath } from "@/components/stage-path";
import { Thumb } from "@/components/thumb";

/** One map for the lead journey: badge, funnel, timeline and stage path all take their colour from here (DESIGN.md v3).
 * The journey runs on the stage ramp (stage5 is "in CRM", a funnel step, not a stage); exits use status colours. */
export const STAGE_TONE = {
  new: "stage1",
  contacted: "stage2",
  meeting_booked: "stage3",
  qualified: "stage4",
  won: "stage6",
  no_show: "warning",
  unreachable: "warning",
  disqualified: "neutral",
  lost: "danger",
} as const satisfies Record<LeadStage, "stage1" | "stage2" | "stage3" | "stage4" | "stage6" | "warning" | "neutral" | "danger">;

const JOURNEY = ["new", "contacted", "meeting_booked", "qualified", "won"] as const;
const EXIT_TONE = { no_show: "warning", unreachable: "warning", disqualified: "neutral", lost: "danger" } as const;

/**
 * Where a lead stands on its journey, for StagePath: the last journey step it reached, and its exit if it left. A lead
 * that left is placed by what happened before (a meeting, else a first contact, else new); a no-show had a meeting.
 */
export function stagePath(lead: { stage: LeadStage; firstContactAt: Date | null; meetingAt: Date | null }) {
  const at = JOURNEY.indexOf(lead.stage as (typeof JOURNEY)[number]);
  if (at >= 0) return { current: at, exit: null };
  const reached = lead.stage === "no_show" || lead.meetingAt ? 2 : lead.firstContactAt ? 1 : 0;
  return { current: reached, exit: lead.stage as keyof typeof EXIT_TONE };
}

/** The journey's steps and the exit, labelled, for StagePath. */
export function StagePathFor({ lead }: { lead: { stage: LeadStage; firstContactAt: Date | null; meetingAt: Date | null } }) {
  const t = useTranslations("leads");
  const { current, exit } = stagePath(lead);
  return (
    <StagePath
      label={t("detail.stagePath")}
      steps={JOURNEY.map((s) => ({ key: s, label: t(`stages.${s}`), tone: STAGE_TONE[s] }))}
      current={current}
      exit={exit ? { label: t(`stages.${exit}`), tone: EXIT_TONE[exit] } : undefined}
    />
  );
}

/** The stage as a badge: the square legend mark and the stage's name, so the tint is never the only cue. */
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
 * The ad's stored creative (served by the app, never hotlinked): the preview, then the thumbnail, then a tile whose
 * mark says which blank it is (DS Thumb). An organic lead has no ad, so it gets the sprout tile without a request.
 */
export function LeadThumb({ adId, adName, hasThumbnail, organic, size }: { adId: string | null; adName: string | null; hasThumbnail: boolean; organic: boolean; size: 40 | 160 }) {
  const t = useTranslations("leads");
  if (adId && !organic) {
    const base = `/api/ads/${encodeURIComponent(adId)}`;
    const main = `${base}/media/0${size === 40 ? "?small" : ""}`;
    return (
      <Thumb
        size={size}
        sources={hasThumbnail ? [main, `${base}/thumbnail`] : [main]}
        alt={adName ? t("thumbAlt", { name: adName }) : t("thumbAltUnnamed")}
        emptyLabel={t("noPreview")}
      />
    );
  }
  const box = cn("max-w-none shrink-0 overflow-hidden rounded-xs bg-muted shadow-[inset_0_0_0_1px_var(--border)]", size === 40 ? "size-10" : "size-40");
  const Mark = organic ? Sprout : ImageOff;
  return (
    <span role="img" aria-label={organic ? t("organic") : t("noPreview")} className={cn(box, "grid place-items-center text-muted-foreground")}>
      <Mark aria-hidden className={size === 40 ? "size-4" : "size-6"} />
    </span>
  );
}

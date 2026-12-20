import { useTranslations } from "next-intl";
import { cn } from "cn";
import type { AdStatus } from "@/lib/ad-preview";
import { Badge } from "@/components/ui/badge";

const STATUS_TONE: Record<AdStatus, "success" | "danger" | "warning" | "neutral" | "info"> = { active: "success", paused: "neutral", in_review: "info", rejected: "danger", other: "neutral" };

/** An ad's delivery status as Meta last reported it (feature 008); a neutral "not read yet" before the first read. */
export function AdStatusBadge({ status }: { status: AdStatus | null }) {
  const t = useTranslations("ads.status");
  return <Badge variant={status ? STATUS_TONE[status] : "neutral"}>{t(status ?? "unknown")}</Badge>;
}

/**
 * An ad's main image as the app stores it (served by the app, never hotlinked): the preview image, the 400 px
 * thumbnail, or a tile of the same size that says there is no image once it is wide enough to hold the words (a 40 px
 * thumbnail stays blank, so a list keeps its rhythm).
 */
export function AdImage({ adId, image, alt, className }: { adId: string; image: "media" | "thumbnail" | null; alt: string; className?: string }) {
  const t = useTranslations("ads.preview");
  if (!image) {
    return (
      <span role="img" aria-label={t("noMedia")} className={cn("@container grid place-items-center bg-muted", className)}>
        <span aria-hidden className="hidden text-xs text-text-secondary @[7rem]:block">
          {t("noMedia")}
        </span>
      </span>
    );
  }
  return (
    // The image routes need the member's session cookie and serve fixed image bytes; next/image adds nothing.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={image === "media" ? `/api/ads/${adId}/media/0` : `/api/ads/${adId}/thumbnail`} alt={alt} loading="lazy" className={cn("bg-muted object-cover", className)} />
  );
}

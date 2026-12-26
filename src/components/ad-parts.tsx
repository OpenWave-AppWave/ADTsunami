import { useTranslations } from "next-intl";
import type { AdStatus } from "@/lib/ad-preview";
import { Badge } from "@/components/ui/badge";
import { Thumb } from "@/components/thumb";

const STATUS_TONE: Record<AdStatus, "success" | "danger" | "warning" | "neutral" | "info"> = { active: "success", paused: "neutral", in_review: "info", rejected: "danger", other: "neutral" };

/** An ad's delivery status as Meta last reported it (feature 008); a neutral "not read yet" before the first read. */
export function AdStatusBadge({ status }: { status: AdStatus | null }) {
  const t = useTranslations("ads.status");
  return <Badge variant={status ? STATUS_TONE[status] : "neutral"}>{t(status ?? "unknown")}</Badge>;
}

/**
 * An ad's main image as the app stores it (served by the app, never hotlinked): the stored preview first, then the
 * 400 px thumbnail, then a tile with the format's icon (DS Thumb): never an empty box. `image` says what the read
 * already knows; `small`: in a list, where 40 px need no whole picture; the preview is tried even when it is unknown, because the thumbnail is fetched only once.
 */
export function AdImage({ adId, image, alt, className, small = false }: { adId: string; image: "media" | "thumbnail" | null; alt: string; className?: string; small?: boolean }) {
  const t = useTranslations("ads.preview");
  const base = `/api/ads/${encodeURIComponent(adId)}`;
  const main = `${base}/media/0${small ? "?small" : ""}`;
  return <Thumb size="fill" sources={image ? [main, `${base}/thumbnail`] : [main]} alt={alt} emptyLabel={t("noMedia")} className={className} />;
}

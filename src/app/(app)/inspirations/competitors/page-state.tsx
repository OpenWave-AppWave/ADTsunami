import { useFormatter, useTranslations } from "next-intl";
import type { FollowedPage } from "@/lib/ad-library";
import { useErrorText } from "@/lib/error-text";

/** Its first reading is on the way. */
export const isWaiting = (page: FollowedPage) => page.readAt === null && page.error === null;

/** When a followed company was read last, and what stood in the way since. */
export function PageState({ page }: { page: FollowedPage }) {
  const t = useTranslations("inspirations");
  const errorText = useErrorText();
  const format = useFormatter();
  const read = page.readAt && format.dateTime(new Date(page.readAt), { dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="grid max-w-prose gap-1 text-xs text-muted-foreground tabular-nums">
      {page.error ? (
        <p className="text-warning">
          {t("competitors.failed")}: {t.has(`problems.${page.error}.title`) ? t(`problems.${page.error}.title` as "problems.library_closed.title") : errorText(page.error)}. {read && t("competitors.failedNow", { date: read })}
        </p>
      ) : (
        <p>{read ? t("competitors.readAt", { date: read }) : t("competitors.notRead")}</p>
      )}
      {isWaiting(page) && <p>{t("competitors.notReadBody")}</p>}
      {!page.whole && <p>{t("competitors.tooMany")}</p>}
    </div>
  );
}

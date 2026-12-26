import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { AdImage } from "@/components/ad-parts";
import { Panel } from "@/components/panel";
import { hitClass } from "@/components/ui/control";
import type { AnalysisPanel } from "@/lib/analysis-panel";
import { adText } from "@/lib/analysis-panel-text";
import { detailsHref } from "./links";

const SHOWN = 3;

/** FR-6: the best and the weakest ads by their verdicts, with their pictures. */
export async function RankedAds({ panel: { account, bestAds, weakestAds, judgedAds, judgeableAds, changedAds, unread, whole }, period }: { panel: AnalysisPanel; period: URLSearchParams }) {
  const [t, all, format] = await Promise.all([getTranslations("analysis"), getTranslations("analysis.attention"), getFormatter()]);
  const say = { t, format, currency: account.currency };
  const groups = [
    { key: "best", none: "noBest", more: "allBest", lane: "scale", list: bestAds },
    { key: "weakest", none: changedAds ? "noWeakestOfJudged" : "noWeakest", more: "allWeakest", lane: "stop", list: weakestAds },
  ] as const;
  return (
    <Panel variant="plain" aria-labelledby="panel-ads" title={<span id="panel-ads">{t("ads.title")}</span>}>
      {!whole.now || judgedAds === 0 ? (
        !(whole.now && judgeableAds === 0 && changedAds) && <p className="text-sm text-text-secondary">{!whole.now ? all("notJudged") : judgeableAds === 0 && unread ? t("ads.unread") : t("ads.notEnough", { count: judgeableAds })}</p>
      ) : (
        <div className="grid grid-cols-1 gap-x-8 gap-y-6 @3xl/main:grid-cols-2">
          {groups.map(({ key, none, more, lane, list }) => (
            <section key={key} aria-labelledby={`panel-ads-${key}`} className="grid grid-cols-[minmax(0,1fr)] content-start gap-2">
              <div className="flex min-h-8 items-center justify-between gap-4">
                <h3 id={`panel-ads-${key}`} className="text-xs font-medium text-text-secondary">
                  {t(`ads.${key}`)}
                </h3>
                {list.length > 0 && (
                  <Link href={detailsHref(account.id, new URLSearchParams([...period, ["lane", lane]]))} className={cn(hitClass, "text-sm text-text-secondary underline decoration-text-decor underline-offset-4 hover:text-foreground")}>
                    {t(`ads.${more}`)}
                  </Link>
                )}
              </div>
              {list.length === 0 ? (
                <p className="text-sm text-text-secondary">{t(`ads.${none}`)}</p>
              ) : (
                <ol className="glass-dense divide-y divide-border">
                  {list.slice(0, SHOWN).map((ad) => (
                    <li key={ad.id} className="flex min-w-0 items-start gap-3 p-3 hover:bg-accent">
                      <span className="size-16 shrink-0">
                        <AdImage small adId={ad.id} image={ad.image} alt="" />
                      </span>
                      <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5 text-sm">
                        <Link href={`/ads/${ad.id}`} className="line-clamp-2 font-medium break-words underline-offset-4 hover:underline">
                          {ad.name}
                        </Link>
                        <span className="text-text-secondary">{adText(say, ad)}</span>
                        <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
                          <span>{t("ads.facts", { spend: format.number(ad.spend, { style: "currency", currency: account.currency }), leads: ad.leads })}</span>
                          {ad.campaign && <span className="max-w-full truncate">{ad.campaign}</span>}
                        </span>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          ))}
        </div>
      )}
      {whole.now && changedAds > 0 && <p className="mt-4 max-w-prose text-sm text-text-secondary first:mt-0">{t("ads.changed", { count: changedAds })}</p>}
    </Panel>
  );
}

import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { PublishActions } from "@/app/(app)/generator/publish/[publishId]/publish-actions";
import { MayExist } from "@/app/(app)/generator/publish/[publishId]/may-exist";
import { PublishTide } from "@/app/(app)/generator/publish/[publishId]/publish-tide";
import { AdPreview } from "@/components/ad-preview";
import { AutoRefresh } from "@/components/auto-refresh";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import type { publishForPage } from "@/lib/ad-publish";
import { publishActs } from "@/lib/ad-publish-plan";
import { adsManagerUrl } from "@/lib/ads-manager-url";
import { errorText } from "@/lib/error-text";
import { oneAdLink } from "@/lib/new-ad-link";
import { ChangeNotice } from "../../change-controls";
import { SwitchOnButton } from "../../switch-on-dialog";
import { NextAd } from "./next-ad";

type Detail = NonNullable<Awaited<ReturnType<typeof publishForPage>>>;
const link = "w-fit text-sm underline underline-offset-4";

/** What came of "Create ad", where the form was: the ad paused with what to do next, how far it is, or why it stopped. */
export async function Result({ detail, adsetId }: { detail: Detail; adsetId: string }) {
  const [t, all] = await Promise.all([getTranslations("oneAd.result"), getTranslations()]);
  const { plan, state, briefId } = detail;
  const ad = detail.objects.find((o) => o.type === "ad");
  const { work } = detail;
  const acts = publishActs(detail);
  // It holds the draft and there is no ad yet: its job is open, or it was sent and nobody saw the answer.
  const open = acts.next && !ad && Boolean(detail.progress.ad?.job);
  const waiting = open || detail.errorCode === "video_processing" || detail.errorCode === "publish_waiting";
  const code = detail.errorCode ?? (open ? "publish_waiting" : null);
  // Why this try stopped no longer matters once another one has the ad.
  const reason = code && !acts.finished && errorText(all, code, "oneAd");
  const paused = [...detail.above, ...detail.objects].some((o) => o.status === "paused");
  // What stands at Meta is not what was sent: nobody switches it on from here. Not read back yet is only said.
  const differs = state === "created" && detail.errorCode === "creative_differs";
  const made = state === "created" && !work;
  const unknown = !open && acts.mayExist && detail.errorCode !== "publish_parts_left";
  const list = `/campaigns?${new URLSearchParams({ account: detail.adAccountId, level: "ad", adset: adsetId })}`;
  return (
    <div className="grid items-start gap-x-10 gap-y-10 @2xl/main:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @5xl/main:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <section aria-labelledby="one-ad-result" className="grid min-w-0 justify-items-start gap-6">
        {work ? (
          <>
            <AutoRefresh everyMs={3000} />
            <h2 id="one-ad-result" className="text-base font-medium">
              {work === "making" ? t("running") : all(`publish.progress.${work}`)}
            </h2>
            <div className="w-full">
              <PublishTide work={work} steps={detail.steps} />
            </div>
          </>
        ) : (
          <div className="grid justify-items-start gap-2">
            <h2 id="one-ad-result" className="text-base font-medium">
              {t(`states.${state === "created" ? (paused ? "created" : "on") : acts.finished ? "other" : waiting ? "waiting" : state === "deleted" ? "deleted" : unknown ? "unknown" : "failed"}`)}
            </h2>
            {state === "created" && !differs && <p className="max-w-prose text-sm text-text-secondary">{t(paused ? "createdHelp" : "onHelp")}</p>}
            {(state === "failed" || state === "running") && !reason && !acts.finished && <p className="max-w-prose text-sm text-text-secondary">{t("failedHelp")}</p>}
            {ad && <Badge variant={ad.status === "active" ? "success" : "neutral"}>{all(`changes.values.${ad.status}`)}</Badge>}
          </div>
        )}
        {reason && !work && (
          <p role="alert" className={waiting || state === "created" ? "max-w-prose text-sm text-warning" : "max-w-prose text-sm text-destructive"}>
            {reason}
          </p>
        )}
        {differs && made && ad && (
          <a href={adsManagerUrl(detail.adAccountId, "ad", ad.id)} target="_blank" rel="noopener noreferrer" className={link}>
            {all("publish.result.openAdsManager")}
            <span className="sr-only"> {all("publish.result.opensNewTab")}</span>
          </a>
        )}
        {detail.review && !work && <p className="max-w-prose text-sm text-warning">{all(`publish.result.${detail.review}`)}</p>}
        {made && (
          <div className="flex flex-wrap items-center gap-2">
            {ad && paused && !differs && detail.access === "ok" && <SwitchOnButton id={ad.id} name={ad.name} accountId={detail.adAccountId} currency={plan.currency} label={t("switchOn")} />}
            {briefId && <NextAd id={briefId} publish={detail.id} adsetId={adsetId} />}
            <Link href={list} className={buttonVariants({ variant: "secondary" })}>
              {t("seeAdset")}
            </Link>
          </div>
        )}
        {made && detail.access !== "ok" && <ChangeNotice access={detail.access} />}
        {!made && !work && (
          <>
            <PublishActions id={detail.id} joined="adset" canContinue={acts.canContinue} canDelete={acts.canDelete} />
            <div className="flex flex-wrap items-center gap-2 empty:hidden">
              {/* Only while nothing holds the draft: else its address leads back here. */}
              {briefId && acts.fields && (
                <Link href={oneAdLink(adsetId, briefId)} className={buttonVariants({ variant: "secondary" })}>
                  {t("back")}
                </Link>
              )}
              {briefId && acts.next && <NextAd id={briefId} publish={detail.id} adsetId={adsetId} />}
              {acts.finished && (
                <Link href={`${oneAdLink(adsetId)}?made=${acts.finished}`} className={buttonVariants({ variant: "secondary" })}>
                  {t("seeMade")}
                </Link>
              )}
            </div>
            {acts.mayExist && <MayExist accountId={detail.adAccountId} adsetId={adsetId} said={detail.errorCode === "outcome_unknown" || detail.errorCode === "publish_parts_left"} />}
          </>
        )}
        <Link href={`/generator/publish/${detail.id}`} className={link}>
          {t("details")}
        </Link>
      </section>
      <AdPreview
        adId={detail.id}
        name={plan.headline}
        advertiser={detail.accountName}
        creative={{ format: plan.video ? "video" : "image", title: plan.headline, body: plan.primaryText, description: plan.description || null, cta: plan.cta, linkUrl: plan.websiteUrl, pageId: null, leadFormId: null, cards: [], videoId: null, bodies: [], titles: [] }}
        media={[]}
        hasThumbnail={false}
        imageSrc={`/api/generator/images/${plan.imageId}`}
        videoSrc={plan.video && `/api/generator/videos/${plan.video.id}`}
      />
    </div>
  );
}

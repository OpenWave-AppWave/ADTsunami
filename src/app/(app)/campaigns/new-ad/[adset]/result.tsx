import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { PublishActions } from "@/app/(app)/generator/publish/[publishId]/publish-actions";
import { AdPreview } from "@/components/ad-preview";
import { AutoRefresh } from "@/components/auto-refresh";
import { TideProgress } from "@/components/tide-progress";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import type { publishForPage } from "@/lib/ad-publish";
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
  const running = state === "running" && detail.runningUntil !== null && detail.runningUntil > new Date();
  const waiting = detail.errorCode === "video_processing" || detail.errorCode === "publish_waiting";
  const reason = detail.errorCode && errorText(all, detail.errorCode, "oneAd");
  const paused = [...detail.above, ...detail.objects].some((o) => o.status === "paused");
  // What stands at Meta is not what was sent: nobody switches it on from here. Not read back yet is only said.
  const differs = state === "created" && detail.errorCode === "creative_differs";
  const stopped = !running && state !== "created" && state !== "deleted";
  const redo = detail.continueRefused !== null || detail.errorCode === "adset_changed" || detail.errorCode === "publish_parts_left";
  const unsure = detail.errorCode === "outcome_unknown" || detail.errorCode === "change_unknown";
  const list = `/campaigns?${new URLSearchParams({ account: detail.adAccountId, level: "ad", adset: adsetId })}`;
  return (
    <div className="grid items-start gap-x-10 gap-y-10 @2xl/main:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @5xl/main:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <section aria-labelledby="one-ad-result" className="grid min-w-0 justify-items-start gap-6">
        {running ? (
          <>
            <AutoRefresh everyMs={3000} />
            <h2 id="one-ad-result" className="text-base font-medium">
              {t("running")}
            </h2>
            <div className="w-full">
              <TideProgress
                label={t("running")}
                value={detail.steps.filter((s) => s.id).length}
                of={detail.steps.length}
                stages={detail.steps.map((s) => ({ key: s.step, label: all(`publish.result.steps.${s.step}`) }))}
                current={detail.steps.find((s) => !s.id)?.step}
                expect={all("publish.progress.expectPage")}
              />
            </div>
          </>
        ) : (
          <div className="grid justify-items-start gap-2">
            <h2 id="one-ad-result" className="text-base font-medium">
              {t(`states.${state === "created" ? (paused ? "created" : "on") : waiting ? "waiting" : state === "deleted" ? "deleted" : "failed"}`)}
            </h2>
            {state === "created" && !differs && <p className="max-w-prose text-sm text-text-secondary">{t(paused ? "createdHelp" : "onHelp")}</p>}
            {ad && <Badge variant={ad.status === "active" ? "success" : "neutral"}>{all(`changes.values.${ad.status}`)}</Badge>}
          </div>
        )}
        {reason && !running && (
          <p role="alert" className={waiting || state === "created" ? "max-w-prose text-sm text-warning" : "max-w-prose text-sm text-destructive"}>
            {reason}
          </p>
        )}
        {differs && ad && (
          <a href={adsManagerUrl(detail.adAccountId, "ad", ad.id)} target="_blank" rel="noopener noreferrer" className={link}>
            {all("publish.result.openAdsManager")}
            <span className="sr-only"> {all("publish.result.opensNewTab")}</span>
          </a>
        )}
        {detail.review && <p className="max-w-prose text-sm text-warning">{all(`publish.result.${detail.review}`)}</p>}
        {state === "created" && (
          <div className="flex flex-wrap items-center gap-2">
            {ad && paused && !differs && detail.access === "ok" && <SwitchOnButton id={ad.id} name={ad.name} accountId={detail.adAccountId} currency={plan.currency} label={t("switchOn")} />}
            {briefId && <NextAd id={briefId} publish={detail.id} adsetId={adsetId} />}
            <Link href={list} className={buttonVariants({ variant: "secondary" })}>
              {t("seeAdset")}
            </Link>
          </div>
        )}
        {state === "created" && detail.access !== "ok" && <ChangeNotice access={detail.access} />}
        {stopped && (
          <>
            {briefId && !unsure && (
              <Link href={oneAdLink(adsetId, briefId)} className={buttonVariants({ variant: "secondary" })}>
                {t("back")}
              </Link>
            )}
            <PublishActions id={detail.id} joined="adset" canContinue={!redo && !unsure} canDelete={detail.objects.length > 0} />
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

import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { errorText } from "@/lib/error-text";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChangeControls, ChangeNotice } from "@/app/(app)/campaigns/change-controls";
import { SwitchOnButton } from "@/app/(app)/campaigns/switch-on-dialog";
import { RecentChanges } from "@/app/(app)/changes/change-parts";
import { AutoRefresh } from "@/components/auto-refresh";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { TideProgress } from "@/components/tide-progress";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { changeHistory } from "@/lib/ad-changes";
import { publishForPage } from "@/lib/ad-publish";
import { adsManagerUrl } from "@/lib/ads-manager-url";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { Fold } from "../../parts";
import { PublishActions } from "./publish-actions";

type Props = { params: Promise<{ publishId: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("publish"))("title") };
}

const STATE_TONE = { running: "neutral", created: "success", failed: "danger", deleted: "neutral" } as const;
const STEP_TONE = { done: "success", applied: "success", pending: "neutral", failed: "danger", unknown: "warning" } as const;
const linkClass = "w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";

/** One publish (feature 015): what exists in Meta, links to Ads Manager, continue or delete, and activation through 014. */
export default async function PublishResultPage({ params }: Props) {
  const { user } = await requireMember();
  const { publishId } = await params;
  const [detail, t, tAll, tn, format] = await Promise.all([withoutQueryValues(publishForPage(publishId, user.id)), getTranslations("publish"), getTranslations(), getTranslations("newAd"), getFormatter()]);
  if (!detail) notFound();
  const { plan } = detail;
  const reason = detail.errorCode && errorText(tAll, detail.errorCode);
  const objects = detail.state === "deleted" ? [] : detail.objects;
  // What was there before and is off comes first: the ad runs only when all three are on.
  const switches = [...detail.above, ...objects];
  const paused = switches.filter((o) => o.status === "paused");
  const history = detail.state === "created" ? await withoutQueryValues(changeHistory({ objectIds: switches.map((o) => o.id) }, 10)) : [];
  // Nobody knows whether what looks paused still is: then the ad may run.
  const unsure = paused.length > 0 && paused.every((o) => history.some((c) => c.objectId === o.id && c.after === "active" && c.unsettled));
  // Closed because Meta does not know the objects any more: nobody saw that they were deleted.
  const missing = detail.state === "deleted" && detail.errorCode === "objects_missing";
  // A run holds a lease while it works; a running publish whose lease ran out is not moving, so it gets no water.
  const live = detail.state === "running" && detail.runningUntil !== null && detail.runningUntil > new Date();
  // Nothing went wrong: Meta or Zernio is still working on it.
  const waiting = detail.errorCode === "video_processing" || detail.errorCode === "publish_waiting";
  const stopped = detail.state === "running" && !live;
  // What only a new summary can go on from: an ad set that changed, an ad Zernio may have left parts of, or a summary somebody else confirmed or that is too old.
  const needsSummary = detail.errorCode === "adset_changed" || detail.errorCode === "publish_parts_left";
  // `change_unknown`: its deletion had no answer, so nothing more goes into what may be gone.
  const unfinished = (detail.state === "failed" && detail.errorCode !== "outcome_unknown" && detail.errorCode !== "change_unknown") || stopped;
  const refused = unfinished && !needsSummary ? detail.continueRefused : null;
  const done = detail.steps.filter((s) => s.id).length;
  const adId = detail.state === "created" ? objects.find((o) => o.type === "ad")?.id : undefined;
  // What stands at Meta is not what was confirmed (feature 035): nobody switches the ad on from here.
  const differs = detail.state === "created" && detail.errorCode === "creative_differs";
  const linkable = (step: string): step is "campaign" | "adset" | "ad" => step === "campaign" || step === "adset" || step === "ad";

  const progress = (
    <>
      {live ? (
        <>
          {/* Steps done of the plan's steps: a real denominator. The page re-renders until the run ends. */}
          <AutoRefresh everyMs={3000} />
          <TideProgress
            label={t("progress.label")}
            value={done}
            of={detail.steps.length}
            stages={detail.steps.map((s) => ({ key: s.step, label: t(`result.steps.${s.step}`) }))}
            current={detail.steps.find((s) => !s.id)?.step}
            expect={t("progress.expectPage")}
          />
        </>
      ) : (
        <p className="max-w-prose text-sm text-text-secondary">{t(`result.intro.${missing ? "missing" : detail.state}`)}</p>
      )}
      {reason && detail.state === "failed" && (
        <p role="alert" className={waiting ? "max-w-prose text-sm text-warning" : "text-sm text-destructive"}>
          {reason}
        </p>
      )}
      <ol className="grid gap-4 text-sm">
        {detail.steps.map((s) => (
          <li key={s.step} className="grid gap-x-6 gap-y-1.5 @xl/main:grid-cols-[minmax(0,1fr)_auto] @xl/main:items-start">
            <span className="grid min-w-0 gap-0.5">
              <span className="font-medium">{t(`result.steps.${s.step}`)}</span>
              {s.id && <span className="text-xs break-all text-text-secondary">{t.rich("result.id", { id: s.id, code: (chunks) => <code className="font-mono">{chunks}</code> })}</span>}
              {(s.state === "failed" || s.state === "unknown") && s.errorCode && <span className="text-xs text-destructive">{errorText(tAll, s.errorCode)}</span>}
            </span>
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <Badge variant={s.state ? STEP_TONE[s.state] : "neutral"}>{t(`result.stepStates.${s.state ?? "notYet"}`)}</Badge>
              {s.id && linkable(s.step) && (detail.state !== "deleted" || missing) && (
                <a href={adsManagerUrl(detail.adAccountId, s.step, s.id)} target="_blank" rel="noopener noreferrer" className="text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
                  {t("result.openAdsManager")}
                  <span className="sr-only">
                    : {t(`result.steps.${s.step}`)} {t("result.opensNewTab")}
                  </span>
                </a>
              )}
            </span>
          </li>
        ))}
      </ol>
      {refused && <p className="max-w-prose text-sm text-warning">{errorText(tAll, refused)}</p>}
      {detail.briefId && unfinished && (refused || needsSummary) && (
        <Link href={`/generator/${detail.briefId}?step=check`} className={linkClass}>
          {t("result.newSummary")}
        </Link>
      )}
      <PublishActions
        id={detail.id}
        joined={plan.adset ? "adset" : plan.campaign.kind === "existing" ? "campaign" : null}
        canContinue={unfinished && !needsSummary && !refused}
        canDelete={(detail.state === "failed" || detail.state === "created" || stopped) && objects.length > 0}
      />
    </>
  );

  return (
    <div className="grid gap-10">
      <div className="grid gap-3">
        <Link href="/generator" className={linkClass}>
          {tn("back")}
        </Link>
        <PageHeader
          title={<span className="break-words">{plan.headline}</span>}
          description={
            <span className="flex flex-wrap gap-x-4 gap-y-0.5">
              <span>{detail.accountName}</span>
              <span>{detail.memberName}</span>
              <time dateTime={detail.createdAt.toISOString()} className="tabular-nums">
                {format.dateTime(detail.createdAt, { dateStyle: "medium", timeStyle: "short" })}
              </time>
            </span>
          }
        />
        {/* What to do next: look at the ad, or make another one from the same texts or from nothing. */}
        <div className="flex flex-wrap gap-2 pt-2">
          {adId && (
            <Link href={`/ads/${adId}`} className={buttonVariants({ variant: "secondary" })}>
              {t("result.openAd")}
            </Link>
          )}
          {detail.briefId && (
            <Link href={`/generator/${detail.briefId}?step=text`} className={buttonVariants({ variant: "secondary" })}>
              {t(detail.state === "created" ? "result.again" : "result.back")}
            </Link>
          )}
          {detail.state === "created" && (
            <Link href={`/generator/new?account=${detail.adAccountId}`} className={buttonVariants({ variant: "secondary" })}>
              {tn("title")}
            </Link>
          )}
        </div>
      </div>

      {detail.state === "created" && (
        <Panel variant="plain" aria-labelledby="publish-activate-title" title={<span id="publish-activate-title">{t("result.activateTitle")}</span>} bodyClassName="grid gap-5">
          {detail.errorCode && (
            <p role="alert" className="max-w-prose text-sm text-warning">
              {errorText(tAll, detail.errorCode, "oneAd")}
            </p>
          )}
          <div className="grid max-w-prose gap-1 text-sm text-text-secondary">
            {!differs && <p>{t("result.activateIntro")}</p>}
            {objects.some((o) => o.status === "active") && (
              <p className={paused.length ? "text-warning" : undefined}>
                {unsure ? t("result.unsure") : paused.length ? t("result.stillPaused", { levels: paused.map((o) => t(`result.steps.${o.type}`).toLocaleLowerCase()).join(", ") }) : t("result.allOn")}
              </p>
            )}
            {detail.review && <p className="text-warning">{t(`result.${detail.review}`)}</p>}
            {plan.adset ? <p>{t("result.existingAdset", { name: plan.adset.name, campaign: plan.campaign.name })}</p> : plan.campaign.kind === "existing" && <p>{t("result.existingCampaign", { name: plan.campaign.name })}</p>}
          </div>
          {detail.access === "ok" && adId && !differs && paused.some((o) => o.type !== "ad") && (
            <div>
              <SwitchOnButton id={adId} name={objects.find((o) => o.id === adId)?.name ?? plan.headline} accountId={detail.adAccountId} currency={plan.currency} />
            </div>
          )}
          {detail.access === "ok" ? (
            <ul className="grid gap-4 text-sm">
              {switches.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
                  <span className="grid min-w-0 gap-0.5">
                    <span className="text-xs text-muted-foreground">{t(`result.steps.${o.type}`)}</span>
                    <span className="font-medium break-words">{o.name}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    <Badge variant={o.status === "active" ? "success" : "neutral"}>{tAll(`changes.values.${o.status}`)}</Badge>
                    {!(differs && o.type === "ad" && o.status === "paused") && <ChangeControls type={o.type} id={o.id} name={o.name} currency={plan.currency} status={o.status} budget={null} activate />}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <ChangeNotice access={detail.access} />
          )}
        </Panel>
      )}

      {history.length > 0 && <RecentChanges rows={history} id="publish-changes" />}

      {detail.state === "created" ? (
        // Done: what matters now is above; the ids are for whoever looks for them.
        <div>
          <Fold title={t("result.stepsTitle")} hint={t("result.states.created")}>
            {progress}
          </Fold>
        </div>
      ) : (
        <Panel
          variant="plain"
          aria-labelledby="publish-state-title"
          title={<span id="publish-state-title">{t("result.stepsTitle")}</span>}
          action={<Badge variant={waiting ? "neutral" : STATE_TONE[detail.state]}>{t(`result.states.${missing ? "missing" : detail.state}`)}</Badge>}
          bodyClassName="grid gap-5"
        >
          {progress}
        </Panel>
      )}
    </div>
  );
}

import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { errorText } from "@/lib/error-text";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChangeControls, ChangeNotice } from "@/app/(app)/campaigns/change-controls";
import { AutoRefresh } from "@/components/auto-refresh";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { TideProgress } from "@/components/tide-progress";
import { Badge } from "@/components/ui/badge";
import { publishForPage } from "@/lib/ad-publish";
import { adsManagerUrl } from "@/lib/ad-publish-plan";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { PublishActions } from "./publish-actions";

type Props = { params: Promise<{ publishId: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("publish"))("title") };
}

const STATE_TONE = { running: "neutral", created: "success", failed: "danger", deleted: "neutral" } as const;
const STEP_TONE = { done: "success", applied: "success", pending: "neutral", failed: "danger" } as const;
const linkClass = "w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";

/** One publish (feature 015): what exists in Meta, links to Ads Manager, continue or delete, and activation through 014. */
export default async function PublishResultPage({ params }: Props) {
  await requireMember();
  const { publishId } = await params;
  const [detail, t, tAll, format] = await Promise.all([withoutQueryValues(publishForPage(publishId)), getTranslations("publish"), getTranslations(), getFormatter()]);
  if (!detail) notFound();
  const { plan } = detail;
  const reason = detail.errorCode && errorText(tAll, detail.errorCode);
  const objects = detail.state === "deleted" ? [] : detail.objects;
  // A run holds a lease while it works; a running publish whose lease ran out is not moving, so it gets no water.
  const live = detail.state === "running" && detail.runningUntil !== null && detail.runningUntil > new Date();
  const done = detail.steps.filter((s) => s.id).length;
  const linkable = (step: string): step is "campaign" | "adset" | "ad" => step === "campaign" || step === "adset" || step === "ad";

  return (
    <div className="grid gap-10">
      <div className="grid gap-3">
        {detail.briefId && (
          <Link href={`/generator/${detail.briefId}`} className={linkClass}>
            {t("result.back")}
          </Link>
        )}
        <PageHeader
          title={<span className="break-words">{t("result.title", { name: plan.campaign.name.replaceAll(" · ", "\u00a0· ") })}</span>}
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
      </div>

      <Panel
        variant="plain"
        aria-labelledby="publish-state-title"
        title={<span id="publish-state-title">{t("result.stepsTitle")}</span>}
        action={<Badge variant={STATE_TONE[detail.state]}>{t(`result.states.${detail.state}`)}</Badge>}
        bodyClassName="grid gap-5"
      >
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
          <p className="max-w-prose text-sm text-text-secondary">{t(`result.intro.${detail.state}`)}</p>
        )}
        {reason && detail.state === "failed" && (
          <p role="alert" className="text-sm text-destructive">
            {reason}
          </p>
        )}
        <ol className="grid gap-4 text-sm">
          {detail.steps.map((s) => (
            <li key={s.step} className="grid gap-x-6 gap-y-1.5 @xl/main:grid-cols-[minmax(0,1fr)_auto] @xl/main:items-start">
              <span className="grid min-w-0 gap-0.5">
                <span className="font-medium">{t(`result.steps.${s.step}`)}</span>
                {s.id && <span className="text-xs break-all text-text-secondary">{t.rich("result.id", { id: s.id, code: (chunks) => <code className="font-mono">{chunks}</code> })}</span>}
                {s.state === "failed" && s.errorCode && <span className="text-xs text-destructive">{errorText(tAll, s.errorCode)}</span>}
              </span>
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <Badge variant={s.state ? STEP_TONE[s.state] : "neutral"}>{t(`result.stepStates.${s.state ?? "notYet"}`)}</Badge>
                {s.id && linkable(s.step) && detail.state !== "deleted" && (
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
        <PublishActions id={detail.id} canContinue={detail.state === "failed" && detail.errorCode !== "outcome_unknown"} canDelete={(detail.state === "failed" || detail.state === "created") && objects.length > 0} />
      </Panel>

      {detail.state === "created" && (
        <Panel variant="plain" aria-labelledby="publish-activate-title" title={<span id="publish-activate-title">{t("result.activateTitle")}</span>} bodyClassName="grid gap-5">
          <div className="grid max-w-prose gap-1 text-sm text-text-secondary">
            <p>{t("result.activateIntro")}</p>
            {plan.campaign.kind === "existing" && <p>{t("result.existingCampaign", { name: plan.campaign.name })}</p>}
          </div>
          {detail.access === "ok" ? (
            <ul className="grid gap-4 text-sm">
              {objects.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
                  <span className="grid min-w-0 gap-0.5">
                    <span className="text-xs text-muted-foreground">{t(`result.steps.${o.type}`)}</span>
                    <span className="font-medium break-words">{o.name}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    <Badge variant={o.status === "active" ? "success" : "neutral"}>{tAll(`changes.values.${o.status}`)}</Badge>
                    <ChangeControls type={o.type} id={o.id} name={o.name} currency={plan.currency} status={o.status} budget={null} activate />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <ChangeNotice access={detail.access} />
          )}
        </Panel>
      )}
    </div>
  );
}

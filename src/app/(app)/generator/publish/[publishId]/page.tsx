import { ArrowLeft, ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChangeControls, ChangeNotice } from "@/app/(app)/campaigns/change-controls";
import { PageHeader } from "@/components/page-header";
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

/** One publish (feature 015): what exists in Meta, links to Ads Manager, continue or delete, and activation through 014. */
export default async function PublishResultPage({ params }: Props) {
  await requireMember();
  const { publishId } = await params;
  const [detail, t, tAll, format] = await Promise.all([withoutQueryValues(publishForPage(publishId)), getTranslations("publish"), getTranslations(), getFormatter()]);
  if (!detail) notFound();
  const { plan } = detail;
  const reason = detail.errorCode && (tAll.has(`errors.${detail.errorCode}`) ? tAll(`errors.${detail.errorCode}`) : `${tAll("errors.generic")} (${detail.errorCode})`);
  const objects = detail.state === "deleted" ? [] : detail.objects;
  const linkable = (step: string): step is "campaign" | "adset" | "ad" => step === "campaign" || step === "adset" || step === "ad";

  return (
    <div className="grid gap-6">
      {detail.briefId && (
        <Link href={`/generator/${detail.briefId}`} className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-text-secondary hover:text-foreground">
          <ArrowLeft aria-hidden className="size-4" />
          {t("result.back")}
        </Link>
      )}
      <PageHeader
        title={t("result.title", { name: plan.campaign.name })}
        description={t("result.description", { account: detail.accountName, member: detail.memberName, date: format.dateTime(detail.createdAt, { dateStyle: "medium", timeStyle: "short" }) })}
      />

      <section aria-labelledby="publish-state-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="publish-state-title" className="text-base font-semibold">
            {t("result.stepsTitle")}
          </h2>
          <Badge variant={STATE_TONE[detail.state]}>{t(`result.states.${detail.state}`)}</Badge>
        </div>
        <p className="text-sm text-text-secondary">{t(`result.intro.${detail.state}`)}</p>
        {reason && detail.state === "failed" && (
          <p role="alert" className="text-sm text-destructive">
            {reason}
          </p>
        )}
        <ol className="grid divide-y divide-border text-sm">
          {detail.steps.map((s) => (
            <li key={s.step} className="grid gap-1 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-x-4">
              <span className="grid min-w-0 gap-0.5">
                <span className="font-medium">{t(`result.steps.${s.step}`)}</span>
                {s.id && <span className="text-xs break-all text-text-secondary tabular-nums">{t("result.id", { id: s.id })}</span>}
                {s.state === "failed" && s.errorCode && <span className="text-xs text-text-secondary">{tAll.has(`errors.${s.errorCode}`) ? tAll(`errors.${s.errorCode}`) : `${tAll("errors.generic")} (${s.errorCode})`}</span>}
              </span>
              <span className="flex flex-wrap items-center gap-3">
                <Badge variant={s.state ? STEP_TONE[s.state] : "neutral"}>{t(`result.stepStates.${s.state ?? "notYet"}`)}</Badge>
                {s.id && linkable(s.step) && detail.state !== "deleted" && (
                  <a href={adsManagerUrl(detail.adAccountId, s.step, s.id)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium underline underline-offset-2">
                    <ExternalLink aria-hidden className="size-4" />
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
      </section>

      {detail.state === "created" && (
        <section aria-labelledby="publish-activate-title" className="glass-dense grid gap-3 rounded-lg p-5">
          <h2 id="publish-activate-title" className="text-base font-semibold">
            {t("result.activateTitle")}
          </h2>
          <p className="text-sm text-text-secondary">{t("result.activateIntro")}</p>
          {plan.campaign.kind === "existing" && <p className="text-sm text-text-secondary">{t("result.existingCampaign", { name: plan.campaign.name })}</p>}
          {detail.access === "ok" ? (
            <ul className="grid divide-y divide-border text-sm">
              {objects.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                  <span className="grid min-w-0 gap-0.5">
                    <span className="text-xs text-text-secondary">{t(`result.steps.${o.type}`)}</span>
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
        </section>
      )}
    </div>
  );
}

import type { Metadata } from "next";
import type { NumberFormatOptions } from "next-intl";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AdStatusBadge } from "@/components/ad-parts";
import { AdPreview } from "@/components/ad-preview";
import { BreakdownPanel } from "@/components/breakdown-panel";
import { AdScoreBadges, AdScoreReasons } from "@/components/ad-score-badges";
import { AnimatedNumber } from "@/components/animated-number";
import { Figure, FigureRow } from "@/components/figure";
import { MetaPreview } from "@/components/meta-preview";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { PeriodNotes } from "@/components/period-notes";
import { buttonVariants } from "@/components/ui/button";
import { CTA_TYPES, humaniseCta } from "@/lib/ad-preview";
import { accessFor, changeHistory } from "@/lib/ad-changes";
import { adForTeam, adResults, mediaPositions } from "@/lib/ad-previews";
import { renewedIn, scoreRules, scoresFor } from "@/lib/ad-scores";
import { withoutQueryValues } from "@/lib/db";
import { syncWindow } from "@/lib/ads-sync";
import { addDays } from "@/lib/report-period";
import { NOTHING_BOUGHT, ratios } from "@/lib/stats";
import { requireMember } from "@/lib/session";
import { TrendChart } from "../../stats/trend-chart";
import { ChangeControls, ChangeNotice } from "../../campaigns/change-controls";
import { ObjectMenu } from "../../campaigns/object-menu";
import { SwitchOnButton } from "../../campaigns/switch-on-dialog";
import { RecentChanges } from "../../changes/change-parts";
import { NotCountedBadge } from "../../leads/counting";
import { LeadName, StageBadge } from "../../leads/lead-parts";
import { RefreshPreview } from "./refresh-preview";

type Props = { params: Promise<{ id: string }> };

const backLink = "w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";

async function load(params: Props["params"]) {
  const { id } = await params;
  return withoutQueryValues(adForTeam(id));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requireMember();
  const found = await load(params);
  return { title: found?.name ?? (await getTranslations("ads.page"))("fallbackTitle") };
}

/** One ad (feature 008): its 30-day results and trend, its full creative, Meta's preview on demand, details and latest leads. */
export default async function AdPage({ params }: Props) {
  await requireMember();
  const found = await load(params);
  if (!found) notFound();
  const [media, results, scores, access, history, t, tc, format] = await Promise.all([
    mediaPositions(found.id),
    withoutQueryValues(adResults(found)),
    scoresFor([found.id]),
    accessFor(found.adAccountId),
    withoutQueryValues(changeHistory({ objectIds: [found.id, found.adsetId, found.campaignId].filter((v) => v !== null) }, 10)),
    getTranslations("ads"),
    getTranslations("campaigns.actions"),
    getFormatter(),
  ]);
  const score = scores.get(found.id);
  // The score counts only the days after the last change (`renewals`).
  const { until } = syncWindow(found.timeZone);
  const days = score?.windowDays ?? (await scoreRules()).windowDays;
  const changedOn = (await renewedIn({ id: found.adAccountId, timeZone: found.timeZone }, { since: addDays(until, 1 - days), until })).get(found.id);
  const changed = changedOn && format.dateTime(new Date(changedOn), { dateStyle: "medium", timeZone: "UTC" });
  const name = found.name ?? found.id;
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  const totals = results.totals;
  const r = ratios({ ...totals, wonValued: 0, bought: results.costs ? totals : NOTHING_BOUGHT });
  const creative = found.creative;
  const cta = creative?.cta ? ((CTA_TYPES as readonly string[]).includes(creative.cta) ? t(`preview.cta.${creative.cta}`) : humaniseCta(creative.cta)) : null;

  const moneyOptions: NumberFormatOptions = { style: "currency", currency: found.currency };
  const countOptions: NumberFormatOptions = { maximumFractionDigits: 2 };
  const percentOptions: NumberFormatOptions = { style: "percent", maximumFractionDigits: 2 };
  const figure = (key: string, value: number | null, options: NumberFormatOptions) => ({ key, value: value === null ? null : <AnimatedNumber value={value} options={options} /> });
  const share = (a: number | null, b: number | null) => (a === null || !b ? null : a / b);
  // The three figures an ad is judged by, then the rest of the funnel.
  const primary = [figure("spend", totals.spend, moneyOptions), figure("leads", totals.leads, countOptions), figure("cpl", r.cpl, moneyOptions)];
  const secondary = [
    figure("impressions", totals.impressions, countOptions),
    figure("clicks", totals.clicks, countOptions),
    figure("ctr", r.ctr, percentOptions),
    figure("cpm", totals.impressions > 0 ? (totals.spend / totals.impressions) * 1000 : null, moneyOptions),
    figure("linkClicks", totals.linkClicks, countOptions),
    figure("linkCtr", share(totals.linkClicks, totals.linkImpressions), percentOptions),
    figure("landingPageViews", totals.landingPageViews, countOptions),
    ...(creative?.format === "video" ? [figure("hookRate", share(totals.videoPlays, totals.videoImpressions), percentOptions), figure("holdRate", share(totals.thruplays, totals.holdPlays), percentOptions)] : []),
    figure("results", totals.results, countOptions),
    figure("qualified", totals.qualified, countOptions),
    figure("costPerQualified", r.costPerQualified, moneyOptions),
    figure("won", totals.won, countOptions),
    ...(totals.revenue !== null ? [figure("revenue", totals.revenue, moneyOptions)] : []),
  ];

  return (
    <div className="grid gap-10">
      <div className="grid gap-3">
        <Link href={`/accounts/${found.adAccountId}`} className={backLink}>
          {t("page.back", { name: found.adAccountName })}
        </Link>
        <PageHeader
          title={name}
          description={found.campaignName ? t("page.inCampaign", { campaign: found.campaignName }) : undefined}
          actions={
            <>
              <Link href={`/compare?kind=ad&a=${found.id}`} className={buttonVariants({ variant: "secondary" })}>
                {t("page.compareWith")}
              </Link>
              {access === "ok" && found.status !== "other" && (
                <Link href={`/campaigns/edit/ad/${found.id}?${new URLSearchParams({ from: `/ads/${found.id}` })}`} className={buttonVariants({ variant: "secondary" })}>
                  {t("page.edit")}
                </Link>
              )}
              <RefreshPreview adId={found.id} />
              {access === "ok" && (found.status === "active" || found.status === "paused") && (
                <ChangeControls type="ad" id={found.id} name={name} currency={found.currency} status={found.status} budget={null} size="default" />
              )}
              {access === "ok" && found.status !== "other" && found.aboveOff && <SwitchOnButton label={tc("switchOn")} id={found.id} name={name} accountId={found.adAccountId} currency={found.currency} />}
              {access === "ok" && found.status !== "other" && <ObjectMenu ownPage editable type="ad" id={found.id} name={name} accountId={found.adAccountId} currency={found.currency} />}
            </>
          }
        />
        {access !== "ok" && <ChangeNotice access={access} />}
      </div>

      <Panel variant="plain" aria-labelledby="ad-results-title" title={<span id="ad-results-title">{t("page.resultsTitle")}</span>} bodyClassName="grid gap-4">
        <FigureRow primary className="grid-cols-2 @min-[28rem]/main:grid-cols-3">
          {primary.map((f) => (
            <Figure key={f.key} size="lg" label={t(`page.metrics.${f.key}`)} value={f.value} />
          ))}
        </FigureRow>
        {/* Six columns of amounts need more than a tablet has. */}
        <FigureRow className="@3xl/main:grid-cols-4 @5xl/main:grid-cols-5 @7xl/main:grid-cols-6">
          {secondary.map((f) => (
            <Figure key={f.key} label={t(`page.metrics.${f.key}`)} value={f.value} />
          ))}
        </FigureRow>
        <PeriodNotes missing={results.missing} />
        {!results.costs && results.missing.length === 0 && <p className="mt-1 max-w-prose text-sm text-text-secondary">{t("page.otherGoal")}</p>}
      </Panel>

      <div className="grid items-start gap-x-8 gap-y-10 @4xl/main:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-10">
          <Section id="ad-preview" title={t("page.previewTitle")} description={found.creativeFetchedAt ? t("page.readAt", { date: when(found.creativeFetchedAt) }) : undefined}>
            {creative ? (
              <AdPreview adId={found.id} name={name} advertiser={found.adAccountName} creative={creative} media={media} hasThumbnail={found.hasThumbnail} version={found.creativeFetchedAt} />
            ) : (
              <p className="max-w-prose text-sm text-text-secondary">{t("page.notRead")}</p>
            )}
          </Section>
          <Section id="ad-meta-preview" title={t("meta.title")}>
            {found.connectionKind ? <MetaPreview adId={found.id} /> : <p className="max-w-prose text-sm text-text-secondary">{t("meta.unavailable")}</p>}
          </Section>
          <Section id="ad-details" title={t("page.detailsTitle")}>
            <dl className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,12rem),1fr))] gap-x-8 gap-y-4 text-sm">
              <Item label={t("page.status")}>
                <AdStatusBadge status={found.status} />
              </Item>
              <Item label={t("page.format")}>{t(`page.formats.${creative?.format ?? "unknown"}`)}</Item>
              <Item label={t("page.campaign")}>{found.campaignName ?? "—"}</Item>
              <Item label={t("page.adset")}>{found.adsetName ?? "—"}</Item>
              <Item label={t("page.cta")}>{cta ?? "—"}</Item>
              <Item label={t("page.adId")}>
                <span className="font-mono">{found.id}</span>
              </Item>
              <Item label={t("page.link")} wide>
                {creative?.linkUrl ? (
                  <a href={creative.linkUrl} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-text-secondary underline underline-offset-2 hover:text-foreground">
                    {creative.linkUrl}
                    <span className="sr-only">{t("preview.opensNewTab")}</span>
                  </a>
                ) : (
                  "—"
                )}
              </Item>
            </dl>
          </Section>
        </div>

        <div className="grid min-w-0 gap-10">
          {results.trend.length > 0 && <TrendChart days={results.trend} currency={found.currency} />}

          {found.tracked && (
            <Section id="ad-breakdown" title={t("breakdown.title")}>
              <BreakdownPanel account={found.adAccountId} level="ad" object={found.id} since={results.since} until={results.until} currency={found.currency} />
            </Section>
          )}

          <Section id="ad-score" title={t("score.title")} description={changed ? t("score.changed", { date: changed }) : score ? t("score.computed", { days: score.windowDays, date: when(score.computedAt) }) : undefined}>
            {score ? (
              <div className="grid gap-3">
                {score.badge === "neutral" && !score.tired ? <p className="text-sm">{t("score.neutral")}</p> : <AdScoreBadges score={score} />}
                <AdScoreReasons score={score} />
              </div>
            ) : (
              <p className="max-w-prose text-sm text-text-secondary">{t(changed ? "score.noneSince" : "score.none")}</p>
            )}
          </Section>

          <Section id="ad-leads" title={t("page.leadsTitle")}>
            {results.recent.length === 0 ? (
              <p className="text-sm text-text-secondary">{t("page.noLeads")}</p>
            ) : (
              <ul className="grid gap-3 text-sm">
                {results.recent.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <Link href={`/leads/${l.id}`} className="min-w-0 truncate font-medium underline-offset-4 hover:underline">
                      <LeadName lead={{ fullName: l.fullName, email: l.email, erased: l.erasedAt !== null, contentMissing: l.contentMissing }} />
                    </Link>
                    <span className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                      {l.excludedAt && <NotCountedBadge />}
                      <StageBadge stage={l.stage} />
                      <time dateTime={l.createdTime.toISOString()} className="text-xs whitespace-nowrap text-text-secondary tabular-nums">
                        {when(l.createdTime)}
                      </time>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <RecentChanges rows={history} id="ad-changes" />
        </div>
      </div>
    </div>
  );
}

function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: ReactNode }) {
  return (
    <Panel variant="plain" aria-labelledby={`${id}-title`} title={<span id={`${id}-title`}>{title}</span>} description={description}>
      {children}
    </Panel>
  );
}

function Item({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={wide ? "col-span-full grid content-start gap-1" : "grid content-start gap-1"}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

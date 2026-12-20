import { ArrowLeft, GitCompare } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AdStatusBadge } from "@/components/ad-parts";
import { BreakdownPanel } from "@/components/breakdown-panel";
import { AdPreview } from "@/components/ad-preview";
import { AdScoreBadges, AdScoreReasons } from "@/components/ad-score-badges";
import { MetaPreview } from "@/components/meta-preview";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { CTA_TYPES, humaniseCta } from "@/lib/ad-preview";
import { accessFor, changeHistory } from "@/lib/ad-changes";
import { adForTeam, adResults, mediaPositions } from "@/lib/ad-previews";
import { scoresFor } from "@/lib/ad-scores";
import { withoutQueryValues } from "@/lib/db";
import { ratios } from "@/lib/stats";
import { requireMember } from "@/lib/session";
import { TrendChart } from "../../stats/trend-chart";
import { ChangeControls, ChangeNotice } from "../../campaigns/change-controls";
import { RecentChanges } from "../../changes/change-parts";
import { LeadName, StageBadge } from "../../leads/lead-parts";
import { RefreshPreview } from "./refresh-preview";

type Props = { params: Promise<{ id: string }> };

async function load(params: Props["params"]) {
  const { id } = await params;
  return withoutQueryValues(adForTeam(id));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requireMember();
  const found = await load(params);
  return { title: found?.name ?? (await getTranslations("ads.page"))("fallbackTitle") };
}

/** One ad (feature 008): its full creative, Meta's preview on demand, details, 30-day results and latest leads. */
export default async function AdPage({ params }: Props) {
  await requireMember();
  const found = await load(params);
  if (!found) notFound();
  const [media, results, scores, access, history, t, format] = await Promise.all([
    mediaPositions(found.id),
    withoutQueryValues(adResults(found)),
    scoresFor([found.id]),
    accessFor(found.adAccountId),
    withoutQueryValues(changeHistory({ objectId: found.id }, 10)),
    getTranslations("ads"),
    getFormatter(),
  ]);
  const score = scores.get(found.id);
  const name = found.name ?? found.id;
  const money = (value: number | null) => (value === null ? "—" : format.number(value, { style: "currency", currency: found.currency }));
  const count = (value: number | null) => (value === null ? "—" : format.number(value, { maximumFractionDigits: 2 }));
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  const totals = results.totals;
  const r = ratios({ ...totals, wonValued: totals.won, revenue: totals.revenue ?? 0 });
  const percent = (a: number | null, b: number | null) => (a === null || !b ? "—" : format.number(a / b, { style: "percent", maximumFractionDigits: 2 }));
  const creative = found.creative;
  const cta = creative?.cta ? ((CTA_TYPES as readonly string[]).includes(creative.cta) ? t(`preview.cta.${creative.cta}`) : humaniseCta(creative.cta)) : null;

  return (
    <div className="grid gap-6">
      <Link href={`/accounts/${found.adAccountId}`} className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-text-secondary hover:text-foreground">
        <ArrowLeft aria-hidden className="size-4" />
        {t("page.back", { name: found.adAccountName })}
      </Link>
      <PageHeader
        title={name}
        description={[found.campaignName, found.adAccountName].filter(Boolean).join(" · ")}
        actions={
          <>
            <Link href={`/compare?kind=ad&a=${found.id}`} className={buttonVariants({ variant: "secondary" })}>
              <GitCompare aria-hidden />
              {t("page.compareWith")}
            </Link>
            <RefreshPreview adId={found.id} />
            {access === "ok" && (found.status === "active" || found.status === "paused") && (
              <ChangeControls type="ad" id={found.id} name={name} currency={found.currency} status={found.status} budget={null} />
            )}
          </>
        }
      />
      {access !== "ok" && <ChangeNotice access={access} />}

      <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-6">
          <Section id="ad-preview" title={t("page.previewTitle")}>
            {creative ? (
              <AdPreview adId={found.id} name={name} advertiser={found.adAccountName} creative={creative} media={media} hasThumbnail={found.hasThumbnail} version={found.creativeFetchedAt} />
            ) : (
              <p className="text-sm text-text-secondary">{t("page.notRead")}</p>
            )}
            {found.creativeFetchedAt && (
              <p className="text-xs text-muted-foreground">
                {t("page.readAt", { date: when(found.creativeFetchedAt) })}
              </p>
            )}
          </Section>
          <Section id="ad-meta-preview" title={t("meta.title")}>
            {found.connectionKind ? <MetaPreview adId={found.id} /> : <p className="text-sm text-text-secondary">{t("meta.unavailable")}</p>}
          </Section>
          <Section id="ad-details" title={t("page.detailsTitle")}>
            <dl className="grid gap-x-8 gap-y-3 text-sm grid-cols-[repeat(auto-fill,minmax(min(100%,12rem),1fr))]">
              <Item label={t("page.status")}>
                <AdStatusBadge status={found.status} />
              </Item>
              <Item label={t("page.format")}>{t(`page.formats.${creative?.format ?? "unknown"}`)}</Item>
              <Item label={t("page.campaign")}>{found.campaignName ?? "—"}</Item>
              <Item label={t("page.adset")}>{found.adsetName ?? "—"}</Item>
              <Item label={t("page.cta")}>{cta ?? "—"}</Item>
              <Item label={t("page.link")}>
                {creative?.linkUrl ? (
                  <a href={creative.linkUrl} target="_blank" rel="noopener noreferrer nofollow" className="font-medium break-all underline underline-offset-2">
                    {creative.linkUrl}
                    <span className="sr-only">{t("preview.opensNewTab")}</span>
                  </a>
                ) : (
                  "—"
                )}
              </Item>
              <Item label={t("page.adId")}>
                <span className="font-mono text-xs">{found.id}</span>
              </Item>
            </dl>
          </Section>

          <Section id="ad-score" title={t("score.title")}>
            {score ? (
              <>
                {score.badge === "neutral" && !score.tired ? <p className="text-sm font-medium">{t("score.neutral")}</p> : <AdScoreBadges score={score} />}
                <AdScoreReasons score={score} />
                <p className="text-xs text-muted-foreground">{t("score.computed", { days: score.windowDays, date: when(score.computedAt) })}</p>
              </>
            ) : (
              <p className="text-sm text-text-secondary">{t("score.none")}</p>
            )}
          </Section>
        </div>

        <div className="grid min-w-0 gap-6">
          <section aria-labelledby="ad-results-title" className="grid gap-3">
            <h2 id="ad-results-title" className="text-base font-semibold">
              {t("page.resultsTitle")}
            </h2>
            <dl className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,8rem),1fr))] gap-3">
              <Tile label={t("page.metrics.spend")} value={money(totals.spend)} />
              <Tile label={t("page.metrics.impressions")} value={count(totals.impressions)} />
              <Tile label={t("page.metrics.clicks")} value={count(totals.clicks)} />
              <Tile label={t("page.metrics.ctr")} value={r.ctr === null ? "—" : format.number(r.ctr, { style: "percent", maximumFractionDigits: 2 })} />
              <Tile label={t("page.metrics.cpm")} value={money(totals.impressions > 0 ? (totals.spend / totals.impressions) * 1000 : null)} />
              <Tile label={t("page.metrics.linkClicks")} value={count(totals.linkClicks)} />
              <Tile label={t("page.metrics.linkCtr")} value={percent(totals.linkClicks, totals.linkImpressions)} />
              <Tile label={t("page.metrics.landingPageViews")} value={count(totals.landingPageViews)} />
              {creative?.format === "video" && (
                <>
                  <Tile label={t("page.metrics.hookRate")} value={percent(totals.videoPlays, totals.videoImpressions)} />
                  <Tile label={t("page.metrics.holdRate")} value={percent(totals.thruplays, totals.holdPlays)} />
                </>
              )}
              <Tile label={t("page.metrics.results")} value={count(totals.results)} />
              <Tile label={t("page.metrics.leads")} value={count(totals.leads)} />
              <Tile label={t("page.metrics.cpl")} value={money(r.cpl)} />
              <Tile label={t("page.metrics.qualified")} value={count(totals.qualified)} />
              <Tile label={t("page.metrics.costPerQualified")} value={money(r.costPerQualified)} />
              <Tile label={t("page.metrics.won")} value={count(totals.won)} />
              {totals.revenue !== null && <Tile label={t("page.metrics.revenue")} value={money(totals.revenue)} />}
            </dl>
          </section>

          <TrendChart days={results.trend} currency={found.currency} />

          {found.tracked && (
            <Section id="ad-breakdown" title={t("breakdown.title")}>
              <BreakdownPanel account={found.adAccountId} level="ad" object={found.id} since={results.since} until={results.until} currency={found.currency} />
            </Section>
          )}

          <RecentChanges rows={history} id="ad-changes" />

          <Section id="ad-leads" title={t("page.leadsTitle")}>
            {results.recent.length === 0 ? (
              <p className="text-sm text-text-secondary">{t("page.noLeads")}</p>
            ) : (
              <ul className="grid divide-y divide-border text-sm">
                {results.recent.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                    <Link href={`/leads/${l.id}`} className="min-w-0 truncate font-medium hover:underline">
                      <LeadName lead={{ fullName: l.fullName, email: l.email, erased: l.erasedAt !== null, contentMissing: l.contentMissing }} />
                    </Link>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <StageBadge stage={l.stage} />
                      <time dateTime={l.createdTime.toISOString()} className="text-xs whitespace-nowrap text-muted-foreground">
                        {when(l.createdTime)}
                      </time>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </div>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="glass-dense grid content-start gap-4 rounded-lg p-5">
      <h2 id={`${id}-title`} className="text-base font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid content-start gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="glass-panel grid grid-rows-[1fr_auto] gap-1 rounded-lg p-4">
      <dt className="text-xs font-medium text-text-secondary">{label}</dt>
      <dd className="text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

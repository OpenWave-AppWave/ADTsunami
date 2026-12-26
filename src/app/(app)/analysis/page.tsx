import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { type ReactNode, Suspense } from "react";
import { cn } from "cn";
import { RefreshOnChange } from "@/components/auto-refresh";
import { BreakdownPanel } from "@/components/breakdown-panel";
import { DateField } from "@/components/date-field";
import { DeltaChange } from "@/components/delta-change";
import { EmptyState } from "@/components/empty-state";
import { Figure, FigureRow, FigureValue } from "@/components/figure";
import { Panel } from "@/components/panel";
import { StatusLine } from "@/components/status-line";
import { buttonVariants } from "@/components/ui/button";
import { hitClass } from "@/components/ui/control";
import { Select } from "@/components/ui/select";
import { accountDetail, syncState } from "@/lib/ad-accounts";
import { parseAnalysisFilters, PERIODS } from "@/lib/ad-analysis";
import { scoreRules } from "@/lib/ad-scores";
import { type AnalysisPanel, analysisPanel, type PanelFigure, reachFigures } from "@/lib/analysis-panel";
import { causeText, summaryText } from "@/lib/analysis-panel-text";
import { syncWindow } from "@/lib/ads-sync";
import { withoutQueryValues } from "@/lib/db";
import { knownPeriod, readPeriod } from "@/lib/period-figures";
import { requireMember } from "@/lib/session";
import { daysBetween, type Period, statsScopes } from "@/lib/stats";
import { TrendChart } from "../stats/trend-chart";
import { AttentionPanel } from "./attention-panel";
import { ChangesPanel } from "./changes-panel";
import { FunnelPanel } from "./funnel-panel";
import { accountOf, AnalysisFrame } from "./frame";
import { newReportHref, overviewHref, periodQuery } from "./links";
import { RankedAds } from "./ranked-ads";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("analysis"))("title") };
}

const textLink = cn(hitClass, "underline decoration-text-decor underline-offset-4 hover:text-foreground hover:decoration-current");

/**
 * The analysis panel (feature 027), read from the top: is it better or worse, what caused it, what to do first; then the
 * funnel, the ads and the segments. Everything but reach and the segments comes from our own tables.
 */
export default async function AnalysisPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await requireMember();
  const [params, { accounts }, t, all, format] = await Promise.all([searchParams, statsScopes(), getTranslations("analysis"), getTranslations(), getFormatter()]);
  const account = accountOf(accounts, params.account);
  if (!account) return <AnalysisFrame accounts={accounts} account={null} tab="overview" keep={["period", "since", "until"]} />;

  const { until: today } = syncWindow(account.timeZone);
  // A week by default: the one before it is stored since the account's first sync, so there is something to compare with.
  const f = parseAnalysisFilters({ ...params, period: params.period ?? "7d" }, today, null);
  const rules = await scoreRules();
  const [panel, detail] = await Promise.all([withoutQueryValues(analysisPanel(account, f.period, rules)), accountDetail(account.id)]);
  const { headline, summary, previous } = panel;

  const say = { t, format, currency: account.currency };
  const range = ({ since, until }: Period) => format.dateTimeRange(new Date(`${since}T12:00:00Z`), new Date(`${until}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const period = periodQuery(f);
  const dates = new URLSearchParams({ period: "custom", since: f.period.since, until: f.period.until });
  const campaigns = (sort: string) => `/campaigns?${new URLSearchParams([["account", account.id], ...period, ["sort", sort]])}`;
  // Statistics open a year at most, and 30 days for anything longer.
  const stats = daysBetween(f.period.since, f.period.until) >= 366 ? null : `/stats?${new URLSearchParams([["scope", `account:${account.id}`], ...dates])}`;
  const money = { style: "currency", currency: account.currency } as const;
  const roas = (value: number) => all("stats.roasValue", { value: format.number(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) });
  const syncing = detail?.syncRequestedAt != null && detail.access === "ok" && detail.connectionStatus === "ok";
  const comparable = panel.whole.now && panel.whole.before;
  // Today without a sync yet has no older data to fetch: the sentence says it.
  const missing = comparable || summary.state === "notYet" ? null : panel.whole.now ? "before" : "now";
  const cause = causeText(say, summary);

  return (
    <AnalysisFrame
      accounts={accounts}
      account={account}
      tab="overview"
      period={period}
      keep={[]}
      controls={
        <>
          <Select name="period" aria-label={t("period")} defaultValue={f.preset} allValue="7d" options={PERIODS.map((p) => ({ value: p, label: all(`adAccount.analysis.filters.presets.${p}`) }))} className="w-48 max-w-full min-w-0 max-sm:flex-1" />
          {f.preset === "custom" && (
            <>
              {(["since", "until"] as const).map((key) => (
                <DateField key={key} id={`panel-${key}`} name={key} label={all(`adAccount.analysis.filters.${key}`)} defaultValue={f.period[key]} max={today} invalid={f.rangeInvalid} describedBy="panel-range-help" className="w-44" />
              ))}
              <p id="panel-range-help" className={cn("max-w-prose basis-full text-xs", f.rangeInvalid ? "text-destructive" : "text-muted-foreground")}>
                {all(`adAccount.analysis.filters.${f.rangeInvalid ? "rangeInvalid" : "rangeHelp"}`)}
              </p>
            </>
          )}
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-text-secondary">
        <span>
          {t("range", { range: range(f.period), previous: range(previous) })}
          {f.period.until === today && ` ${t(!comparable ? "running" : panel.tooEarly ? "sameHourLeads" : "sameHour")}`}
        </span>
        <span role="status">
          {syncing ? all("adAccount.refreshing") : detail?.lastSyncedAt ? all("campaigns.syncedAt", { time: format.dateTime(detail.lastSyncedAt, { dateStyle: "medium", timeStyle: "short" }) }) : all("accounts.notSynced")}
        </span>
        <Link href={`/accounts/${account.id}`} className={textLink}>
          {all("campaigns.openAccount")}
        </Link>
        {!panel.empty && (
          <Link href={newReportHref(account.id, period)} className={cn(buttonVariants({ variant: "secondary" }), "sm:ml-auto")}>
            {all("reports.new")}
          </Link>
        )}
      </div>
      {syncing && <RefreshOnChange url={`/api/accounts/${account.id}/sync`} state={syncState(detail)} everyMs={5000} />}

      {panel.empty ? (
        <EmptyState
          title={detail?.lastSyncedAt ? t("empty.title") : all("campaigns.empty.notSyncedTitle")}
          description={detail?.lastSyncedAt ? t("empty.body") : all("campaigns.empty.notSyncedBody")}
          action={
            detail?.lastSyncedAt && (
              <Link href={overviewHref(account.id, "period=90d")} className={buttonVariants({ variant: "secondary" })}>
                {t("empty.action")}
              </Link>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-10 transition-opacity group-has-[[data-pending]]/live:opacity-60">
          <section aria-labelledby="panel-result" className="grid gap-5">
            <div className="grid gap-1">
              <h2 id="panel-result" className="sr-only">
                {t("resultTitle")}
              </h2>
              <p className="max-w-[60rem] text-2xl text-pretty">{summaryText(say, summary)}</p>
              {cause && <p className="max-w-[60rem] text-base break-words text-text-secondary">{cause}</p>}
            </div>
            <div className="grid gap-4">
              <FigureRow primary className="grid-cols-2 @min-[28rem]/main:grid-cols-3 @3xl/main:max-w-4xl">
                <PanelTile name="spend" figure={headline.spend} better={null} show={(v) => format.number(v, money)} href={campaigns("spend")} lg />
                <PanelTile name="leads" figure={headline.leads} better="up" show={(v) => format.number(v)} href={campaigns("leads")} lg />
                <PanelTile name="cpl" figure={headline.cpl} better="down" show={(v) => format.number(v, money)} href={campaigns("cpl")} lg />
              </FigureRow>
              <FigureRow className="@3xl/main:grid-cols-5">
                <PanelTile name="qualified" figure={headline.qualified} better="up" show={(v) => format.number(v)} href={stats} stats />
                <PanelTile name="won" figure={headline.won} better="up" show={(v) => format.number(v)} href={stats} stats />
                <PanelTile name="roasLeads" figure={headline.roasLeads} better="up" show={roas} href={campaigns("roasLeads")} />
                {/* Read live from Meta: a boundary of its own for every period, so the page never waits for it. */}
                <Suspense
                  key={`${account.id}:${f.period.since}:${f.period.until}`}
                  fallback={
                    <>
                      <Figure label={all("campaigns.columns.reach")} value={null} note={<span role="status">{t("reach.loading")}</span>} />
                      <Figure label={all("campaigns.columns.frequency")} value={null} />
                    </>
                  }
                >
                  <Reach memberId={user.id} panel={panel} href={campaigns("reach")} />
                </Suspense>
              </FigureRow>
              <div className="grid max-w-prose gap-1 text-xs text-muted-foreground empty:hidden">
                {comparable && !panel.leadsComplete && <p>{t(panel.unread ? "notCompared" : "notComparedBefore")}</p>}
                {comparable && panel.leadsComplete && headline.leads.previous !== 0 && <p>{t("sameAge")}</p>}
                {panel.otherSpend > 0 && summary.state !== "otherGoals" && <p>{all("campaigns.otherSpend", { amount: format.number(panel.otherSpend, money) })}</p>}
              </div>
              {missing && (
                <StatusLine
                  tone="stale"
                  className="max-w-3xl"
                  items={[
                    <>
                      {panel.storedUntil ? t("stored.ends", { time: format.dateTime(new Date(panel.storedUntil), { dateStyle: "medium", timeStyle: "short", timeZone: account.timeZone }) }) : t(`stored.${missing}`)}{" "}
                      <Link href={`/accounts/${account.id}${panel.storedUntil ? "" : "#backfill-title"}`} className={textLink}>
                        {panel.storedUntil ? all("campaigns.openAccount") : t("stored.fetch")}
                      </Link>
                    </>,
                  ]}
                />
              )}
            </div>
          </section>

          <div className="grid grid-cols-1 gap-x-8 gap-y-10 @5xl/main:grid-cols-6">
            <ChangesPanel panel={panel} period={period} className="@5xl/main:col-span-4" />
            <AttentionPanel panel={panel} className="@5xl/main:col-span-2" />
          </div>
          <FunnelPanel panel={panel} href={stats} />
          <RankedAds panel={panel} period={period} />
          <Panel variant="plain" aria-labelledby="panel-segments" title={<span id="panel-segments">{t("segments.title")}</span>} description={t(panel.otherSpend > 0 ? "segments.mixed" : "segments.intro")}>
            <BreakdownPanel
              key={`${account.id}:${f.period.since}:${f.period.until}`}
              account={account.id}
              level="account"
              object={null}
              since={f.period.since}
              until={f.period.until}
              currency={account.currency}
              intro={all("adAccount.analysis.breakdown.intro", { object: all("adAccount.analysis.breakdown.account"), range: range(f.period) })}
              judge={panel.otherSpend > 0 ? null : rules}
            />
          </Panel>
          {panel.failed.includes("trend") && (
            <p role="status" className="text-sm text-destructive">
              {t("failed.trend")}
            </p>
          )}
          {panel.series.points.length > 0 && <TrendChart days={panel.series.points.map(({ date, ...figures }) => ({ day: date, ...figures }))} currency={account.currency} today={today} beside />}
        </div>
      )}
    </AnalysisFrame>
  );
}

type TileName = "spend" | "leads" | "cpl" | "qualified" | "won" | "roasLeads" | "reach" | "frequency";

/** One figure with its change; the number opens the view it comes from. */
async function PanelTile({ name, figure, better, show, href, stats = false, lg = false, note }: { name: TileName; figure: PanelFigure; better: "up" | "down" | null; show: (value: number) => string; href: string | null; stats?: boolean; lg?: boolean; note?: ReactNode }) {
  const [t, all, format] = await Promise.all([getTranslations("analysis"), getTranslations(), getFormatter()]);
  const label = all(`campaigns.columns.${name}`);
  const value = figure.value === null ? null : show(figure.value);
  return (
    <Figure
      size={lg ? "lg" : "md"}
      label={label}
      value={
        value === null ? null : href === null ? (
          <FigureValue value={value} />
        ) : (
          <Link href={href} aria-label={`${label}: ${value}, ${t(`opens.${stats ? "stats" : "campaigns"}`)}`} className="decoration-text-decor decoration-1 underline-offset-4 hover:underline">
            <FigureValue value={value} />
          </Link>
        )
      }
      note={note ?? (figure.change !== null && <DeltaChange d={figure.change} better={better} words={(key, values) => all(`stats.delta.${key}`, values)} format={format} />)}
    />
  );
}

/** Reach and frequency: the period first, then the one before; what cannot be read is a dash with one line why. */
async function Reach({ memberId, panel, href }: { memberId: string; panel: AnalysisPanel; href: string }) {
  const { account, period, previous } = panel;
  const [t, format] = await Promise.all([getTranslations("analysis.reach"), getFormatter()]);
  const error = await readPeriod(memberId, account.id, period, ["account"]);
  // People reached cannot be counted up to an hour: a period that runs into today has nothing fair to be compared with.
  const comparable = panel.whole.now && panel.whole.before;
  const compared = comparable && !panel.untilNow;
  const errorBefore = !error && compared ? await readPeriod(memberId, account.id, previous, ["account"]) : null;
  const [now, before] = await Promise.all([knownPeriod(account.id, period, ["account"]), compared ? knownPeriod(account.id, previous, ["account"]) : {}]);
  const { reach, frequency } = reachFigures(account.id, now, before);
  return (
    <>
      <PanelTile name="reach" figure={reach} better="up" show={(v) => format.number(v)} href={href} note={error ? <span role="status">{t(error)}</span> : errorBefore ? <span role="status">{t("before", { reason: t(errorBefore) })}</span> : comparable && panel.untilNow ? t("running") : undefined} />
      <PanelTile name="frequency" figure={frequency} better={null} show={(v) => format.number(v, { maximumFractionDigits: 2 })} href={href} />
    </>
  );
}

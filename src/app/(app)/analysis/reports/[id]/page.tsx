import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { AutoRefresh } from "@/components/auto-refresh";
import { DeltaChange } from "@/components/delta-change";
import { Figure, FigureRow } from "@/components/figure";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { TideProgress } from "@/components/tide-progress";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { NOTABLE } from "@/lib/ad-verdict";
import { withoutQueryValues } from "@/lib/db";
import { shownIn } from "@/lib/report/data";
import { reportData } from "@/lib/report/figures";
import { reportFile, reportFor } from "@/lib/reports";
import { requireMember } from "@/lib/session";
import { statsScopes } from "@/lib/stats";
import { AnalysisTabs } from "../../frame";
import { CommentEditor, DeleteReport, Remake, WhileWriting } from "../controls";
import { ReportLists } from "../preview";
import { ReportForm } from "../report-form";
import { formOptions, rangeOf, STATE_TONE } from "../view";

const reportOf = cache((id: string) => withoutQueryValues(reportFor(id)));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  await requireMember();
  const [row, t, format] = await Promise.all([reportOf((await params).id), getTranslations("reports"), getFormatter()]);
  return { title: row ? `${t("title", { account: row.accountName })}, ${rangeOf(format, row)}` : t("new") };
}

const PRIMARY = ["spend", "leads", "cpl"] as const;
const SECONDARY = ["qualified", "won", "revenue", "roasLeads", "roasPurchases", "reach", "frequency", "uniqueOutboundCtr"] as const;
/** Which way is good news, as in the PDF. */
const BETTER = { spend: null, leads: "up", cpl: "down", qualified: "up", won: "up", revenue: "up", roasLeads: "up", roasPurchases: "up", reach: null, frequency: null, uniqueOutboundCtr: "up" } as const;
const WEEK = 7 * 86_400_000;

/** One report: what it will say, its comment and approval, and its file (feature 028). */
export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  await requireMember();
  const row = await reportOf((await params).id);
  if (!row) notFound();
  // Ready, but its file is gone from the volume: made again like one that is over 7 days old.
  const state = row.state === "ready" && !(await reportFile(row.id)) ? "expired" : row.state;
  const [t, all, format, { accounts }] = await Promise.all([getTranslations("reports"), getTranslations(), getFormatter(), statsScopes()]);
  // Exactly what its reader gets: the same list of fields the PDF is made from.
  const shown = shownIn(reportData(row.frozen, row));
  const { currency } = shown.account;
  const money = (v: number) => format.number(v, { style: "currency", currency });
  const times = (v: number) => all("stats.roasValue", { value: format.number(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) });
  const count = (v: number) => format.number(v, { maximumFractionDigits: 2 });
  const write: Record<keyof typeof BETTER, (v: number) => string> = { spend: money, leads: count, cpl: money, qualified: count, won: count, revenue: money, roasLeads: times, roasPurchases: times, reach: count, frequency: count, uniqueOutboundCtr: (v) => format.number(v, { style: "percent", maximumFractionDigits: 2 }) };
  const figure = (name: keyof typeof BETTER, size: "lg" | "md") => {
    const { value, change } = shown.headline[name];
    return <Figure key={name} size={size} label={all(`report.figures.${name}`)} value={value === null ? null : write[name](value)} note={value === null ? all("report.unknown") : change !== null && <DeltaChange d={change} better={typeof change === "number" && Math.abs(change) < NOTABLE ? null : BETTER[name]} words={(key, values) => all(`stats.delta.${key}`, values)} format={format} />} />;
  };
  const range = rangeOf(format, shown.period);
  const name = `${row.accountName}, ${range}`;
  const working = state === "waiting" || state === "making";

  return (
    <WhileWriting>
      <div className="grid max-w-work grid-cols-1 gap-5">
        <PageHeader
          title={<span className="[overflow-wrap:anywhere]">{t("title", { account: row.accountName })}</span>}
          description={
            <div className="grid gap-1">
              <p>{shown.compared ? t("compared", { range, previous: rangeOf(format, shown.previous) }) : range}</p>
              <p className="flex flex-wrap gap-2">
                <Badge variant="outline">{t(`templates.${row.template}`)}</Badge>
                <Badge variant="outline">{t(`languages.${row.locale}`)}</Badge>
                <Badge variant={STATE_TONE[state]}>{t(`states.${state}`)}</Badge>
              </p>
            </div>
          }
          actions={<DeleteReport id={row.id} name={name} back />}
        />
        <AnalysisTabs tab="reports" />
        {working && <AutoRefresh everyMs={2000} />}

        <div className="grid grid-cols-1 items-start gap-x-8 gap-y-8 @5xl/main:grid-cols-6">
          <div className="grid gap-8 @5xl/main:col-span-4">
            <Panel variant="plain" aria-labelledby="report-preview" title={<span id="report-preview">{t("preview.title")}</span>} bodyClassName="grid gap-5">
              <div className="grid gap-1">
                <p className="text-xs text-muted-foreground">{t("preview.summary")}</p>
                <p lang={row.locale} className="max-w-prose text-base text-pretty break-words">
                  {shown.summary}
                </p>
              </div>
              <div className="grid gap-4">
                <FigureRow primary className="grid-cols-2 @min-[28rem]/main:grid-cols-3">
                  {PRIMARY.map((key) => figure(key, "lg"))}
                </FigureRow>
                {shown.leadsMissing && <p className="max-w-prose bg-warning-bg px-3 py-2 text-sm text-warning">{all(shown.leadsMissing === "now" ? "report.leadsMayMiss" : "analysis.notComparedBefore")}</p>}
                <FigureRow className="@3xl/main:grid-cols-4">{SECONDARY.map((key) => figure(key, "md"))}</FigureRow>
                <div className="grid max-w-prose gap-1 text-xs text-pretty text-muted-foreground empty:hidden">
                  {shown.otherSpend > 0 && <p>{all("campaigns.otherSpend", { amount: money(shown.otherSpend) })}</p>}
                  {shown.untilNow && <p>{all(shown.tooEarly ? "report.sameHourLeads" : "report.sameHour")}</p>}
                  {shown.compared && !shown.leadsMissing && shown.headline.leads.previous !== 0 && <p>{all("report.sameAge")}</p>}
                </div>
              </div>
              <ReportLists shown={shown} frozen={row.frozen} />
              <p className="text-xs text-muted-foreground">{t("drafted", { name: row.author, date: format.dateTime(row.createdAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>
            </Panel>
            <Panel variant="plain" aria-labelledby="report-comment-title" title={<span id="report-comment-title">{t("comment.title")}</span>}>
              <CommentEditor id={row.id} account={row.adAccountId} version={row.version} saved={row.comment} draft={state === "draft"} client={row.template === "client"} />
            </Panel>
          </div>

          {/* First on a phone: the file is what one comes back for. */}
          <div className="grid gap-5 @max-5xl/main:order-first @5xl/main:col-span-2">
            <Panel aria-labelledby="report-file" title={<span id="report-file">{t("status.title")}</span>} bodyClassName="grid justify-items-start gap-3 text-sm">
              {/* Always there, so that a change of it is read out. */}
              <p role="status" className="sr-only">
                {(working || state === "ready") && t(`status.${state === "ready" || state === "making" ? state : "waiting"}`)}
              </p>
              {state === "draft" && <p className="text-text-secondary">{t("status.draft")}</p>}
              {working && <TideProgress label={t(`status.${state === "making" ? "making" : "waiting"}`)} expect={t("status.expect")} className="w-full" />}
              {state === "ready" && row.madeAt && (
                <>
                  <p>{t("status.ready")}</p>
                  <a href={`/api/reports/${row.id}/file`} download className={buttonVariants()}>
                    {t("download")}
                  </a>
                  <p className="text-xs text-pretty text-muted-foreground">{t("status.until", { date: format.dateTime(new Date(row.madeAt.getTime() + WEEK), { dateStyle: "medium" }) })}</p>
                </>
              )}
              {state === "failed" && (
                <div role="alert" className="grid gap-1">
                  <p className="font-medium text-destructive">{t("status.failed")}</p>
                  <p className="text-text-secondary">{all(`errors.${row.error ?? "report_failed"}` as "errors.report_failed")}</p>
                </div>
              )}
              {state === "expired" && <p className="text-text-secondary">{t("status.expired")}</p>}
              {(state === "failed" || state === "expired") && (
                <>
                  <Remake id={row.id} failed={state === "failed"} />
                  <p className="text-xs text-pretty text-muted-foreground">{t("againHelp", { pictures: row.frozen.pictures ? "kept" : "now" })}</p>
                </>
              )}
            </Panel>
            <details className="surface-panel group/change p-4">
              <summary className="cursor-pointer text-sm font-medium">{t("change.title")}</summary>
              <div className="grid gap-4 pt-4">
                {accounts.some((a) => a.id === row.adAccountId) ? (
                  <>
                    <p className="text-xs text-pretty text-muted-foreground">{t("change.help")}</p>
                    <ReportForm key={row.version} {...formOptions(accounts)} initial={{ account: row.adAccountId, period: "custom", since: row.since, until: row.until, template: row.template, locale: row.locale }} change={{ id: row.id, version: row.version }} />
                  </>
                ) : (
                  <p className="text-sm text-pretty text-text-secondary">{t("change.untracked")}</p>
                )}
              </div>
            </details>
            <Link href="/analysis/reports" className="justify-self-start text-sm text-text-secondary underline underline-offset-4 hover:text-foreground">
              {t("back")}
            </Link>
          </div>
        </div>
      </div>
    </WhileWriting>
  );
}

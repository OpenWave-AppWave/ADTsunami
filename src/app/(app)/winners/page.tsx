import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { AdImage } from "@/components/ad-parts";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { CampaignTabs } from "@/components/campaign-tabs";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { PeriodNotes } from "@/components/period-notes";
import { buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { missingDays } from "@/lib/ad-backfill";
import { SCORE_WINDOWS } from "@/lib/ad-score-rules";
import { scoreRules, winners } from "@/lib/ad-scores";
import { withoutQueryValues } from "@/lib/db";
import { DEFAULT_TEAM_TIME_ZONE, lastDays } from "@/lib/report-period";
import { requireMember } from "@/lib/session";
import { statsScopes } from "@/lib/stats";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("winners"))("title") };
}

type SearchParams = Record<string, string | string[] | undefined>;

/** Winner ads of tracked accounts (feature 012), most improved first, with the hand-off to the generator. */
export default async function WinnersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requireMember();
  const params = await searchParams;
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
  const [rules, scopes, t, format] = await Promise.all([scoreRules(), statsScopes(), getTranslations("winners"), getFormatter()]);
  const header = (
    <div className="grid gap-5">
      <PageHeader title={t("title")} description={t("description")} />
      <CampaignTabs />
    </div>
  );
  if (!scopes.accounts.length) {
    return (
      <div className="grid gap-10">
        {header}
        <EmptyState
          title={t("noAccounts.title")}
          description={t("noAccounts.body")}
          action={
            <Link href="/accounts" className={buttonVariants()}>
              {t("noAccounts.action")}
            </Link>
          }
        />
      </div>
    );
  }

  const accountId = scopes.accounts.some((a) => a.id === one("account")) ? one("account") : null;
  const includeTired = one("tired") !== "hide";
  const windowDays = SCORE_WINDOWS.find((n) => String(n) === one("window")) ?? rules.windowDays;
  const [rows, missing] = await Promise.all([
    withoutQueryValues(winners({ accountId, includeTired, windowDays })),
    missingDays(accountId ? [accountId] : scopes.accounts.map((a) => a.id), lastDays(windowDays, new Date(), DEFAULT_TEAM_TIME_ZONE)),
  ]);
  const money = (value: number, currency: string) => format.number(value, { style: "currency", currency });
  const times = (value: number) => format.number(value, { maximumFractionDigits: 2 });
  const filtered = Boolean(accountId) || !includeTired || windowDays !== rules.windowDays;

  /** Beside the row, or under the name where the table is narrow. */
  const actions = (r: (typeof rows)[number], className: string) => (
    <span className={className}>
      <Link href={`/generator/new?winner=${r.adId}`} className={buttonVariants({ variant: "secondary", size: "sm" })}>
        {t("use")}
        <span className="sr-only">: {r.name}</span>
      </Link>
      {r.tired && (
        <Link href={`/generator/new?winner=${r.adId}&refresh=1`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
          {t("refresh")}
          <span className="sr-only">: {r.name}</span>
        </Link>
      )}
    </span>
  );

  return (
    <div className="group/live grid gap-10">
      {header}

      <section aria-label={t("filters.label")} className="grid gap-2">
        <LiveFilterForm aria-label={t("filters.label")} className="grid items-end gap-3 @xl/main:grid-cols-2 @4xl/main:flex @4xl/main:flex-wrap @4xl/main:gap-x-4">
          <div className="grid min-w-0 gap-1.5 @4xl/main:w-72">
            <Label htmlFor="winners-account">{t("filters.account")}</Label>
            <Select
              id="winners-account"
              name="account"
              defaultValue={accountId ?? ""}
              markActive
              options={[{ value: "", label: t("filters.allAccounts") }, ...scopes.accounts.map((a) => ({ value: a.id, label: a.name }))]}
            />
          </div>
          <div className="grid min-w-0 gap-1.5 @4xl/main:w-48">
            <Label htmlFor="winners-window">{t("filters.window")}</Label>
            {/* The default window is the team's rule, so only another window counts as a filter. */}
            <Select
              id="winners-window"
              name="window"
              defaultValue={String(windowDays)}
              allValue={String(windowDays)}
              className={cn(windowDays !== rules.windowDays && "font-medium shadow-[inset_0_0_0_1px_var(--foreground)]")}
              options={SCORE_WINDOWS.map((n) => ({ value: String(n), label: t("filters.days", { count: n }) }))}
            />
          </div>
          <label className="inline-flex h-8 w-fit cursor-pointer items-center gap-2 text-sm">
            <Checkbox name="tired" value="hide" defaultChecked={!includeTired} />
            {t("filters.hideTired")}
          </label>
        </LiveFilterForm>
        <p className="max-w-prose text-xs text-text-secondary">
          {t("rule", { days: windowDays, ratio: times(rules.winnerRatio), leads: rules.winnerMinLeads, qualified: rules.winnerMinQualified })}{" "}
          <Link href="/settings/leads#ad-scoring" className="whitespace-nowrap text-foreground underline underline-offset-4 decoration-text-decor hover:decoration-current">
            {t("changeRules")}
          </Link>
        </p>
        <PeriodNotes missing={missing} whole />
      </section>

      <Panel
        variant="plain"
        aria-label={t("list.title", { count: rows.length })}
        title={t("list.title", { count: rows.length })}
        className="transition-opacity group-has-[[data-pending]]/live:opacity-60"
      >
        {rows.length === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("empty.title")}
            description={t("empty.body")}
            className="px-0"
            action={
              filtered && (
                <Link href="/winners" className={buttonVariants({ variant: "secondary" })}>
                  {t("empty.clear")}
                </Link>
              )
            }
          />
        ) : (
          <Table containerClassName="max-h-[75dvh]">
            <TableCaption className="caption-bottom text-xs">{t("list.caption")}</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead className="hidden w-14 @md:table-cell">
                  <span className="sr-only">{t("columns.preview")}</span>
                </TableHead>
                <TableHead>{t("columns.ad")}</TableHead>
                <TableHead className="hidden @3xl:table-cell">{t("columns.account")}</TableHead>
                <TableHead className="text-right">{t("columns.cpl")}</TableHead>
                <TableHead className="hidden text-right @sm:table-cell">{t("columns.leads")}</TableHead>
                <TableHead className="hidden text-right @2xl:table-cell">{t("columns.qualified")}</TableHead>
                <TableHead className="hidden text-right @4xl:table-cell">{t("columns.frequency")}</TableHead>
                <TableHead className="hidden @xl:table-cell">{t("columns.tired")}</TableHead>
                <TableHead className="hidden @md:table-cell">
                  <span className="sr-only">{t("columns.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.adId}>
                  <TableCell className="hidden @md:table-cell">
                    <AdImage small adId={r.adId} image={r.image} alt={t("thumbAlt", { name: r.name })} className="size-10 max-w-none rounded-xs shadow-[inset_0_0_0_1px_var(--border)]" />
                  </TableCell>
                  <TableCell>
                    {/* The cap sits inside the cell (a <td>'s max-width is undefined); on a phone the name gets what CPL leaves, with the actions under it. */}
                    <div className="grid max-w-[min(16rem,100cqw_-_9.5rem)] min-w-16 justify-items-start gap-2 @md:max-w-[min(16rem,100cqw_-_19.5rem)]">
                      <Link href={`/ads/${r.adId}`} className="line-clamp-2 max-w-full font-medium break-words whitespace-normal underline-offset-4 hover:underline @md:line-clamp-1">
                        {r.name}
                      </Link>
                      {actions(r, "flex flex-wrap gap-1.5 @md:hidden")}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-text-secondary @3xl:table-cell">
                    <span className="block max-w-48 truncate">{r.accountName}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.cpl === null ? (
                      "—"
                    ) : (
                      <>
                        <span className="figure">{money(r.cpl, r.currency)}</span>
                        {r.baselineCpl !== null && (
                          <span className="block min-w-24 text-xs whitespace-normal text-text-secondary">
                            {t("versus", { base: money(r.baselineCpl, r.currency), change: format.number(r.cpl / r.baselineCpl - 1, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 }) })}
                          </span>
                        )}
                      </>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums @sm:table-cell">{format.number(r.leads)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @2xl:table-cell">{format.number(r.qualified)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @4xl:table-cell">{r.frequency === null ? "—" : format.number(r.frequency, { maximumFractionDigits: 1 })}</TableCell>
                  <TableCell className="hidden @xl:table-cell">{r.tired ? <AdScoreBadges score={{ badge: "neutral", tired: true, reasons: r.reasons, currency: r.currency }} /> : <span className="text-muted-foreground">{t("notTired")}</span>}</TableCell>
                  <TableCell className="hidden @md:table-cell">
                    {actions(r, "flex flex-col items-end gap-1.5")}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
    </div>
  );
}

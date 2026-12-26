import { GitCompare } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AnimatedNumber } from "@/components/animated-number";
import { AutoRefresh, RefreshOnChange } from "@/components/auto-refresh";
import { TideProgress } from "@/components/tide-progress";
import { EmptyState } from "@/components/empty-state";
import { Figure, FigureRow } from "@/components/figure";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { StatusLine } from "@/components/status-line";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { accountDetail, campaignResults, syncState } from "@/lib/ad-accounts";
import { isAnalysisQuery, viewQuery } from "@/lib/ad-analysis";
import { heldBudget } from "@/lib/ad-change-text";
import { accessFor } from "@/lib/ad-changes";
import { backfillState } from "@/lib/ad-backfill";
import { syncWindow } from "@/lib/ads-sync";
import { requireMember } from "@/lib/session";
import { BackfillButton, RefreshButton, TrackButton } from "../account-controls";
import { AccessBadge, AccountStatusBadge, CampaignStatusBadge, ZernioSyncBadge } from "../badges";
import { ActionHint, ChangeControls, ChangeNotice } from "../../campaigns/change-controls";
import { actionLabelsFrom, stickyActionCell, stickyActionHead } from "../../campaigns/sticky-actions";
import { detailsHref, overviewHref } from "../../analysis/links";
import { problemKey, syncErrorKey } from "../problems";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

async function load(params: Props["params"]) {
  const { id } = await params;
  return /^\d{1,32}$/.test(id) ? accountDetail(id) : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requireMember();
  const account = await load(params);
  return { title: account?.name ?? (await getTranslations("accounts"))("title") };
}

export default async function AccountPage({ params, searchParams }: Props) {
  await requireMember();
  const account = await load(params);
  if (!account) notFound();
  const { since, until } = syncWindow(account.timeZone);
  // The analysis was on this page until feature 027: a bookmark with its filters opens where they are now.
  const query = await searchParams;
  if (account.tracked && isAnalysisQuery(query)) {
    const view = new URLSearchParams(viewQuery(new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => typeof e[1] === "string")).toString(), until));
    // A saved view starts on the first page of cards; a bookmark kept its own.
    if (typeof query.page === "string") view.set("page", query.page);
    redirect(detailsHref(account.id, view));
  }
  const [rows, access, backfill, t, format] = await Promise.all([campaignResults(account.id, since, until), accessFor(account.id), backfillState(account.id), getTranslations(), getFormatter()]);
  const now = new Date();

  const money = (value: number) => format.number(value, { style: "currency", currency: account.currency });
  const count = (value: number) => format.number(value, { maximumFractionDigits: 2 });
  const ratio = (a: number, b: number, show: (v: number) => string) => (b > 0 ? show(a / b) : "—");
  const ctr = (clicks: number, impressions: number) => ratio(clicks, impressions, (v) => format.number(v, { style: "percent", maximumFractionDigits: 2 }));
  const cpc = (spend: number, clicks: number) => ratio(spend, clicks, money);
  const resultType = (type: string | null) => {
    if (!type) return null;
    const key = `adAccount.resultTypes.${type.replace(/[^a-z0-9_]/gi, "_")}`;
    return t.has(key) ? t(key) : type;
  };

  const campaigns = rows.map((r) => ({ ...r, spend: Number(r.spend), impressions: Number(r.impressions), clicks: Number(r.clicks), results: r.results === null ? null : Number(r.results) }));
  const totals = campaigns.reduce(
    (sum, c) => ({
      spend: sum.spend + c.spend,
      impressions: sum.impressions + c.impressions,
      clicks: sum.clicks + c.clicks,
    }),
    { spend: 0, impressions: 0, clicks: 0 },
  );
  // Leads of one campaign and link clicks of another do not add up either.
  const withResults = campaigns.filter((c) => c.results !== null);
  const oneKind = withResults.length > 0 && !campaigns.some((c) => c.mixed) && new Set(withResults.map((c) => c.resultType)).size === 1;
  const results = oneKind ? withResults.reduce((sum, c) => sum + (c.results ?? 0), 0) : null;
  const moneyOptions = { style: "currency", currency: account.currency } as const;
  const countOptions = { maximumFractionDigits: 2 };
  const figures: { key: string; value: ReactNode }[] = [
    { key: "spend", value: <AnimatedNumber value={totals.spend} options={moneyOptions} /> },
    { key: "impressions", value: <AnimatedNumber value={totals.impressions} options={countOptions} /> },
    { key: "clicks", value: <AnimatedNumber value={totals.clicks} options={countOptions} /> },
    { key: "ctr", value: totals.impressions > 0 ? <AnimatedNumber value={totals.clicks / totals.impressions} options={{ style: "percent", maximumFractionDigits: 2 }} /> : null },
    { key: "cpc", value: totals.clicks > 0 ? <AnimatedNumber value={totals.spend / totals.clicks} options={moneyOptions} /> : null },
    { key: "results", value: results === null ? null : <AnimatedNumber value={results} options={countOptions} /> },
  ];

  const waitUntil = [account.waitUntil, account.connectionWaitUntil].filter((d): d is Date => d !== null && d > now).sort((a, b) => b.getTime() - a.getTime())[0];
  const syncing = account.tracked && account.syncRequestedAt !== null && account.access === "ok" && account.connectionStatus === "ok";
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  // The status badge already says "needs reconnect" unless it is busy saying the account itself is out of reach.
  const reconnectNote = account.connectionStatus === "needs_reconnect" && (account.access === "no_access" || account.access === "disconnected");
  const dayText = (day: string) => format.dateTime(new Date(`${day}T12:00:00Z`), { dateStyle: "long", timeZone: "UTC" });

  return (
    <div className="grid gap-10">
      <div className="grid gap-6">
        <PageHeader
          title={account.name}
          description={t.rich("adAccount.description", {
            id: account.id,
            currency: account.currency,
            timeZone: account.timeZone,
            code: (chunks) => <span className="font-mono">{chunks}</span>,
          })}
          actions={account.tracked ? (
            <>
              <Link href={overviewHref(account.id)} className={buttonVariants({ variant: "secondary" })}>
                {t("nav.analysis")}
              </Link>
              <RefreshButton id={account.id} />
            </>
          ) : campaigns.length > 0 && <TrackButton id={account.id} name={account.name} />}
        />

        <section aria-labelledby="account-status-title" className="grid gap-4">
          <h2 id="account-status-title" className="sr-only">
            {t("adAccount.statusTitle")}
          </h2>
          <dl className="grid grid-cols-2 gap-x-8 gap-y-4 text-sm @3xl/main:flex @3xl/main:flex-wrap @3xl/main:gap-x-12">
            <Item label={t("adAccount.status")}>
              <div className="flex flex-wrap items-start gap-1.5">
                <AccountStatusBadge status={account.status} disableReason={account.disableReason} />
                <AccessBadge access={account.access} connectionStatus={account.connectionStatus} />
                <ZernioSyncBadge problem={account.zernioSyncProblem} />
                {!account.tracked && <Badge variant="neutral">{t("adAccount.notTracked")}</Badge>}
              </div>
            </Item>
            <Item label={t("adAccount.source")}>
              {account.connectionLabel ?? t("accounts.noSource")}
              {reconnectNote && <div className="text-xs text-muted-foreground">{t("integrations.status.needs_reconnect")}</div>}
            </Item>
            <Item label={t("adAccount.lastUpdated")}>
              {account.lastSyncedAt ? <time dateTime={account.lastSyncedAt.toISOString()}>{when(account.lastSyncedAt)}</time> : t("accounts.notSynced")}
            </Item>
            <Item label={t("adAccount.window")}>
              {format.dateTimeRange(new Date(`${since}T12:00:00Z`), new Date(`${until}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })}
            </Item>
          </dl>
          {(account.lastSyncError || waitUntil) && (
            <StatusLine
              tone={account.lastSyncError ? "error" : waitUntil ? "stale" : "ok"}
              className="max-w-3xl"
              items={[
                account.lastSyncError && (
                  <span className="text-destructive">{account.connectionStatus === "needs_reconnect" ? t(problemKey(account.lastSyncError, t.has)) : t(syncErrorKey(account.lastSyncError))}</span>
                ),
                waitUntil && t("adAccount.waitUntil", { time: when(waitUntil) }),
                syncing && waitUntil && <span role="status">{t("adAccount.refreshing")}</span>,
              ]}
            />
          )}
          {/* A requested sync runs in the worker (it picks requests up every minute): the swell, no denominator. */}
          {syncing && !waitUntil && <TideProgress label={t("adAccount.progress.label")} expect={t("adAccount.progress.expect")} className="max-w-md" />}
          {syncing && <RefreshOnChange url={`/api/accounts/${account.id}/sync`} state={syncState(account)} everyMs={waitUntil ? 15_000 : 2000} />}
        </section>
      </div>

      {account.tracked && (
        <Panel
          variant="plain"
          aria-labelledby="backfill-title"
          title={<span id="backfill-title">{t("adAccount.backfill.title")}</span>}
          action={backfill?.status !== "running" && <BackfillButton id={account.id} again={backfill !== null} />}
          bodyClassName="grid max-w-prose gap-1 text-sm"
        >
          {!backfill && <p className="text-text-secondary">{t("adAccount.backfill.intro")}</p>}
          {/* The worker reads older data in rounds: the swell, no denominator; the page looks again every 5 s. */}
          {backfill?.status === "running" && (
            <>
              <TideProgress label={backfill.fetchedSince ? t("adAccount.backfill.running", { date: dayText(backfill.fetchedSince) }) : t("adAccount.backfill.starting")} className="max-w-md" />
              <AutoRefresh everyMs={5000} />
            </>
          )}
          {backfill?.status === "running" && backfill.waitUntil && backfill.waitUntil > now && <p className="text-warning">{t("adAccount.waitUntil", { time: when(backfill.waitUntil) })}</p>}
          {backfill?.status === "done" && <p>{backfill.fetchedSince ? t("adAccount.backfill.done", { date: dayText(backfill.fetchedSince) }) : t("adAccount.backfill.noOlder")}</p>}
          {backfill?.status === "failed" && (
            <>
              <p className="text-destructive">{t("adAccount.backfill.failed")}</p>
              {/* The sync's error texts by kind, worded for the backfill (Zernio's own reasons are whole sentences already). */}
              {backfill.error && <p className="text-text-secondary">{t(syncErrorKey(backfill.error).replace("adAccount.syncErrors.", "adAccount.backfill.errors."))}</p>}
              {backfill.fetchedSince && <p className="text-text-secondary">{t("adAccount.backfill.kept", { date: dayText(backfill.fetchedSince) })}</p>}
            </>
          )}
        </Panel>
      )}

      {campaigns.length === 0 ? (
        !account.tracked ? (
          <EmptyState title={t("adAccount.empty.notTrackedTitle")} description={t("adAccount.empty.notTrackedBody")} action={<TrackButton id={account.id} name={account.name} />} />
        ) : !account.lastSyncedAt ? (
          <EmptyState title={t("adAccount.empty.firstTitle")} description={t("adAccount.empty.firstBody")} />
        ) : (
          <EmptyState title={t("adAccount.empty.noSpendTitle")} description={t("adAccount.empty.noSpendBody")} />
        )
      ) : (
        <>
          <Panel variant="plain" aria-labelledby="totals-title" title={<span id="totals-title">{t("adAccount.totalsTitle")}</span>}>
            <FigureRow>
              {figures.map((f) => (
                <Figure key={f.key} label={t(`adAccount.metrics.${f.key}`)} value={f.value} />
              ))}
            </FigureRow>
          </Panel>

          <Panel variant="plain" aria-labelledby="campaigns-title" title={<span id="campaigns-title">{t("adAccount.campaignsTitle")}</span>} bodyClassName="grid gap-3">
            {access !== "ok" && <ChangeNotice access={access} />}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("adAccount.metrics.campaign")}</TableHead>
                  <TableHead className="hidden @xl:table-cell">{t("adAccount.metrics.status")}</TableHead>
                  <TableHead className="hidden text-right @md:table-cell">{t("adAccount.metrics.spend")}</TableHead>
                  <TableHead className="hidden text-right @4xl:table-cell">{t("adAccount.metrics.impressions")}</TableHead>
                  <TableHead className="hidden text-right @3xl:table-cell">{t("adAccount.metrics.clicks")}</TableHead>
                  <TableHead className="hidden text-right @5xl:table-cell">{t("adAccount.metrics.ctr")}</TableHead>
                  <TableHead className="hidden text-right @5xl:table-cell">{t("adAccount.metrics.cpc")}</TableHead>
                  <TableHead className="hidden text-right @2xl:table-cell">{t("adAccount.metrics.results")}</TableHead>
                  <TableHead className={stickyActionHead}>
                    <span className="sr-only">{t("changes.columns.actions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {campaigns.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <Link
                        href={`/campaigns/${c.id}`}
                        className="block max-w-[min(16rem,100cqw_-_11rem)] truncate font-medium underline-offset-4 hover:underline @md:max-w-[min(16rem,100cqw_-_18rem)] @xl:max-w-[min(16rem,100cqw_-_26rem)] @2xl:max-w-[min(16rem,100cqw_-_33rem)] @3xl:max-w-[min(16rem,100cqw_-_39rem)] @4xl:max-w-[min(16rem,100cqw_-_47rem)] @5xl:max-w-[min(16rem,100cqw_-_57rem)]"
                      >
                        {c.name}
                      </Link>
                    </TableCell>
                    <TableCell className="hidden @xl:table-cell">
                      <CampaignStatusBadge status={c.status} />
                    </TableCell>
                    <TableCell className="hidden text-right @md:table-cell">{money(c.spend)}</TableCell>
                    <TableCell className="hidden text-right @4xl:table-cell">{count(c.impressions)}</TableCell>
                    <TableCell className="hidden text-right @3xl:table-cell">{count(c.clicks)}</TableCell>
                    <TableCell className="hidden text-right @5xl:table-cell">{ctr(c.clicks, c.impressions)}</TableCell>
                    <TableCell className="hidden text-right @5xl:table-cell">{cpc(c.spend, c.clicks)}</TableCell>
                    <TableCell className="hidden text-right @2xl:table-cell">
                      {c.results === null ? "—" : count(c.results)}
                      {c.resultType && <div className="text-xs text-muted-foreground">{resultType(c.resultType)}</div>}
                    </TableCell>
                    <TableCell className={stickyActionCell}>
                      <span className={`flex justify-end gap-1.5 *:flex-nowrap ${actionLabelsFrom.never}`}>
                        <ActionHint label={t("campaignPage.compareWith")}>
                          <Link href={`/compare?kind=campaign&a=${c.id}`} className={buttonVariants({ variant: "secondary", size: "sm" })}>
                            <GitCompare aria-hidden data-icon className="hidden" />
                            <span data-label>{t("campaignPage.compareWith")}</span>
                            <span className="sr-only">: {c.name}</span>
                          </Link>
                        </ActionHint>
                        {access === "ok" && (
                          <ChangeControls
                            type="campaign"
                            id={c.id}
                            name={c.name}
                            currency={account.currency}
                            status={c.status === "active" || c.status === "paused" ? c.status : null}
                            budget={heldBudget(c.dailyBudget, c.lifetimeBudget, account.currency)}
                          />
                        )}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        </>
      )}
    </div>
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

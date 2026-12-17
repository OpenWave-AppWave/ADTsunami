import { GitCompare } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AutoRefresh } from "@/components/auto-refresh";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { accountDetail, campaignResults } from "@/lib/ad-accounts";
import { heldBudget } from "@/lib/ad-change-text";
import { accessFor } from "@/lib/ad-changes";
import { syncWindow } from "@/lib/ads-sync";
import { requireMember } from "@/lib/session";
import { RefreshButton, TrackButton } from "../account-controls";
import { AccessBadge, AccountStatusBadge, CampaignStatusBadge, ZernioSyncBadge } from "../badges";
import { ChangeControls, ChangeNotice } from "../../campaigns/change-controls";
import { AdGallery } from "./ad-gallery";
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
  const [rows, access, t, format] = await Promise.all([campaignResults(account.id, since, until), accessFor(account.id), getTranslations(), getFormatter()]);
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
      results: c.results === null ? sum.results : (sum.results ?? 0) + c.results,
    }),
    { spend: 0, impressions: 0, clicks: 0, results: null as number | null },
  );

  const waitUntil = [account.waitUntil, account.connectionWaitUntil].filter((d): d is Date => d !== null && d > now).sort((a, b) => b.getTime() - a.getTime())[0];
  const syncing = account.tracked && account.syncRequestedAt !== null && account.access === "ok" && account.connectionStatus === "ok";
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="grid gap-6">
      <PageHeader
        title={account.name}
        description={t("adAccount.description", { id: account.id, currency: account.currency, timeZone: account.timeZone })}
        actions={account.tracked ? <RefreshButton id={account.id} /> : campaigns.length > 0 && <TrackButton id={account.id} name={account.name} />}
      />

      <section aria-labelledby="account-status-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="account-status-title" className="sr-only">
          {t("adAccount.statusTitle")}
        </h2>
        <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <Item label={t("adAccount.status")}>
            <div className="flex flex-wrap gap-1.5">
              <AccountStatusBadge status={account.status} disableReason={account.disableReason} />
              <AccessBadge access={account.access} connectionStatus={account.connectionStatus} />
              <ZernioSyncBadge problem={account.zernioSyncProblem} />
              {!account.tracked && <Badge variant="neutral">{t("adAccount.notTracked")}</Badge>}
            </div>
          </Item>
          <Item label={t("adAccount.source")}>
            {account.connectionLabel ?? t("accounts.noSource")}
            {account.connectionStatus === "needs_reconnect" && <div className="text-xs text-muted-foreground">{t("integrations.status.needs_reconnect")}</div>}
          </Item>
          <Item label={t("adAccount.lastUpdated")}>
            {account.lastSyncedAt ? <time dateTime={account.lastSyncedAt.toISOString()}>{when(account.lastSyncedAt)}</time> : t("accounts.notSynced")}
          </Item>
          <Item label={t("adAccount.window")}>
            {format.dateTimeRange(new Date(`${since}T12:00:00Z`), new Date(`${until}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })}
          </Item>
        </dl>
        {(account.lastSyncError || waitUntil || syncing) && (
          <div className="grid gap-1 border-t border-border pt-3 text-sm">
            {account.lastSyncError && (
              <p className="text-destructive">
                {account.connectionStatus === "needs_reconnect" ? t(problemKey(account.lastSyncError, t.has)) : t(syncErrorKey(account.lastSyncError))}
              </p>
            )}
            {waitUntil && <p className="text-warning">{t("adAccount.waitUntil", { time: when(waitUntil) })}</p>}
            {syncing && (
              <p role="status" className="text-text-secondary">
                {t("adAccount.refreshing")}
                <AutoRefresh everyMs={5000} />
              </p>
            )}
          </div>
        )}
      </section>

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
          <section aria-labelledby="totals-title" className="grid gap-3">
            <h2 id="totals-title" className="text-base font-semibold">
              {t("adAccount.totalsTitle")}
            </h2>
            <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
              <Tile label={t("adAccount.metrics.spend")} value={money(totals.spend)} />
              <Tile label={t("adAccount.metrics.impressions")} value={count(totals.impressions)} />
              <Tile label={t("adAccount.metrics.clicks")} value={count(totals.clicks)} />
              <Tile label={t("adAccount.metrics.ctr")} value={ctr(totals.clicks, totals.impressions)} />
              <Tile label={t("adAccount.metrics.cpc")} value={cpc(totals.spend, totals.clicks)} />
              <Tile label={t("adAccount.metrics.results")} value={totals.results === null ? "—" : count(totals.results)} />
            </dl>
          </section>

          <section aria-labelledby="campaigns-title" className="glass-dense grid gap-3 rounded-lg p-5">
            <h2 id="campaigns-title" className="text-base font-semibold">
              {t("adAccount.campaignsTitle")}
            </h2>
            {access !== "ok" && <ChangeNotice access={access} />}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("adAccount.metrics.campaign")}</TableHead>
                  <TableHead>{t("adAccount.metrics.status")}</TableHead>
                  <TableHead className="text-right">{t("adAccount.metrics.spend")}</TableHead>
                  <TableHead className="text-right">{t("adAccount.metrics.impressions")}</TableHead>
                  <TableHead className="text-right">{t("adAccount.metrics.clicks")}</TableHead>
                  <TableHead className="text-right">{t("adAccount.metrics.ctr")}</TableHead>
                  <TableHead className="text-right">{t("adAccount.metrics.cpc")}</TableHead>
                  <TableHead className="text-right">{t("adAccount.metrics.results")}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t("changes.columns.actions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {campaigns.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="max-w-80">
                      <Link href={`/campaigns/${c.id}`} className="block truncate font-medium hover:underline">
                        {c.name}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <CampaignStatusBadge status={c.status} />
                    </TableCell>
                    <TableCell className="text-right">{money(c.spend)}</TableCell>
                    <TableCell className="text-right">{count(c.impressions)}</TableCell>
                    <TableCell className="text-right">{count(c.clicks)}</TableCell>
                    <TableCell className="text-right">{ctr(c.clicks, c.impressions)}</TableCell>
                    <TableCell className="text-right">{cpc(c.spend, c.clicks)}</TableCell>
                    <TableCell className="text-right">
                      {c.results === null ? "—" : count(c.results)}
                      {c.resultType && <div className="text-xs text-muted-foreground">{resultType(c.resultType)}</div>}
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap justify-end gap-1.5">
                        <Link href={`/compare?kind=campaign&a=${c.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                          <GitCompare aria-hidden />
                          {t("campaignPage.compareWith")}
                          <span className="sr-only">: {c.name}</span>
                        </Link>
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
          </section>
        </>
      )}

      {(account.tracked || campaigns.length > 0) && <AdGallery account={account} params={await searchParams} />}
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

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="glass-panel grid gap-1 rounded-lg p-4">
      <dt className="text-xs font-medium text-text-secondary">{label}</dt>
      <dd className="text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

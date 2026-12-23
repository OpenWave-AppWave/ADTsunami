import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { CampaignTabs } from "@/components/campaign-tabs";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listAccounts, listRemovedAccounts } from "@/lib/ad-accounts";
import { metaAmountToMajor } from "@/lib/meta-currency";
import { requireMember } from "@/lib/session";
import { RemoveAccount, RestoreAccount, SourceSelect, TrackSwitch } from "./account-controls";
import { AccessBadge, AccountStatusBadge, ZernioSyncBadge } from "./badges";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("accounts"))("title") };
}

export default async function AccountsPage() {
  await requireMember();
  const [accounts, removed, t, format] = await Promise.all([listAccounts(), listRemovedAccounts(), getTranslations("accounts"), getFormatter()]);
  const now = new Date();
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="grid gap-10">
      <div className="grid gap-5">
        <PageHeader title={t("title")} description={accounts.length > 0 ? t("trackedCount", { tracked: accounts.filter((a) => a.tracked).length, count: accounts.length }) : undefined} />
        <CampaignTabs />
      </div>
      {accounts.length === 0 ? (
        <EmptyState
          title={t("emptyTitle")}
          description={t("emptyBody")}
          action={
            <Link href="/integrations" className={buttonVariants()}>
              {t("emptyAction")}
            </Link>
          }
        />
      ) : (
        <Table containerClassName="max-h-[75dvh]">
          <TableHeader>
            <TableRow>
              <TableHead>{t("table.account")}</TableHead>
              <TableHead>{t("table.track")}</TableHead>
              <TableHead className="hidden @2xl:table-cell">{t("table.status")}</TableHead>
              <TableHead className="hidden @5xl:table-cell">{t("table.currency")}</TableHead>
              <TableHead className="hidden @5xl:table-cell">{t("table.timeZone")}</TableHead>
              <TableHead className="hidden text-right @3xl:table-cell">{t("table.spent")}</TableHead>
              <TableHead className="hidden @lg:table-cell">{t("table.source")}</TableHead>
              <TableHead className="hidden @4xl:table-cell">{t("table.updated")}</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">{t("table.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {accounts.map((a) => {
              const money = (amount: string) => format.number(Number(amount), { style: "currency", currency: a.currency });
              const current = a.reach.find((r) => r.connectionId === a.connectionId);
              return (
                <TableRow key={a.id}>
                  <TableCell>
                    {/* Long names wrap to a second line instead of hiding their end. */}
                    <div className="max-w-[min(16rem,100cqw_-_10rem)] @lg:max-w-[min(16rem,100cqw_-_22rem)] @2xl:max-w-[min(16rem,100cqw_-_31rem)] @3xl:max-w-[min(16rem,100cqw_-_40rem)] @4xl:max-w-[min(16rem,100cqw_-_48rem)] @5xl:max-w-[min(16rem,100cqw_-_52rem)]">
                      <Link href={`/accounts/${a.id}`} className="line-clamp-2 font-medium break-words whitespace-normal underline-offset-4 hover:underline">
                        {a.name}
                      </Link>
                      <div className="font-mono text-xs text-muted-foreground">act_{a.id}</div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <TrackSwitch id={a.id} name={a.name} tracked={a.tracked} />
                  </TableCell>
                  <TableCell className="hidden @2xl:table-cell">
                    <div className="flex flex-wrap items-start gap-1.5">
                      <AccountStatusBadge status={a.status} disableReason={a.disableReason} />
                      <AccessBadge access={a.access} connectionStatus={a.connectionStatus} />
                      <ZernioSyncBadge problem={a.zernioSyncProblem} />
                    </div>
                  </TableCell>
                  <TableCell className="hidden @5xl:table-cell">{a.currency}</TableCell>
                  <TableCell className="hidden text-text-secondary @5xl:table-cell">{a.timeZone}</TableCell>
                  <TableCell className="hidden text-right @3xl:table-cell">
                    {a.amountSpentMinor !== null ? (
                      money(metaAmountToMajor(a.amountSpentMinor, a.currency))
                    ) : a.spend30 !== null ? (
                      // Meta gave no lifetime figure: the synced 30 days stand in, and say so.
                      <>
                        <div>{money(a.spend30)}</div>
                        <div className="text-xs text-muted-foreground">{t("spent30")}</div>
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-text-secondary @lg:table-cell">
                    {a.reach.length > 1 ? (
                      <SourceSelect id={a.id} name={a.name} value={current ? a.connectionId : null} options={a.reach.map((r) => ({ id: r.connectionId, label: r.label }))} />
                    ) : (
                      (current?.label ?? a.reach[0]?.label ?? "—")
                    )}
                  </TableCell>
                  <TableCell className="hidden text-text-secondary @4xl:table-cell">
                    {a.lastSyncedAt ? <time dateTime={a.lastSyncedAt.toISOString()}>{format.relativeTime(a.lastSyncedAt, now)}</time> : t("notSynced")}
                  </TableCell>
                  <TableCell className="text-right">
                    <RemoveAccount id={a.id} name={a.name} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {removed.length > 0 && (
        <Panel
          variant="plain"
          aria-labelledby="removed-title"
          title={<span id="removed-title">{t("removedTitle", { count: removed.length })}</span>}
          description={t("removedHelp")}
          className="max-w-3xl"
        >
          <ul className="grid gap-4">
            {removed.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-sm">
                <div className="grid min-w-0 gap-0.5">
                  <span className="font-medium break-words">{r.name}</span>
                  <span className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
                    <span className="font-mono">act_{r.id}</span>
                    <span>{r.removedBy ? t("removedBy", { name: r.removedBy, date: when(r.removedAt) }) : t("removedAt", { date: when(r.removedAt) })}</span>
                  </span>
                </div>
                <RestoreAccount id={r.id} name={r.name} />
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

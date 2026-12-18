import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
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

  return (
    <div className="grid gap-6">
      <PageHeader title={t("title")} description={t("description")} />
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
        <section aria-labelledby="accounts-title" className="glass-dense grid gap-3 rounded-lg p-5">
          <h2 id="accounts-title" className="sr-only">
            {t("title")}
          </h2>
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
                      <Link href={`/accounts/${a.id}`} title={a.name} className="block truncate font-medium hover:underline max-w-[min(16rem,100cqw_-_10rem)] @lg:max-w-[min(16rem,100cqw_-_22rem)] @2xl:max-w-[min(16rem,100cqw_-_31rem)] @3xl:max-w-[min(16rem,100cqw_-_40rem)] @4xl:max-w-[min(16rem,100cqw_-_48rem)] @5xl:max-w-[min(16rem,100cqw_-_52rem)]">
                        {a.name}
                      </Link>
                      <div className="text-xs text-muted-foreground">act_{a.id}</div>
                    </TableCell>
                    <TableCell>
                      <TrackSwitch id={a.id} name={a.name} tracked={a.tracked} />
                    </TableCell>
                    <TableCell className="hidden @2xl:table-cell">
                      <div className="flex flex-wrap gap-1.5">
                        <AccountStatusBadge status={a.status} disableReason={a.disableReason} />
                        <AccessBadge access={a.access} connectionStatus={a.connectionStatus} />
                        <ZernioSyncBadge problem={a.zernioSyncProblem} />
                      </div>
                    </TableCell>
                    <TableCell className="hidden @5xl:table-cell">{a.currency}</TableCell>
                    <TableCell className="hidden text-text-secondary @5xl:table-cell">{a.timeZone}</TableCell>
                    <TableCell className="hidden text-right @3xl:table-cell">
                      {a.amountSpentMinor !== null ? (
                        <>
                          <div>{money(metaAmountToMajor(a.amountSpentMinor, a.currency))}</div>
                          <div className="text-xs text-muted-foreground">{t("spentMeta")}</div>
                        </>
                      ) : a.spend30 !== null ? (
                        <>
                          <div>{money(a.spend30)}</div>
                          <div className="text-xs text-muted-foreground">{t("spent30")}</div>
                        </>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="hidden text-text-secondary @lg:table-cell">
                      {a.reach.length > 1 ? (
                        <SourceSelect id={a.id} name={a.name} value={current ? a.connectionId : null} options={a.reach.map((r) => ({ id: r.connectionId, label: r.label }))} />
                      ) : (
                        (current?.label ?? a.reach[0]?.label ?? "—")
                      )}
                    </TableCell>
                    <TableCell className="hidden min-w-24 whitespace-normal text-text-secondary @4xl:table-cell">
                      {a.lastSyncedAt ? (
                        <time dateTime={a.lastSyncedAt.toISOString()} title={format.dateTime(a.lastSyncedAt, { dateStyle: "medium", timeStyle: "short" })}>
                          {format.relativeTime(a.lastSyncedAt, now)}
                        </time>
                      ) : (
                        t("notSynced")
                      )}
                    </TableCell>
                    <TableCell>
                      <RemoveAccount id={a.id} name={a.name} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </section>
      )}
      {removed.length > 0 && (
        <section aria-labelledby="removed-title" className="glass-dense grid gap-3 rounded-lg p-5">
          <div className="grid gap-1">
            <h2 id="removed-title" className="text-base font-semibold">
              {t("removedTitle", { count: removed.length })}
            </h2>
            <p className="text-sm text-text-secondary">{t("removedHelp")}</p>
          </div>
          <ul className="grid gap-2">
            {removed.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3 text-sm">
                <div className="grid gap-0.5">
                  <span className="font-medium">{r.name}</span>
                  <span className="text-xs text-muted-foreground">
                    act_{r.id} · {t("removedBy", { name: r.removedBy ?? t("someone"), date: format.dateTime(r.removedAt, { dateStyle: "medium", timeStyle: "short" }) })}
                  </span>
                </div>
                <RestoreAccount id={r.id} name={r.name} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

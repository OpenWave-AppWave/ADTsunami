import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listAccounts } from "@/lib/ad-accounts";
import { metaAmountToMajor } from "@/lib/meta-currency";
import { requireMember } from "@/lib/session";
import { SourceSelect, TrackSwitch } from "./account-controls";
import { AccessBadge, AccountStatusBadge, ZernioSyncBadge } from "./badges";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("accounts"))("title") };
}

export default async function AccountsPage() {
  await requireMember();
  const [accounts, t, format] = await Promise.all([listAccounts(), getTranslations("accounts"), getFormatter()]);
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
                <TableHead>{t("table.status")}</TableHead>
                <TableHead>{t("table.currency")}</TableHead>
                <TableHead>{t("table.timeZone")}</TableHead>
                <TableHead className="text-right">{t("table.spent")}</TableHead>
                <TableHead>{t("table.source")}</TableHead>
                <TableHead>{t("table.track")}</TableHead>
                <TableHead>{t("table.updated")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {accounts.map((a) => {
                const money = (amount: string) => format.number(Number(amount), { style: "currency", currency: a.currency });
                const current = a.reach.find((r) => r.connectionId === a.connectionId);
                return (
                  <TableRow key={a.id}>
                    <TableCell className="max-w-72">
                      <Link href={`/accounts/${a.id}`} className="block truncate font-medium hover:underline">
                        {a.name}
                      </Link>
                      <div className="text-xs text-muted-foreground">act_{a.id}</div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1.5">
                        <AccountStatusBadge status={a.status} disableReason={a.disableReason} />
                        <AccessBadge access={a.access} connectionStatus={a.connectionStatus} />
                        <ZernioSyncBadge problem={a.zernioSyncProblem} />
                      </div>
                    </TableCell>
                    <TableCell>{a.currency}</TableCell>
                    <TableCell className="text-text-secondary">{a.timeZone}</TableCell>
                    <TableCell className="text-right">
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
                    <TableCell className="text-text-secondary">
                      {a.reach.length > 1 ? (
                        <SourceSelect id={a.id} name={a.name} value={current ? a.connectionId : null} options={a.reach.map((r) => ({ id: r.connectionId, label: r.label }))} />
                      ) : (
                        (current?.label ?? a.reach[0]?.label ?? "—")
                      )}
                    </TableCell>
                    <TableCell>
                      <TrackSwitch id={a.id} name={a.name} tracked={a.tracked} />
                    </TableCell>
                    <TableCell className="text-text-secondary">
                      {a.lastSyncedAt ? (
                        <time dateTime={a.lastSyncedAt.toISOString()} title={format.dateTime(a.lastSyncedAt, { dateStyle: "medium", timeStyle: "short" })}>
                          {format.relativeTime(a.lastSyncedAt, now)}
                        </time>
                      ) : (
                        t("notSynced")
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  );
}

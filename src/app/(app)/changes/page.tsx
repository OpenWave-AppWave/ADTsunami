import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { CampaignTabs } from "@/components/campaign-tabs";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AD_CHANGE_OBJECTS, type AdChangeObject } from "@/db/schema";
import { changeHistory, historyChoices } from "@/lib/ad-changes";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { ChangeObject, ChangeResult, ChangeSummary } from "./change-parts";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("changes"))("title") };
}

type SearchParams = Record<string, string | string[] | undefined>;

/** Every change made to live ad accounts from ADTsunami (feature 014), newest first, filtered by account, member, object. */
export default async function ChangesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requireMember();
  const params = await searchParams;
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
  const [choices, t, format] = await Promise.all([historyChoices(), getTranslations("changes"), getFormatter()]);
  const accountId = choices.accounts.some((a) => a.id === one("account")) ? one("account") : undefined;
  const memberId = choices.members.some((m) => m.id === one("member")) ? one("member") : undefined;
  const objectType = (AD_CHANGE_OBJECTS as readonly string[]).includes(one("object")) ? (one("object") as AdChangeObject) : undefined;
  const filtered = Boolean(accountId || memberId || objectType);
  const rows = await withoutQueryValues(changeHistory({ accountId, memberId, objectType }));
  const header = (
    <div className="grid gap-5">
      <PageHeader title={t("title")} description={t("description")} />
      <CampaignTabs />
    </div>
  );

  if (!filtered && rows.length === 0) {
    return (
      <div className="grid gap-10">
        {header}
        <EmptyState
          title={t("empty.title")}
          description={t("empty.body")}
          action={
            <Link href="/accounts" className={buttonVariants()}>
              {(await getTranslations("nav"))("accounts")}
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="group/live grid gap-10">
      {header}

      <section aria-label={t("filters.label")}>
        <LiveFilterForm aria-label={t("filters.label")} className="grid items-end gap-3 @xl/main:grid-cols-2 @4xl/main:flex @4xl/main:flex-wrap @4xl/main:gap-x-4">
          <div className="grid min-w-0 gap-1.5 @4xl/main:w-72">
            <Label htmlFor="changes-account">{t("filters.account")}</Label>
            <Select
              id="changes-account"
              name="account"
              defaultValue={accountId ?? ""}
              markActive
              options={[{ value: "", label: t("filters.allAccounts") }, ...choices.accounts.map((a) => ({ value: a.id, label: a.name }))]}
            />
          </div>
          <div className="grid min-w-0 gap-1.5 @4xl/main:w-56">
            <Label htmlFor="changes-member">{t("filters.member")}</Label>
            <Select
              id="changes-member"
              name="member"
              defaultValue={memberId ?? ""}
              markActive
              options={[{ value: "", label: t("filters.allMembers") }, ...choices.members.map((m) => ({ value: m.id, label: m.name }))]}
            />
          </div>
          <div className="grid min-w-0 gap-1.5 @4xl/main:w-56">
            <Label htmlFor="changes-object">{t("filters.object")}</Label>
            <Select
              id="changes-object"
              name="object"
              defaultValue={objectType ?? ""}
              markActive
              options={[{ value: "", label: t("filters.allObjects") }, ...AD_CHANGE_OBJECTS.map((o) => ({ value: o, label: t(`objects.${o}`) }))]}
            />
          </div>
        </LiveFilterForm>
      </section>

      <Panel variant="plain" aria-label={t("list.title", { count: rows.length })} title={t("list.title", { count: rows.length })} className="transition-opacity group-has-[[data-pending]]/live:opacity-60">
        {rows.length === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("empty.filtered")}
            className="px-0"
            action={
              <Link href="/changes" className={buttonVariants({ variant: "secondary" })}>
                {t("empty.clear")}
              </Link>
            }
          />
        ) : (
          <Table containerClassName="max-h-[75dvh]">
            <TableCaption className="caption-bottom text-xs">{t("list.caption")}</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.object")}</TableHead>
                <TableHead>{t("columns.change")}</TableHead>
                <TableHead className="hidden @sm:table-cell">{t("columns.result")}</TableHead>
                <TableHead className="hidden @md:table-cell">{t("columns.when")}</TableHead>
                <TableHead className="hidden @3xl:table-cell">{t("columns.member")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    {/* The cap sits inside the cell (a <td>'s max-width is undefined); on a phone the object gets what the change leaves. */}
                    <div className="grid w-max max-w-[min(14rem,100cqw_-_10rem)] min-w-16">
                      <ChangeObject row={row} />
                      <span className="block truncate text-xs text-muted-foreground">{row.accountName ?? row.adAccountId}</span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="max-w-64 min-w-28 break-words whitespace-normal">
                      <ChangeSummary row={row} />
                      {/* On a phone the result has no column: a change that did not go through must not look done. */}
                      {row.state !== "applied" && (
                        <div className="mt-1.5 @sm:hidden">
                          <ChangeResult row={row} />
                        </div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="hidden whitespace-normal @sm:table-cell">
                    <div className="max-w-44 min-w-24">
                      <ChangeResult row={row} />
                    </div>
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap tabular-nums @md:table-cell">
                    <time dateTime={row.requestedAt.toISOString()} className="grid">
                      <span>{format.dateTime(row.requestedAt, { dateStyle: "short" })}</span>
                      <span className="text-xs text-text-secondary">{format.dateTime(row.requestedAt, { timeStyle: "short" })}</span>
                    </time>
                  </TableCell>
                  <TableCell className="hidden @3xl:table-cell">
                    <span className="block max-w-32 truncate">{row.memberName ?? t("autopilot")}</span>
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

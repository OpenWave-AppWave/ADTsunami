import { RefreshCw, WandSparkles } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { AdImage } from "@/components/ad-parts";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SCORE_WINDOWS } from "@/lib/ad-score-rules";
import { scoreRules, winners } from "@/lib/ad-scores";
import { withoutQueryValues } from "@/lib/db";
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
  const header = <PageHeader title={t("title")} description={t("description")} />;
  if (!scopes.accounts.length) {
    return (
      <div className="grid gap-6">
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
  const rows = await withoutQueryValues(winners({ accountId, includeTired, windowDays }));
  const money = (value: number, currency: string) => format.number(value, { style: "currency", currency });
  const times = (value: number) => format.number(value, { maximumFractionDigits: 2 });
  const filtered = Boolean(accountId) || !includeTired || windowDays !== rules.windowDays;

  return (
    <div className="group/live grid gap-6">
      {header}

      <section aria-label={t("filters.label")} className="glass-dense grid gap-3 rounded-lg p-4">
        <LiveFilterForm aria-label={t("filters.label")} className="grid items-end gap-3 @2xl/main:grid-cols-3">
          <div className="grid gap-1.5">
            <Label htmlFor="winners-account">{t("filters.account")}</Label>
            <NativeSelect id="winners-account" name="account" defaultValue={accountId ?? ""} className={cn(accountId && "border-brand-ink")}>
              <option value="">{t("filters.allAccounts")}</option>
              {scopes.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="winners-window">{t("filters.window")}</Label>
            <NativeSelect id="winners-window" name="window" defaultValue={String(windowDays)} className={cn(windowDays !== rules.windowDays && "border-brand-ink")}>
              {SCORE_WINDOWS.map((n) => (
                <option key={n} value={n}>
                  {t("filters.days", { count: n })}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="winners-tired">{t("filters.tired")}</Label>
            <NativeSelect id="winners-tired" name="tired" defaultValue={includeTired ? "" : "hide"} className={cn(!includeTired && "border-brand-ink")}>
              <option value="">{t("filters.tiredShow")}</option>
              <option value="hide">{t("filters.tiredHide")}</option>
            </NativeSelect>
          </div>
        </LiveFilterForm>
        <p className="text-xs text-text-secondary">
          {t("rule", { days: windowDays, ratio: times(rules.winnerRatio), leads: rules.winnerMinLeads, qualified: rules.winnerMinQualified })}{" "}
          <Link href="/settings/leads#ad-scoring" className="font-medium underline underline-offset-2">
            {t("changeRules")}
          </Link>
        </p>
      </section>

      <section aria-labelledby="winners-list-title" className="glass-dense grid gap-3 rounded-lg p-5 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        <h2 id="winners-list-title" className="text-base font-semibold">
          {t("list.title", { count: rows.length })}
        </h2>
        {rows.length === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("empty.title")}
            description={t("empty.body")}
            action={
              filtered && (
                <Link href="/winners" className={buttonVariants({ variant: "outline", size: "sm" })}>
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
                <TableHead>
                  <span className="sr-only">{t("columns.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.adId}>
                  <TableCell className="hidden @md:table-cell">
                    <AdImage adId={r.adId} image={r.image} alt={t("thumbAlt", { name: r.name })} className="size-10 max-w-none rounded-md border border-border" />
                  </TableCell>
                  <TableCell>
                    {/* The cap sits inside the cell (a <td>'s max-width is undefined); on a phone the name gets what CPL and the actions leave. */}
                    <Link href={`/ads/${r.adId}`} className="block max-w-[min(16rem,100cqw_-_16rem)] min-w-16 truncate font-medium hover:underline">
                      {r.name}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden text-text-secondary @3xl:table-cell">
                    <span className="block max-w-48 truncate">{r.accountName}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.cpl === null ? (
                      "—"
                    ) : (
                      <>
                        <span className="font-semibold">{money(r.cpl, r.currency)}</span>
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
                  <TableCell>
                    <span className="flex flex-col items-end gap-1.5">
                      <Link href={`/generator/new?winner=${r.adId}`} className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "whitespace-nowrap")}>
                        <WandSparkles aria-hidden />
                        {t("use")}
                        <span className="sr-only">: {r.name}</span>
                      </Link>
                      {r.tired && (
                        <Link href={`/generator/new?winner=${r.adId}&refresh=1`} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "whitespace-nowrap")}>
                          <RefreshCw aria-hidden />
                          {t("refresh")}
                          <span className="sr-only">: {r.name}</span>
                        </Link>
                      )}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}

import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { cn } from "cn";
import { RefreshOnce, RefreshOnChange } from "@/components/auto-refresh";
import { CampaignTabs } from "@/components/campaign-tabs";
import { DateField } from "@/components/date-field";
import { EmptyState } from "@/components/empty-state";
import { Figure, FigureRow } from "@/components/figure";
import { FilterBar } from "@/components/filter-bar";
import { FilterMore } from "@/components/filter-more";
import { LeadsUnreadNote } from "@/components/leads-unread";
import { LiveFilterForm } from "@/components/live-filter-form";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";
import { Button, buttonVariants } from "@/components/ui/button";
import { hitClass } from "@/components/ui/control";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { accountDetail, syncState } from "@/lib/ad-accounts";
import { PERIODS } from "@/lib/ad-analysis";
import { accessFor, BULK_MAX } from "@/lib/ad-changes";
import { scoreRules } from "@/lib/ad-scores";
import { adsTree, EXPORT_MAX, parseTreeFilters, TREE_LEVELS, TREE_PAGE, TREE_STATES, type TreeFilters, treeQuery, type TreeRow } from "@/lib/ads-tree";
import { syncWindow } from "@/lib/ads-sync";
import { withoutQueryValues } from "@/lib/db";
import { newAdLink } from "@/lib/new-ad-link";
import { knownPeriod, periodLevels, readPeriod } from "@/lib/period-figures";
import { requireMember } from "@/lib/session";
import { statsScopes } from "@/lib/stats";
import { needsPeriod, parseStats, STATS_COOKIE, VIEW_COOKIE } from "@/lib/tree-stats";
import { RefreshButton } from "../accounts/account-controls";
import { overviewHref, periodQuery } from "../analysis/links";
import { CampaignChat } from "./[id]/chat-panel";
import { CampaignList } from "./campaign-list";
import { ChangeNotice } from "./change-controls";
import { MainChange } from "./row-parts";
import { VersusTarget } from "./versus-target";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("campaigns"))("title") };
}

type SearchParams = Record<string, string | string[] | undefined>;

/** One ad account's campaigns, ad sets and ads (feature 022), each with its switch, budget, results and actions; every filter lives in the URL. */
export default async function CampaignsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { user } = await requireMember();
  const [params, store, { accounts }, t, all, format] = await Promise.all([searchParams, cookies(), statsScopes(), getTranslations("campaigns"), getTranslations(), getFormatter()]);
  const account = accounts.find((a) => a.id === params.account) ?? accounts[0];
  if (!account) {
    return (
      <div className="grid gap-10">
        <div className="grid gap-5">
          <PageHeader title={t("title")} />
          <CampaignTabs />
        </div>
        <EmptyState
          title={t("empty.noAccountsTitle")}
          description={t("empty.noAccountsBody")}
          action={
            <Link href="/accounts" className={buttonVariants()}>
              {t("empty.noAccountsAction")}
            </Link>
          }
        />
      </div>
    );
  }

  const { until: today } = syncWindow(account.timeZone);
  // The address says the view, else the one chosen last.
  const f = parseTreeFilters({ ...params, view: params.view ?? store.get(VIEW_COOKIE)?.value }, today);
  // Reach and what goes with it come from Meta: only when shown, and the page never waits for them (`PeriodNote`).
  const levels = needsPeriod([...parseStats(store.get(STATS_COOKIE)?.value), f.sort]) ? periodLevels(f) : [];
  const [rules, period] = await Promise.all([scoreRules(), withoutQueryValues(knownPeriod(account.id, f.period, levels))]);
  const [tree, access, detail] = await Promise.all([withoutQueryValues(adsTree(account, f, rules, TREE_PAGE, period)), accessFor(account.id), accountDetail(account.id)]);

  // Only a scope of this account travels on.
  const applied: TreeFilters = { ...f, campaign: tree.campaign?.id ?? null, adset: tree.adset?.id ?? null };
  const href = (change: Partial<TreeFilters>, page = 1) => {
    const query = treeQuery({ ...applied, ...change });
    query.set("account", account.id);
    if (page > 1) query.set("page", String(page));
    return `/campaigns?${query}`;
  };
  // A link to a campaign that is not this account's (or is gone) shows the account instead of an empty list.
  if ((f.campaign || f.adset) && !tree.campaign) redirect(href({}));
  const pages = Math.max(1, Math.ceil(tree.total / TREE_PAGE));
  if (tree.total > 0 && tree.rows.length === 0 && f.page > pages) redirect(href({}, pages));

  // A search names what it found, not what is inside it, so opening a row leaves it behind.
  const open = (row: TreeRow) =>
    f.level === "ad" ? `/ads/${row.id}` : f.level === "campaign" ? href({ level: "adset", campaign: row.id, adset: null, q: null }) : href({ level: "ad", campaign: null, adset: row.id, q: null });
  const steps = [
    { href: href({ level: "campaign", campaign: null, adset: null, q: null }), label: t("scope.all") },
    tree.campaign && { href: href({ level: "adset", campaign: tree.campaign.id, adset: null, q: null }), label: tree.campaign.name },
    tree.adset && { href: href({ level: "ad", q: null }), label: tree.adset.name },
  ].filter((step) => step !== null);

  const money = (value: number) => format.number(value, { style: "currency", currency: account.currency });
  const { spend, leads, cpl, otherSpend, target, maxCpl } = tree.totals;
  // One line for all of it: a row without a figure before says so itself.
  const { note } = tree;
  const filtered = Boolean(f.q || f.state);
  const clearHref = href({ q: null, state: null });
  const synced = tree.total > 0 || filtered || detail?.lastSyncedAt;
  const waits = [detail?.waitUntil, detail?.connectionWaitUntil].some((until) => until && until > new Date());
  const syncing = detail?.syncRequestedAt != null && detail.access === "ok" && detail.connectionStatus === "ok";

  return (
    <div className="group/live grid grid-cols-1 gap-5">
      <PageHeader
        title={t("title")}
        actions={
          <>
            {/* Another account has other campaigns, so the open one and the search are left behind. */}
            <LiveFilterForm aria-label={t("account")} keep={["period", "since", "until", "level", "state", "sort", "dir", "view"]} className="w-64 max-w-full">
              <Select name="account" aria-label={t("account")} defaultValue={account.id} allValue={accounts[0].id} options={accounts.map((a) => ({ value: a.id, label: a.name }))} />
            </LiveFilterForm>
            <RefreshButton id={account.id} />
            {tree.total > EXPORT_MAX ? (
              <p className="max-w-xs text-sm text-text-secondary">{t("exportTooMany", { count: tree.total, max: EXPORT_MAX })}</p>
            ) : (
              <a href={`/api${href({}).replace("?", "/export?")}`} download className={buttonVariants({ variant: "secondary" })}>
                {t("export")}
              </a>
            )}
            {f.level !== "campaign" && tree.campaign && <CampaignChat key={tree.campaign.id} campaignId={tree.campaign.id} name={tree.campaign.name} period={f.period} />}
            {access === "ok" && (
              <Link href={newAdLink({ account: account.id, ...(f.level !== "campaign" && { campaign: tree.campaign?.id, adset: f.level === "ad" ? tree.adset?.id : null }) })} className={buttonVariants()}>
                {t(`actions.${f.level === "campaign" ? "addCampaign" : f.level === "adset" && tree.campaign ? "addAdset" : "addAd"}`)}
              </Link>
            )}
          </>
        }
      />
      <CampaignTabs />

      <section aria-label={t("totals")} className="max-w-3xl transition-opacity group-has-[[data-pending]]/live:opacity-60">
        {synced && (
        <FigureRow primary className="grid-cols-2 justify-start gap-x-6 @min-[28rem]/main:grid-cols-[repeat(3,auto)] @xl/main:gap-x-12">
          <Figure label={t("columns.spend")} value={money(spend)} note={<MainChange of={tree.totals} figure="spend" />} />
          <Figure label={t("columns.leads")} value={format.number(leads)} note={<MainChange of={tree.totals} figure="leads" />} />
          <Figure
            label={t("columns.cpl")}
            value={cpl === null ? null : money(cpl)}
            note={
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <MainChange of={tree.totals} figure="cpl" />
                {target !== null && <span className="figure">{t(maxCpl === null ? "target.value" : "limit.value", { value: money(target) })}</span>}
                <VersusTarget cpl={cpl} target={target} limit={maxCpl !== null} />
              </span>
            }
          />
        </FigureRow>
        )}
        {synced && (tree.gap ? (
          <p className="mt-3 max-w-prose text-sm text-text-secondary">
            {t.rich(tree.gap === "end" ? "ended" : "partial", {
              time: detail?.lastSyncedAt ? format.dateTime(detail.lastSyncedAt, { dateStyle: "medium", timeStyle: "short" }) : "",
              link: (chunks) => (
                <Link href={`/accounts/${account.id}${tree.gap === "end" ? "" : "#backfill-title"}`} className="underline underline-offset-4 hover:text-foreground">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        ) : (
          tree.total > 0 && note && <p className="text-xs text-muted-foreground">{all(note === "sameHour" || note === "sameHourLeads" ? `analysis.${note}` : `periodNotes.${note}`)}</p>
        ))}
        {tree.unread && (
          <div className="mt-3">
            <LeadsUnreadNote unread={tree.unread} />
          </div>
        )}
        {otherSpend > 0 && <p className="mt-3 max-w-prose text-sm text-text-secondary">{t("otherSpend", { amount: money(otherSpend) })}</p>}
        {/* How fresh the figures are, and where older ones and the account's settings are. */}
        <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-text-secondary">
          <span role="status">
            {syncing ? all("adAccount.refreshing") : detail?.lastSyncedAt ? t("syncedAt", { time: format.dateTime(detail.lastSyncedAt, { dateStyle: "medium", timeStyle: "short" }) }) : all("accounts.notSynced")}
          </span>
          <Link href={`/accounts/${account.id}#backfill-title`} className={cn(hitClass, "underline decoration-text-decor underline-offset-4 hover:text-foreground hover:decoration-current")}>
            {t("olderData")}
          </Link>
          <Link href={`/accounts/${account.id}`} className={cn(hitClass, "underline decoration-text-decor underline-offset-4 hover:text-foreground hover:decoration-current")}>
            {t("openAccount")}
          </Link>
          <Link href={overviewHref(account.id, periodQuery(f))} className={cn(hitClass, "underline decoration-text-decor underline-offset-4 hover:text-foreground hover:decoration-current")}>
            {all("nav.analysis")}
          </Link>
        </p>
        {syncing && <RefreshOnChange url={`/api/accounts/${account.id}/sync`} state={syncState(detail)} everyMs={waits ? 15_000 : 2000} />}
      </section>

      <SectionTabs label={t("levels.label")} current={href({})} tabs={TREE_LEVELS.map((level) => ({ href: href({ level }), label: t(`levels.${level}`), count: tree.counts[level] }))} />

      <FilterBar
        chips={
          f.state
            ? [{ key: "state", label: t("filters.chip", { value: t(`filters.states.${f.state}`) }), removeHref: href({ state: null }), removeLabel: t("filters.chip", { value: t(`filters.states.${f.state}`) }) }]
            : []
        }
      >
        <LiveFilterForm keep={["account", "level", "campaign", "adset", "sort", "dir", "view"]} aria-label={t("filters.label")} className="flex flex-wrap items-end gap-3">
          {/* An input draws 4 px inside its hit area: pulled in, it lines up with the selects beside it. */}
          <div className="-mb-1 grid min-w-0 flex-1 basis-40 gap-0.5 @md/main:w-64 @md/main:flex-none">
            <Label htmlFor="campaigns-q">{t("filters.search")}</Label>
            <Input id="campaigns-q" type="search" name="q" defaultValue={f.q ?? ""} maxLength={200} />
          </div>
          <FilterMore active={[f.state, f.preset !== "30d"].filter(Boolean).length}>
            <div className="grid w-full min-w-0 gap-1.5 @md/main:w-56">
              <Label htmlFor="campaigns-state">{t("filters.state")}</Label>
              <Select
                id="campaigns-state"
                name="state"
                defaultValue={f.state ?? ""}
                markActive
                options={[{ value: "", label: t("filters.states.any") }, ...TREE_STATES.map((state) => ({ value: state, label: t(`filters.states.${state}`) }))]}
              />
            </div>
            <div className="grid w-full min-w-0 gap-1.5 @md/main:w-48">
              <Label htmlFor="campaigns-period">{all("adAccount.analysis.filters.period")}</Label>
              <Select
                id="campaigns-period"
                name="period"
                defaultValue={f.preset}
                allValue="30d"
                markActive
                options={PERIODS.map((p) => ({ value: p, label: all(`adAccount.analysis.filters.presets.${p}`) }))}
              />
            </div>
            {f.preset === "custom" && (
              <>
                {(["since", "until"] as const).map((key) => (
                  <DateField
                    key={key}
                    id={`campaigns-${key}`}
                    name={key}
                    label={all(`adAccount.analysis.filters.${key}`)}
                    defaultValue={f.period[key]}
                    max={today}
                    invalid={f.rangeInvalid}
                    describedBy="campaigns-range-help"
                    className="w-full @md/main:w-44"
                  />
                ))}
                <p id="campaigns-range-help" className={cn("max-w-prose basis-full text-xs", f.rangeInvalid ? "text-destructive" : "text-muted-foreground")}>
                  {all(`adAccount.analysis.filters.${f.rangeInvalid ? "rangeInvalid" : "rangeHelp"}`)}
                </p>
              </>
            )}
          </FilterMore>
        </LiveFilterForm>
      </FilterBar>

      {access !== "ok" && <ChangeNotice access={access} />}

      <section aria-label={t(`levels.${f.level}`)} className="grid min-w-0 gap-3 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        {steps.length > 1 && (
          <nav aria-label={t("scope.label")} className="min-w-0">
            <ol className="flex flex-wrap items-center gap-x-2 text-sm">
              {steps.map((step, i) => (
                <li key={step.href} className="flex max-w-full min-w-0 items-center gap-2">
                  {i > 0 && (
                    <span aria-hidden className="text-muted-foreground">
                      ›
                    </span>
                  )}
                  <Link
                    href={step.href}
                    scroll={false}
                    aria-current={i === steps.length - 1 ? "true" : undefined}
                    className="flex min-h-8 min-w-0 items-center text-text-secondary underline-offset-4 hover:text-foreground hover:underline aria-[current=true]:font-medium aria-[current=true]:text-foreground"
                  >
                    <span className="truncate">{step.label}</span>
                  </Link>
                </li>
              ))}
            </ol>
          </nav>
        )}
        {tree.rows.length > 0 && levels.some((level) => !period[level]) && (
          // A boundary of its own for every render: one that is already shown would hold the rows until the read is over.
          <Suspense
            key={randomUUID()}
            fallback={
              <p role="status" className="text-sm text-text-secondary">
                {t("period.loading")}
              </p>
            }
          >
            <PeriodNote read={readPeriod(user.id, account.id, f.period, levels)} known={() => knownPeriod(account.id, f.period, levels)} shown={Object.keys(period).length} />
          </Suspense>
        )}
        {tree.rows.length > 0 ? (
          <CampaignList
            key={href({}, f.page)}
            accountId={account.id}
            currency={account.currency}
            level={f.level}
            rows={tree.rows.map((row) => ({ ...row, href: open(row) }))}
            target={target}
            sort={f.sort}
            dir={f.dir}
            view={f.view}
            stats={store.get(STATS_COOKIE)?.value}
            total={tree.total}
            listed={tree.listed}
            changeable={access === "ok"}
            period={f.period}
            maxBulk={BULK_MAX}
            here={href({}, f.page)}
            scope={{ campaign: tree.campaign !== null, adset: tree.adset !== null }}
          />
        ) : filtered ? (
          <EmptyState
            compact
            className="px-0"
            title={t("empty.noMatchTitle")}
            description={t("empty.noMatchBody")}
            action={
              <Link href={clearHref} scroll={false} className={buttonVariants({ variant: "secondary" })}>
                {t("filters.clear")}
              </Link>
            }
          />
        ) : synced ? (
          <EmptyState compact className="px-0" title={t("empty.noneTitle", { level: f.level })} description={t("empty.noneBody")} />
        ) : (
          <EmptyState compact className="px-0" title={t("empty.notSyncedTitle")} description={t("empty.notSyncedBody")} />
        )}

        {pages > 1 && (
          <nav aria-label={all("leads.pagination.label")} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm text-text-secondary">
            <p className="flex flex-wrap gap-x-4 tabular-nums">
              <span>{all("adAccount.analysis.levelWord", { level: f.level, count: tree.total })}</span>
              <span>{all("leads.pagination.status", { page: f.page, pages })}</span>
            </p>
            <div className="flex gap-2">
              {(
                [
                  ["previous", "prev", f.page - 1],
                  ["next", "next", f.page + 1],
                ] as const
              ).map(([key, rel, to]) =>
                to >= 1 && to <= pages ? (
                  <Link key={key} href={href({}, to)} rel={rel} className={buttonVariants({ variant: "secondary", size: "sm" })}>
                    {all(`leads.pagination.${key}`)}
                  </Link>
                ) : (
                  <Button key={key} type="button" variant="secondary" size="sm" disabled>
                    {all(`leads.pagination.${key}`)}
                  </Button>
                ),
              )}
            </div>
          </nav>
        )}
      </section>
    </div>
  );
}

/**
 * Once Meta's figures of the whole period are read, the page renders again with them; else one line says why they are
 * missing, and what was read before that is shown all the same (`shown`: how many levels the page already has).
 */
async function PeriodNote({ read, known, shown }: { read: ReturnType<typeof readPeriod>; known: () => ReturnType<typeof knownPeriod>; shown: number }) {
  const [t, error] = await Promise.all([getTranslations("campaigns.period"), read]);
  if (!error) return <RefreshOnce />;
  const more = Object.keys(await known().catch(() => ({}))).length > shown;
  return (
    <>
      {more && <RefreshOnce />}
      <p role="status" className="max-w-prose text-sm text-text-secondary">
        {t(error)}
      </p>
    </>
  );
}

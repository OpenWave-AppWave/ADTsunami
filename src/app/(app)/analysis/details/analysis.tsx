import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "cn";
import { AdImage, AdStatusBadge } from "@/components/ad-parts";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { BreakdownPanel } from "@/components/breakdown-panel";
import { EmptyState } from "@/components/empty-state";
import { DateField } from "@/components/date-field";
import { FigureValue } from "@/components/figure";
import { FilterBar } from "@/components/filter-bar";
import { FilterMore } from "@/components/filter-more";
import { LeadsUnreadNote } from "@/components/leads-unread";
import { LiveFilterForm } from "@/components/live-filter-form";
import { Panel } from "@/components/panel";
import { SegmentedControl } from "@/components/segmented-control";
import { StatusLine } from "@/components/status-line";
import { buttonVariants } from "@/components/ui/button";
import { hitClass } from "@/components/ui/control";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  AD_STATUSES,
  adAnalysis,
  ANALYSIS_LEVELS,
  analysisChoices,
  analysisQuery,
  type AnalysisFilters,
  type AnalysisRow,
  CARDS_PER_PAGE,
  FORMATS,
  parseAnalysisFilters,
  PERIODS,
  ROW_LIMIT,
  SORT_KEYS,
  type SortKey,
  sortRows,
} from "@/lib/ad-analysis";
import type { AdStatus } from "@/lib/ad-preview";
import { BULK_MAX, type ChangeAccess } from "@/lib/ad-changes";
import { type AdScoreView, scoreRules, scoresFor } from "@/lib/ad-scores";
import { type Basis, LANES, type Lane, quadrantScale, SHORTCUTS, type Shortcut } from "@/lib/ad-verdict";
import { syncWindow } from "@/lib/ads-sync";
import { listViews } from "@/lib/analysis-views";
import { withoutQueryValues } from "@/lib/db";
import type { LeadsUnread } from "@/lib/lead-access";
import { CampaignChat } from "../../campaigns/[id]/chat-panel";
import { chip, LaneBadge, standsStill } from "../analysis-parts";
import { detailsHref } from "../links";
import { AnalysisTable } from "./analysis-table";
import { SavedViews } from "./saved-views";

type Params = Record<string, string | string[] | undefined>;
type Account = { id: string; timeZone: string; currency: string };
type Translate = Awaited<ReturnType<typeof getTranslations<"adAccount.analysis">>>;
type Money = (value: number) => string;

const pageButton = buttonVariants({ variant: "secondary", size: "sm" });
// A page that does not exist is drawn like a disabled button: present, plainly off.
const pageButtonOff = cn(pageButton, "pointer-events-none text-disabled shadow-[inset_0_0_0_1px_var(--border)]");

/**
 * The ad account's analysis (feature 020, phase B): filters in the URL, then the decision (basis, the four verdict
 * lanes with their top rows), the spend-vs-CPL quadrant, the rows as a sortable table or as cards, and the breakdown of
 * what the filters name. Only for tracked accounts.
 */
export async function Analysis({ account, params, access, storedSince, syncedAt }: { account: Account; params: Params; access: ChangeAccess; storedSince: string | null; syncedAt: Date | null }) {
  const { since: windowSince, until: today } = syncWindow(account.timeZone);
  const [choices, views, rules, t, all, format] = await Promise.all([analysisChoices(account.id), listViews(), scoreRules(), getTranslations("adAccount.analysis"), getTranslations(), getFormatter()]);
  const f = parseAnalysisFilters(params, today, choices.owned);
  const data = await withoutQueryValues(adAnalysis(account, f, rules));

  const query = analysisQuery(f);
  const href = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(change)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    return detailsHref(account.id, next);
  };
  const money: Money = (v) => format.number(v, { style: "currency", currency: account.currency });
  const day = (iso: string) => format.dateTime(new Date(`${iso}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const range = f.period.since === f.period.until ? day(f.period.since) : `${day(f.period.since)} – ${day(f.period.until)}`;
  const levelWord = (n: number) => t("levelWord", { level: f.level, count: n });

  const campaignName = new Map(choices.campaigns.map((c) => [c.id, c.name]));
  const adsetName = new Map(choices.adsets.map((a) => [a.id, a.name]));
  const adsets = f.campaign ? choices.adsets.filter((a) => a.campaignId === f.campaign) : choices.adsets;
  const more = Boolean(f.status || f.format || f.lane || f.leads || f.minSpend !== null || f.maxCpl !== null || f.q);

  // Active filters as removable chips (FR-101); period, level and view are always set, so they are not chips.
  type Chip = { key: string; text: string; remove: Record<string, string | null> };
  const candidates: (Chip | false | null | "")[] = [
    f.campaign && { key: "campaign", text: t("chips.campaign", { name: campaignName.get(f.campaign) ?? f.campaign }), remove: { campaign: null, adset: null } },
    f.adset && { key: "adset", text: t("chips.adset", { name: adsetName.get(f.adset) ?? f.adset }), remove: { adset: null } },
    f.status && { key: "status", text: t("chips.status", { value: t(`filters.statuses.${f.status}`) }), remove: { status: null } },
    f.format && { key: "format", text: t("chips.format", { value: t(`filters.formats.${f.format}`) }), remove: { format: null } },
    f.lane && { key: "lane", text: t("chips.lane", { value: t(`lanes.${f.lane}`) }), remove: { lane: null } },
    f.leads && { key: "leads", text: t(f.leads === "yes" ? "filters.withLeads" : "filters.withoutLeads"), remove: { leads: null } },
    f.minSpend !== null && { key: "minSpend", text: t("chips.minSpend", { value: money(f.minSpend) }), remove: { minSpend: null } },
    f.maxCpl !== null && { key: "maxCpl", text: t("chips.maxCpl", { value: money(f.maxCpl) }), remove: { maxCpl: null } },
    f.tired && { key: "tired", text: t("chips.tired"), remove: { tired: null } },
    f.q && { key: "q", text: t("chips.q", { value: f.q }), remove: { q: null } },
  ];
  const chips = candidates.filter((c): c is Chip => Boolean(c));
  const cleared = clearedFilters(f);
  const sorted = (q: URLSearchParams) => {
    q.sort();
    return q.toString();
  };
  const shortcutQuery = (key: Shortcut) => {
    const next = analysisQuery(cleared);
    for (const [k, v] of Object.entries(SHORTCUTS[key])) next.set(k, v);
    return next;
  };
  const current = sorted(analysisQuery(f));
  const shortcutOn = (key: Shortcut) => sorted(shortcutQuery(key)) === current;

  // FR-103: days older than the sync window are final; days before the first of those read without a break may be missing.
  const oldest = storedSince && storedSince < windowSince ? storedSince : windowSince;

  const shown = data.rows.slice(0, ROW_LIMIT);
  const pages = Math.max(1, Math.ceil(data.rows.length / CARDS_PER_PAGE));
  const page = Math.min(f.page, pages);
  const cards = f.view === "cards" ? data.rows.slice((page - 1) * CARDS_PER_PAGE, page * CARDS_PER_PAGE) : [];
  const scores = cards.length ? await scoresFor(cards.map((r) => r.key)) : new Map<string, AdScoreView>();
  const sortHrefs = Object.fromEntries(
    SORT_KEYS.map((key) => {
      const next = f.sort === key ? (f.dir === "asc" ? "desc" : "asc") : key === "name" ? "asc" : "desc";
      return [key, href({ sort: key === "spend" ? null : key, dir: next === "asc" ? "asc" : null })];
    }),
  ) as Record<SortKey, string>;

  // FR-109: the breakdown of what the filters name: an ad set, else a campaign, else the one ad listed, else the account.
  const object =
    f.adset !== null
      ? { level: "adset" as const, id: f.adset, name: t("breakdown.adset", { name: adsetName.get(f.adset) ?? f.adset }) }
      : f.campaign !== null
        ? { level: "campaign" as const, id: f.campaign, name: t("breakdown.campaign", { name: campaignName.get(f.campaign) ?? f.campaign }) }
        : f.level === "ad" && data.rows.length === 1
          ? { level: "ad" as const, id: data.rows[0].key, name: t("breakdown.ad", { name: data.rows[0].name }) }
          : { level: "account" as const, id: null, name: t("breakdown.account") };

  // A number or search filter that is set carries the same mark as a set Select: ink boundary, value in 500 (§5).
  const activeField = (on: boolean) => cn(on && "font-medium shadow-[inset_0_0_0_1px_var(--foreground)]");
  const moreSet = [f.status, f.format, f.lane, f.leads, f.minSpend !== null, f.maxCpl !== null, f.q].filter(Boolean).length;

  return (
    <section aria-labelledby="analysis-title" className="group/live grid gap-10">
      <div className="grid gap-5">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="grid gap-1">
            <h2 id="analysis-title" className="text-base font-medium">
              {t("title")}
            </h2>
            <p className="max-w-prose text-sm text-text-secondary">{t("intro", { range })}</p>
          </div>
          {f.campaign && <CampaignChat key={f.campaign} campaignId={f.campaign} name={campaignName.get(f.campaign) ?? f.campaign} period={f.period} />}
        </div>

        <FilterBar
          chips={chips.map((c) => ({
            key: c.key,
            // Names and searches can run long: the chip stays one line; the control above shows the whole value.
            label: <span className="max-w-64 truncate">{c.text}</span>,
            removeHref: href(c.remove),
            removeLabel: c.text,
          }))}
          clearHref={detailsHref(account.id, analysisQuery(cleared))}
        >
          <LiveFilterForm keep={["account", "tired", "sort", "dir", "view"]} aria-label={t("filters.label")} className="flex flex-wrap items-end gap-3">
            <Field label={t("filters.period")} id="analysis-period" className="@md/main:w-48">
              <Select id="analysis-period" name="period" defaultValue={f.preset} allValue="30d" options={PERIODS.map((p) => ({ value: p, label: t(`filters.presets.${p}`) }))} />
            </Field>
            {f.preset === "custom" && (
              <>
                <DateField id="analysis-since" name="since" label={t("filters.since")} defaultValue={f.period.since} max={today} invalid={f.rangeInvalid} describedBy="analysis-range-help" className="w-full @md/main:w-44" />
                <DateField id="analysis-until" name="until" label={t("filters.until")} defaultValue={f.period.until} max={today} invalid={f.rangeInvalid} describedBy="analysis-range-help" className="w-full @md/main:w-44" />
                <p id="analysis-range-help" className={cn("max-w-prose basis-full text-xs", f.rangeInvalid ? "text-destructive" : "text-muted-foreground")}>
                  {f.rangeInvalid ? t("filters.rangeInvalid") : t("filters.rangeHelp")}
                </p>
              </>
            )}
            {/* On a phone everything after the period folds behind "Filtry (n)", so the lanes start on the first screen. */}
            <FilterMore active={[f.campaign, f.adset].filter(Boolean).length + moreSet}>
              <Field label={t("filters.level")} id="analysis-level" className="@md/main:w-40">
                <Select id="analysis-level" name="level" defaultValue={f.level} allValue="ad" options={ANALYSIS_LEVELS.map((l) => ({ value: l, label: t(`filters.levels.${l}`) }))} />
              </Field>
              <Field label={t("filters.campaign")} id="analysis-campaign" className="@md/main:w-60">
                <Combobox id="analysis-campaign" name="campaign" defaultValue={f.campaign ?? ""} markActive options={[{ value: "", label: t("filters.anyCampaign") }, ...choices.campaigns.map((c) => ({ value: c.id, label: c.name }))]} />
              </Field>
              <Field label={t("filters.adset")} id="analysis-adset" className="@md/main:w-60">
                <Combobox id="analysis-adset" name="adset" defaultValue={f.adset ?? ""} markActive options={[{ value: "", label: t("filters.anyAdset") }, ...adsets.map((a) => ({ value: a.id, label: a.name }))]} />
              </Field>
              <details open={more} className="w-full basis-full">
                <summary className="w-fit cursor-pointer text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">{t("filters.more")}</summary>
                <div className="flex flex-wrap items-end gap-3 pt-3">
                  <Field label={t("filters.status")} id="analysis-status" className="@md/main:w-44">
                    <Select
                      id="analysis-status"
                      name="status"
                      defaultValue={f.status ?? ""}
                      markActive
                      options={[{ value: "", label: t("filters.anyStatus") }, ...AD_STATUSES.map((s) => ({ value: s, label: t(`filters.statuses.${s}`) }))]}
                    />
                  </Field>
                  <Field label={t("filters.format")} id="analysis-format" className="@md/main:w-44">
                    <Select id="analysis-format" name="format" defaultValue={f.format ?? ""} markActive options={[{ value: "", label: t("filters.anyFormat") }, ...FORMATS.map((s) => ({ value: s, label: t(`filters.formats.${s}`) }))]} />
                  </Field>
                  <Field label={t("filters.lane")} id="analysis-lane" className="@md/main:w-44">
                    <Select id="analysis-lane" name="lane" defaultValue={f.lane ?? ""} markActive options={[{ value: "", label: t("filters.anyLane") }, ...LANES.map((l) => ({ value: l, label: t(`lanes.${l}`) }))]} />
                  </Field>
                  <Field label={t("filters.leads")} id="analysis-leads" className="@md/main:w-52">
                    <Select
                      id="analysis-leads"
                      name="leads"
                      defaultValue={f.leads ?? ""}
                      markActive
                      options={[
                        { value: "", label: t("filters.anyLeads") },
                        { value: "yes", label: t("filters.withLeads") },
                        { value: "no", label: t("filters.withoutLeads") },
                      ]}
                    />
                  </Field>
                  <Field label={t("filters.minSpend", { currency: account.currency })} id="analysis-min-spend" className="@md/main:w-44">
                    <Input id="analysis-min-spend" name="minSpend" type="number" min={0} step="any" inputMode="decimal" defaultValue={f.minSpend ?? ""} className={cn("figure", activeField(f.minSpend !== null))} />
                  </Field>
                  <Field label={t("filters.maxCpl", { currency: account.currency })} id="analysis-max-cpl" className="@md/main:w-44">
                    <Input id="analysis-max-cpl" name="maxCpl" type="number" min={0} step="any" inputMode="decimal" defaultValue={f.maxCpl ?? ""} className={cn("figure", activeField(f.maxCpl !== null))} />
                  </Field>
                  <Field label={t("filters.q")} id="analysis-q" className="@md/main:w-64">
                    <Input id="analysis-q" name="q" type="search" maxLength={200} defaultValue={f.q ?? ""} className={activeField(Boolean(f.q))} />
                  </Field>
                </div>
              </details>
            </FilterMore>
          </LiveFilterForm>
        </FilterBar>

        <div className="grid gap-3">
          <div role="group" aria-label={t("shortcuts.label")} className="flex flex-wrap items-center gap-x-2 gap-y-3">
            <span className="me-1 text-xs text-muted-foreground">{t("shortcuts.label")}</span>
            {(Object.keys(SHORTCUTS) as Shortcut[]).map((key) => (
              <Link key={key} href={detailsHref(account.id, shortcutQuery(key))} scroll={false} aria-current={shortcutOn(key) ? "true" : undefined} className={chip(shortcutOn(key))}>
                {t(`shortcuts.${key}`)}
              </Link>
            ))}
          </div>
          <SavedViews accountId={account.id} views={views} query={query.toString()} />
        </div>

        {(f.period.since < windowSince || data.gap === "end") && (
          <StatusLine
            tone={f.period.since < oldest || data.gap === "end" ? "stale" : "ok"}
            className="max-w-3xl"
            items={[
              f.period.since < windowSince && t("window", { date: day(windowSince) }),
              data.gap === "end" && syncedAt && all("analysis.stored.ends", { time: format.dateTime(syncedAt, { dateStyle: "medium", timeStyle: "short", timeZone: account.timeZone }) }),
              f.period.since < oldest && (
                <>
                  {t("notStored", { date: day(oldest) })}{" "}
                  <Link href={`/accounts/${account.id}#backfill-title`} className={cn(hitClass, "underline underline-offset-4 hover:text-foreground")}>
                    {all("analysis.stored.fetch")}
                  </Link>
                </>
              ),
            ]}
          />
        )}
      </div>

      <div className="grid gap-10 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        <Decision t={t} f={f} lanes={data.lanes} basis={data.basis} whole={data.gap === null} ownLimits={data.basis.kind !== "campaign" && data.judged.some((r) => r.maxCpl !== null)} unread={data.unread} floor={{ spend: data.basis.cpl === null ? null : rules.minSpendMultiple * data.basis.cpl, leads: rules.minLeads }} money={money} href={href} levelWord={levelWord} />
        <Quadrant t={t} rows={data.judged} basis={data.basis} money={money} levelWord={levelWord} />

        <Panel
          variant="plain"
          headingLevel={3}
          aria-labelledby="analysis-results-title"
          title={<span id="analysis-results-title">{t(`results.titles.${f.level}`)}</span>}
          description={<span className="figure">{data.rows.length > ROW_LIMIT && f.view === "table" ? t("results.hidden", { shown: ROW_LIMIT, count: data.rows.length }) : levelWord(data.rows.length)}</span>}
          action={
            f.level === "ad" && (
              <SegmentedControl label={t("results.view")} value={f.view} items={(["table", "cards"] as const).map((v) => ({ value: v, label: t(`results.${v}`), href: href({ view: v === "cards" ? "cards" : null }) }))} />
            )
          }
          bodyClassName="grid gap-4"
        >
          {access !== "ok" && f.level === "ad" && <p className="text-xs text-muted-foreground">{t("results.noChanges")}</p>}
          {data.rows.length === 0 ? (
            <EmptyState compact headingLevel={3} className="px-0" title={t("results.empty.title")} description={t("results.empty.body")} />
          ) : f.view === "cards" ? (
            <>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-x-6 gap-y-8">
                {cards.map((r) => (
                  <AdCard key={r.key} row={r} score={scores.get(r.key)} money={money} labels={{ spend: all("ads.gallery.spend"), leads: all("ads.gallery.leads"), cpl: all("ads.gallery.cpl"), qualified: all("ads.gallery.qualified") }} count={(n) => format.number(n)} />
                ))}
              </ul>
              {pages > 1 && (
                <nav aria-label={all("ads.gallery.pagination.label")} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm text-text-secondary">
                  <span className="figure">{all("ads.gallery.pagination.status", { page, pages })}</span>
                  <div className="flex gap-2">
                    {page > 1 ? (
                      <Link href={href({ page: page > 2 ? String(page - 1) : null })} scroll={false} rel="prev" className={pageButton}>
                        {all("ads.gallery.pagination.previous")}
                      </Link>
                    ) : (
                      <span aria-disabled="true" className={pageButtonOff}>
                        {all("ads.gallery.pagination.previous")}
                      </span>
                    )}
                    {page < pages ? (
                      <Link href={href({ page: String(page + 1) })} scroll={false} rel="next" className={pageButton}>
                        {all("ads.gallery.pagination.next")}
                      </Link>
                    ) : (
                      <span aria-disabled="true" className={pageButtonOff}>
                        {all("ads.gallery.pagination.next")}
                      </span>
                    )}
                  </div>
                </nav>
              )}
            </>
          ) : (
            <AnalysisTable accountId={account.id} level={f.level} currency={account.currency} rows={shown} sort={f.sort} dir={f.dir} sortHrefs={sortHrefs} changeable={access === "ok" && f.level === "ad"} maxBulk={BULK_MAX} />
          )}
        </Panel>

        <Panel variant="plain" headingLevel={3} aria-labelledby="analysis-breakdown-title" title={<span id="analysis-breakdown-title">{t("breakdown.title")}</span>}>
          <BreakdownPanel
            key={`${object.level}:${object.id}:${f.period.since}:${f.period.until}`}
            account={account.id}
            level={object.level}
            object={object.id}
            since={f.period.since}
            until={f.period.until}
            currency={account.currency}
            intro={t("breakdown.intro", { object: object.name, range })}
          />
        </Panel>
      </div>
    </section>
  );
}

/** The filters without any narrowing: period, level, sort and view stay (shortcuts and "Clear filters" start here). */
function clearedFilters(f: AnalysisFilters): AnalysisFilters {
  return { ...f, campaign: null, adset: null, status: null, format: null, leads: null, minSpend: null, maxCpl: null, lane: null, tired: false, q: null, page: 1 };
}

/** A label over its control; full width on a phone, the given width from @md/main up. */
function Field({ label, id, className, children }: { label: string; id: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn("grid w-full min-w-0 gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

type LaneData = { lane: Lane; count: number; top: AnalysisRow[] };

/** One sentence for why a row sits in its lane (the first reason; amounts in the account currency). */
function reasonText(t: Translate, r: AnalysisRow, money: Money, change: (v: number, b: number) => string) {
  const first = r.verdict.reasons[0];
  if (!first) return r.leads === 0 ? t("reasons.noLeadsYet", { spend: money(r.spend) }) : null;
  switch (first.kind) {
    case "cpl":
    case "cpq":
      return t(`reasons.${first.kind}`, { value: money(first.value), base: money(first.base), change: change(first.value, first.base) });
    case "noLeads":
      return t("reasons.noLeads", { spend: money(first.spend) });
    case "noSpend":
      return t("reasons.noSpend", { leads: first.leads });
    case "otherGoal":
      return t("reasons.otherGoal");
    case "leadsUnread":
      return t("reasons.leadsUnread");
    case "changed":
      return t("reasons.changed");
    case "daysMissing":
      return t("reasons.daysMissing");
    case "learning":
      return first.minSpend === null ? t("reasons.noBasis") : t("reasons.learning", { spend: money(first.spend), leads: first.leads, minSpend: money(first.minSpend), minLeads: first.minLeads });
    default:
      return null;
  }
}

/** FR-104/FR-105: the basis in one line, then the four lanes with their counts and top rows; each lane filters the rows. */
async function Decision({
  t,
  f,
  lanes,
  basis,
  whole,
  ownLimits,
  unread,
  floor,
  money,
  href,
  levelWord,
}: {
  t: Translate;
  f: AnalysisFilters;
  lanes: LaneData[];
  basis: Basis;
  /** Every day of the period is there: else a missing basis is no sign of missing leads. */
  whole: boolean;
  /** Some rows are judged by their campaign's own maximum instead. */
  ownLimits: boolean;
  unread: LeadsUnread | null;
  floor: { spend: number | null; leads: number };
  money: Money;
  href: (change: Record<string, string | null>) => string;
  levelWord: (n: number) => string;
}) {
  const format = await getFormatter();
  const change = (v: number, b: number) => format.number(v / b - 1, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 });
  const link = (key: string) => (f.level === "ad" ? `/ads/${key}` : f.level === "campaign" ? `/campaigns/${key}` : null);
  return (
    <Panel variant="plain" headingLevel={3} aria-labelledby="analysis-decision-title" title={<span id="analysis-decision-title">{t("decision.title")}</span>} bodyClassName="grid gap-6">
      <div className="grid gap-1">
        {unread && <LeadsUnreadNote unread={unread} />}
        {(whole || basis.cpl !== null) && <p className="text-sm">{basis.cpl === null ? t("decision.basisNone") : t(({ campaign: "decision.basisCampaign", target: "decision.basisTarget", average: "decision.basisAverage" } as const)[basis.kind], { value: money(basis.cpl) })}</p>}
        {ownLimits && <p className="text-sm">{t("decision.ownLimits")}</p>}
        {floor.spend !== null && <p className="text-xs text-muted-foreground">{t("decision.floor", { spend: money(floor.spend), leads: floor.leads })}</p>}
      </div>
      {/* Four columns set apart by space; the lane the rows are filtered by carries the leading ink bar (§5). */}
      <ul className="grid gap-x-8 gap-y-10 @3xl/main:grid-cols-2 @5xl/main:grid-cols-4">
        {lanes.map(({ lane, count, top }) => {
          const current = f.lane === lane;
          return (
            <li key={lane} className={cn("grid content-start gap-3 ps-3", current && "shadow-[inset_2px_0_0_var(--foreground)]")}>
              <div className="grid gap-1">
                <Link href={href({ lane: current ? null : lane })} scroll={false} aria-current={current ? "true" : undefined} className="group grid w-fit gap-1">
                  <span className={cn("flex items-center gap-2 text-sm underline-offset-4 group-hover:text-foreground group-hover:underline", current ? "font-medium text-foreground" : "text-text-secondary")}>
                    <LaneMark lane={lane} />
                    {t(`lanes.${lane}`)}
                  </span>
                  <span className="figure text-2xl text-foreground">
                    <span aria-hidden>{count}</span>
                    <span className="sr-only">{levelWord(count)}</span>
                  </span>
                </Link>
                <p className="text-xs text-muted-foreground">{t(`laneHelp.${lane}`)}</p>
              </div>
              {top.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("decision.empty")}</p>
              ) : (
                <ol className="grid gap-4">
                  {top.map((r) => {
                    const to = link(r.key);
                    // The line above already compares CPL with the basis; the reason shows only what it adds.
                    const reason = r.verdict.reasons[0]?.kind === "cpl" ? null : reasonText(t, r, money, change);
                    return (
                      <li key={r.key} className="flex min-w-0 items-start gap-3">
                        {f.level === "ad" && <AdImage small adId={r.key} image={r.image} alt="" className="size-10 shrink-0 rounded-xs shadow-[inset_0_0_0_1px_var(--border)]" />}
                        <span className="grid min-w-0 flex-1 gap-0.5 text-xs">
                          {to ? (
                            <Link href={to} className="truncate text-sm font-medium underline-offset-4 hover:underline">
                              {r.name}
                            </Link>
                          ) : (
                            <span className="truncate text-sm font-medium">{r.name}</span>
                          )}
                          <span className="figure flex flex-wrap gap-x-3 text-text-secondary">
                            <span>{t("decision.cpl", { value: r.cpl === null ? "—" : money(r.cpl) })}</span>
                            {r.cpl !== null && (r.maxCpl ?? basis.cpl) !== null && <span>{t("decision.vsBasis", { change: change(r.cpl, (r.maxCpl ?? basis.cpl) as number) })}</span>}
                            <span>{t("decision.spend", { value: money(r.spend) })}</span>
                          </span>
                          {lane !== "unknown" && standsStill(r.status) && <span className="text-muted-foreground">{t("decision.off")}</span>}
                          {reason && <span className="line-clamp-2 text-muted-foreground">{reason}</span>}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
              {count > top.length && (
                <Link href={href({ lane })} scroll={false} className={cn(hitClass, "w-fit text-xs text-text-secondary underline-offset-4 hover:text-foreground hover:underline")}>
                  {t("decision.showAll", { count, lane: t(`lanes.${lane}`) })}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

// Lane marks: shape and colour (chart series tokens; scale takes series 1, the live colour), never colour alone. The
// lanes above the chart carry the same marks, so the lane list doubles as the chart's legend.
const MARK: Record<Exclude<Lane, "unknown">, { shape: ReactNode; fill: string }> = {
  scale: { shape: <circle r="5" />, fill: "fill-chart-1" },
  watch: { shape: <rect x="-4.5" y="-4.5" width="9" height="9" />, fill: "fill-chart-4" },
  stop: { shape: <path d="M0 -6 L6 5 L-6 5 Z" />, fill: "fill-chart-5" },
};

/** A lane's mark at legend size; "not enough data" is not drawn in the chart, so it is an empty square. */
function LaneMark({ lane }: { lane: Lane }) {
  if (lane === "unknown") return <span aria-hidden className="size-2.5 shrink-0 shadow-[inset_0_0_0_1px_var(--muted-foreground)]" />;
  return (
    <svg aria-hidden width="12" height="12" viewBox="-6 -6 12 12" className={cn("shrink-0", MARK[lane].fill)}>
      {MARK[lane].shape}
    </svg>
  );
}

/** FR-106: spend against CPL for every judged row, the basis as a dashed line, and the same data as a list. */
async function Quadrant({ t, rows, basis, money, levelWord }: { t: Translate; rows: AnalysisRow[]; basis: Basis; money: Money; levelWord: (n: number) => string }) {
  // At most the 200 judged rows with the most spend: a chart (and its list) of thousands of marks reads as noise.
  const judged = sortRows(
    rows.filter((r) => r.verdict.lane !== "unknown"),
    "spend",
    "desc",
  );
  const scale = quadrantScale(
    judged.slice(0, ROW_LIMIT).map((r) => ({ key: r.key, spend: r.spend, cpl: r.cpl, lane: r.verdict.lane })),
    basis.cpl,
  );
  const name = new Map(rows.map((r) => [r.key, r.name]));
  const pct = (v: number) => `${(v * 100).toFixed(2)}%`;
  const noLeads = scale.points.some((p) => p.y === null);
  return (
    <Panel
      variant="plain"
      headingLevel={3}
      aria-labelledby="analysis-quadrant-title"
      title={<span id="analysis-quadrant-title">{t("quadrant.title")}</span>}
      description={
        <>
          {t("quadrant.description", { count: scale.points.length, rows: levelWord(scale.points.length) })}
          {judged.length > ROW_LIMIT && ` ${t("quadrant.capped", { shown: ROW_LIMIT, count: judged.length })}`}
        </>
      }
    >
      {scale.points.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("quadrant.empty")}</p>
      ) : (
        <figure className="grid gap-3">
          <div className={cn("pr-3 pb-6 pl-16", noLeads ? "pt-8" : "pt-3")}>
            <div className="relative h-44 @xl/main:h-56">
              <svg role="img" aria-labelledby="analysis-quadrant-title" className="absolute inset-0 size-full overflow-visible">
                {/* Hairlines only at the labelled values; the zero line is the ink baseline. */}
                {[0.5, 1].map((g) => (
                  <line key={g} x1="0" x2="100%" y1={pct(1 - g)} y2={pct(1 - g)} className="stroke-border" />
                ))}
                <line x1="0" x2="100%" y1="100%" y2="100%" className="stroke-foreground" />
                <line x1="0" x2="0" y1="0" y2="100%" className="stroke-border" />
                {scale.target !== null && <line x1="0" x2="100%" y1={pct(1 - scale.target)} y2={pct(1 - scale.target)} className="stroke-muted-foreground" strokeWidth="1.5" strokeDasharray="6 4" />}
                {scale.points.map((p) => {
                  const mark = MARK[p.lane as Exclude<Lane, "unknown">];
                  return (
                    <svg key={p.key} x={pct(p.x)} y={p.y === null ? "-18" : pct(1 - p.y)} overflow="visible" className={cn(mark.fill, "stroke-background")} strokeWidth="1">
                      <title>{t("quadrant.item", { name: name.get(p.key) ?? p.key, lane: t(`lanes.${p.lane}`), spend: money(p.spend), cpl: p.cpl === null ? t("quadrant.noLeads") : money(p.cpl) })}</title>
                      {mark.shape}
                    </svg>
                  );
                })}
              </svg>
              {([1, 0.5, 0] as const).map((v) => (
                <span key={`y${v}`} aria-hidden className="figure absolute right-full mr-2 -translate-y-1/2 text-xs whitespace-nowrap text-muted-foreground" style={{ top: pct(1 - v) }}>
                  {money(scale.maxCpl * v)}
                </span>
              ))}
              {noLeads && (
                <span aria-hidden className="absolute right-full mr-2 -translate-y-1/2 text-xs whitespace-nowrap text-muted-foreground" style={{ top: "-18px" }}>
                  {t("quadrant.noLeads")}
                </span>
              )}
              {([0.5, 1] as const).map((v) => (
                <span key={`x${v}`} aria-hidden className={cn("figure absolute top-full mt-1 text-xs whitespace-nowrap text-muted-foreground", v === 1 ? "right-0" : "-translate-x-1/2")} style={v === 1 ? undefined : { left: pct(v) }}>
                  {money(scale.maxSpend * v)}
                </span>
              ))}
              <span aria-hidden className="absolute top-full left-0 mt-1 text-xs text-muted-foreground">
                {t("quadrant.spend")}
              </span>
              {scale.target !== null && basis.cpl !== null && (
                <span aria-hidden className="figure absolute left-1 mb-0.5 -translate-y-full bg-background px-1 text-xs text-text-secondary" style={{ top: pct(1 - scale.target) }}>
                  {t("quadrant.basis", { value: money(basis.cpl) })}
                </span>
              )}
            </div>
          </div>
          <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
            {(Object.keys(MARK) as (keyof typeof MARK)[]).map((lane) => (
              <span key={lane} className="inline-flex items-center gap-1.5">
                <LaneMark lane={lane} />
                {t(`lanes.${lane}`)}
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5">
              <svg aria-hidden width="16" height="2" className="stroke-muted-foreground">
                <line x1="0" x2="16" y1="1" y2="1" strokeWidth="1.5" strokeDasharray="4 2" />
              </svg>
              {t("quadrant.basisLegend")}
            </span>
          </figcaption>
          <details>
            <summary className="w-fit cursor-pointer text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">{t("quadrant.list")}</summary>
            <ul className="figure mt-2 grid gap-1 text-xs text-text-secondary">
              {scale.points.map((p) => (
                <li key={p.key}>{t("quadrant.item", { name: name.get(p.key) ?? p.key, lane: t(`lanes.${p.lane}`), spend: money(p.spend), cpl: p.cpl === null ? t("quadrant.noLeads") : money(p.cpl) })}</li>
              ))}
            </ul>
          </details>
        </figure>
      )}
    </Panel>
  );
}

/** An ad as a card (feature 008): its picture, status, the stored 012 badges and the analysis verdict. */
function AdCard({
  row: r,
  score,
  money,
  labels,
  count,
}: {
  row: AnalysisRow;
  score: AdScoreView | undefined;
  money: Money;
  labels: Record<"spend" | "leads" | "cpl" | "qualified", string>;
  count: (n: number) => string;
}) {
  return (
    // The score badges explain themselves on focus, so they sit next to the link, not inside it. The whole item takes
    // the hover fill while the pointer is on the link.
    <li className="-m-2 grid content-start gap-3 p-2 has-[a:hover]:bg-accent">
      <Link href={`/ads/${r.key}`} className="group grid content-start gap-2">
        <AdImage adId={r.key} image={r.image} alt="" className="aspect-square w-full outline -outline-offset-1 outline-border" />
        <span className="grid min-w-0 gap-0.5">
          <span className="line-clamp-2 text-sm font-medium break-words underline-offset-4 group-hover:underline">{r.name}</span>
          {r.parent && <span className="truncate text-xs text-muted-foreground">{r.parent}</span>}
        </span>
      </Link>
      <span className="flex flex-wrap gap-1.5">
        <LaneBadge verdict={r.verdict} off={standsStill(r.status)} />
        <AdStatusBadge status={r.status as AdStatus | null} />
        {/* The lane already says "not enough data" for this period; the 012 badge would repeat the same words. */}
        <AdScoreBadges score={score?.badge === "learning" ? { ...score, badge: "neutral" } : score} className="contents" />
      </span>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        {(
          [
            ["spend", money(r.spend)],
            ["leads", count(r.leads)],
            ["cpl", r.cpl === null ? "—" : money(r.cpl)],
            ["qualified", count(r.qualified)],
          ] as const
        ).map(([key, value]) => (
          <div key={key} className="grid min-w-0">
            <dt className="text-xs text-muted-foreground">{labels[key]}</dt>
            <dd className="figure truncate">
              <FigureValue value={value} />
            </dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

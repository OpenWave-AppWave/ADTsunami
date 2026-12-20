import { X } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "cn";
import { AdImage, AdStatusBadge } from "@/components/ad-parts";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { BreakdownPanel } from "@/components/breakdown-panel";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { BULK_PAUSE_MAX, type ChangeAccess } from "@/lib/ad-changes";
import { type AdScoreView, scoreRules, scoresFor } from "@/lib/ad-scores";
import { type Basis, LANES, type Lane, quadrantScale, SHORTCUTS, type Shortcut } from "@/lib/ad-verdict";
import { syncWindow } from "@/lib/ads-sync";
import { listViews } from "@/lib/analysis-views";
import { withoutQueryValues } from "@/lib/db";
import { AnalysisTable } from "./analysis-table";
import { chip, LANE_STYLE, LaneBadge } from "./analysis-parts";
import { SavedViews } from "./saved-views";

type Params = Record<string, string | string[] | undefined>;
type Account = { id: string; timeZone: string; currency: string };
type Translate = Awaited<ReturnType<typeof getTranslations<"adAccount.analysis">>>;
type Money = (value: number) => string;

/**
 * The ad account's analysis (feature 020, phase B): filters in the URL, then the decision (basis, the four verdict
 * lanes with their top rows), the spend-vs-CPL quadrant, the rows as a sortable table or as cards, and the breakdown of
 * what the filters name. Only for tracked accounts.
 */
export async function Analysis({ account, params, access, fetchedSince }: { account: Account; params: Params; access: ChangeAccess; fetchedSince: string | null }) {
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
    return next.size ? `/accounts/${account.id}?${next}` : `/accounts/${account.id}`;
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

  // FR-103: days older than the sync window are final; days before the oldest stored one may be missing.
  const oldest = fetchedSince && fetchedSince < windowSince ? fetchedSince : windowSince;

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

  return (
    <section aria-labelledby="analysis-title" className="group/live grid gap-4">
      <div className="grid gap-1">
        <h2 id="analysis-title" className="text-base font-semibold">
          {t("title")}
        </h2>
        <p className="text-sm text-text-secondary">{t("intro", { range })}</p>
      </div>

      <div className="glass-dense grid gap-3 rounded-lg p-4">
        <LiveFilterForm keep={["tired", "sort", "dir", "view"]} aria-label={t("filters.label")} className="grid gap-3">
          <div className="grid grid-cols-2 items-end gap-3 @4xl/main:grid-cols-4">
            <Field label={t("filters.period")} id="analysis-period">
              <NativeSelect id="analysis-period" name="period" defaultValue={f.preset}>
                {PERIODS.map((p) => (
                  <option key={p} value={p}>
                    {t(`filters.presets.${p}`)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label={t("filters.level")} id="analysis-level">
              <NativeSelect id="analysis-level" name="level" defaultValue={f.level}>
                {ANALYSIS_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {t(`filters.levels.${l}`)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label={t("filters.campaign")} id="analysis-campaign">
              <NativeSelect id="analysis-campaign" name="campaign" defaultValue={f.campaign ?? ""} className={cn(f.campaign && "border-brand-ink")}>
                <option value="">{t("filters.anyCampaign")}</option>
                {choices.campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label={t("filters.adset")} id="analysis-adset">
              <NativeSelect id="analysis-adset" name="adset" defaultValue={f.adset ?? ""} className={cn(f.adset && "border-brand-ink")}>
                <option value="">{t("filters.anyAdset")}</option>
                {adsets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {f.preset === "custom" && (
              <>
                <Field label={t("filters.since")} id="analysis-since">
                  <Input id="analysis-since" type="date" name="since" defaultValue={f.period.since} max={today} aria-invalid={f.rangeInvalid || undefined} aria-describedby="analysis-range-help" />
                </Field>
                <Field label={t("filters.until")} id="analysis-until">
                  <Input id="analysis-until" type="date" name="until" defaultValue={f.period.until} max={today} aria-invalid={f.rangeInvalid || undefined} aria-describedby="analysis-range-help" />
                </Field>
              </>
            )}
          </div>
          {f.preset === "custom" && (
            <p id="analysis-range-help" className={cn("text-xs", f.rangeInvalid ? "text-destructive" : "text-muted-foreground")}>
              {f.rangeInvalid ? t("filters.rangeInvalid") : t("filters.rangeHelp")}
            </p>
          )}
          <details open={more} className="group/more">
            <summary className="w-fit cursor-pointer rounded-sm text-sm font-medium text-text-secondary outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">{t("filters.more")}</summary>
            <div className="grid grid-cols-2 items-end gap-3 pt-3 @4xl/main:grid-cols-4">
              <Field label={t("filters.status")} id="analysis-status">
                <NativeSelect id="analysis-status" name="status" defaultValue={f.status ?? ""} className={cn(f.status && "border-brand-ink")}>
                  <option value="">{t("filters.anyStatus")}</option>
                  {AD_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {t(`filters.statuses.${s}`)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label={t("filters.format")} id="analysis-format">
                <NativeSelect id="analysis-format" name="format" defaultValue={f.format ?? ""} className={cn(f.format && "border-brand-ink")}>
                  <option value="">{t("filters.anyFormat")}</option>
                  {FORMATS.map((s) => (
                    <option key={s} value={s}>
                      {t(`filters.formats.${s}`)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label={t("filters.lane")} id="analysis-lane">
                <NativeSelect id="analysis-lane" name="lane" defaultValue={f.lane ?? ""} className={cn(f.lane && "border-brand-ink")}>
                  <option value="">{t("filters.anyLane")}</option>
                  {LANES.map((l) => (
                    <option key={l} value={l}>
                      {t(`lanes.${l}`)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label={t("filters.leads")} id="analysis-leads">
                <NativeSelect id="analysis-leads" name="leads" defaultValue={f.leads ?? ""} className={cn(f.leads && "border-brand-ink")}>
                  <option value="">{t("filters.anyLeads")}</option>
                  <option value="yes">{t("filters.withLeads")}</option>
                  <option value="no">{t("filters.withoutLeads")}</option>
                </NativeSelect>
              </Field>
              <Field label={t("filters.minSpend", { currency: account.currency })} id="analysis-min-spend">
                <Input id="analysis-min-spend" name="minSpend" type="number" min={0} step="any" inputMode="decimal" defaultValue={f.minSpend ?? ""} className={cn(f.minSpend !== null && "border-brand-ink")} />
              </Field>
              <Field label={t("filters.maxCpl", { currency: account.currency })} id="analysis-max-cpl">
                <Input id="analysis-max-cpl" name="maxCpl" type="number" min={0} step="any" inputMode="decimal" defaultValue={f.maxCpl ?? ""} className={cn(f.maxCpl !== null && "border-brand-ink")} />
              </Field>
              <Field label={t("filters.q")} id="analysis-q">
                <Input id="analysis-q" name="q" type="search" maxLength={200} defaultValue={f.q ?? ""} className={cn(f.q && "border-brand-ink")} />
              </Field>
            </div>
          </details>
        </LiveFilterForm>

        {chips.length > 0 && (
          <div role="group" aria-label={t("chips.label")} className="flex flex-wrap items-center gap-1.5">
            {chips.map((c) => (
              <Link key={c.key} href={href(c.remove)} scroll={false} aria-label={t("chips.remove", { filter: c.text })} className={chip(true)}>
                <span className="truncate">{c.text}</span>
                <X aria-hidden className="size-3 shrink-0" />
              </Link>
            ))}
            <Link href={`/accounts/${account.id}?${analysisQuery(cleared)}`} scroll={false} className="px-1 text-xs font-medium text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
              {t("chips.clear")}
            </Link>
          </div>
        )}
        <div className="grid gap-2 border-t border-border pt-3">
          <div role="group" aria-label={t("shortcuts.label")} className="flex flex-wrap items-center gap-1.5">
            <span className="me-1 text-xs text-muted-foreground">{t("shortcuts.label")}</span>
            {(Object.keys(SHORTCUTS) as Shortcut[]).map((key) => (
              <Link key={key} href={`/accounts/${account.id}?${shortcutQuery(key)}`} scroll={false} aria-current={shortcutOn(key) ? "true" : undefined} className={chip(shortcutOn(key))}>
                {t(`shortcuts.${key}`)}
              </Link>
            ))}
          </div>
          <SavedViews accountId={account.id} views={views} query={query.toString()} />
        </div>
        {f.period.since < windowSince && (
          <p className="text-xs text-text-secondary">
            {t("window", { date: day(windowSince) })}
            {f.period.since < oldest && ` ${t("notStored", { date: day(oldest) })}`}
          </p>
        )}
      </div>

      <div className="grid gap-4 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        <Decision t={t} f={f} lanes={data.lanes} basis={data.basis} floor={{ spend: data.basis.cpl === null ? null : rules.minSpendMultiple * data.basis.cpl, leads: rules.minLeads }} money={money} href={href} levelWord={levelWord} />
        <Quadrant t={t} rows={data.judged} basis={data.basis} money={money} levelWord={levelWord} />

        <section aria-labelledby="analysis-results-title" className="glass-dense grid gap-3 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid gap-0.5">
              <h3 id="analysis-results-title" className="text-base font-semibold">
                {t(`results.titles.${f.level}`)}
              </h3>
              <p className="text-xs text-text-secondary">
                {data.rows.length > ROW_LIMIT && f.view === "table" ? t("results.hidden", { shown: ROW_LIMIT, count: data.rows.length }) : levelWord(data.rows.length)}
              </p>
            </div>
            {f.level === "ad" && (
              <nav aria-label={t("results.view")} className="flex rounded-md border border-border p-0.5">
                {(["table", "cards"] as const).map((v) => (
                  <Link
                    key={v}
                    href={href({ view: v === "cards" ? "cards" : null })}
                    scroll={false}
                    aria-current={f.view === v ? "page" : undefined}
                    className={cn("rounded-sm px-3 py-1 text-xs font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50", f.view === v ? "bg-primary text-primary-foreground" : "text-text-secondary hover:bg-accent hover:text-foreground")}
                  >
                    {t(`results.${v}`)}
                  </Link>
                ))}
              </nav>
            )}
          </div>
          {access !== "ok" && f.level === "ad" && <p className="text-xs text-text-secondary">{t("results.noChanges")}</p>}
          {data.rows.length === 0 ? (
            <EmptyState compact headingLevel={3} title={t("results.empty.title")} description={t("results.empty.body")} />
          ) : f.view === "cards" ? (
            <>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-4">
                {cards.map((r) => (
                  <AdCard key={r.key} row={r} score={scores.get(r.key)} money={money} labels={{ spend: all("ads.gallery.spend"), leads: all("ads.gallery.leads"), cpl: all("ads.gallery.cpl"), qualified: all("ads.gallery.qualified") }} count={(n) => format.number(n)} />
                ))}
              </ul>
              {pages > 1 && (
                <nav aria-label={all("ads.gallery.pagination.label")} className="flex flex-wrap items-center justify-between gap-3 text-sm text-text-secondary">
                  <span>{all("ads.gallery.pagination.status", { page, pages })}</span>
                  <div className="flex gap-2">
                    {page > 1 && (
                      <Link href={href({ page: page > 2 ? String(page - 1) : null })} scroll={false} rel="prev" className={buttonVariants({ variant: "outline", size: "sm" })}>
                        {all("ads.gallery.pagination.previous")}
                      </Link>
                    )}
                    {page < pages && (
                      <Link href={href({ page: String(page + 1) })} scroll={false} rel="next" className={buttonVariants({ variant: "outline", size: "sm" })}>
                        {all("ads.gallery.pagination.next")}
                      </Link>
                    )}
                  </div>
                </nav>
              )}
            </>
          ) : (
            <AnalysisTable accountId={account.id} level={f.level} currency={account.currency} rows={shown} sort={f.sort} dir={f.dir} sortHrefs={sortHrefs} changeable={access === "ok" && f.level === "ad"} maxBulk={BULK_PAUSE_MAX} />
          )}
        </section>

        <section aria-labelledby="analysis-breakdown-title" className="glass-dense grid gap-3 rounded-lg p-5">
          <h3 id="analysis-breakdown-title" className="text-base font-semibold">
            {t("breakdown.title")}
          </h3>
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
        </section>
      </div>
    </section>
  );
}

/** The filters without any narrowing: period, level, sort and view stay (shortcuts and "Clear filters" start here). */
function clearedFilters(f: AnalysisFilters): AnalysisFilters {
  return { ...f, campaign: null, adset: null, status: null, format: null, leads: null, minSpend: null, maxCpl: null, lane: null, tired: false, q: null, page: 1 };
}

function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5">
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
  floor,
  money,
  href,
  levelWord,
}: {
  t: Translate;
  f: AnalysisFilters;
  lanes: LaneData[];
  basis: Basis;
  floor: { spend: number | null; leads: number };
  money: Money;
  href: (change: Record<string, string | null>) => string;
  levelWord: (n: number) => string;
}) {
  const format = await getFormatter();
  const change = (v: number, b: number) => format.number(v / b - 1, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 });
  const link = (key: string) => (f.level === "ad" ? `/ads/${key}` : f.level === "campaign" ? `/campaigns/${key}` : null);
  return (
    <section aria-labelledby="analysis-decision-title" className="glass-dense grid gap-4 rounded-lg p-5">
      <div className="grid gap-1">
        <h3 id="analysis-decision-title" className="text-base font-semibold">
          {t("decision.title")}
        </h3>
        <p className="text-sm">{basis.cpl === null ? t("decision.basisNone") : t(basis.kind === "target" ? "decision.basisTarget" : "decision.basisAverage", { value: money(basis.cpl) })}</p>
        {floor.spend !== null && <p className="text-xs text-text-secondary">{t("decision.floor", { spend: money(floor.spend), leads: floor.leads })}</p>}
      </div>
      <ul className="grid gap-3 @3xl/main:grid-cols-2 @5xl/main:grid-cols-4">
        {lanes.map(({ lane, count, top }) => {
          const { icon: Icon } = LANE_STYLE[lane];
          const current = f.lane === lane;
          return (
            <li key={lane} className={cn("grid content-start gap-2 rounded-lg border p-3", current ? "border-brand-ink" : "border-border")}>
              <Link href={href({ lane: current ? null : lane })} scroll={false} aria-current={current ? "true" : undefined} className="group flex items-center justify-between gap-2 rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                <span className="flex items-center gap-2 text-sm font-semibold group-hover:underline">
                  <Icon aria-hidden className={cn("size-4", lane === "scale" ? "text-success" : lane === "stop" ? "text-destructive" : lane === "watch" ? "text-info" : "text-muted-foreground")} />
                  {t(`lanes.${lane}`)}
                </span>
                <span className="text-sm font-semibold tabular-nums">
                  <span aria-hidden>{count}</span>
                  <span className="sr-only">{levelWord(count)}</span>
                </span>
              </Link>
              <p className="text-xs text-text-secondary">{t(`laneHelp.${lane}`)}</p>
              {top.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("decision.empty")}</p>
              ) : (
                <ol className="grid gap-2">
                  {top.map((r) => {
                    const to = link(r.key);
                    // The line above already compares CPL with the basis; the reason shows only what it adds.
                    const reason = r.verdict.reasons[0]?.kind === "cpl" ? null : reasonText(t, r, money, change);
                    return (
                      <li key={r.key} className={cn("grid min-w-0 items-start gap-2", f.level === "ad" && "grid-cols-[2.5rem_minmax(0,1fr)]")}>
                        {f.level === "ad" && <AdImage adId={r.key} image={r.image} alt="" className="size-10 rounded-md" />}
                        <span className="grid min-w-0 gap-0.5 text-xs">
                          {to ? (
                            <Link href={to} className="truncate text-sm font-medium hover:underline">
                              {r.name}
                            </Link>
                          ) : (
                            <span className="truncate text-sm font-medium">{r.name}</span>
                          )}
                          <span className="flex flex-wrap gap-x-2 tabular-nums text-text-secondary">
                            <span>{t("decision.cpl", { value: r.cpl === null ? "—" : money(r.cpl) })}</span>
                            {r.cpl !== null && basis.cpl !== null && <span>{t("decision.vsBasis", { change: change(r.cpl, basis.cpl) })}</span>}
                            <span>{t("decision.spend", { value: money(r.spend) })}</span>
                          </span>
                          {reason && <span className="line-clamp-2 text-muted-foreground">{reason}</span>}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
              {count > top.length && (
                <Link href={href({ lane })} scroll={false} className="w-fit text-xs font-medium text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
                  {t("decision.showAll", { count, lane: t(`lanes.${lane}`) })}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// Lane marks: shape and colour (chart series: mint good, amber waiting, coral failure), never colour alone.
const MARK: Record<Exclude<Lane, "unknown">, { shape: ReactNode; fill: string }> = {
  scale: { shape: <circle r="5" />, fill: "fill-chart-1" },
  watch: { shape: <rect x="-4.5" y="-4.5" width="9" height="9" />, fill: "fill-chart-4" },
  stop: { shape: <path d="M0 -6 L6 5 L-6 5 Z" />, fill: "fill-chart-5" },
};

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
    <section aria-labelledby="analysis-quadrant-title" className="glass-dense grid gap-3 rounded-lg p-5">
      <div className="grid gap-1">
        <h3 id="analysis-quadrant-title" className="text-base font-semibold">
          {t("quadrant.title")}
        </h3>
        <p className="text-xs text-text-secondary">
          {t("quadrant.description", { count: scale.points.length, rows: levelWord(scale.points.length) })}
          {judged.length > ROW_LIMIT && ` ${t("quadrant.capped", { shown: ROW_LIMIT, count: judged.length })}`}
        </p>
      </div>
      {scale.points.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("quadrant.empty")}</p>
      ) : (
        <figure className="grid gap-3">
          <div className={cn("pr-3 pb-6 pl-16", noLeads ? "pt-8" : "pt-3")}>
            <div className="relative h-44 @xl/main:h-56">
              <svg role="img" aria-labelledby="analysis-quadrant-title" className="absolute inset-0 size-full overflow-visible">
                {[0.25, 0.5, 0.75].map((g) => (
                  <line key={g} x1="0" x2="100%" y1={pct(1 - g)} y2={pct(1 - g)} className="stroke-border" strokeDasharray="3 4" />
                ))}
                <line x1="0" x2="100%" y1="100%" y2="100%" className="stroke-border" />
                <line x1="0" x2="0" y1="0" y2="100%" className="stroke-border" />
                {scale.target !== null && <line x1="0" x2="100%" y1={pct(1 - scale.target)} y2={pct(1 - scale.target)} className="stroke-muted-foreground" strokeWidth="1.5" strokeDasharray="6 4" />}
                {scale.points.map((p) => {
                  const mark = MARK[p.lane as Exclude<Lane, "unknown">];
                  return (
                    <svg key={p.key} x={pct(p.x)} y={p.y === null ? "-18" : pct(1 - p.y)} overflow="visible" className={cn(mark.fill, "stroke-dense-solid")} strokeWidth="1">
                      <title>{t("quadrant.item", { name: name.get(p.key) ?? p.key, lane: t(`lanes.${p.lane}`), spend: money(p.spend), cpl: p.cpl === null ? t("quadrant.noLeads") : money(p.cpl) })}</title>
                      {mark.shape}
                    </svg>
                  );
                })}
              </svg>
              {([1, 0.5, 0] as const).map((v) => (
                <span key={`y${v}`} aria-hidden className="absolute right-full mr-2 -translate-y-1/2 text-xs whitespace-nowrap text-muted-foreground tabular-nums" style={{ top: pct(1 - v) }}>
                  {money(scale.maxCpl * v)}
                </span>
              ))}
              {noLeads && (
                <span aria-hidden className="absolute right-full mr-2 -translate-y-1/2 text-xs whitespace-nowrap text-muted-foreground" style={{ top: "-18px" }}>
                  {t("quadrant.noLeads")}
                </span>
              )}
              {([0.5, 1] as const).map((v) => (
                <span key={`x${v}`} aria-hidden className={cn("absolute top-full mt-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums", v === 1 ? "right-0" : "-translate-x-1/2")} style={v === 1 ? undefined : { left: pct(v) }}>
                  {money(scale.maxSpend * v)}
                </span>
              ))}
              <span aria-hidden className="absolute top-full left-0 mt-1 text-xs text-muted-foreground">
                {t("quadrant.spend")}
              </span>
              {scale.target !== null && basis.cpl !== null && (
                <span aria-hidden className="absolute left-1 mb-0.5 -translate-y-full rounded-sm bg-dense-solid px-1 text-xs font-medium text-text-secondary" style={{ top: pct(1 - scale.target) }}>
                  {t("quadrant.basis", { value: money(basis.cpl) })}
                </span>
              )}
            </div>
          </div>
          <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
            {(Object.keys(MARK) as (keyof typeof MARK)[]).map((lane) => (
              <span key={lane} className="inline-flex items-center gap-1.5">
                <svg aria-hidden width="12" height="12" viewBox="-6 -6 12 12" className={MARK[lane].fill}>
                  {MARK[lane].shape}
                </svg>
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
            <summary className="w-fit cursor-pointer rounded-sm text-xs font-medium text-text-secondary outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">{t("quadrant.list")}</summary>
            <ul className="mt-2 grid gap-1 text-xs text-text-secondary">
              {scale.points.map((p) => (
                <li key={p.key}>{t("quadrant.item", { name: name.get(p.key) ?? p.key, lane: t(`lanes.${p.lane}`), spend: money(p.spend), cpl: p.cpl === null ? t("quadrant.noLeads") : money(p.cpl) })}</li>
              ))}
            </ul>
          </details>
        </figure>
      )}
    </section>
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
    // The score badges explain themselves on focus, so they sit next to the link, not inside it.
    <li className="grid h-full grid-rows-[auto_1fr] overflow-hidden rounded-lg border border-border bg-dense-solid transition-colors duration-120 has-[a:hover]:border-ring/60">
      <Link href={`/ads/${r.key}`} className="group grid content-start">
        <AdImage adId={r.key} image={r.image} alt="" className="aspect-square w-full" />
        <span className="grid gap-0.5 px-3 pt-3">
          <span className="truncate text-sm font-semibold group-hover:underline">{r.name}</span>
          {r.parent && <span className="truncate text-xs text-muted-foreground">{r.parent}</span>}
        </span>
      </Link>
      <div className="grid content-between gap-2 p-3 pt-2">
        <span className="flex flex-wrap gap-1.5">
          <LaneBadge lane={r.verdict.lane} />
          <AdStatusBadge status={r.status as AdStatus | null} />
          {/* The lane already says "not enough data" for this period; the 012 badge would repeat the same words. */}
          <AdScoreBadges score={score?.badge === "learning" ? { ...score, badge: "neutral" } : score} className="contents" />
        </span>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          {(
            [
              ["spend", money(r.spend)],
              ["leads", count(r.leads)],
              ["cpl", r.cpl === null ? "—" : money(r.cpl)],
              ["qualified", count(r.qualified)],
            ] as const
          ).map(([key, value]) => (
            <div key={key} className="grid">
              <dt className="text-muted-foreground">{labels[key]}</dt>
              <dd className="font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </li>
  );
}

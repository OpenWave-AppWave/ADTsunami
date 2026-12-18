import { Download, Trophy } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { cn } from "cn";
import { AdPreview } from "@/components/ad-preview";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { DeltaChange, type DeltaWords } from "@/components/delta-change";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AdCreative } from "@/lib/ad-preview";
import { CTA_TYPES, humaniseCta } from "@/lib/ad-preview";
import { adForTeam, mediaPositions, type TeamAd } from "@/lib/ad-previews";
import { type AdScoreView, scoresFor } from "@/lib/ad-scores";
import { bestAds, type BestAd, type CompareObject, compareObject, compareOptions, sideFigures, sideReach, type SideFigures } from "@/lib/compare";
import {
  COMPARE_KINDS,
  COMPARE_PRESETS,
  compareMetric,
  compareQuery,
  type CompareParams,
  METRICS,
  type MetricKey,
  metricValues,
  parseCompareParams,
  samePeriod,
  shownMetrics,
  SIGNIFICANCE_KEYS,
  significance,
  type SideTotals,
  type Verdict,
} from "@/lib/compare-view";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import type { Period } from "@/lib/stats";
import { duration, warsawToday } from "../stats/view";
import { CompareSetup } from "./compare-setup";
import { CompareTrend } from "./compare-trend";
import { CopyLink } from "./copy-link";
import { ObjectPicker, type PickerOption } from "./object-picker";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("compare"))("title") };
}

type SearchParams = Record<string, string | string[] | undefined>;
type Format = Awaited<ReturnType<typeof getFormatter>>;
type T = Awaited<ReturnType<typeof getTranslations<"compare">>>;

/** Two campaigns, ad sets or ads side by side (feature 016); the URL holds the whole view, so a link reopens it. */
export default async function ComparePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { user } = await requireMember();
  const params = await searchParams;
  const today = warsawToday();
  const view = parseCompareParams(params, today);
  // Date fields that just appeared (custom range, separate periods) get their dates in the URL, which the live form
  // mirrors into its fields.
  const missing = (keys: string[]) => keys.some((k) => !params[k]);
  if ((view.preset === "custom" && missing(["from", "to"])) || (view.split && missing(["aFrom", "aTo", "bFrom", "bTo"]))) {
    const canonical = compareQuery(view);
    if (view.preset !== "custom") canonical.set("period", view.preset);
    redirect(`/compare?${canonical}`);
  }
  const [t, tc, ta, format, options, a, b] = await Promise.all([
    getTranslations("compare"),
    getTranslations("adAccount.campaignStatus"),
    getTranslations("ads.status"),
    getFormatter(),
    withoutQueryValues(compareOptions(view.kind)),
    view.a ? withoutQueryValues(compareObject(view.kind, view.a)) : null,
    view.b ? withoutQueryValues(compareObject(view.kind, view.b)) : null,
  ]);
  const query = compareQuery(view);
  const href = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(change)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    return `/compare?${next}`;
  };
  const day = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const range = (p: Period) => `${day(p.since)} – ${day(p.until)}`;
  const status = (o: CompareObject) => (!o.status ? null : o.kind === "campaign" ? tc(o.status as never) : ta(o.status as never));
  const option = (o: CompareObject & { spend30?: number }): PickerOption => ({
    id: o.id,
    name: o.name,
    detail: [o.campaignName, o.accountName, status(o), o.spend30 === undefined ? null : t("spend30", { value: format.number(o.spend30, { style: "currency", currency: o.currency }) })].filter(Boolean).join(" · "),
  });
  const pickerOptions = options.map(option);
  const both = a && b;

  return (
    <div className="group/live grid grid-cols-[minmax(0,1fr)] gap-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          both && (
            <>
              <CopyLink path={`/compare?${query}`} label={t("copyLink")} copied={t("linkCopied")} failed={t("copyFailed")} />
              <a href={`/api/compare/export?${query}`} download className={buttonVariants({ variant: "secondary" })}>
                <Download aria-hidden />
                {t("export")}
              </a>
            </>
          )
        }
      />

      <nav aria-label={t("kinds.label")}>
        <ul className="flex flex-wrap gap-1 border-b border-border">
          {COMPARE_KINDS.map((k) => (
            <li key={k}>
              <Link
                href={href({ kind: k, a: null, b: null })}
                scroll={false}
                aria-current={k === view.kind ? "page" : undefined}
                className={cn(
                  "-mb-px inline-flex h-9 items-center border-b-2 border-transparent px-3 text-sm font-medium text-text-secondary hover:text-foreground",
                  k === view.kind && "border-brand-ink text-foreground",
                )}
              >
                {t(`kinds.${k}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <section aria-label={t("filters.label")} className="glass-dense relative z-20 grid min-w-0 gap-3 rounded-lg p-4">
        <LiveFilterForm keep={["metric"]} aria-label={t("filters.label")} className="grid min-w-0 gap-3">
          <input type="hidden" name="kind" value={view.kind} />
          <div className="grid gap-3 @2xl/main:grid-cols-2 *:min-w-0">
            {(["a", "b"] as const).map((side) => {
              const picked = side === "a" ? a : b;
              return (
                <ObjectPicker
                  key={`${view.kind}-${side}-${picked?.id ?? ""}`}
                  name={side}
                  label={t(`filters.${side}`, { kind: t(`kinds.one.${view.kind}`) })}
                  options={pickerOptions}
                  value={picked ? option(options.find((o) => o.id === picked.id) ?? picked) : null}
                  hint={t("filters.hint")}
                  noMatches={t("filters.noMatches")}
                  placeholder={t("filters.placeholder")}
                />
              );
            })}
          </div>
          <div className="grid items-end gap-3 @xl/main:grid-cols-2 @4xl/main:flex @4xl/main:flex-wrap">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="compare-period">{t(view.split ? "filters.periodDefault" : "filters.period")}</Label>
              <NativeSelect id="compare-period" name="period" defaultValue={view.preset}>
                {COMPARE_PRESETS.map((p) => (
                  <option key={p} value={p}>
                    {t(`filters.presets.${p}`)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            {view.preset === "custom" && (
              <>
                <DateField id="compare-from" name="from" label={t("filters.since")} value={view.period.since} max={today} />
                <DateField id="compare-to" name="to" label={t("filters.until")} value={view.period.until} max={today} />
              </>
            )}
            <Check name="split" checked={view.split} label={t("filters.split")} />
            <Check name="per" value="day" checked={view.perDay} label={t("filters.perDay")} />
          </div>
          {view.split && (
            <div className="grid items-end gap-3 @xl/main:grid-cols-2 @4xl/main:grid-cols-4">
              <DateField id="compare-a-from" name="aFrom" label={t("filters.sideSince", { side: "A" })} value={view.aPeriod.since} max={today} />
              <DateField id="compare-a-to" name="aTo" label={t("filters.sideUntil", { side: "A" })} value={view.aPeriod.until} max={today} />
              <DateField id="compare-b-from" name="bFrom" label={t("filters.sideSince", { side: "B" })} value={view.bPeriod.since} max={today} />
              <DateField id="compare-b-to" name="bTo" label={t("filters.sideUntil", { side: "B" })} value={view.bPeriod.until} max={today} />
            </div>
          )}
        </LiveFilterForm>
        <p className={cn("text-xs", view.rangeInvalid ? "text-destructive" : "text-text-secondary")}>
          {view.rangeInvalid ? t("filters.rangeInvalid") : view.split ? t("filters.periods", { a: range(view.aPeriod), b: range(view.bPeriod) }) : t("filters.periodLine", { range: range(view.period) })}
        </p>
      </section>

      {(view.a && !a) || (view.b && !b) ? (
        <p role="alert" className="glass-dense rounded-lg p-4 text-sm text-destructive">
          {[view.a && !a ? t("unavailable", { side: "A" }) : null, view.b && !b ? t("unavailable", { side: "B" }) : null].filter(Boolean).join(" ")}
        </p>
      ) : null}

      {!both ? (
        options.length === 0 && !a && !b ? (
          <EmptyState
            title={t("empty.noObjectsTitle")}
            description={t("empty.noObjectsBody")}
            action={
              <Link href="/accounts" className={buttonVariants()}>
                {t("empty.noObjectsAction")}
              </Link>
            }
          />
        ) : (
          <EmptyState title={t("empty.title")} description={t("empty.body")} />
        )
      ) : (
        <Comparison view={view} a={a} b={b} memberId={user.id} t={t} format={format} range={range} />
      )}
    </div>
  );
}

function DateField({ id, name, label, value, max }: { id: string; name: string; label: string; value: string; max: string }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="date" name={name} defaultValue={value} max={max} />
    </div>
  );
}

function Check({ name, value = "1", checked, label }: { name: string; value?: string; checked: boolean; label: string }) {
  return (
    <label className="inline-flex min-h-9 w-fit cursor-pointer items-center gap-2 text-sm font-medium">
      <input type="checkbox" name={name} value={value} defaultChecked={checked} className="size-4 accent-[var(--brand-ink)]" />
      {label}
    </label>
  );
}

type Ctx = { t: T; format: Format; range: (p: Period) => string };

/** Everything below the filters once both sides are picked; the queries of both sides run in parallel. */
async function Comparison({ view, a, b, memberId, t, format, range }: { view: CompareParams; a: CompareObject; b: CompareObject; memberId: string } & Ctx) {
  const ads = view.kind === "ad";
  const [fa, fb, bestA, bestB, adA, adB] = await withoutQueryValues(
    Promise.all([
      sideFigures(a, view.aPeriod),
      sideFigures(b, view.bPeriod),
      ads ? [] : bestAds(a, view.aPeriod),
      ads ? [] : bestAds(b, view.bPeriod),
      ads ? adForTeam(a.id) : null,
      ads ? adForTeam(b.id) : null,
    ]),
  );
  const [scores, mediaA, mediaB] = await Promise.all([scoresFor([...bestA, ...bestB].map((r) => r.id)), adA ? mediaPositions(adA.id) : [], adB ? mediaPositions(adB.id) : []]);
  const same = a.currency === b.currency;
  const ctx = { t, format, range };
  const sameDays = samePeriod(view.aPeriod, view.bPeriod);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 transition-opacity group-has-[[data-pending]]/live:opacity-60">
      <div className="grid gap-3 @2xl/main:grid-cols-2 *:min-w-0">
        <SideCard side="A" o={a} period={view.aPeriod} figures={fa} ctx={ctx} />
        <SideCard side="B" o={b} period={view.bPeriod} figures={fb} ctx={ctx} />
      </div>

      <section aria-labelledby="compare-kpi-title" className="glass-dense grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg p-5">
        <h2 id="compare-kpi-title" className="text-base font-semibold">
          {t("kpi.title")}
        </h2>
        {!same && <p className="text-sm text-text-secondary">{t("kpi.currencies", { a: a.currency, b: b.currency })}</p>}
        <Table>
          <TableCaption className="caption-bottom text-xs">{t(view.perDay ? "kpi.captionPerDay" : "kpi.caption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("kpi.metric")}</TableHead>
              <TableHead className="text-right">A</TableHead>
              <TableHead className="text-right">B</TableHead>
              <TableHead className="hidden @sm:table-cell">{t("kpi.difference")}</TableHead>
              <TableHead className="hidden @md:table-cell">{t("kpi.better")}</TableHead>
            </TableRow>
          </TableHeader>
          <MetricRows keys={["spend", "impressions"]} a={fa.totals} b={fb.totals} ca={a.currency} cb={b.currency} perDay={view.perDay} ctx={ctx} />
          <Suspense fallback={<MetricRows keys={["reach", "frequency"]} a={fa.totals} b={fb.totals} ca={a.currency} cb={b.currency} perDay={view.perDay} ctx={ctx} loading />}>
            <ReachRows a={a} b={b} view={view} fa={fa} fb={fb} memberId={memberId} ctx={ctx} />
          </Suspense>
          <MetricRows
            keys={shownMetrics({ ...fa.totals, reach: null }, { ...fb.totals, reach: null })
              .map((m) => m.key)
              .filter((k) => !["spend", "impressions", "reach", "frequency"].includes(k))}
            a={fa.totals}
            b={fb.totals}
            ca={a.currency}
            cb={b.currency}
            perDay={view.perDay}
            ctx={ctx}
          />
        </Table>
      </section>

      <Significance a={{ ...fa.totals, reach: null }} b={{ ...fb.totals, reach: null }} ca={a.currency} cb={b.currency} ctx={ctx} />

      <CompareTrend a={{ name: a.name, currency: a.currency, days: fa.days }} b={{ name: b.name, currency: b.currency, days: fb.days }} metric={view.metric} sameDays={sameDays} />

      <Funnel fa={fa} fb={fb} ctx={ctx} />

      {ads ? (
        <section aria-labelledby="compare-previews-title" className="glass-dense grid grid-cols-[minmax(0,1fr)] gap-4 rounded-lg p-5">
          <h2 id="compare-previews-title" className="text-base font-semibold">
            {t("previews.title")}
          </h2>
          <div className="grid gap-6 @2xl/main:grid-cols-2 *:min-w-0">
            <PreviewSide side="A" o={a} ad={adA} media={mediaA} t={t} />
            <PreviewSide side="B" o={b} ad={adB} media={mediaB} t={t} />
          </div>
          <Texts a={adA?.creative ?? null} b={adB?.creative ?? null} ctx={ctx} />
        </section>
      ) : (
        <section aria-labelledby="compare-ads-title" className="glass-dense grid grid-cols-[minmax(0,1fr)] gap-4 rounded-lg p-5">
          <h2 id="compare-ads-title" className="text-base font-semibold">
            {t("ads.title")}
          </h2>
          <div className="grid gap-6 @2xl/main:grid-cols-2 *:min-w-0">
            <BestList side="A" o={a} rows={bestA} scores={scores} ctx={ctx} />
            <BestList side="B" o={b} rows={bestB} scores={scores} ctx={ctx} />
          </div>
        </section>
      )}

      <Suspense
        fallback={
          <section aria-labelledby="compare-setup-title" className="glass-dense grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg p-5">
            <h2 id="compare-setup-title" className="text-base font-semibold">
              {t(ads ? "setup.adsetTitle" : "setup.title")}
            </h2>
            <p role="status" className="text-sm text-text-secondary">
              {t("setup.loading")}
            </p>
          </section>
        }
      >
        <CompareSetup a={a} b={b} memberId={memberId} />
      </Suspense>
    </div>
  );
}

function SideCard({ side, o, period, figures, ctx: { t, range } }: { side: "A" | "B"; o: CompareObject; period: Period; figures: SideFigures; ctx: Ctx }) {
  const page = o.kind === "campaign" ? `/campaigns/${o.id}` : o.kind === "ad" ? `/ads/${o.id}` : null;
  const empty = figures.totals.spend === 0 && figures.totals.impressions === 0 && figures.totals.leads === 0;
  return (
    <section aria-label={t("sideLabel", { side, name: o.name })} className="glass-dense grid min-w-0 content-start gap-1 rounded-lg p-4">
      <p className="text-xs font-semibold text-text-secondary">{side}</p>
      <p className="truncate text-base font-semibold">
        {page ? (
          <Link href={page} className="hover:underline">
            {o.name}
          </Link>
        ) : (
          o.name
        )}
      </p>
      <p className="truncate text-xs text-text-secondary">{[o.campaignName, o.accountName, o.currency].filter(Boolean).join(" · ")}</p>
      <p className="text-xs text-text-secondary tabular-nums">{range(period)}</p>
      {empty && <p className="text-xs font-medium text-warning">{t("noData")}</p>}
    </section>
  );
}

/** The value of one key number in its unit ("—" when it cannot be computed). */
function shown(unit: (typeof METRICS)[number]["unit"], v: number | null, currency: string, { t, format }: Ctx) {
  if (v === null) return "—";
  if (unit === "money") return format.number(v, { style: "currency", currency });
  if (unit === "percent") return format.number(v, { style: "percent", maximumFractionDigits: 2 });
  if (unit === "roas") return t("roasValue", { value: format.number(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) });
  if (unit === "decimal") return format.number(v, { maximumFractionDigits: 2 });
  return format.number(v, { maximumFractionDigits: 2 });
}

function MetricRows({
  keys,
  a,
  b,
  ca,
  cb,
  perDay,
  ctx,
  loading = false,
}: {
  keys: MetricKey[];
  a: Omit<SideTotals, "reach"> & { reach?: number | null };
  b: Omit<SideTotals, "reach"> & { reach?: number | null };
  ca: string;
  cb: string;
  perDay: boolean;
  ctx: Ctx;
  loading?: boolean;
}) {
  const { t, format } = ctx;
  const va = metricValues({ ...a, reach: a.reach ?? null }, perDay);
  const vb = metricValues({ ...b, reach: b.reach ?? null }, perDay);
  const words: DeltaWords = (key, values) => t(`delta.${key}`, values);
  return (
    <TableBody>
      {keys.map((key) => {
        const metric = METRICS.find((m) => m.key === key) as (typeof METRICS)[number];
        const { diff, winner } = compareMetric(metric, va[key], vb[key], ca === cb);
        return (
          <TableRow key={key}>
            <TableHead scope="row" className="font-medium text-foreground">
              {/* Row labels wrap inside a cap (a <th>'s max-width is undefined) so A and B keep their room on a phone. */}
              <span className="block max-w-[min(16rem,100cqw_-_12.5rem)] break-words whitespace-normal">{t(`kpi.metrics.${key}`)}</span>
            </TableHead>
            <TableCell className="text-right tabular-nums">{loading ? t("reach.loading") : shown(metric.unit, va[key], ca, ctx)}</TableCell>
            <TableCell className="text-right tabular-nums">{loading ? t("reach.loading") : shown(metric.unit, vb[key], cb, ctx)}</TableCell>
            <TableCell className="hidden @sm:table-cell">
              {loading ? null : diff === "currency" ? (
                <span className="text-xs text-text-secondary">{t("kpi.differentCurrencies")}</span>
              ) : (
                <DeltaChange d={diff} better={metric.better} words={words} format={format} />
              )}
            </TableCell>
            <TableCell className="hidden @md:table-cell">
              {winner === "a" || winner === "b" ? (
                <span className="inline-flex items-center gap-1 text-sm font-semibold">
                  <Trophy aria-hidden className="size-3.5 text-brand-ink" />
                  {winner.toUpperCase()}
                </span>
              ) : (
                <span className="text-sm text-text-secondary">{winner === "tie" ? t("kpi.tie") : "—"}</span>
              )}
            </TableCell>
          </TableRow>
        );
      })}
    </TableBody>
  );
}

/** Reach is read live per object and period (cached 6 hours): it streams in and never holds the page. */
async function ReachRows({ a, b, view, fa, fb, memberId, ctx }: { a: CompareObject; b: CompareObject; view: CompareParams; fa: SideFigures; fb: SideFigures; memberId: string; ctx: Ctx }) {
  const [ra, rb] = await Promise.all([sideReach(a, view.aPeriod, memberId), sideReach(b, view.bPeriod, memberId)]);
  return <MetricRows keys={["reach", "frequency"]} a={{ ...fa.totals, reach: ra }} b={{ ...fb.totals, reach: rb }} ca={a.currency} cb={b.currency} perDay={view.perDay} ctx={ctx} />;
}

const VERDICT_TONE: Record<Verdict, "success" | "info" | "neutral" | "warning"> = { "95": "success", "90": "info", none: "neutral", low: "warning" };

function Significance({ a, b, ca, cb, ctx }: { a: SideTotals; b: SideTotals; ca: string; cb: string; ctx: Ctx }) {
  const { t } = ctx;
  const tests = significance(a, b, ca === cb);
  const va = metricValues(a);
  const vb = metricValues(b);
  return (
    <section aria-labelledby="compare-significance-title" className="glass-dense grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg p-5">
      <h2 id="compare-significance-title" className="text-base font-semibold">
        {t("significance.title")}
      </h2>
      <p className="text-sm text-text-secondary">{t("significance.intro")}</p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("significance.test")}</TableHead>
            <TableHead className="hidden text-right @md:table-cell">A</TableHead>
            <TableHead className="hidden text-right @md:table-cell">B</TableHead>
            <TableHead>{t("significance.result")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {SIGNIFICANCE_KEYS.map((key) => {
            const test = tests[key];
            const unit = key === "cpl" ? "money" : "percent";
            // z > 0: B's rate is higher; every rate here (and leads per amount spent behind CPL) is better higher.
            const leader = test && (test.verdict === "95" || test.verdict === "90") && test.z !== null && test.z !== 0 ? (test.z > 0 ? "B" : "A") : null;
            return (
              <TableRow key={key}>
                <TableHead scope="row" className="font-medium text-foreground">
                  <span className="block max-w-[min(16rem,100cqw_-_11rem)] break-words whitespace-normal">{t(`significance.rows.${key}`)}</span>
                </TableHead>
                <TableCell className="hidden text-right tabular-nums @md:table-cell">{shown(unit, va[key], ca, ctx)}</TableCell>
                <TableCell className="hidden text-right tabular-nums @md:table-cell">{shown(unit, vb[key], cb, ctx)}</TableCell>
                <TableCell className="whitespace-normal">
                  {test ? (
                    <span className="inline-flex min-w-28 flex-wrap items-center gap-x-2 gap-y-1">
                      <Badge variant={VERDICT_TONE[test.verdict]}>{t(`significance.verdicts.${test.verdict}`)}</Badge>
                      {leader && <span className="text-xs text-text-secondary">{t("significance.leader", { side: leader })}</span>}
                    </span>
                  ) : (
                    <span className="text-xs text-text-secondary">{t("kpi.differentCurrencies")}</span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function Funnel({ fa, fb, ctx }: { fa: SideFigures; fb: SideFigures; ctx: Ctx }) {
  const { t, format } = ctx;
  const share = (part: number, whole: number) => (whole > 0 ? format.number(part / whole, { style: "percent", maximumFractionDigits: 1 }) : "—");
  const steps = (["leads", "contacted", "meetings", "qualified", "won"] as const).map((key, i, all) => ({
    key,
    a: [fa.totals[key], i ? fa.totals[all[i - 1]] : null] as const,
    b: [fb.totals[key], i ? fb.totals[all[i - 1]] : null] as const,
  }));
  const step = ([n, before]: readonly [number, number | null]) => (before === null ? format.number(n) : t("funnel.count", { count: format.number(n), share: share(n, before) }));
  const within = (f: SideFigures, n: number) => t("funnel.within", { share: share(n, f.totals.leads), count: format.number(n) });
  const contact: [string, (f: SideFigures) => string][] = [
    ["median", (f) => duration(f.funnel.medianFirstContactS, format)],
    ["p75", (f) => duration(f.funnel.p75FirstContactS, format)],
    ["within5m", (f) => within(f, f.funnel.within5m)],
    ["within1h", (f) => within(f, f.funnel.within1h)],
    ["within24h", (f) => within(f, f.funnel.within24h)],
  ];
  return (
    <section aria-labelledby="compare-funnel-title" className="glass-dense grid grid-cols-[minmax(0,1fr)] gap-4 rounded-lg p-5">
      <h2 id="compare-funnel-title" className="text-base font-semibold">
        {t("funnel.title")}
      </h2>
      <div className="grid gap-6 @5xl/main:grid-cols-2 *:min-w-0">
        <Table>
          <TableCaption className="caption-top mt-0 mb-2 text-left text-xs">{t("funnel.caption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("funnel.step")}</TableHead>
              <TableHead className="text-right">A</TableHead>
              <TableHead className="text-right">B</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {steps.map((s) => (
              <TableRow key={s.key}>
                <TableHead scope="row" className="font-medium text-foreground">
                  <span className="block max-w-[min(16rem,100cqw_-_15rem)] break-words whitespace-normal">{t(`funnel.steps.${s.key}`)}</span>
                </TableHead>
                <TableCell className="text-right text-xs whitespace-normal tabular-nums @sm:text-sm">{step(s.a)}</TableCell>
                <TableCell className="text-right text-xs whitespace-normal tabular-nums @sm:text-sm">{step(s.b)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Table>
          <TableCaption className="caption-top mt-0 mb-2 text-left text-xs">{t("funnel.contactCaption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead className="whitespace-normal">{t("funnel.contactTitle")}</TableHead>
              <TableHead className="text-right">A</TableHead>
              <TableHead className="text-right">B</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {contact.map(([key, value]) => (
              <TableRow key={key}>
                <TableHead scope="row" className="font-medium text-foreground">
                  <span className="block max-w-[min(16rem,100cqw_-_13rem)] break-words whitespace-normal">{t(`funnel.contact.${key}`)}</span>
                </TableHead>
                <TableCell className="text-right tabular-nums">{value(fa)}</TableCell>
                <TableCell className="text-right tabular-nums">{value(fb)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

function BestList({ side, o, rows, scores, ctx: { t, format } }: { side: "A" | "B"; o: CompareObject; rows: BestAd[]; scores: Map<string, AdScoreView>; ctx: Ctx }) {
  const money = (v: number) => format.number(v, { style: "currency", currency: o.currency });
  return (
    <div className="grid min-w-0 content-start gap-2">
      <h3 className="truncate text-sm font-semibold">{`${side}: ${o.name}`}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("ads.none")}</p>
      ) : (
        <ol aria-label={t("ads.listLabel", { side })} className="grid gap-2">
          {rows.map((r) => (
            <li key={r.id} className="flex min-w-0 items-start gap-3">
              {r.hasThumbnail ? (
                // The thumbnail route needs the member's session cookie and serves fixed image bytes; next/image adds nothing.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/ads/${encodeURIComponent(r.id)}/thumbnail`}
                  alt={t("ads.thumbAlt", { name: r.name })}
                  width={40}
                  height={40}
                  loading="lazy"
                  className="size-10 shrink-0 rounded-md border border-border bg-muted object-cover"
                />
              ) : (
                <span aria-hidden className="block size-10 shrink-0 rounded-md border border-border bg-muted" />
              )}
              <div className="grid min-w-0 gap-0.5">
                {r.known ? (
                  <Link href={`/ads/${encodeURIComponent(r.id)}`} className="truncate text-sm font-medium hover:underline">
                    {r.name}
                  </Link>
                ) : (
                  <span className="truncate text-sm font-medium">{r.name}</span>
                )}
                <span className="text-xs text-text-secondary tabular-nums">
                  {t("ads.figures", { cpl: r.cpl === null ? "—" : money(r.cpl), leads: r.leads, spend: money(r.spend) })}
                </span>
                <AdScoreBadges score={scores.get(r.id)} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function PreviewSide({ side, o, ad, media, t }: { side: "A" | "B"; o: CompareObject; ad: TeamAd | null; media: number[]; t: T }) {
  return (
    <div role="group" aria-label={t("previews.side", { side, name: o.name })} className="grid min-w-0 content-start gap-2">
      <p className="truncate text-sm font-semibold">{`${side}: ${o.name}`}</p>
      {ad?.creative ? (
        <AdPreview adId={ad.id} name={o.name} advertiser={ad.adAccountName} creative={ad.creative} media={media} hasThumbnail={ad.hasThumbnail} version={ad.creativeFetchedAt} />
      ) : (
        <p className="text-sm text-text-secondary">{t("previews.notRead")}</p>
      )}
    </div>
  );
}

async function Texts({ a, b, ctx: { t } }: { a: AdCreative | null; b: AdCreative | null; ctx: Ctx }) {
  const tAds = await getTranslations("ads");
  const cta = (c: AdCreative | null) => (c?.cta ? ((CTA_TYPES as readonly string[]).includes(c.cta) ? tAds(`preview.cta.${c.cta}` as never) : humaniseCta(c.cta)) : null);
  const rows: [string, string | null, string | null][] = [
    ["format", a ? tAds(`page.formats.${a.format}`) : null, b ? tAds(`page.formats.${b.format}`) : null],
    ["title", a?.title ?? null, b?.title ?? null],
    ["body", a?.body ?? null, b?.body ?? null],
    ["description", a?.description ?? null, b?.description ?? null],
    ["cta", cta(a), cta(b)],
    ["link", a?.linkUrl ?? null, b?.linkUrl ?? null],
  ];
  return (
    <Table>
      <TableCaption className="caption-top mt-0 mb-2 text-left text-xs">{t("previews.textsCaption")}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t("previews.field")}</TableHead>
          <TableHead>A</TableHead>
          <TableHead>B</TableHead>
          <TableHead className="hidden @md:table-cell">{t("previews.compared")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(([key, va, vb]) => (
          <TableRow key={key}>
            <TableHead scope="row" className="align-top font-medium text-foreground">
              <span className="block max-w-[min(10rem,100cqw_-_14rem)] min-w-12 truncate">{t(`previews.fields.${key}`)}</span>
            </TableHead>
            <TableCell className="align-top text-sm whitespace-pre-line">
              <div className="max-w-80 wrap-anywhere">{va ?? "—"}</div>
            </TableCell>
            <TableCell className="align-top text-sm whitespace-pre-line">
              <div className="max-w-80 wrap-anywhere">{vb ?? "—"}</div>
            </TableCell>
            <TableCell className="hidden align-top @md:table-cell">{va === vb ? <span className="text-xs text-text-secondary">{t("same")}</span> : <Badge variant="info">{t("differs")}</Badge>}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

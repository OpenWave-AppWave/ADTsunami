import { getFormatter, getTranslations } from "next-intl/server";
import { cn } from "cn";
import { LiveFilterForm } from "@/components/live-filter-form";
import { Panel } from "@/components/panel";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type DayFigures, dayValue, TREND_METRICS, type TrendMetric } from "@/lib/compare-view";

const MONEY: TrendMetric[] = ["spend", "cpc", "cpm", "cpl"];
// The plot is a fixed 240 px tall and stretches across: x in thousandths of the width, y in pixels, so ticks keep their
// length and text (set in HTML over it) is never scaled.
const W = 1000;
const H = 240;
const TOP = 24;
const BOTTOM = H - 24;

type Side = { name: string; currency: string; days: DayFigures[] };
type Values = (number | null)[];

/** The DS chart's scale: the top is 1, 1.5, 2, 2.5, 3, 4, 5, 6 or 8 × 10ⁿ, split into 2–5 round steps. */
function niceMax(max: number) {
  if (max <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (max <= step * pow) return step * pow;
  return 10 * pow;
}
function tickValues(max: number) {
  for (const n of [3, 4, 5, 2]) {
    const step = max / n;
    const pow = 10 ** Math.floor(Math.log10(step));
    if ([1, 2, 2.5, 5].some((r) => Math.abs(step / pow - r) < 1e-9)) return Array.from({ length: n + 1 }, (_, i) => i * step);
  }
  return [0, max / 2, max];
}

/** A path through `values[from..to]`, broken where a day has none. */
function path(values: Values, from: number, to: number, x: (i: number) => number, y: (v: number) => number) {
  let d = "";
  for (let i = from; i <= to; i++) {
    const v = values[i];
    if (v === null || v === undefined) continue;
    d += `${i === from || values[i - 1] === null ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
  }
  return d;
}

/** A point: a zero-length segment with round caps, so it stays round while the plot stretches across. */
function Dot({ x, y, size, className }: { x: number; y: number; size: number; className: string }) {
  return <path d={`M${x.toFixed(1)},${y.toFixed(1)}h0.01`} strokeWidth={size} strokeLinecap="round" vectorEffect="non-scaling-stroke" className={className} />;
}

/**
 * One series of the plot. A day still running (today, the last day) is a finer dashed segment ending in a hollow point,
 * as on the DS day axis; a day with a value between two without is a point.
 */
function Series({ values, max, x, partial, line, dash }: { values: Values; max: number; x: (i: number) => number; partial: boolean; line: string; dash?: string }) {
  const y = (v: number) => BOTTOM - (v / max) * (BOTTOM - TOP);
  const last = values.length - 1;
  const end = partial ? last - 1 : last;
  // The last day has its own point; the running day's tail joins the day before it.
  const lone = values.flatMap((v, i) => (v !== null && i < last && (i === 0 || values[i - 1] === null) && values[i + 1] === null ? [i] : []));
  const lastValue = values[last];
  const common = { fill: "none", strokeWidth: 1.75, strokeLinejoin: "round" as const, strokeLinecap: "round" as const, vectorEffect: "non-scaling-stroke" as const, className: line };
  return (
    <g>
      <path d={path(values, 0, end, x, y)} strokeDasharray={dash} {...common} />
      {partial && values[last - 1] !== null && <path d={path(values, last - 1, last, x, y)} strokeDasharray="2 3" {...common} />}
      {lone.map((i) => (
        <Dot key={i} x={x(i)} y={y(values[i] as number)} size={4} className={line} />
      ))}
      {lastValue !== null && lastValue !== undefined && (
        <>
          <Dot x={x(last)} y={y(lastValue)} size={7} className={line} />
          {partial && <Dot x={x(last)} y={y(lastValue)} size={4} className="stroke-card" />}
        </>
      )}
    </g>
  );
}

/**
 * Both sides' daily figures for one metric on one day axis (A solid in the live hue, B dashed in the second series
 * colour), with a legend and the same data as a table. Dates on the axis when both cover the same days, "day 1 … n"
 * otherwise; money in two currencies gets a scale per line (no shared ticks, each line's top in the legend).
 */
export async function CompareTrend({ today, a, b, metric, sameDays }: { today: string; a: Side; b: Side; metric: TrendMetric; sameDays: boolean }) {
  const [t, tChart, format] = await Promise.all([getTranslations("compare.trend"), getTranslations("chart"), getFormatter()]);
  const n = Math.max(a.days.length, b.days.length);
  const last = n - 1;
  const va = a.days.map((d) => dayValue(d, metric));
  const vb = b.days.map((d) => dayValue(d, metric));
  const money = MONEY.includes(metric);
  const own = money && a.currency !== b.currency;
  const top = (values: Values) => Math.max(0, ...values.map((v) => v ?? 0));
  const shared = niceMax(Math.max(top(va), top(vb)));
  const value = (v: number | null, currency: string) =>
    v === null
      ? "—"
      : money
        ? format.number(v, { style: "currency", currency })
        : metric === "ctr"
          ? format.number(v, { style: "percent", maximumFractionDigits: 2 })
          : format.number(v, { maximumFractionDigits: 0 });
  const tick = (v: number) => (metric === "ctr" ? format.number(v, { style: "percent", maximumFractionDigits: 1 }) : format.number(v, { maximumFractionDigits: v < 10 ? 1 : 0 }));
  const unit = money && !own ? format.number(0, { style: "currency", currency: a.currency, currencyDisplay: "narrowSymbol" }).replace(/[\d\s.,\u00a0]/g, "") || a.currency : "";
  const at = (iso: string) => new Date(`${iso}T00:00:00Z`);
  const date = (iso: string) => format.dateTime(at(iso), { dateStyle: "medium", timeZone: "UTC" });
  const short = (iso: string) => format.dateTime(at(iso), { day: "numeric", month: "short", timeZone: "UTC" });
  const label = (i: number) => (sameDays ? short(a.days[i].day) : t("dayN", { n: i + 1 }));
  const rowLabel = (i: number) => (sameDays ? date(a.days[i].day) : t("dayN", { n: i + 1 }));
  const todayIndex = sameDays && a.days[last]?.day === today ? last : undefined;
  const partial = todayIndex === last && last > 0;
  const empty = [...va, ...vb].every((v) => v === null || v === 0);

  const x = (i: number) => (n === 1 ? W / 2 : (i / last) * W);
  const pct = (i: number) => `${(x(i) / W) * 100}%`;
  const grid = own ? [0.25, 0.5, 0.75, 1].map((f) => f * shared) : tickValues(shared).slice(1);
  const y = (v: number) => BOTTOM - (v / shared) * (BOTTOM - TOP);
  // Labels under the axis: a quarter of the days on a narrow chart, an eighth from 32 rem; the last day always, and never
  // a label crowding it.
  const shows = (i: number, every: number) => i === last || (i % every === 0 && last - i >= Math.ceil(every / 2));
  const everyNarrow = Math.max(1, Math.ceil(n / 4));
  const everyWide = Math.max(1, Math.ceil(n / 8));

  const legend = [
    { side: "A", of: a, values: va, mark: <span aria-hidden className="h-0.5 w-4 shrink-0 bg-chart-1" /> },
    { side: "B", of: b, values: vb, mark: <span aria-hidden className="w-4 shrink-0 border-t-2 border-dashed border-chart-2" /> },
  ];

  return (
    <Panel
      variant="plain"
      aria-label={t("title")}
      title={t("title")}
      action={
        <LiveFilterForm keep={["kind", "a", "b", "period", "from", "to", "split", "aFrom", "aTo", "bFrom", "bTo", "per"]} aria-label={t("title")} className="flex items-center gap-2">
          <Label htmlFor="compare-metric" className="font-normal text-text-secondary">
            {t("metric")}
          </Label>
          <Select id="compare-metric" name="metric" defaultValue={metric} allValue={metric} options={TREND_METRICS.map((m) => ({ value: m, label: t(`metrics.${m}`) }))} className="w-36" />
        </LiveFilterForm>
      }
      bodyClassName="grid grid-cols-[minmax(0,1fr)] gap-4"
    >
      <ul className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-text-secondary">
        {legend.map(({ side, of, values, mark }) => (
          <li key={side} className="inline-flex max-w-full min-w-0 items-center gap-2">
            {mark}
            <span className="truncate">{t("legend", { side, name: of.name })}</span>
            {own && <span className="figure shrink-0 text-muted-foreground">{t("max", { value: value(top(values), of.currency) })}</span>}
          </li>
        ))}
      </ul>
      {n > 0 && (
        <figure className="@container/chart grid gap-2">
          <div aria-hidden className="relative mx-1 h-60">
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
              {grid.map((v) => (
                <line key={v} x1={0} x2={W} y1={y(v)} y2={y(v)} className="stroke-border" vectorEffect="non-scaling-stroke" />
              ))}
              {/* The day axis: the baseline in ink, a tick under every day's point (per week past 31 days), today's in the live colour. */}
              <line x1={0} x2={W} y1={BOTTOM} y2={BOTTOM} className="stroke-foreground" vectorEffect="non-scaling-stroke" />
              {Array.from({ length: n }, (_, i) =>
                i === todayIndex ? (
                  <line key={i} x1={x(i)} x2={x(i)} y1={BOTTOM} y2={BOTTOM + 8} className="stroke-brand-ink" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                ) : n <= 31 || i % 7 === 0 ? (
                  <line key={i} x1={x(i)} x2={x(i)} y1={BOTTOM} y2={BOTTOM + 4} className="stroke-foreground" vectorEffect="non-scaling-stroke" />
                ) : null,
              )}
              <Series values={vb} max={own ? niceMax(top(vb)) : shared} x={x} partial={partial} line="stroke-chart-2" dash="6 4" />
              <Series values={va} max={own ? niceMax(top(va)) : shared} x={x} partial={partial} line="stroke-chart-1" />
            </svg>
            {!own &&
              !empty &&
              grid.map((v, i) => (
                <span key={v} className="figure absolute left-0 -translate-y-full text-xs leading-none text-muted-foreground" style={{ top: y(v) - 4 }}>
                  {tick(v)}
                  {i === grid.length - 1 && unit && <span className="ml-[0.2em]">{unit}</span>}
                </span>
              ))}
            {Array.from({ length: n }, (_, i) =>
              shows(i, everyWide) || shows(i, everyNarrow) ? (
                <span
                  key={i}
                  className={cn(
                    "figure absolute text-xs whitespace-nowrap text-muted-foreground",
                    n === 1 ? "-translate-x-1/2" : i === 0 ? "" : i === last ? "-translate-x-full" : "-translate-x-1/2",
                    !shows(i, everyNarrow) && "hidden @lg/chart:block",
                    !shows(i, everyWide) && "@lg/chart:hidden",
                  )}
                  style={{ left: pct(i), top: BOTTOM + 6 }}
                >
                  {i === todayIndex ? tChart("today") : label(i)}
                </span>
              ) : null,
            )}
          </div>
          {empty ? (
            <figcaption className="text-xs text-muted-foreground">{t("empty")}</figcaption>
          ) : (
            (own || partial) && (
              <figcaption className="grid gap-0.5 text-xs text-muted-foreground">
                {own && <p>{t("ownScales")}</p>}
                {partial && <p>{tChart("partial")}</p>}
              </figcaption>
            )
          )}
        </figure>
      )}
      <details>
        <summary className="w-fit cursor-pointer text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">{t("showTable")}</summary>
        <Table containerClassName="mt-2 max-h-80">
          <TableCaption className="caption-top mt-0 mb-2 text-left text-xs">{t("caption", { metric: t(`metrics.${metric}`) })}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("day")}</TableHead>
              <TableHead className="text-right">A</TableHead>
              <TableHead className="text-right">B</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: n }, (_, i) => (
              <TableRow key={i}>
                <TableHead scope="row" className="font-normal text-foreground">
                  <span className="block max-w-[min(16rem,100cqw_-_13rem)] break-words whitespace-normal">
                    {sameDays ? rowLabel(i) : `${rowLabel(i)} (${[a.days[i], b.days[i]].map((d) => (d ? date(d.day) : "—")).join(" / ")})`}
                  </span>
                </TableHead>
                <TableCell className="text-right tabular-nums">{i < va.length ? value(va[i], a.currency) : "—"}</TableCell>
                <TableCell className="text-right tabular-nums">{i < vb.length ? value(vb[i], b.currency) : "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </details>
    </Panel>
  );
}

import { getFormatter, getTranslations } from "next-intl/server";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type DayFigures, dayValue, TREND_METRICS, type TrendMetric } from "@/lib/compare-view";

const W = 600;
const H = 160;
const MONEY: TrendMetric[] = ["spend", "cpc", "cpm", "cpl"];

type Side = { name: string; currency: string; days: DayFigures[] };

/** A path through the values, broken where a day has none; a lone value is a dot (round cap on a tiny segment). */
function line(values: (number | null)[], n: number, max: number) {
  const x = (i: number) => (n === 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number) => H - (max > 0 ? (v / max) * H : 0);
  return values
    .map((v, i) => {
      if (v === null) return "";
      const start = i === 0 || values[i - 1] === null;
      const lone = start && (i === values.length - 1 || values[i + 1] === null);
      return `${start ? "M" : "L"}${x(i)},${y(v)}${lone ? " l0.01,0" : ""}`;
    })
    .join(" ");
}

/**
 * Both sides' daily figures for one metric on one chart (A solid, B dashed), with a legend and the same data as a
 * table. Dates on the axis when both cover the same days, "day 1 … n" otherwise; money in two currencies gets a scale
 * per line.
 */
export async function CompareTrend({ a, b, metric, sameDays }: { a: Side; b: Side; metric: TrendMetric; sameDays: boolean }) {
  const [t, format] = await Promise.all([getTranslations("compare.trend"), getFormatter()]);
  const n = Math.max(a.days.length, b.days.length);
  const va = a.days.map((d) => dayValue(d, metric));
  const vb = b.days.map((d) => dayValue(d, metric));
  const money = MONEY.includes(metric);
  const own = money && a.currency !== b.currency;
  const top = (values: (number | null)[]) => Math.max(0, ...values.map((v) => v ?? 0));
  const shared = Math.max(top(va), top(vb));
  const value = (v: number | null, currency: string) =>
    v === null
      ? "—"
      : money
        ? format.number(v, { style: "currency", currency })
        : metric === "ctr"
          ? format.number(v, { style: "percent", maximumFractionDigits: 2 })
          : format.number(v, { maximumFractionDigits: 0 });
  const date = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const label = (i: number) => (sameDays ? date(a.days[i].day) : t("dayN", { n: i + 1 }));

  return (
    <section aria-labelledby="compare-trend-title" className="glass-dense grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-3 rounded-lg p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="compare-trend-title" className="text-base font-semibold">
          {t("title")}
        </h2>
        <LiveFilterForm keep={["kind", "a", "b", "period", "from", "to", "split", "aFrom", "aTo", "bFrom", "bTo", "per"]} aria-label={t("title")} className="grid min-w-0 gap-1.5">
          <Label htmlFor="compare-metric">{t("metric")}</Label>
          <NativeSelect id="compare-metric" name="metric" defaultValue={metric}>
            {TREND_METRICS.map((m) => (
              <option key={m} value={m}>
                {t(`metrics.${m}`)}
              </option>
            ))}
          </NativeSelect>
        </LiveFilterForm>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
        <li className="inline-flex min-w-0 items-center gap-1.5">
          <span aria-hidden className="h-0.5 w-4 shrink-0 rounded-full bg-chart-1" />
          <span className="truncate">{t("legend", { side: "A", name: a.name })}</span>
        </li>
        <li className="inline-flex min-w-0 items-center gap-1.5">
          <span aria-hidden className="w-4 shrink-0 border-t-2 border-dashed border-chart-2" />
          <span className="truncate">{t("legend", { side: "B", name: b.name })}</span>
        </li>
      </ul>
      {own && <p className="text-xs text-muted-foreground">{t("ownScales")}</p>}
      <div className="grid gap-1">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden className="h-40 w-full overflow-visible">
          {[0.25, 0.5, 0.75].map((f) => (
            <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} className="stroke-border" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          ))}
          <line x1={0} x2={W} y1={H} y2={H} className="stroke-border" vectorEffect="non-scaling-stroke" />
          <path d={line(va, n, own ? top(va) : shared)} fill="none" className="stroke-chart-1" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          <path
            d={line(vb, n, own ? top(vb) : shared)}
            fill="none"
            className="stroke-chart-2"
            strokeWidth={2}
            strokeDasharray="6 4"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <div aria-hidden className="flex justify-between text-xs text-muted-foreground tabular-nums">
          <span>{label(0)}</span>
          {n > 1 && <span>{label(n - 1)}</span>}
        </div>
      </div>
      <details>
        <summary className="w-fit cursor-pointer rounded-md text-sm font-medium text-text-secondary hover:text-foreground">{t("showTable")}</summary>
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
                    {sameDays ? label(i) : `${label(i)} (${[a.days[i], b.days[i]].map((d) => (d ? date(d.day) : "—")).join(" / ")})`}
                  </span>
                </TableHead>
                <TableCell className="text-right tabular-nums">{i < va.length ? value(va[i], a.currency) : "—"}</TableCell>
                <TableCell className="text-right tabular-nums">{i < vb.length ? value(vb[i], b.currency) : "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </details>
    </section>
  );
}

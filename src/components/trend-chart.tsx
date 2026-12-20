// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { useId } from "react";
import { useFormatter, useTranslations } from "next-intl";

/*
 * Chart (STATE-MAPS.md): populated · all zero (a flat line on the baseline and a note, never an empty box) · one series.
 * One measure over time, as a line on a quiet fill. Ticks are "nice" (the top is 1, 1.5, 2, 2.5, 3, 4, 5, 6 or 8 × 10ⁿ
 * and the steps between are round), tick values are tabular figures, the unit is written once on the top tick, labels
 * sit inside the plot so the line gets the full width. The signature (owner #34: it must encode something): the time
 * axis is an ink rule with one tick per day of the period (per week past 31 days), each tick exactly under its point,
 * and today's tick in the live colour, longer. Today is still running: its segment is dashed, its point hollow, and the
 * axis says "dziś" instead of a date. Data lines keep round joins (a mitre would overshoot a peak). The chart is
 * drawn twice, wide and narrow, and the container picks one, so axis text is never scaled down on a phone. Screen
 * readers get the same numbers as a table. Money is filled with engraved rows (the suite's volume fill, as on the
 * door screens and in Road), other measures with a faint tint.
 */
type Point = { label: string; value: number };

function niceMax(max: number) {
  if (max <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (max <= step * pow) return step * pow;
  return 10 * pow;
}

/** Split [0, max] into 2–5 equal steps whose size is itself round (1, 2, 2.5 or 5 × 10ⁿ). */
function tickValues(max: number) {
  for (const n of [3, 4, 5, 2]) {
    const step = max / n;
    const pow = 10 ** Math.floor(Math.log10(step));
    if ([1, 2, 2.5, 5].some((r) => Math.abs(step / pow - r) < 1e-9)) return Array.from({ length: n + 1 }, (_, i) => i * step);
  }
  return [0, max / 2, max];
}

function Plot({
  points,
  width,
  height,
  labelEvery,
  todayIndex,
  fmt,
  unitTop,
  todayLabel,
  money,
}: {
  points: Point[];
  width: number;
  height: number;
  labelEvery: number;
  todayIndex?: number;
  fmt: (n: number) => string;
  unitTop: string;
  todayLabel: string;
  /** Money is filled with engraved rows (the suite's volume fill); other measures keep a faint tint. */
  money?: string;
}) {
  const top = 24;
  const bottom = height - 24;
  // Zero sits 4 px above the axis: a run of zero days reads as data on the floor, not as a coloured axis.
  const floor = bottom - 4;
  const left = 4;
  const right = width - 4;
  const max = niceMax(Math.max(...points.map((p) => p.value)));
  const ticks = tickValues(max);
  const x = (i: number) => left + (points.length === 1 ? (right - left) / 2 : (i / (points.length - 1)) * (right - left));
  const y = (v: number) => floor - (v / max) * (floor - top);
  const path = (ps: Point[], from = 0) => ps.map((p, i) => `${i ? "L" : "M"}${x(i + from).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
  const last = points.length - 1;
  const partial = todayIndex === last && last > 0;
  const line = path(partial ? points.slice(0, last) : points);
  const tail = partial ? path(points.slice(last - 1), last - 1) : "";
  const close = (to: number, from: number) => `L${x(to).toFixed(1)},${floor}L${x(from).toFixed(1)},${floor}Z`;
  // Money booked so far is engraved densely; today's stretch, still running, only every other row (critic 2026-12-20:
  // an unfinished day must not read as booked water).
  const area = partial ? `${line}${close(last - 1, 0)}` : `${path(points)}${close(last, 0)}`;
  const todayArea = partial ? `${tail}${close(last, last - 1)}` : "";
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full overflow-visible" aria-hidden="true">
      {ticks.map((v, i) =>
        i === 0 ? null : (
          <g key={i}>
            <line x1={left} x2={right} y1={y(v)} y2={y(v)} className="stroke-border" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <text x={left} y={y(v) - 4} className="fill-muted-foreground text-xs tabular-nums">
              {fmt(v)}
              {i === ticks.length - 1 && unitTop && <tspan dx="3">{unitTop}</tspan>}
            </text>
          </g>
        ),
      )}
      {/* The day axis: the baseline in ink, a tick under every day's point, today's tick in the live colour. */}
      <line x1={left} x2={right} y1={bottom} y2={bottom} className="stroke-foreground" strokeWidth={1} />
      {points.map((_, i) =>
        i === todayIndex ? (
          <line key={i} x1={x(i)} x2={x(i)} y1={bottom} y2={bottom + 8} className="stroke-brand-ink" strokeWidth={2} />
        ) : points.length <= 31 || i % 7 === 0 ? (
          <line key={i} x1={x(i)} x2={x(i)} y1={bottom} y2={bottom + 4} className="stroke-foreground" strokeWidth={1} />
        ) : null,
      )}
      {money ? (
        <>
          <defs>
            <pattern id={money} width={4} height={3} patternUnits="userSpaceOnUse">
              <rect width={4} height={1} className="fill-chart-1" fillOpacity={0.45} />
            </pattern>
            <pattern id={`${money}-today`} width={4} height={6} patternUnits="userSpaceOnUse">
              <rect width={4} height={1} className="fill-chart-1" fillOpacity={0.45} />
            </pattern>
          </defs>
          <path d={area} fill={`url(#${money})`} />
          {partial && <path d={todayArea} fill={`url(#${money}-today)`} />}
        </>
      ) : (
        <>
          <path d={area} className="fill-chart-1" fillOpacity={0.07} />
          {partial && <path d={todayArea} className="fill-chart-1" fillOpacity={0.035} />}
        </>
      )}
      <path d={line} fill="none" className="stroke-chart-1" strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
      {partial && <path d={tail} fill="none" className="stroke-chart-1" strokeWidth={1.75} strokeDasharray="3 3" />}
      <circle
        cx={x(last)}
        cy={y(points[last].value)}
        r={3}
        className={partial ? "fill-card stroke-chart-1" : "fill-chart-1 stroke-card"}
        strokeWidth={partial ? 1.5 : 2}
      />
      {points.map((p, i) =>
        // The last label is always today's or the period's end; the regular label before it gives way when too close.
        i === last || (i % labelEvery === 0 && last - i >= labelEvery) ? (
          <text
            key={i}
            x={x(i)}
            y={height - 4}
            textAnchor={i === 0 ? "start" : i === last ? "end" : "middle"}
            className="fill-muted-foreground text-xs tabular-nums"
          >
            {i === todayIndex ? todayLabel : p.label}
          </text>
        ) : null,
      )}
    </svg>
  );
}

export function TrendChart({
  points,
  label,
  currency,
  todayIndex,
  emptyNote,
}: {
  points: Point[];
  /** What the line measures, for screen readers and the table caption. */
  label: string;
  /** ISO code: values are money, the code is written once on the top tick. */
  currency?: string;
  todayIndex?: number;
  /** Shown under the chart when every value is zero. */
  emptyNote?: string;
}) {
  const format = useFormatter();
  const t = useTranslations("chart");
  const fmt = (n: number) => format.number(n, { maximumFractionDigits: n < 10 ? 1 : 0 });
  const unitTop = currency ? (format.number(0, { style: "currency", currency, currencyDisplay: "narrowSymbol" }).replace(/[\d\s.,\u00a0]/g, "") || currency) : "";
  const allZero = points.every((p) => p.value === 0);
  const id = useId().replace(/:/g, "");
  const common = { points, fmt, unitTop, todayIndex, todayLabel: t("today") };
  return (
    <figure className="@container/chart grid gap-2">
      <div className="hidden @lg/chart:block">
        <Plot {...common} money={currency ? `rows-w${id}` : undefined} width={720} height={240} labelEvery={Math.max(1, Math.ceil(points.length / 8))} />
      </div>
      <div className="@lg/chart:hidden">
        <Plot {...common} money={currency ? `rows-n${id}` : undefined} width={360} height={200} labelEvery={Math.max(1, Math.ceil(points.length / 4))} />
      </div>
      {allZero && emptyNote && <figcaption className="text-xs text-muted-foreground">{emptyNote}</figcaption>}
      {!allZero && todayIndex === points.length - 1 && <figcaption className="text-xs text-muted-foreground">{t("partial")}</figcaption>}
      <table className="sr-only">
        <caption>{label}</caption>
        <tbody>
          {points.map((p, i) => (
            <tr key={i}>
              <th scope="row">{p.label}</th>
              <td>{currency ? format.number(p.value, { style: "currency", currency }) : format.number(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { useFormatter, useTranslations } from "next-intl";
import { useId, useState, type KeyboardEvent } from "react";
import { cn } from "cn";

/*
 * DayBars (DESIGN.md v3, chart grammar: a quantity per day is bars). One solid bar per day (per week past 45 days) in
 * the series colour; a day still running is a light bar with a dashed edge and says "(trwa)". Y labels sit in a gutter
 * outside the plot with at most three gridlines; an optional dashed average is labelled. The readout above the plot
 * states the period's total, or the hovered or focused day. The plot is one focus stop: ←/→ move by day, Home/End jump,
 * the readout is announced. The same numbers are a table, hidden until "Pokaż tabelę".
 */
export type DayPoint = { label: string; value: number };

/** Past 45 points, sums of 7 consecutive points (labelled by their first); the running point keeps its bucket partial. */
export function bucket(points: DayPoint[], todayIndex?: number) {
  if (points.length <= 45) return { points, todayIndex, weekly: false };
  const out: DayPoint[] = [];
  for (let i = 0; i < points.length; i += 7) {
    const week = points.slice(i, i + 7);
    out.push({ label: week[0].label, value: week.reduce((s, p) => s + p.value, 0) });
  }
  return { points: out, todayIndex: todayIndex === undefined ? undefined : Math.floor(todayIndex / 7), weekly: true };
}

/** Mean of the finished points: a period still running would pull the average down. Null without one. */
export function averageOf(points: DayPoint[], todayIndex?: number) {
  const done = points.filter((_, i) => i !== todayIndex);
  return done.length ? done.reduce((s, p) => s + p.value, 0) / done.length : null;
}

/** The smallest round top (1, 2, 2.5 or 5 × 10ⁿ) that holds the max, and up to three ticks under it. */
export function scale(max: number) {
  if (max <= 0) return { top: 1, ticks: [0.5, 1] };
  const pow = 10 ** Math.floor(Math.log10(max));
  const top = ([1, 2, 2.5, 5, 10].find((r) => max <= r * pow) ?? 10) * pow;
  return { top, ticks: [top / 2, top] };
}

export function DayBars({
  points: days,
  label,
  currency,
  todayIndex: todayDay,
  average: showAverage = true,
  emptyNote,
}: {
  points: DayPoint[];
  /** What the bars measure, with the period ("Wydatki dziennie, 1–21 gru"): the plot's name and the table caption. */
  label: string;
  /** ISO code: values are money. */
  currency?: string;
  /** The point still running (usually today), drawn partial. */
  todayIndex?: number;
  average?: boolean;
  /** Shown under the plot when every value is zero. */
  emptyNote?: string;
}) {
  const t = useTranslations("chart");
  const format = useFormatter();
  const id = useId();
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const { points, todayIndex, weekly } = bucket(days, todayDay);
  const money = (n: number) => (currency ? format.number(n, { style: "currency", currency, maximumFractionDigits: n >= 1000 ? 0 : 2 }) : format.number(n));
  const short = (n: number) => (currency ? format.number(n, { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }) : format.number(n, { notation: "compact" }));
  const name = (i: number) => {
    const day = weekly ? t("week", { day: points[i].label }) : points[i].label;
    return i === todayIndex ? t("running", { day }) : day;
  };
  const total = points.reduce((s, p) => s + p.value, 0);
  const avg = showAverage ? averageOf(points, todayIndex) : null;
  const { top, ticks } = scale(Math.max(...points.map((p) => p.value), avg ?? 0));
  const allZero = points.every((p) => p.value === 0);
  const last = points.length - 1;
  const labelEvery = Math.max(1, Math.ceil(points.length / 7));
  const move = (e: KeyboardEvent) => {
    const to = { ArrowLeft: (active ?? last + 1) - 1, ArrowRight: (active ?? -1) + 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setActive(Math.min(last, Math.max(0, to)));
  };
  return (
    <figure className="@container/day-bars grid gap-5">
      <p id={`${id}-readout`} aria-live="polite" className="text-sm text-text-secondary tabular-nums">
        {active === null ? t("total", { value: money(total) }) : t("readout", { day: name(active), value: money(points[active].value) })}
      </p>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        {/* Y gutter: labels outside the plot, so bars get the full width; as wide as its longest label. */}
        <div aria-hidden className="relative h-48 text-xs text-muted-foreground tabular-nums">
          {ticks.map((v) => (
            <span key={`w${v}`} className="invisible block h-0 overflow-hidden whitespace-nowrap">
              {short(v)}
            </span>
          ))}
          {ticks.map((v) => (
            <span key={v} className="absolute right-0 -translate-y-1/2 whitespace-nowrap" style={{ bottom: `${(v / top) * 100}%` }}>
              {short(v)}
            </span>
          ))}
        </div>
        <div
          role="group"
          tabIndex={0}
          aria-label={label}
          aria-describedby={`${id}-readout ${id}-keys`}
          onKeyDown={move}
          onFocus={() => setActive((a) => a ?? last)}
          onBlur={() => setActive(null)}
          onPointerLeave={() => setActive(null)}
          className="relative h-48 border-b border-foreground outline-offset-4"
        >
          {ticks.map((v) => (
            <span key={v} aria-hidden className="absolute inset-x-0 border-t border-border" style={{ bottom: `${(v / top) * 100}%` }} />
          ))}
          <div aria-hidden className="absolute inset-0 flex items-end justify-center gap-[clamp(1px,0.4%,4px)]">
            {points.map((p, i) => (
              <div key={i} className="flex h-full max-w-32 min-w-0 flex-1 items-end" onPointerEnter={() => setActive(i)}>
                <div
                  className={cn(
                    "w-full transition-opacity duration-150 motion-reduce:transition-none",
                    i === todayIndex ? "bg-chart-1/35 outline-1 -outline-offset-1 outline-chart-1 outline-dashed" : "bg-chart-1",
                    active !== null && active !== i && "opacity-45",
                  )}
                  // Zero still shows a 1 px mark: a quiet day is data on the floor, not a gap.
                  style={{ height: p.value > 0 ? `max(2px, ${(p.value / top) * 100}%)` : "1px" }}
                />
              </div>
            ))}
          </div>
          {avg !== null && avg > 0 && (
            <div aria-hidden className="absolute inset-x-0 border-t border-dashed border-muted-foreground" style={{ bottom: `${(avg / top) * 100}%` }}>
              <span className="absolute right-0 bottom-0.5 bg-background/80 px-1 text-xs text-muted-foreground tabular-nums">{t("average", { value: short(avg) })}</span>
            </div>
          )}
        </div>
        {/* Two axis rows, switched by the plot's own width: a narrow plot names the first day, the middle and the last. */}
        {[
          { key: "narrow", show: "@md/day-bars:hidden", tick: (i: number) => i === 0 || (last >= 4 && i === Math.floor(last / 2)) },
          { key: "wide", show: "hidden @md/day-bars:flex", tick: (i: number) => i % labelEvery === 0 && last - i >= Math.max(labelEvery, 2) },
        ].map((row) => (
          <div key={row.key} aria-hidden className={cn("col-start-2 flex justify-center gap-[clamp(1px,0.4%,4px)] pt-1 text-xs text-muted-foreground tabular-nums", row.show)}>
            {points.map((p, i) => (
              // Flex, not text-align: a label wider than its slot overflows inwards (the last one to the left), never past the plot.
              <span key={i} className={cn("flex max-w-32 min-w-0 flex-1 whitespace-nowrap", i === last ? "justify-end" : i === 0 ? "justify-start" : "justify-center")}>
                {i === last ? (i === todayIndex ? t("todayRunning") : p.label) : row.tick(i) ? p.label : ""}
              </span>
            ))}
          </div>
        ))}
      </div>
      <p id={`${id}-keys`} className="sr-only">
        {t("keys")}
      </p>
      {allZero && emptyNote && <figcaption className="text-xs text-muted-foreground">{emptyNote}</figcaption>}
      <div>
        <button type="button" aria-expanded={table} aria-controls={`${id}-table`} onClick={() => setTable((v) => !v)} className="relative text-xs text-text-secondary underline underline-offset-4 after:absolute after:inset-x-0 after:top-1/2 after:h-10 after:-translate-y-1/2 after:content-[''] hover:text-foreground pointer-coarse:after:h-11">
          {t(table ? "hideTable" : "showTable")}
        </button>
      </div>
      {/* The class sits on a box: a table with `sr-only` stays as tall as its rows and stretches the page unseen. */}
      <div id={`${id}-table`} className={table ? undefined : "sr-only"}>
        <table className="w-full max-w-sm text-sm tabular-nums">
          <caption className="sr-only">{label}</caption>
          <tbody>
            {points.map((p, i) => (
              <tr key={i} className="border-b border-border">
                <th scope="row" className="py-1 text-left font-normal text-text-secondary">
                  {name(i)}
                </th>
                <td className="py-1 text-right">{money(p.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

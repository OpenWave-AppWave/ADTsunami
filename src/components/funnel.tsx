"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { useFormatter, useTranslations } from "next-intl";
import type { CSSProperties, ReactNode } from "react";
import { cn } from "cn";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/*
 * Funnel (DESIGN.md v3.1: stages are a funnel). Kept simple on purpose. On a wide container one shape runs left to
 * right: each step is a column whose band is as tall as its share of the first step, in its stage colour, curving into
 * the next step's height. Above the band the count, on it the share of leads, under it the label and the conversion from
 * the step before. On a phone the steps stack as labelled bars. A hairline runs through the middle, so a step with none
 * is a visible zero. Each step is one focus stop; its tooltip adds how many dropped. Counts are not assumed to nest, so
 * a share or a step above 100 % is shown as it is and the band is capped. What a step cost belongs beside the funnel.
 */
export type FunnelTone = "stage1" | "stage2" | "stage3" | "stage4" | "stage5" | "stage6" | "success" | "warning" | "danger" | "neutral";
export type FunnelStage = { key: string; label: string; count: number; tone: FunnelTone; note?: ReactNode };

const TONE: Record<FunnelTone, { bg: string; fill: string }> = {
  stage1: { bg: "bg-stage-1", fill: "fill-stage-1" },
  stage2: { bg: "bg-stage-2", fill: "fill-stage-2" },
  stage3: { bg: "bg-stage-3", fill: "fill-stage-3" },
  stage4: { bg: "bg-stage-4", fill: "fill-stage-4" },
  stage5: { bg: "bg-stage-5", fill: "fill-stage-5" },
  stage6: { bg: "bg-stage-6", fill: "fill-stage-6" },
  success: { bg: "bg-success", fill: "fill-success" },
  warning: { bg: "bg-warning", fill: "fill-warning" },
  danger: { bg: "bg-destructive", fill: "fill-destructive" },
  neutral: { bg: "bg-chart-5", fill: "fill-chart-5" },
};

/** Share of the first step, conversion from the step before (null when that step is 0) and the drop (never negative). */
export function funnelRows<S extends { count: number }>(stages: S[]) {
  const base = stages[0]?.count ?? 0;
  return stages.map((s, i) => {
    const prev = i ? stages[i - 1].count : null;
    return {
      ...s,
      share: base > 0 ? s.count / base : 0,
      step: prev ? s.count / prev : null,
      dropped: prev === null ? 0 : Math.max(0, prev - s.count),
      width: base > 0 ? Math.min(1, s.count / base) : 0,
    };
  });
}

/** Half the band's height in the shape (of a 100 high view box): never thinner than a line while a step has leads. */
const half = (w: number, count: number) => (count > 0 ? Math.max(1.5, w * 46) : 0);
/** The flat part of a column, where its numbers stand (per cent); the rest curves into the next step. */
const FLAT = 55;

/** One column of the shape: flat at this step's height, then a curve to the next step's. */
function segment(i: number, h: number, hn: number) {
  const x0 = i * 100, xf = x0 + FLAT, x1 = x0 + 100, k = (100 - FLAT) / 2;
  return `M${x0} ${50 - h}H${xf}C${xf + k} ${50 - h} ${x1 - k} ${50 - hn} ${x1} ${50 - hn}V${50 + hn}C${x1 - k} ${50 + hn} ${xf + k} ${50 + h} ${xf} ${50 + h}H${x0}Z`;
}

export function Funnel({ stages, label, emptyNote }: { stages: FunnelStage[]; label: string; emptyNote?: string }) {
  const t = useTranslations("chart");
  const format = useFormatter();
  const rows = funnelRows(stages);
  const pct = (v: number) => format.number(v, { style: "percent", maximumFractionDigits: v < 0.1 && v > 0 ? 1 : 0 });
  if (!rows.length || rows[0].count === 0) return emptyNote ? <p className="text-sm text-text-secondary">{emptyNote}</p> : null;
  const n = rows.length;
  const hs = rows.map((r) => half(r.width, r.count));
  return (
    <TooltipProvider>
      <div className="@container/funnel">
        <div className="relative">
          {/* Wide: the shape fills the middle row (3 rem down, 7 rem high), under the steps' text. */}
          <svg aria-hidden viewBox={`0 0 ${n * 100} 100`} preserveAspectRatio="none" className="absolute inset-x-0 top-12 hidden h-28 w-full @lg/funnel:block">
            <line x1={0} x2={n * 100} y1={50} y2={50} className="stroke-border" vectorEffect="non-scaling-stroke" />
            {rows.map((r, i) => (
              <path key={r.key} d={segment(i, hs[i], hs[Math.min(i + 1, n - 1)])} className={TONE[r.tone].fill} />
            ))}
          </svg>
          <ol
            aria-label={label}
            style={{ "--n": n } as CSSProperties}
            className="relative grid gap-y-4 @lg/funnel:grid-cols-[repeat(var(--n),minmax(0,1fr))] @lg/funnel:grid-rows-[3rem_7rem_auto] @lg/funnel:gap-y-0"
          >
            {rows.map((r, i) => {
              const facts = [
                t("funnelShare", { value: pct(r.share) }),
                r.step === null ? null : t("funnelStep", { value: pct(r.step) }),
                i > 0 && r.dropped > 0 ? t("funnelDroppedLabel", { count: r.dropped }) : null,
              ].filter(Boolean) as string[];
              return (
                <Tooltip key={r.key}>
                  <TooltipTrigger asChild>
                    {/* Phone: label and facts left, count right, the bar under them. Wide: one column of the shared grid. */}
                    <li
                      tabIndex={0}
                      className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 rounded-sm outline-offset-2 @lg/funnel:row-span-3 @lg/funnel:grid-cols-1 @lg/funnel:grid-rows-subgrid @lg/funnel:gap-y-0"
                    >
                      <div className="col-start-1 row-start-1 grid content-start gap-0.5 @lg/funnel:row-start-3 @lg/funnel:w-[55%] @lg/funnel:justify-items-center @lg/funnel:pt-2 @lg/funnel:text-center @lg/funnel:whitespace-nowrap">
                        <span className="text-sm font-medium">{r.label}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          <span className="@lg/funnel:hidden">{facts.slice(0, 2).join(" · ")}</span>
                          <span className="hidden @lg/funnel:inline">{r.step !== null && t("funnelStep", { value: pct(r.step) })}</span>
                        </span>
                      </div>
                      <div className="col-start-2 row-start-1 flex items-center gap-2 self-start @lg/funnel:col-start-1 @lg/funnel:w-[55%] @lg/funnel:justify-center @lg/funnel:self-end @lg/funnel:pb-2 @lg/funnel:whitespace-nowrap">
                        <span className="text-lg font-medium tabular-nums @lg/funnel:text-2xl">{format.number(r.count)}</span>
                        {r.note}
                      </div>
                      <div className="hidden w-[55%] items-center justify-center @lg/funnel:row-start-2 @lg/funnel:flex">
                        <span className="rounded-full border border-border bg-background px-2 py-0.5 text-xs font-medium tabular-nums">{pct(r.share)}</span>
                      </div>
                      <div aria-hidden className="col-span-2 row-start-2 h-2 bg-foreground/5 @lg/funnel:hidden">
                        <div className={cn("h-full", TONE[r.tone].bg)} style={{ width: r.count > 0 ? `max(2px, ${r.width * 100}%)` : "0px" }} />
                      </div>
                    </li>
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    <span className="block font-medium">
                      {r.label}: {format.number(r.count)}
                    </span>
                    {facts.map((f) => (
                      <span key={f} className="block">
                        {f}
                      </span>
                    ))}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </ol>
        </div>
      </div>
    </TooltipProvider>
  );
}

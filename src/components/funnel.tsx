"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cn } from "cn";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/*
 * Funnel (DESIGN.md v3: stages are a funnel). An inverted pyramid: each step is a band centred on a faint track (the
 * first step's width), as wide as its share of the first step, in its stage colour; a step with none still shows its
 * track. Between two steps a neck joins the band edges without a gap, and the number that dropped stands in the
 * numbers column. Every row has the same height, so the shape reads at a glance: count and step change on one line, share
 * and conversion under it, the same facts in a tooltip on hover and keyboard focus. Counts are not assumed to nest (a
 * lead can reach a later step without an earlier one), so a share or a step above 100 % is shown as it is and the band
 * is capped. What a step cost belongs beside the funnel, not in it.
 */
export type FunnelTone = "stage1" | "stage2" | "stage3" | "stage4" | "stage5" | "stage6" | "success" | "warning" | "danger" | "neutral";
export type FunnelStage = { key: string; label: string; count: number; tone: FunnelTone; note?: ReactNode };

const FILL: Record<FunnelTone, string> = {
  stage1: "bg-stage-1",
  stage2: "bg-stage-2",
  stage3: "bg-stage-3",
  stage4: "bg-stage-4",
  stage5: "bg-stage-5",
  stage6: "bg-stage-6",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
  neutral: "bg-chart-5",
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

/** A band's width: its share, but never thinner than a 2 px stub, so a step with leads never disappears. */
const bandWidth = (w: number, count: number) => (count > 0 ? `max(2px, ${w * 100}%)` : "0px");

// Label, track, numbers: one grid for steps and necks, so bands, necks and numbers line up down the funnel.
const COLS = "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 @lg/funnel:grid-cols-[7.5rem_minmax(0,1fr)_minmax(15rem,auto)]";

export function Funnel({ stages, label, emptyNote }: { stages: FunnelStage[]; label: string; emptyNote?: string }) {
  const t = useTranslations("chart");
  const format = useFormatter();
  const rows = funnelRows(stages);
  const pct = (v: number) => format.number(v, { style: "percent", maximumFractionDigits: v < 0.1 && v > 0 ? 1 : 0 });
  if (!rows.length || rows[0].count === 0) return emptyNote ? <p className="text-sm text-text-secondary">{emptyNote}</p> : null;
  return (
    <TooltipProvider>
      <ol aria-label={label} className="@container/funnel grid gap-y-3 @lg/funnel:gap-y-0">
        {rows.map((r, i) => {
          const next = rows[i + 1];
          const facts = [
            t("funnelShare", { value: pct(r.share) }),
            r.step === null ? null : t("funnelStep", { value: pct(r.step) }),
            i > 0 && r.dropped > 0 ? t("funnelDroppedLabel", { count: r.dropped }) : null,
          ].filter(Boolean) as string[];
          return (
            <li key={r.key} className="grid">
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* Narrow: label and numbers on one line, the track under them. Wide: label, track, numbers. */}
                  <div tabIndex={0} className={cn(COLS, "items-center gap-y-1 rounded-sm outline-offset-2 hover:bg-accent focus-visible:bg-accent")}>
                    <span className="truncate text-sm">{r.label}</span>
                    <div aria-hidden className="col-span-2 row-start-2 flex h-10 justify-center bg-foreground/5 @lg/funnel:col-span-1 @lg/funnel:col-start-2 @lg/funnel:row-start-1">
                      <div className={cn("h-full", FILL[r.tone])} style={{ width: bandWidth(r.width, r.count) }} />
                    </div>
                    <div className="grid justify-items-end leading-tight @lg/funnel:justify-items-start">
                      <span className="flex items-center gap-2">
                        <span className="text-base font-medium tabular-nums">{format.number(r.count)}</span>
                        {r.note}
                      </span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {facts.slice(0, 2).join(" · ")}
                      </span>
                    </div>
                  </div>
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
              {next && (
                // Wide only: the neck joins this band's edges to the next one's without a gap; the drop sits level with
                // it in the numbers column. On a phone the bands stack with a gap and the tooltip says the drop.
                <div aria-hidden className={cn(COLS, "hidden items-center @lg/funnel:grid")}>
                  <span />
                  <div className="relative h-4">
                    <div
                      className={cn("absolute inset-0 opacity-35", FILL[next.tone])}
                      style={{ clipPath: `polygon(${50 - r.width * 50}% 0, ${50 + r.width * 50}% 0, ${50 + next.width * 50}% 100%, ${50 - next.width * 50}% 100%)` }}
                    />
                  </div>
                  <span className="text-xs leading-4 text-muted-foreground tabular-nums">{next.dropped > 0 && t("funnelDropped", { count: format.number(next.dropped) })}</span>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </TooltipProvider>
  );
}

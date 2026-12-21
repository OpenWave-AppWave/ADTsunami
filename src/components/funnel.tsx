"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { useFormatter, useTranslations } from "next-intl";
import type { CSSProperties, ReactNode } from "react";
import { cn } from "cn";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/*
 * Funnel (DESIGN.md v3: stages are a funnel). An inverted pyramid: each step is a band centred on one axis, as wide as
 * its share of the first step, in its stage colour; between two steps a lighter neck narrows from one width
 * to the next and says how many dropped. Each row says its count, its share of the first step and its conversion from
 * the step before, and repeats them in a tooltip on hover and keyboard focus. Counts are not assumed to nest (a lead can
 * reach a later step without an earlier one), so a share or a step above 100 % is shown as it is and the band is capped.
 */
export type FunnelTone = "stage1" | "stage2" | "stage3" | "stage4" | "stage5" | "stage6" | "success" | "warning" | "danger" | "neutral";
export type FunnelStage = { key: string; label: string; count: number; tone: FunnelTone; aside?: ReactNode; note?: ReactNode };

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

export function Funnel({ stages, label, emptyNote }: { stages: FunnelStage[]; label: string; emptyNote?: string }) {
  const t = useTranslations("chart");
  const format = useFormatter();
  const rows = funnelRows(stages);
  const pct = (v: number) => format.number(v, { style: "percent", maximumFractionDigits: v < 0.1 && v > 0 ? 1 : 0 });
  if (!rows.length || rows[0].count === 0) return emptyNote ? <p className="text-sm text-text-secondary">{emptyNote}</p> : null;
  return (
    <TooltipProvider>
      <ol aria-label={label} className="@container/funnel grid">
        {rows.map((r, i) => {
          const mark = FILL[r.tone];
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
                  {/* Narrow: label and count on one line, the band full width under them, then the facts. Wide: label,
                      band, then count and facts in a fixed column, so every row's numbers align. One element each. */}
                  <div
                    tabIndex={0}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-1 outline-offset-2 hover:bg-accent focus-visible:bg-accent @xl/funnel:grid-cols-[9rem_minmax(0,1fr)_15rem]"
                  >
                    <span className="truncate text-sm @xl/funnel:row-span-2">{r.label}</span>
                    <span className="text-base tabular-nums @xl/funnel:col-start-3 @xl/funnel:row-start-1">{format.number(r.count)}</span>
                    <div aria-hidden className="col-span-2 flex h-7 justify-center @xl/funnel:col-span-1 @xl/funnel:col-start-2 @xl/funnel:row-span-2 @xl/funnel:row-start-1">
                      <div className={cn("h-full", mark)} style={{ width: bandWidth(r.width, r.count) }} />
                    </div>
                    <div className="col-span-2 flex flex-wrap items-baseline gap-x-3 @xl/funnel:col-span-1 @xl/funnel:col-start-3">
                      <span className="text-xs text-muted-foreground tabular-nums">{facts.slice(0, 2).join(", ")}</span>
                      {r.note}
                    </div>
                    {r.aside && <div className="col-span-2 @xl/funnel:col-span-1 @xl/funnel:col-start-3">{r.aside}</div>}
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
                // The neck after this step: its width narrowing to the next one's, lighter, with the number that dropped.
                <div aria-hidden className="grid grid-cols-1 items-center @xl/funnel:grid-cols-[9rem_minmax(0,1fr)_15rem] @xl/funnel:gap-x-4">
                  <span className="hidden @xl/funnel:block" />
                  <div className="relative h-3.5">
                    <div
                      className={cn("absolute inset-0 opacity-30", FILL[next.tone])}
                      style={{ clipPath: `polygon(${50 - r.width * 50}% 0, ${50 + r.width * 50}% 0, ${50 + next.width * 50}% 100%, ${50 - next.width * 50}% 100%)` }}
                    />
                    {next.dropped > 0 && (
                      // Right of the wider edge; a spacer that shrinks keeps the number inside the row when a band is full width.
                      <div className="absolute inset-0 flex items-center">
                        <span className="shrink basis-[calc(50%+0.25rem+var(--w)*50%)]" style={{ "--w": r.width } as CSSProperties} />
                        <span className="shrink-0 bg-background px-1 text-xs text-muted-foreground tabular-nums">
                          {t("funnelDropped", { count: format.number(next.dropped) })}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </TooltipProvider>
  );
}

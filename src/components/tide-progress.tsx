"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { cn } from "cn";
import type { CSSProperties, ReactNode } from "react";
import { useVisiblePending } from "@/components/ui/pending-button";

/*
 * TideProgress: a process drawn as water (owner #48, #50). The level rises in the same engraved ink rows as the door
 * screens' sea and the Road. With a real denominator (`value` of `of`: images done of N, bytes sent, accounts synced)
 * the level is exactly that share; without one the water swells gently around the middle (sines only, transform only)
 * and the words carry the state. Under reduced motion the swell stands still.
 *
 * It always says, in words: what is happening now (`label`), where it is among its `stages`, and what to expect
 * (`expect`, e.g. "Zwykle około 30 s. Możesz zamknąć tę stronę, wynik pojawi się tutaj."). The end state belongs to
 * the caller: what happened and the next step, one primary action.
 *
 * Accessibility: role=progressbar with aria-valuenow only when the share is known; the label is the accessible name and
 * live updates go through the polite status line under it.
 *
 * `active` (for work started on this page): keep the component mounted and switch it; the status region then exists
 * before its text arrives (screen readers announce it), and the water follows the system's pending rhythm: shown after
 * 300 ms, held at least 500 ms, so quick work never flashes. Without `active` (a state the server rendered, such as a
 * queued transcription) it shows at once.
 */
export type TideStage = { key: string; label: ReactNode };

export function TideProgress({
  label,
  value,
  of,
  stages,
  current,
  expect,
  figure,
  active,
  className,
}: {
  /** What is happening now, as a sentence ("Generuję 4 zdjęcia"). */
  label: string;
  value?: number;
  of?: number;
  stages?: TideStage[];
  /** The key of the stage running now; earlier stages read as done. */
  current?: string;
  /** What to expect: time, and whether the member may leave. */
  expect?: ReactNode;
  /** The progress in the member's units ("12,3 MB z 104,9 MB"), in place of "value / of". */
  figure?: ReactNode;
  /** Work started here: mount always, switch with this. */
  active?: boolean;
  className?: string;
}) {
  const visible = useVisiblePending(active ?? true);
  const shown = active === undefined ? true : visible;
  const known = value !== undefined && of !== undefined && of > 0;
  const share = known ? Math.min(1, Math.max(0, value / of)) : undefined;
  const at = stages && current ? stages.findIndex((s) => s.key === current) : -1;
  return (
    // Children keep their positions while hidden, so the status region stays mounted and is announced when it fills.
    <div className={shown ? cn("grid gap-3 animate-[skeleton-in_150ms_ease_both]", className) : "contents"}>
      {shown && (
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={known ? 0 : undefined}
        aria-valuemax={known ? of : undefined}
        aria-valuenow={known ? value : undefined}
        className="relative h-10 overflow-hidden shadow-[inset_0_1px_0_var(--border),inset_0_-1px_0_var(--input)]"
      >
        {/* A full-height block moved down so its surface sits at the level: the rise animates transform only. The
            surface is the live-colour wave of the sign-in sea, drifting; under it the engraved rows. */}
        <div
          aria-hidden="true"
          style={share === undefined ? undefined : ({ "--level": share } as CSSProperties)}
          className={cn(
            "absolute inset-x-0 -top-1 bottom-0 will-change-transform",
            share === undefined
              ? "animate-[tide-swell_4.2s_ease-in-out_infinite] motion-reduce:animate-none motion-reduce:translate-y-1/2"
              : "translate-y-[calc((1-var(--level))*100%)] transition-transform duration-700 ease-out",
          )}
        >
          <div className="engraved absolute inset-x-0 top-1 bottom-0 text-foreground" />
          <svg className="absolute top-0 left-0 h-2 w-[200%] animate-[tide-drift_6s_linear_infinite] motion-reduce:animate-none" viewBox="0 0 96 8" preserveAspectRatio="none">
            <path
              d="M0 4 Q6 1 12 4 T24 4 T36 4 T48 4 T60 4 T72 4 T84 4 T96 4"
              fill="none"
              className="stroke-brand-ink"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </div>
      </div>
      )}
      <div className={shown ? "grid gap-1" : "sr-only"} role="status">
        {shown && (
          <>
            <p className="text-sm">
              {label}
              {(figure ?? known) && <span className="figure ml-2 text-text-secondary">{figure ?? `${value} / ${of}`}</span>}
            </p>
            {expect && <p className="text-xs text-pretty text-muted-foreground">{expect}</p>}
          </>
        )}
      </div>
      {shown && stages && stages.length > 1 && (
        <ol className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
          {stages.map((s, i) => (
            <li
              key={s.key}
              aria-current={i === at ? "step" : undefined}
              className={cn(
                "flex items-center gap-1.5",
                i < at ? "text-text-secondary" : i === at ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              <span aria-hidden="true" className={cn("size-1.5", i < at ? "bg-text-secondary" : i === at ? "bg-brand-ink" : "shadow-[inset_0_0_0_1px_currentColor]")} />
              {s.label}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

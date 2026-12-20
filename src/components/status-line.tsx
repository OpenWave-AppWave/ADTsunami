// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";
import type { ReactNode } from "react";

/**
 * One sentence of state above the figures (Direction B graft): what is fresh, what needs a person, what is next.
 * The dot says whether data is current (`ok`), late (`stale`) or failing (`error`); the words say the same thing, so the
 * colour is never the only cue. Items are separate statements set apart by space, not chained with a middot (owner
 * #34; a list reads as a list to screen readers). Figures inside an item go in <b>: tabular, 500, in ink.
 */
export function StatusLine({ tone = "ok", items, className }: { tone?: "ok" | "stale" | "error"; items: ReactNode[]; className?: string }) {
  const visible = items.filter(Boolean);
  return (
    <div className={cn("relative text-sm text-text-secondary", className)}>
      {/* The mark hangs in the margin on the first line, so every statement starts on the page's text edge (critic
          2026-12-20: an indented second line read as a sub-item of the first). */}
      <span aria-hidden="true" className="absolute top-0 right-full mr-2 flex h-lh items-center">
        <span className={cn("size-1.5", tone === "ok" ? "bg-success" : tone === "stale" ? "bg-warning" : "bg-destructive")} />
      </span>
      {/* Narrow: one statement per line (wrapped items read as ragged). */}
      <ul className="grid min-w-0 gap-y-1 @xl/main:flex @xl/main:flex-wrap @xl/main:gap-x-6 [&_b]:font-medium [&_b]:text-foreground [&_b]:tabular-nums">
        {visible.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

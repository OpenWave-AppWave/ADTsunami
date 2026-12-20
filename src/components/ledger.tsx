// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";
import type { ReactNode } from "react";

/*
 * Ledger: rows of a label and its number, read like a printed account (#53, readability). The label is the support
 * tier (14, secondary), the number the answer tier (ink, tabular, right-aligned), so a column of figures can be scanned
 * without reading the words. A row may carry a `tone` for overdue work. An empty ledger is the caller's one muted line, not a table of zeros.
 */
export type LedgerRow = { key: string; label: ReactNode; value: ReactNode; tone?: "attention" };

export function Ledger({ rows, label, className }: { rows: LedgerRow[]; label?: string; className?: string }) {
  return (
    <dl aria-label={label} className={cn("grid", className)}>
      {rows.map((r) => (
        <div key={r.key} className="flex min-h-9 items-baseline justify-between gap-4 py-1.5">
          <dt className="min-w-0 text-sm text-text-secondary">{r.label}</dt>
          <dd className={cn("figure shrink-0 text-base", r.tone === "attention" ? "text-destructive" : "text-foreground")}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import type { ReactNode } from "react";
import { cn } from "cn";

/**
 * Facts (DESIGN.md v3 type roles): read-only label and value pairs as a `<dl>`: the label 12 px in the muted tier,
 * 4 px above its value in ink at 14 px, so a label never reads as a value. Two columns when the container is wide
 * enough; a `wide` fact (a long answer) takes the whole row.
 */
export function Facts({ items, className }: { items: { key: string; label: ReactNode; value: ReactNode; wide?: boolean }[]; className?: string }) {
  return (
    <div className={cn("@container/facts", className)}>
      <dl className="grid gap-x-8 gap-y-5 @xl/facts:grid-cols-2">
        {items.map((f) => (
          <div key={f.key} className={cn("grid min-w-0 content-start gap-1", f.wide && "@xl/facts:col-span-2")}>
            <dt className="text-xs text-muted-foreground">{f.label}</dt>
            <dd className="text-sm text-foreground [overflow-wrap:anywhere]">{f.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

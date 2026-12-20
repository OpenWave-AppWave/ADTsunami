// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";
import type { ReactNode } from "react";

/*
 * Figure (STATE-MAPS.md): value · no value (an em dash, and the note says why) · changed (the value rolls, see
 * AnimatedNumber) · loading (Skeleton at the same size, from the page). The label sits above the value; the note under it
 * is the one comparison that matters, in words ("+12% vs poprzednie 30 dni"), coloured only when it is good or bad news.
 * `size="lg"` is the page's primary row (32/40), `md` the secondary row (24/32).
 * Almanach: the figure is set at 400 in the interface face with tabular figures (the size carries the weight). A
 * trailing unit ("zł", "h", "min") steps down to a smaller size of the scale (`unit` utility) in the secondary colour: on a screen in one currency the unit
 * never changes, so the number is what the eye should land on.
 */
const TRAIL = /^(.*\d)([\s\u00a0\u202f]+\p{L}[\p{L}.]*)$/u; // "230,00 zł", "12 min"
const LEAD = /^((?:\p{Lu}{3}|[$€£])[\s\u00a0\u202f]*)(-?\d.*)$/u; // "PLN 230.00", "€230.00"
/**
 * Splits a formatted figure into its number and the unit before or after it. The unit keeps the separator Intl put
 * there ("PLN ", " zł"), so the text of a figure is exactly the formatted string: copy, find-in-page and screen readers
 * read "PLN 230.00", never "PLN230.00". The space is set in the unit's smaller size, which is the gap we want.
 */
export function splitUnit(text: string): { before?: string; body: string; after?: string } {
  const t = text.match(TRAIL);
  if (t) return { body: t[1], after: t[2] };
  const l = text.match(LEAD);
  if (l) return { before: l[1], body: l[2] };
  return { body: text };
}
const unitClass = "unit";
export function Unit({ children, side }: { children?: string; side: "before" | "after" }) {
  return children ? <span className={cn(unitClass, "whitespace-pre")} data-side={side}>{children}</span> : null;
}
export function FigureValue({ value }: { value: ReactNode }) {
  if (typeof value !== "string") return <>{value}</>;
  const { before, body, after } = splitUnit(value);
  return (
    <>
      <Unit side="before">{before}</Unit>
      {body}
      <Unit side="after">{after}</Unit>
    </>
  );
}

export function Figure({
  label,
  value,
  note,
  tone = "neutral",
  size = "md",
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  tone?: "neutral" | "good" | "bad";
  size?: "md" | "lg";
  className?: string;
}) {
  // A labelled group (label, value, note as paragraphs): screen readers announce "Wydatki, group", and pages and tests
  // find a figure by its name.
  return (
    <div role="group" aria-label={typeof label === "string" ? label : undefined} className={cn("row-span-3 grid min-w-0 grid-rows-subgrid gap-y-1", className)}>
      {/* Long Polish labels wrap instead of truncating; the row's subgrid keeps the values on one line. */}
      <p className="self-end text-sm text-balance text-text-secondary">{label}</p>
      <p className={cn("figure whitespace-nowrap", size === "lg" ? "text-2xl @xl/main:text-3xl" : "text-2xl")} data-numeric="">
        {value === null || value === undefined ? <span className="text-muted-foreground">—</span> : <FigureValue value={value} />}
      </p>
      {note && (
        <div className={cn("text-xs", tone === "good" ? "text-success" : tone === "bad" ? "text-destructive" : "text-muted-foreground")}>{note}</div>
      )}
    </div>
  );
}

/**
 * A row of figures. Columns follow the container (`@container/main`), never the viewport.
 * `primary`: the three figures that matter stay one row in the same order on every width (they shrink to 24 px on a
 * phone instead of wrapping); the secondary row wraps two by two.
 */
export function FigureRow({ children, primary = false, className }: { children: ReactNode; primary?: boolean; className?: string }) {
  return (
    <div
      className={cn(
        // Each figure spans three subgrid rows (label, value, note); the gap after a note separates wrapped rows.
        "grid gap-x-4 gap-y-1 @xl/main:gap-x-8 [&>*]:pb-3",
        // No rules: the two rows are grouped by space (owner #34, fewer lines), the primary row by its size.
        primary ? "grid-cols-3" : "grid-cols-2 @3xl/main:grid-cols-6",
        className,
      )}
    >
      {children}
    </div>
  );
}

// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";

/*
 * Gauge: the system's second mark (with the day axis). A 2 px hairline track the width of its column, filled in ink to
 * `value / of`. It appears only where a real denominator exists (a funnel stage against the leads it started from,
 * spend against a budget), never as decoration, and the number beside it states the same share. Decorative for screen
 * readers: the figure next to it carries the value. Over 100 % the fill stops at the end and turns destructive.
 */
export function Gauge({ value, of, className }: { value: number; of: number; className?: string }) {
  const share = of > 0 ? value / of : 0;
  return (
    <div aria-hidden="true" className={cn("h-0.5 bg-border", className)}>
      <div className={cn("h-full", share > 1 ? "bg-destructive" : "bg-foreground")} style={{ width: `${Math.min(1, Math.max(0, share)) * 100}%` }} />
    </div>
  );
}

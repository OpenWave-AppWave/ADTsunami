// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

/*
 * Loading (STATE-MAPS.md): the shell stays; the page's own layout appears as static blocks at the real sizes, only
 * after 1 s (most loads finish first and never flash it). No shimmer: the page is waiting, not working.
 */

/** One placeholder block at the real element's size. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("skeleton", className)} />;
}

/** A loading page: announced once, shown only when the load takes longer than a second. */
export function SkeletonPage({ children, className }: { children: ReactNode; className?: string }) {
  const t = useTranslations("common");
  return (
    <div role="status" aria-live="polite" className={cn("skeleton-delay grid gap-6", className)}>
      <span className="sr-only">{t("loading")}</span>
      {children}
    </div>
  );
}

/** A table on its panel: the 40 px header and `rows` 40 px rows, text-height bars inside each cell. */
export function SkeletonTable({ rows = 6, cols = 4, className }: { rows?: number; cols?: number; className?: string }) {
  return (
    <div aria-hidden="true" className={cn("px-3", className)}>
      {Array.from({ length: rows + 1 }, (_, r) => (
        <div
          key={r}
          className={cn("grid h-10 items-center gap-6", r === 0 ? "shadow-[inset_0_-1px_0_var(--foreground)]" : r < rows && "shadow-[inset_0_-1px_0_var(--border)]")}
          style={{ gridTemplateColumns: `2fr repeat(${cols - 1}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton key={c} className={cn(r === 0 ? "h-3 w-1/2" : "h-3.5", c > 0 && "justify-self-end w-2/3")} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Statistics and the home: the three primary figures, then the chart (two thirds) beside its side panel. */
export function SkeletonStats() {
  return (
    <>
      <div className="grid grid-cols-2 gap-x-8 gap-y-4 @3xl/main:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="grid gap-2">
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-8 w-32" />
          </div>
        ))}
      </div>
      <div className="grid gap-6 @5xl/main:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Skeleton className="h-80" />
        <Skeleton className="h-80" />
      </div>
    </>
  );
}

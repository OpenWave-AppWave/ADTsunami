import { cn } from "cn";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

/** One placeholder block at the real element's size. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("skeleton rounded-md", className)} />;
}

/** A loading page: announced once, shown only when the load takes longer than a blink. */
export function SkeletonPage({ children, className }: { children: ReactNode; className?: string }) {
  const t = useTranslations("common");
  return (
    <div role="status" aria-live="polite" className={cn("skeleton-delay grid gap-6", className)}>
      <span className="sr-only">{t("loading")}</span>
      {children}
    </div>
  );
}

/** A table on its dense panel: a header line and `rows` rows of `cols` cells. */
export function SkeletonTable({ rows = 6, cols = 4, className }: { rows?: number; cols?: number; className?: string }) {
  return (
    <div aria-hidden="true" className={cn("glass-dense grid gap-3 rounded-lg p-5", className)}>
      {Array.from({ length: rows + 1 }, (_, r) => (
        <div key={r} className="grid gap-4" style={{ gridTemplateColumns: `2fr repeat(${cols - 1}, minmax(0, 1fr))` }}>
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton key={c} className={r === 0 ? "h-3 w-2/3" : "h-5"} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Statistics: range picker, four tiles and the chart. */
export function SkeletonStats() {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-24 rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-72 rounded-lg" />
    </>
  );
}

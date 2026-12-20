// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";
import type { ReactNode } from "react";

/**
 * Empty (STATE-MAPS.md): one line where the content would start, saying what will appear here and how, and one
 * action if there is one. No illustration and no centred card: the page keeps its shape. `compact` sits inside a
 * panel that already has a surface (a list with no matches); otherwise it stands at the top of the content area.
 */
export function EmptyState({
  title,
  description,
  action,
  compact = false,
  headingLevel = 2,
  className,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  headingLevel?: 2 | 3;
  className?: string;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section className={cn("grid max-w-xl content-start justify-items-start gap-1", compact ? "px-3 py-6" : "py-2", className)}>
      <Heading className="text-sm font-medium">{title}</Heading>
      {description && <p className="text-sm text-text-secondary">{description}</p>}
      {action && <div className="mt-3 flex flex-wrap gap-2">{action}</div>}
    </section>
  );
}

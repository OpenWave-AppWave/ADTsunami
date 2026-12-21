// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import type { ReactNode } from "react";

/**
 * Top of a top-level page: the one h1 (what the page shows, never a greeting), an optional line only when it adds a
 * fact the title cannot (a period, a count), and the page's actions on the right, centred on the title's line.
 */
export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="grid min-w-0 gap-1">
        <h1 className="text-2xl font-medium">{title}</h1>
        {/* A div, not a p: a description may hold a list (a stage path), which a p cannot contain. */}
        {description && <div className="max-w-2xl text-sm text-text-secondary">{description}</div>}
      </div>
      {/* Centred on the title's line (32 px), so the actions align with the title, not between two baselines. */}
      {actions && <div className="flex min-h-8 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

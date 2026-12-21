// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { cn } from "cn";
import type { ReactNode } from "react";

type Option = { key: string; title: string; description?: string; href: string };

/**
 * Empty (STATE-MAPS.md): one line where the content would start, saying what will appear here and how, and one
 * action if there is one. No illustration and no centred card: the page keeps its shape. `compact` sits inside a
 * panel that already has a surface (a list with no matches); otherwise it stands at the top of the content area.
 *
 * Teaching (v3 sparse-page rule): when every section of a page would be empty, the page shows this once with
 * `options`, the things a person can start with, as one list of links on a surface (16/500 title, at most 40rem), so
 * the first step is a choice, not a hunt for a form.
 */
export function EmptyState({
  title,
  description,
  action,
  options,
  compact = false,
  headingLevel = 2,
  className,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  options?: Option[];
  compact?: boolean;
  headingLevel?: 2 | 3;
  className?: string;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  if (options?.length)
    return (
      <section className={cn("surface-panel grid max-w-[40rem] content-start gap-4 p-5", className)}>
        <div className="grid gap-1">
          <Heading className="text-base font-medium">{title}</Heading>
          {description && <p className="text-sm text-text-secondary">{description}</p>}
        </div>
        <ul className="-mx-2 grid">
          {options.map((o) => (
            <li key={o.key}>
              <Link href={o.href} className="group/option flex min-h-11 items-center gap-3 px-2 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="text-sm font-medium">{o.title}</span>
                  {o.description && <span className="text-sm text-text-secondary">{o.description}</span>}
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground group-hover/option:text-foreground" />
              </Link>
            </li>
          ))}
        </ul>
        {action && <div className="flex flex-wrap gap-2">{action}</div>}
      </section>
    );
  return (
    <section className={cn("grid max-w-xl content-start justify-items-start gap-1", compact ? "px-3 py-6" : "py-2", className)}>
      <Heading className="text-sm font-medium">{title}</Heading>
      {description && <p className="text-sm text-text-secondary">{description}</p>}
      {action && <div className="mt-3 flex flex-wrap gap-2">{action}</div>}
    </section>
  );
}

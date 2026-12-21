// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";
import type { ReactNode } from "react";

/**
 * A region of a page with its own heading. `surface` (default) is a work unit (a form, a comment, a recording, a plan, a
 * rule): the card step with the hairline, so the group reads as one thing to act on (v3, DESIGN.md §3). `plain` is for
 * figure rows and charts: no box; the heading stands on the datum rule. One level only: a panel never holds another.
 * The title is the "structure" tier (#53): 16/500 in ink, so a section reads apart from its labels (14, secondary) and
 * its notes (12, muted).
 */
export function Panel({
  title,
  description,
  action,
  variant = "surface",
  headingLevel = 2,
  className,
  bodyClassName,
  children,
  ...props
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  variant?: "surface" | "plain";
  headingLevel?: 2 | 3;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
} & Omit<React.ComponentProps<"section">, "title">) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section className={cn("grid min-w-0 content-start", variant === "surface" ? "surface-panel" : "", className)} {...props}>
      {(title || action) && (
        <header
          className={cn(
            "flex min-h-10 items-center justify-between gap-x-3 gap-y-1",
            variant === "surface" ? "px-4 pt-3" : "",
          )}
        >
          <div className="grid min-w-0">
            {/* Long names (an account, a brief) wrap rather than lose their end. */}
            {title && <Heading className="text-base font-medium text-pretty break-words">{title}</Heading>}
            {description && <p className="text-xs text-muted-foreground">{description}</p>}
          </div>
          {action && <div className="flex shrink-0 items-center gap-1">{action}</div>}
        </header>
      )}
      <div className={cn("min-w-0", variant === "surface" ? "p-4 pt-3" : "pt-3", bodyClassName)}>{children}</div>
    </section>
  );
}

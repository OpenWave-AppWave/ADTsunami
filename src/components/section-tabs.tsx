"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { cn } from "cn";
import Link from "next/link";
import { useFormatter } from "next-intl";
import { usePathname } from "next/navigation";

/**
 * Sub-navigation of a section; the first tab is active unless another tab's path matches, or `current` (the href of the
 * active tab, for tabs kept in the query string) says which. State map (Tabs): idle · hover · current · focus-visible ·
 * with count. The current tab keeps its weight (no reflow) and sits on a 2 px ink underline; nothing animates (all-day nav).
 */
export function SectionTabs({
  label,
  tabs,
  current,
}: {
  label: string;
  /** `unit`: what the count counts, for screen readers ("leadów"); the figure is formatted in the member's locale. */
  tabs: { href: string; label: string; count?: number; unit?: string }[];
  current?: string;
}) {
  const pathname = usePathname();
  const format = useFormatter();
  const match = current ?? tabs.slice(1).find((tab) => pathname.startsWith(tab.href))?.href ?? tabs[0].href;
  return (
    <nav aria-label={label}>
      {/* One row that scrolls on narrow screens; the divider is a shadow so the underline sits on it inside the scroll box. */}
      <ul className="relative flex gap-1 overflow-x-auto shadow-[inset_0_-1px_0_var(--border)] contain-inline-size [scrollbar-width:none]">
        {tabs.map((tab) => (
          <li key={tab.href} className="shrink-0">
            <Link
              href={tab.href}
              // Tabs kept in the query string switch a view in place: the page stays where it is.
              scroll={current === undefined ? undefined : false}
              aria-current={tab.href === match ? "page" : undefined}
              className={cn(
                "inline-flex h-10 items-center gap-1.5 px-2.5 text-sm font-medium whitespace-nowrap text-text-secondary shadow-[inset_0_-2px_0_transparent] hover:text-foreground",
                "aria-[current=page]:text-foreground aria-[current=page]:shadow-[inset_0_-2px_0_var(--foreground)]",
                "focus-visible:outline-offset-[-2px]",
              )}
            >
              {tab.label}
              {tab.count !== undefined && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {format.number(tab.count)}
                  {tab.unit && <span className="sr-only"> {tab.unit}</span>}
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

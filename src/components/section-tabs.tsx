"use client";

import { cn } from "cn";
import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * Sub-navigation of a section; the first tab is active unless another tab's path matches, or `current` (the href of the
 * active tab, for tabs kept in the query string) says which.
 */
export function SectionTabs({ label, tabs, current }: { label: string; tabs: { href: string; label: string }[]; current?: string }) {
  const pathname = usePathname();
  const match = current ?? tabs.slice(1).find((tab) => pathname.startsWith(tab.href))?.href ?? tabs[0].href;
  return (
    <nav aria-label={label}>
      {/* One row that scrolls on narrow screens; the divider is a shadow so the active underline sits on it inside the scroll box. */}
      <ul className="flex gap-1 overflow-x-auto shadow-[inset_0_-1px_0_var(--border)] contain-inline-size [scrollbar-width:none]">
        {tabs.map((tab) => (
          <li key={tab.href} className="shrink-0">
            <Link
              href={tab.href}
              aria-current={tab.href === match ? "page" : undefined}
              className={cn(
                "inline-flex h-9 items-center border-b-2 border-transparent px-3 text-sm font-medium whitespace-nowrap text-text-secondary hover:text-foreground",
                tab.href === match && "border-brand-ink text-foreground",
              )}
            >
              {tab.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

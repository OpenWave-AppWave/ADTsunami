// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { ReactNode } from "react";

/*
 * FilterBar (STATE-MAPS.md): no filters · filters applied (chips) · pending (the form's `data-pending` dims results, not
 * the bar). The controls (children, usually a LiveFilterForm) come first; the applied filters follow as chips, each a link
 * to the same URL without it, so every view is a bookmark and Back undoes a chip. "Clear" appears from two chips up.
 */
export function FilterBar({
  children,
  chips = [],
  clearHref,
  className,
}: {
  children: ReactNode;
  chips?: { key: string; label: ReactNode; removeHref: string; removeLabel: string }[];
  clearHref?: string;
  className?: string;
}) {
  const t = useTranslations("filters");
  return (
    <div className={cn("grid gap-2", className)}>
      {children}
      {chips.length > 0 && (
        <ul aria-label={t("applied")} className="flex flex-wrap items-center gap-1.5">
          {chips.map((chip) => (
            <li key={chip.key}>
              <Link
                href={chip.removeHref}
                scroll={false}
                aria-label={t("remove", { filter: chip.removeLabel })}
                className="press group inline-flex h-6 items-center gap-1 rounded-sm pr-1 pl-2 text-xs font-medium text-foreground shadow-[inset_0_0_0_1px_var(--input)] hover:shadow-[inset_0_0_0_1px_var(--foreground)]"
              >
                {chip.label}
                <X aria-hidden="true" strokeWidth={1.5} className="size-3.5 text-muted-foreground group-hover:text-foreground" />
              </Link>
            </li>
          ))}
          {clearHref && chips.length > 1 && (
            <li>
              <Link href={clearHref} scroll={false} className="inline-flex h-6 items-center px-1.5 text-xs text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
                {t("clear")}
              </Link>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

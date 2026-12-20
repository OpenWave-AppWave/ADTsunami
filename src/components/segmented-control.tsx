"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { cn } from "cn";
import { useFormatter } from "next-intl";
import Link from "next/link";
import { hitClass } from "@/components/ui/control";

/*
 * SegmentedControl (STATE-MAPS.md): idle · hover · selected · focus-visible · disabled. A short choice that changes the
 * view (period, scope). With `href` the items are links and the choice lives in the URL (aria-current); without, they
 * are radios. The selected item is printed in reverse; nothing slides (it is used many times a day). On a narrow
 * screen the track scrolls inside itself instead of widening the page.
 */
/** `count` (with `unit` for screen readers) sits after the label in the muted tier, as on SectionTabs. */
type Item = { value: string; label: string; href?: string; disabled?: boolean; count?: number; unit?: string };

export function SegmentedControl({
  label,
  items,
  value,
  onValueChange,
  className,
}: {
  label: string;
  items: Item[];
  value: string;
  onValueChange?: (value: string) => void;
  className?: string;
}) {
  const format = useFormatter();
  // Almanach: a ruled box of cells (the track's ink-grey shows through 1 px gaps as the rules); the chosen cell is
  // printed in reverse, ink plate and paper type, the same mark as a chosen list item. Nothing slides.
  const itemClass = cn(
    hitClass,
    "press inline-flex h-7 shrink-0 items-center bg-background px-2.5 text-sm whitespace-nowrap text-text-secondary hover:bg-accent hover:text-foreground focus-visible:outline-offset-0 aria-[current=page]:bg-foreground aria-[current=page]:text-background aria-checked:bg-foreground aria-checked:text-background disabled:text-disabled aria-disabled:text-disabled aria-disabled:pointer-events-none",
  );
  // The scroll box is taller than the 30 px track so the cells' 40 px (44 on touch) hit areas are not clipped.
  // `relative`: the screen-reader units inside the cells are absolutely positioned; the scroll box must contain them, or
  // they widen the page on a phone.
  const scroller = "relative -my-[5px] max-w-full min-w-0 overflow-x-auto py-[5px] [scrollbar-width:none] pointer-coarse:-my-[7px] pointer-coarse:py-[7px]";
  const track = "inline-flex gap-px rounded-sm bg-input p-px";
  if (items.every((i) => i.href)) {
    return (
      <nav aria-label={label} className={cn(scroller, className)}>
        <ul className={track}>
          {items.map((item) => (
            <li key={item.value} className="shrink-0">
              <Link
                href={item.href!}
                scroll={false}
                aria-current={item.value === value ? "page" : undefined}
                aria-disabled={item.disabled || undefined}
                className={itemClass}
              >
                {item.label}
                {item.count !== undefined && (
                  <span className="ml-1.5 text-xs tabular-nums opacity-70">
                    {format.number(item.count)}
                    {item.unit && <span className="sr-only"> {item.unit}</span>}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    );
  }
  return (
    <div className={cn(scroller, className)}>
    <div
      role="radiogroup"
      aria-label={label}
      className={track}
      onKeyDown={(e) => {
        // Arrow keys move the choice, as in a native radio group.
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const enabled = items.filter((i) => !i.disabled);
        const next = enabled[(enabled.findIndex((i) => i.value === value) + step + enabled.length) % enabled.length];
        onValueChange?.(next.value);
        (e.currentTarget.querySelector(`[data-value="${CSS.escape(next.value)}"]`) as HTMLElement | null)?.focus();
      }}
    >
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          role="radio"
          data-value={item.value}
          aria-checked={item.value === value}
          tabIndex={item.value === value ? 0 : -1}
          disabled={item.disabled}
          onClick={() => onValueChange?.(item.value)}
          className={itemClass}
        >
          {item.label}
                {item.count !== undefined && (
                  <span className="ml-1.5 text-xs tabular-nums opacity-70">
                    {format.number(item.count)}
                    {item.unit && <span className="sr-only"> {item.unit}</span>}
                  </span>
                )}
        </button>
      ))}
    </div>
    </div>
  );
}

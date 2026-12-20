"use client"
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import * as React from "react"
import { cn } from "cn"

/*
 * State map (Table): loading · empty · no results · error · populated · stale-pending (TableState renders the first four).
 * Rows: idle · hover (instant, no transition: lists are used all day) · keyboard focus (inset ring) · selected · expanded.
 * 40 px rows, 40 px header; numbers right-aligned in tabular figures (`data-numeric` on the cell or `text-right tabular-nums`).
 * The header row sticks while rows scroll; that needs a container with a height limit (`containerClassName`,
 * e.g. `max-h-[70dvh]`), because the container is the table's scroll box for both axes. The table is its own card
 * surface, so the opaque sticky header always matches the rows under it.
 * Almanach: ruled like a printed table. The header sits on an ink rule, rows on hairlines; selected rows carry the
 * 2 px ink bar at the leading edge (the same mark as the current nav item); figures set in the mono (`data-numeric`).
 */
function Table({ className, containerClassName, ...props }: React.ComponentProps<"table"> & { containerClassName?: string }) {
  return (
    // Focusable so keyboard users can scroll a table wider than its panel (WCAG 2.1.1).
    // `@container`: a wide table scrolls here instead of widening the page, and cells can hide below a width (`hidden @xl:table-cell`).
    <div data-slot="table-container" tabIndex={0} className={cn("@container relative w-full overflow-auto bg-card focus-visible:outline-offset-[-2px]", containerClassName)}>
      <table data-slot="table" className={cn("w-full caption-bottom text-sm tabular-nums", className)} {...props} />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      // Opaque so rows never show through; the divider is a shadow because collapsed borders do not travel with sticky.
      className={cn("sticky top-0 z-(--z-sticky) bg-card shadow-[inset_0_-1px_0_var(--foreground)]", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return <tbody data-slot="table-body" className={cn("[&_tr:last-child]:border-0", className)} {...props} />
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return <tfoot data-slot="table-footer" className={cn("border-t font-medium [&>tr]:last:border-b-0", className)} {...props} />
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b",
        "[tbody_&]:hover:bg-accent",
        "has-[:focus-visible]:bg-accent has-[:focus-visible]:shadow-[inset_0_0_0_2px_var(--ring)]",
        "data-[state=selected]:bg-muted data-[state=selected]:[&>td:first-child]:shadow-[inset_2px_0_0_var(--foreground)]",
        "has-aria-expanded:bg-muted",
        className
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-10 px-3 text-left align-middle text-xs font-medium whitespace-nowrap text-muted-foreground [&:has([role=checkbox])]:pr-0",
        className
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn("h-10 px-3 py-1.5 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0", className)}
      {...props}
    />
  )
}

function TableCaption({ className, children, ...props }: React.ComponentProps<"caption">) {
  return (
    <caption data-slot="table-caption" className={cn("mt-4 text-left text-sm text-muted-foreground", className)} {...props}>
      {/* Pinned to the visible box: on a table wider than its panel the caption wraps there instead of scrolling away. */}
      <span className="sticky left-0 block w-[100cqw] whitespace-normal">{children}</span>
    </caption>
  )
}

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption }

"use client"

import * as React from "react"
import { cn } from "cn"

/**
 * The header row sticks while rows scroll; that needs a container with a height limit (`containerClassName`,
 * e.g. `max-h-[70dvh]`), because the container is the table's scroll box for both axes.
 */
function Table({ className, containerClassName, ...props }: React.ComponentProps<"table"> & { containerClassName?: string }) {
  return (
    // Focusable so keyboard users can scroll a table that is wider than its panel (WCAG 2.1.1).
    // `@container`: a wide table scrolls here instead of widening the page, and cells can hide below a width (`hidden @xl:table-cell`).
    <div
      data-slot="table-container"
      tabIndex={0}
      className={cn("@container relative w-full overflow-auto rounded-md", containerClassName)}
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-sm", className)}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      // Opaque so rows never show through; the divider is a shadow because collapsed borders do not travel with sticky.
      className={cn("sticky top-0 z-10 bg-dense-solid shadow-[inset_0_-1px_0_var(--border)]", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "border-t bg-muted/50 font-medium [&>tr]:last:border-b-0",
        className
      )}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b transition-colors duration-120 [tbody_&]:hover:bg-accent/70 has-aria-expanded:bg-accent/70 data-[state=selected]:bg-brand/8 data-[state=selected]:[&>td:first-child]:shadow-[inset_2px_0_0_var(--brand-ink)]",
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
        "h-10 px-3 text-left align-middle text-xs font-medium whitespace-nowrap text-muted-foreground [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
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
      className={cn(
        "px-3 py-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
        className
      )}
      {...props}
    />
  )
}

function TableCaption({
  className,
  children,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-left text-sm text-muted-foreground", className)}
      {...props}
    >
      {/* Pinned to the visible box: on a table wider than its panel the caption wraps there instead of scrolling away. */}
      <span className="sticky left-0 block w-[100cqw] whitespace-normal">{children}</span>
    </caption>
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}

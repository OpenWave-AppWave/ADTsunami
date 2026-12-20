// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

import { PendingButton } from "@/components/ui/pending-button"

/*
 * State map (_overhaul/STATE-MAPS.md, Button): idle · hover (fine pointer) · pressed · focus-visible · pending
 * (progress after 300 ms, held ≥ 500 ms) · disabled (not applicable) · aria-disabled (looks enabled, explains on press).
 * Visual heights 28 / 32 / 40; every size reaches 40 × 40 px of hit area on desktop and 44 × 44 on touch, through
 * ::after, so the look stays small (owner #38.1).
 * The label and the progress glyph share one grid cell, so the width never changes between states. A link styled with
 * `asChild` (icon + words) lays its children out in a row, 6 px apart, like the label span does.
 */
const buttonVariants = cva(
  [
    "press relative inline-grid shrink-0 grid-flow-col place-items-center gap-1.5 rounded-md text-sm font-medium whitespace-nowrap select-none",
    "after:absolute after:inset-x-0 after:top-1/2 after:h-10 after:min-h-full after:-translate-y-1/2 after:content-[''] pointer-coarse:after:h-11",
    "disabled:cursor-not-allowed disabled:text-disabled aria-disabled:cursor-not-allowed",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      variant: {
        // Almanach: one solid button per view (ink on paper); everything else is ruled, not filled. Hover tightens the
        // rule to ink instead of tinting a fill, so the press target never changes colour family.
        default: "bg-primary text-primary-foreground hover:bg-primary/86 disabled:bg-accent",
        secondary: "text-foreground shadow-[inset_0_0_0_1px_var(--input)] hover:shadow-[inset_0_0_0_1px_var(--foreground)] disabled:shadow-[inset_0_0_0_1px_var(--border)]",
        outline: "bg-field text-foreground shadow-[inset_0_0_0_1px_var(--input)] hover:shadow-[inset_0_0_0_1px_var(--foreground)] disabled:bg-transparent disabled:shadow-[inset_0_0_0_1px_var(--border)]",
        ghost: "text-foreground hover:bg-accent",
        destructive: "bg-destructive-solid text-destructive-foreground hover:bg-destructive-solid/88 disabled:bg-accent",
        // Quiet destructive (row actions, "Usuń leada"): text only, red only on intent.
        "destructive-ghost": "text-text-secondary hover:bg-destructive-bg hover:text-destructive",
        link: "text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current",
      },
      size: {
        default: "h-8 px-3",
        xs: "h-6 rounded-sm px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-7 px-2.5",
        lg: "h-10 px-4",
        icon: "size-8 after:-inset-x-1 pointer-coarse:after:-inset-x-1.5",
        "icon-xs": "size-6 after:-inset-x-2 pointer-coarse:after:-inset-x-2.5 rounded-sm [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-7 after:-inset-x-1.5 pointer-coarse:after:-inset-x-2",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  }
)

// No "use client" here: buttonVariants() is called from Server Components (a Link styled as a button). The stateful
// pending behaviour lives in <PendingButton>, a client component used only when `pending` or `pendingLabel` is given.
function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  pending,
  pendingLabel,
  children,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** Work in progress: the button ignores presses and, after 300 ms, shows the progress wave. */
    pending?: boolean
    /** Replaces the label while progress shows ("Zapisuję…"); same cell, so the width holds the longer of the two. */
    pendingLabel?: React.ReactNode
  }) {
  if (asChild) {
    return (
      <Slot.Root data-slot="button" data-variant={variant} data-size={size} className={cn(buttonVariants({ variant, size, className }))} {...props}>
        {children}
      </Slot.Root>
    )
  }
  if (pending !== undefined || pendingLabel !== undefined) {
    return (
      <PendingButton variant={variant} size={size} className={cn(buttonVariants({ variant, size, className }))} pending={Boolean(pending)} pendingLabel={pendingLabel} {...props}>
        {children}
      </PendingButton>
    )
  }
  return (
    <button data-slot="button" data-variant={variant} data-size={size} className={cn(buttonVariants({ variant, size, className }))} {...props}>
      <span className="col-start-1 row-start-1 inline-flex items-center gap-1.5">{children}</span>
    </button>
  )
}

export { Button, buttonVariants }

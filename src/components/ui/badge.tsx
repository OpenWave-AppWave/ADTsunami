// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

/*
 * Badges are labels, not buttons: 20 px, 2 px corners, 12 px sans in sentence case (long Polish states such as
 * "Zakwalifikowany" must fit a table cell). Status badges carry one signal: a 6 px square mark, as in a printed
 * legend, (or the badge's own icon) and the label, in the status ink on its quiet fill. Colour is never the only cue.
 * Stage badges (v3) mark a step of the lead journey: the stage tint, a square mark in the stage colour, the label in
 * ink (the ramp is for marks and fills, not text). One map per app turns a stage into stage1…stage6 or a status.
 */
const badgeVariants = cva(
  "inline-flex h-5 w-fit shrink-0 items-center gap-1.5 overflow-hidden rounded-sm px-1.5 text-xs font-medium whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "bg-secondary text-foreground",
        outline: "text-text-secondary shadow-[inset_0_0_0_1px_var(--input)]",
        ghost: "text-text-secondary",
        link: "text-foreground underline underline-offset-4",
        destructive: "bg-destructive-bg text-destructive",
        // Status: tinted fill, status-coloured mark, label in the status ink (measured ≥ Lc 60 on its fill).
        success: "bg-cls-interested-bg text-cls-interested-fg",
        warning: "bg-cls-ooo-bg text-cls-ooo-fg",
        info: "bg-cls-other-bg text-cls-other-fg",
        neutral: "bg-cls-not-interested-bg text-cls-not-interested-fg",
        danger: "bg-destructive-bg text-destructive",
        violet: "bg-cls-unsubscribe-bg text-cls-unsubscribe-fg",
        stage1: "bg-stage-1-bg text-foreground",
        stage2: "bg-stage-2-bg text-foreground",
        stage3: "bg-stage-3-bg text-foreground",
        stage4: "bg-stage-4-bg text-foreground",
        stage5: "bg-stage-5-bg text-foreground",
        stage6: "bg-stage-6-bg text-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  }
)

const STATUS = { success: true, warning: true, info: true, neutral: true, danger: true, violet: true }
const STAGE_MARK = {
  stage1: "bg-stage-1",
  stage2: "bg-stage-2",
  stage3: "bg-stage-3",
  stage4: "bg-stage-4",
  stage5: "bg-stage-5",
  stage6: "bg-stage-6",
} as const

function Badge({
  className,
  variant = "default",
  asChild = false,
  icon,
  children,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants> & { asChild?: boolean; icon?: React.ReactNode }) {
  const Comp = asChild ? Slot.Root : "span"
  const status = variant != null && variant in STATUS
  const stage = variant != null && variant in STAGE_MARK ? STAGE_MARK[variant as keyof typeof STAGE_MARK] : null
  return (
    <Comp data-slot="badge" data-variant={variant} className={cn(badgeVariants({ variant }), className)} {...props}>
      {/* A status badge marks itself with a dot, or with its own icon where one tells it apart. */}
      {status && (icon ?? <span aria-hidden="true" className="size-1.5 bg-current" />)}
      {stage && (icon ?? <span aria-hidden="true" className={cn("size-1.5", stage)} />)}
      {asChild ? <Slot.Slottable>{children}</Slot.Slottable> : children}
    </Comp>
  )
}

export { Badge, badgeVariants }

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a&]:hover:bg-primary/90",
        secondary:
          "bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90",
        destructive:
          "bg-destructive text-white focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40 [a&]:hover:bg-destructive/90",
        outline:
          "border-border text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        ghost: "[a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        link: "text-primary underline-offset-4 [a&]:hover:underline",
        // Status badges (DESIGN.md): tint + text from the classification tokens, always with a dot and a label.
        success: "bg-cls-interested-bg text-cls-interested-fg",
        warning: "bg-cls-ooo-bg text-cls-ooo-fg",
        info: "bg-cls-other-bg text-cls-other-fg",
        neutral: "bg-cls-not-interested-bg text-cls-not-interested-fg",
        violet: "bg-cls-unsubscribe-bg text-cls-unsubscribe-fg",
        danger: "bg-destructive/6 text-destructive dark:bg-destructive/12",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  icon,
  children,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean; icon?: React.ReactNode }) {
  const Comp = asChild ? Slot.Root : "span"
  const status = variant !== null && variant in STATUS

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), status && "h-5 gap-1.5", className)}
      {...props}
    >
      {/* A status badge marks itself with a dot, or with its own icon where one tells it apart. */}
      {status && !asChild && (icon ?? <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />)}
      {children}
    </Comp>
  )
}

const STATUS = { success: true, warning: true, info: true, neutral: true, danger: true, violet: true }

export { Badge, badgeVariants }

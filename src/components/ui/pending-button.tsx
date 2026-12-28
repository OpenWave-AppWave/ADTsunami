"use client"
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import * as React from "react"
import { cn } from "cn"
import { ProgressWave } from "@/components/wave-mark"

const SHOW_AFTER = 300
const HOLD_FOR = 500

/** Pending as the person sees it: nothing for 300 ms, then progress for at least 500 ms (no flash on fast work). */
/** Shows pending only after 300 ms and then holds it ≥ 500 ms, so fast work never flashes (shared with TideProgress). */
export function useVisiblePending(pending: boolean) {
  const [shown, setShown] = React.useState(false)
  // Whether it was on screen when the work ended. The timer can fire just before the end and its update land just after:
  // `shown` alone would then lock a button that already looks free, and swallow the next click.
  const [held, setHeld] = React.useState(false)
  const [was, setWas] = React.useState(pending)
  const since = React.useRef(0)
  if (was !== pending) {
    setWas(pending)
    if (pending) setShown(held)
    else setHeld(shown)
  }
  React.useEffect(() => {
    if (pending && !shown) {
      const t = setTimeout(() => {
        since.current = performance.now()
        setShown(true)
      }, SHOW_AFTER)
      return () => clearTimeout(t)
    }
    if (!pending && held) {
      const left = HOLD_FOR - (performance.now() - since.current)
      const t = setTimeout(() => setHeld(false), Math.max(0, left))
      return () => clearTimeout(t)
    }
  }, [pending, shown, held])
  return pending ? shown : held
}

/** The Button's pending form (see button.tsx): classes come from buttonVariants, computed by the caller. */
function PendingButton({
  variant,
  size,
  className,
  pending,
  pendingLabel,
  children,
  disabled,
  onClick,
  ...props
}: React.ComponentProps<"button"> & {
  variant?: string | null
  size?: string | null
  pending: boolean
  pendingLabel?: React.ReactNode
}) {
  const shown = useVisiblePending(pending)
  const busy = pending || shown
  return (
    <button
      data-slot="button"
      data-variant={variant ?? undefined}
      data-size={size ?? undefined}
      data-pending={shown || undefined}
      className={className}
      disabled={disabled}
      aria-disabled={busy || undefined}
      aria-busy={shown || undefined}
      onClick={(e) => {
        if (busy) {
          e.preventDefault()
          return
        }
        onClick?.(e)
      }}
      {...props}
    >
      <span className={cn("col-start-1 row-start-1 inline-flex items-center gap-1.5 transition-opacity duration-150", shown && "opacity-0")}>{children}</span>
      {/* The progress cell: the wave alone, or the wave with the pending label; hidden until 300 ms have passed. */}
      <span aria-hidden={!shown} className={cn("col-start-1 row-start-1 inline-flex items-center gap-1.5 transition-opacity duration-150", !shown && "opacity-0")}>
        <ProgressWave still={!shown} />
        {pendingLabel}
      </span>
    </button>
  )
}

export { PendingButton }

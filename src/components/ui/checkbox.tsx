"use client"
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import * as React from "react"
import { cn } from "cn"

/*
 * Checkbox, Radio, Switch (owner #28: no accent-color system controls). These stay real <input>s with
 * `appearance: none` and are drawn here, because a native input keeps everything forms rely on: name, value, checked,
 * form reset, LiveFilterForm's change event and URL sync, label clicks, Playwright's check(). Radix would put a button
 * in front of a hidden input and break the last three.
 * State map: unchecked · checked · indeterminate (checkbox) · hover · focus-visible · disabled · disabled+checked ·
 * invalid.
 * Almanach: square 16 px boxes with the strong rule; checked = ink plate with the tick drawn as a path at the icon
 * stroke (square caps), not a glyph. Radio is the one true circle in the system (a radio is round by convention, and
 * the convention is the affordance). The mark appears instantly: a checkbox answers, it does not perform. The 44 px
 * touch target comes from the label around it (Field/CheckRow), not from the 16 px box.
 */
// The marks are SVG backgrounds defined once in globals.css (--mark-tick, --mark-dash; each theme gets the paper
// colour that sits on its ink plate). Not ::before: Firefox draws no pseudo-elements on inputs.
const box = [
  "relative size-4 shrink-0 cursor-pointer appearance-none bg-field bg-center bg-no-repeat shadow-[inset_0_0_0_1px_var(--input)]",
  // Hovering the label around it (the 32/44 px hit area) tightens the rule too, not only the 16 px box itself.
  "hover:shadow-[inset_0_0_0_1px_var(--foreground)] [label:hover_&:not(:checked):not(:disabled)]:shadow-[inset_0_0_0_1px_var(--foreground)]",
  "disabled:cursor-not-allowed disabled:bg-muted disabled:shadow-[inset_0_0_0_1px_var(--disabled)] disabled:checked:bg-disabled disabled:checked:shadow-none",
  "aria-invalid:shadow-[inset_0_0_0_1px_var(--destructive)]",
].join(" ")

function Checkbox({
  className,
  indeterminate,
  ...props
}: Omit<React.ComponentProps<"input">, "type"> & { indeterminate?: boolean }) {
  const ref = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate)
  }, [indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      data-slot="checkbox"
      className={cn(
        box,
        "rounded-sm checked:bg-foreground checked:bg-(image:--mark-tick) checked:shadow-none",
        "indeterminate:bg-foreground indeterminate:bg-(image:--mark-dash) indeterminate:shadow-none",
        "disabled:checked:bg-disabled disabled:indeterminate:bg-disabled",
        className
      )}
      {...props}
    />
  )
}

function Radio({ className, ...props }: Omit<React.ComponentProps<"input">, "type">) {
  return (
    <input
      type="radio"
      data-slot="radio"
      className={cn(
        box,
        // Checked: ink ring, a 3 px gap of field, an ink dot (the classic radio, drawn with two inset rules).
        "rounded-full checked:bg-foreground checked:shadow-[inset_0_0_0_1px_var(--foreground),inset_0_0_0_4px_var(--field)]",
        "disabled:checked:bg-disabled disabled:checked:shadow-[inset_0_0_0_1px_var(--disabled),inset_0_0_0_4px_var(--muted)]",
        className
      )}
      {...props}
    />
  )
}

/** A setting that takes effect at once. A checkbox with role=switch: the same form behaviour, drawn as a track. */
function Switch({ className, ...props }: Omit<React.ComponentProps<"input">, "type" | "role">) {
  return (
    // The thumb is a sibling span over the input (inputs draw no pseudo-elements). It slides with transform on the swap
    // clock (owner #41.4: only transform, opacity, clip-path and colour move). Off, the thumb is only an outline, so
    // the one filled state is "on" (an ink plate with a paper thumb) and off never reads as an indeterminate checkbox.
    <span className="relative inline-grid shrink-0 align-middle">
      <input
        type="checkbox"
        role="switch"
        data-slot="switch"
        className={cn(
          "peer relative col-start-1 row-start-1 h-4 w-7 cursor-pointer appearance-none rounded-sm bg-field shadow-[inset_0_0_0_1px_var(--input)]",
          "hover:shadow-[inset_0_0_0_1px_var(--foreground)] checked:bg-foreground checked:shadow-none",
          "disabled:cursor-not-allowed disabled:bg-muted disabled:shadow-[inset_0_0_0_1px_var(--disabled)] disabled:checked:bg-disabled",
          className
        )}
        {...props}
      />
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none col-start-1 row-start-1 mt-[3px] ml-[3px] size-2.5 shadow-[inset_0_0_0_1px_var(--input)]",
          "transition-transform duration-(--duration-swap) ease-(--ease-out)",
          "peer-checked:translate-x-3 peer-checked:bg-background peer-checked:shadow-none",
          "peer-disabled:shadow-[inset_0_0_0_1px_var(--disabled)]"
        )}
      />
    </span>
  )
}

export { Checkbox, Radio, Switch }

// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import * as React from "react"
import { cn } from "cn"

import { controlClass, fieldHitClass } from "@/components/ui/control"

/**
 * `fieldSize="lg"`: the door screens' field (sign-in, reset, invite), 40 px drawn on desktop and 44 px on touch, the
 * same height as the button under it. Working screens keep the 32 px field inside a 40/44 px hit area.
 */
function Input({ className, type, fieldSize = "default", ...props }: React.ComponentProps<"input"> & { fieldSize?: "default" | "lg" }) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        controlClass,
        fieldHitClass,
        "px-2.5",
        fieldSize === "lg" && "border-y-0 pointer-coarse:border-y-0",
        "file:mr-3 file:inline-flex file:h-6 file:rounded-sm file:border-0 file:bg-secondary file:px-2 file:text-sm file:font-medium file:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export { Input }

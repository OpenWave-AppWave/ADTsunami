"use client"
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import * as React from "react"
import { Eye, EyeOff } from "lucide-react"
import { useTranslations } from "next-intl"

import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"

/**
 * A password field with its own "show" affordance (owner #46: the member checks what they typed instead of guessing).
 * The toggle sits inside the field's right edge, keeps focus in the field, and states its state with aria-pressed; the
 * field never changes size. Typing stays masked by default.
 */
function PasswordInput({ className, ...props }: Omit<React.ComponentProps<typeof Input>, "type">) {
  const t = useTranslations("field")
  const [shown, setShown] = React.useState(false)
  const ref = React.useRef<HTMLInputElement>(null)
  return (
    <div className="relative">
      <Input ref={ref} type={shown ? "text" : "password"} className={["pr-10", className].filter(Boolean).join(" ")} {...props} />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("showPassword")}
        aria-pressed={shown}
        aria-controls={props.id}
        // Keep the caret where it was: the press must not move focus out of the field.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setShown((v) => !v)
          ref.current?.focus()
        }}
        className="absolute top-1/2 right-1 -translate-y-1/2 text-text-secondary hover:text-foreground"
      >
        {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </Button>
    </div>
  )
}

export { PasswordInput }

"use client"
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import * as React from "react"
import { cn } from "cn"
import { ChevronDown } from "lucide-react"
import { useTranslations } from "next-intl"
import { Select as SelectPrimitive } from "radix-ui"

import { controlClass, hitClass } from "@/components/ui/control"
import { EMPTY_SENTINEL, fromControl, toControl, useNamedValue } from "@/components/ui/named-field"

/*
 * Select (owner #28: no system controls). Radix Select for behaviour and accessibility; the look is Almanach.
 * State map (STATE-MAPS.md, Select): closed · hover · focus · open · item under pointer · item selected · item disabled
 * · empty list · invalid · disabled · active filter.
 *
 * - The value posts through a hidden named input (`useNamedValue`), so forms and LiveFilterForm see exactly what a
 *   native <select name> sent. An option with value "" ("Wszystkie konta") is allowed: inside Radix it travels as a
 *   sentinel and leaves as "" (no URL parameter).
 * - The list unrolls from the trigger (`unroll`, popper placement: it never covers what you clicked); opened from the
 *   keyboard it appears at once.
 * - `markActive`: a filter set to anything but its "all" option keeps its own mark (ink boundary, label in 500), so a
 *   filtered view is visible at a glance even with the list closed. `allValue` names that option when it is not ""
 *   (a default such as "14" or "default" that the URL leaves out); LiveFilterForm restores it when the parameter goes.
 * - Selected = the 2 px ink bar at the leading edge, the system's one "this one" mark; under the pointer = fill only.
 * For long lists or lists you search by name (accounts, campaigns, people) use Combobox.
 */
export type SelectOption = { value: string; label: React.ReactNode; disabled?: boolean; hint?: React.ReactNode; text?: string }
export type SelectGroup = { label?: React.ReactNode; options: SelectOption[] }

function Select({
  name,
  id,
  options,
  groups,
  value: controlled,
  defaultValue = "",
  onValueChange,
  placeholder,
  disabled,
  required,
  invalid,
  markActive = false,
  allValue = "",
  variant = "field",
  defaultOpen,
  className,
  contentClassName,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
}: {
  name?: string
  id?: string
  options?: SelectOption[]
  groups?: SelectGroup[]
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  placeholder?: React.ReactNode
  disabled?: boolean
  required?: boolean
  invalid?: boolean
  markActive?: boolean
  /** The option that means "no filter": held when the parameter is absent from the URL, and never marked active. */
  allValue?: string
  /** `quiet`: a rarely used setting in chrome (language on the door screens): no field box, fill on hover. */
  variant?: "field" | "quiet"
  /** Specimens only: render open and stay open (stills of the open state). */
  defaultOpen?: boolean
  className?: string
  contentClassName?: string
  "aria-label"?: string
  "aria-describedby"?: string
}) {
  const t = useTranslations("select")
  const { value, setValue, inputRef } = useNamedValue({ value: controlled, defaultValue, onValueChange })
  const all: SelectGroup[] = groups ?? [{ options: options ?? [] }]
  const count = all.reduce((n, g) => n + g.options.length, 0)
  const chosen = all.flatMap((g) => g.options).find((o) => o.value === value)
  const known = chosen !== undefined
  const active = markActive && value !== allValue

  return (
    <>
      <SelectPrimitive.Root
        // Always controlled: a value outside the options is "" (Radix's "nothing chosen", the placeholder shows), never
        // undefined. Switching Radix between controlled and uncontrolled when the options change (a refresh, a filter that
        // narrows the list) made its hidden native select and our state re-render each other without end (DECISIONS #71).
        value={known ? toControl(value) : ""}
        onValueChange={(v) => setValue(fromControl(v))}
        disabled={disabled}
        required={required}
        {...(defaultOpen ? { open: true } : {})}
      >
        <SelectPrimitive.Trigger
          id={id}
          data-slot="select-trigger"
          data-active={active || undefined}
          aria-label={ariaLabel}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          className={cn(
            controlClass,
            hitClass,
            "group/select flex h-8 items-center justify-between gap-2 pr-2 pl-2.5 text-left whitespace-nowrap",
            "data-[placeholder]:text-muted-foreground data-[state=open]:shadow-[inset_0_0_0_1px_var(--foreground)]",
            "data-[active]:font-medium data-[active]:shadow-[inset_0_0_0_1px_var(--foreground)]",
            variant === "quiet" &&
              "w-auto bg-transparent text-sm text-text-secondary shadow-none hover:bg-accent hover:text-foreground hover:shadow-none data-[state=open]:bg-accent data-[state=open]:shadow-none",
            className
          )}
        >
          <span className="min-w-0 truncate">
            {/* The chosen label as children: Radix otherwise copies it from the list, which is not mounted until the
                first open, so the server HTML and the first frame showed an empty field. */}
            <SelectPrimitive.Value placeholder={placeholder ?? t("placeholder")}>{chosen?.label}</SelectPrimitive.Value>
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-(--duration-menu-in) group-data-[state=open]/select:rotate-180"
          />
        </SelectPrimitive.Trigger>
        <SelectPrimitive.Portal>
          <SelectPrimitive.Content
            position="popper"
            sideOffset={4}
            data-slot="select-content"
            className={cn(
              "surface-float unroll z-(--z-popover) max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden text-popover-foreground",
              contentClassName
            )}
          >
            <SelectPrimitive.Viewport className="py-1">
              {count === 0 && <p className="px-2 py-1.5 text-sm text-muted-foreground">{t("none")}</p>}
              {all.map((g, gi) => (
                <SelectPrimitive.Group key={gi} className={cn(gi > 0 && "mt-1 pt-1 shadow-[inset_0_1px_0_var(--border)]")}>
                  {g.label && <SelectPrimitive.Label className="px-2 pt-1 pb-0.5 text-xs text-muted-foreground">{g.label}</SelectPrimitive.Label>}
                  {g.options.map((o) => (
                    <SelectItem key={o.value} value={o.value} disabled={o.disabled} hint={o.hint} textValue={o.text}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectPrimitive.Group>
              ))}
            </SelectPrimitive.Viewport>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      </SelectPrimitive.Root>
      {name !== undefined && <input ref={inputRef} type="hidden" name={name} value={value} data-all-value={allValue} />}
    </>
  )
}

function SelectItem({
  value,
  disabled,
  hint,
  textValue,
  children,
}: {
  value: string
  disabled?: boolean
  hint?: React.ReactNode
  textValue?: string
  children: React.ReactNode
}) {
  return (
    <SelectPrimitive.Item
      value={value === "" ? EMPTY_SENTINEL : value}
      disabled={disabled}
      textValue={textValue}
      data-slot="select-item"
      data-value={value}
      className={cn(
        "flex h-8 cursor-default items-center justify-between gap-4 px-2 text-sm outline-hidden select-none",
        "group/item data-[highlighted]:bg-accent data-[disabled]:text-disabled",
        "data-[state=checked]:font-medium data-[state=checked]:shadow-[inset_2px_0_0_var(--foreground)]"
      )}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      {hint && <span className="text-xs text-muted-foreground tabular-nums group-data-[disabled]/item:text-disabled">{hint}</span>}
    </SelectPrimitive.Item>
  )
}

export { Select }

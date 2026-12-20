"use client"
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import * as React from "react"
import { Command } from "cmdk"
import { cn } from "cn"
import { ChevronDown, Search } from "lucide-react"
import { useTranslations } from "next-intl"

import { controlClass, hitClass } from "@/components/ui/control"
import { useNamedValue } from "@/components/ui/named-field"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

/*
 * Combobox: a Select you search by name (owner #28), for long lists and lists the person knows by heart (ad accounts,
 * campaigns, people). Popover + cmdk Command; same trigger, list and marks as Select, plus a search line on top.
 * State map: closed · open · typing · item under pointer/keys · selected · disabled item · no match (says what was
 * typed) · empty list · invalid · disabled · active filter.
 * Matching ignores case and Polish diacritics ("lodz" finds "Łódź"). Posts through a hidden named input like Select.
 */
export type ComboboxOption = { value: string; label: string; hint?: string; disabled?: boolean; keywords?: string[] }

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/Ł/g, "L").toLowerCase()

function Combobox({
  name,
  id,
  options,
  value: controlled,
  defaultValue = "",
  onValueChange,
  placeholder,
  searchPlaceholder,
  disabled,
  invalid,
  markActive = false,
  allValue = "",
  defaultOpen = false,
  className,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
}: {
  name?: string
  id?: string
  options: ComboboxOption[]
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  placeholder?: string
  searchPlaceholder?: string
  disabled?: boolean
  invalid?: boolean
  markActive?: boolean
  /** The option that means "no filter": held when the parameter is absent from the URL, and never marked active. */
  allValue?: string
  /** Specimens and tests only: render open. */
  defaultOpen?: boolean
  className?: string
  "aria-label"?: string
  "aria-describedby"?: string
}) {
  const t = useTranslations("select")
  const { value, setValue, inputRef } = useNamedValue({ value: controlled, defaultValue, onValueChange })
  const [open, setOpen] = React.useState(defaultOpen)
  const [query, setQuery] = React.useState("")
  const chosen = options.find((o) => o.value === value)
  const active = markActive && value !== allValue
  const listId = React.useId()

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o)
          if (!o) setQuery("")
        }}
      >
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-label={ariaLabel}
            aria-describedby={describedBy}
            aria-invalid={invalid || undefined}
            disabled={disabled}
            data-active={active || undefined}
            className={cn(
              controlClass,
              hitClass,
              "group/select flex h-8 items-center justify-between gap-2 pr-2 pl-2.5 text-left whitespace-nowrap",
              !chosen && "text-muted-foreground",
              "aria-expanded:shadow-[inset_0_0_0_1px_var(--foreground)]",
              "data-[active]:font-medium data-[active]:shadow-[inset_0_0_0_1px_var(--foreground)]",
              className
            )}
          >
            <span className="min-w-0 truncate">{chosen?.label ?? placeholder ?? t("placeholder")}</span>
            <ChevronDown
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground transition-transform duration-(--duration-menu-in) group-aria-expanded/select:rotate-180"
            />
          </button>
        </PopoverTrigger>
        <PopoverContent sideOffset={4} className="w-(--radix-popover-trigger-width) min-w-64 p-0">
          <Command
            filter={(itemValue, search, keywords) => {
              const hay = fold([itemValue, ...(keywords ?? [])].join(" "))
              return fold(search)
                .split(/\s+/)
                .every((w) => hay.includes(w))
                ? 1
                : 0
            }}
          >
            <div className="flex h-9 items-center gap-2 px-2.5 shadow-[inset_0_-1px_0_var(--border)]">
              <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <Command.Input
                value={query}
                onValueChange={setQuery}
                placeholder={searchPlaceholder ?? t("search")}
                className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-placeholder md:text-sm"
              />
            </div>
            <Command.List id={listId} className="max-h-72 overflow-y-auto py-1">
              <Command.Empty className="px-2 py-1.5 text-sm text-muted-foreground">
                {options.length === 0 ? t("none") : t("empty", { query })}
              </Command.Empty>
              {options.map((o) => (
                <Command.Item
                  key={o.value}
                  value={`${o.label} ${o.value}`}
                  // cmdk owns data-value ("label value", for its search); the posted value is kept apart for tests.
                  data-option-value={o.value}
                  keywords={o.keywords}
                  disabled={o.disabled}
                  onSelect={() => {
                    setValue(o.value)
                    setOpen(false)
                    setQuery("")
                  }}
                  data-checked={o.value === value || undefined}
                  className={cn(
                    "flex h-8 cursor-default items-center justify-between gap-4 px-2 text-sm outline-hidden select-none",
                    "data-[selected=true]:bg-accent data-[disabled=true]:text-disabled",
                    "data-[checked]:font-medium data-[checked]:shadow-[inset_2px_0_0_var(--foreground)]"
                  )}
                >
                  <span className="min-w-0 truncate">{o.label}</span>
                  {o.hint && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{o.hint}</span>}
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </PopoverContent>
      </Popover>
      {name !== undefined && <input ref={inputRef} type="hidden" name={name} value={value} data-all-value={allValue} />}
    </>
  )
}

export { Combobox }

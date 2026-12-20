"use client"
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import * as React from "react"
import { cn } from "cn"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { DayPicker, type DayPickerProps } from "react-day-picker"
import { enUS, pl } from "react-day-picker/locale"
import { useLocale } from "next-intl"

/*
 * Calendar (react-day-picker 9, the shadcn calendar adapted to the tokens). State map (DateField, days): idle · hover ·
 * focus · selected · range start/middle/end · today · outside month · unavailable. Days are 32 px with a 40 px hit
 * area through the cell; the week starts on Monday in Polish; today is marked by weight-free underline, selection
 * by the ink fill. Keyboard comes from DayPicker (arrows, PageUp/PageDown, Home/End).
 */
const PL_DAYS = ["nd", "pn", "wt", "śr", "cz", "pt", "sb"]
const WEEKDAY_EN = new Intl.DateTimeFormat("en", { weekday: "short" })

function Calendar({ className, classNames, formatters, showOutsideDays = true, ...props }: DayPickerProps) {
  const locale = useLocale()
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      locale={locale === "pl" ? pl : enUS}
      formatters={{
        // Polish weekday abbreviations as Polish calendars print them (pn wt śr cz pt sb nd), not cut words ("nie"
        // reads as "no"); the month heading starts with a capital.
        formatWeekdayName: (day) => (locale === "pl" ? PL_DAYS[day.getDay()] : WEEKDAY_EN.format(day)),
        formatCaption: (month) => {
          const text = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(month)
          return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1)
        },
        ...formatters,
      }}
      className={cn("text-sm", className)}
      classNames={{
        months: "relative flex flex-col gap-4 sm:flex-row",
        month: "grid gap-2",
        month_caption: "flex h-8 items-center px-1 font-medium",
        caption_label: "text-sm font-medium",
        nav: "absolute top-0 right-0 flex items-center gap-1",
        button_previous: "press inline-grid size-8 place-items-center text-muted-foreground hover:bg-accent hover:text-foreground disabled:text-disabled",
        button_next: "press inline-grid size-8 place-items-center text-muted-foreground hover:bg-accent hover:text-foreground disabled:text-disabled",
        month_grid: "border-collapse",
        weekdays: "flex shadow-[inset_0_-1px_0_var(--foreground)]",
        weekday: "h-7 w-9 text-xs font-normal text-muted-foreground",
        week: "mt-0.5 flex",
        day: "relative size-9 p-0 text-center",
        day_button:
          "press inline-grid size-9 place-items-center text-sm tabular-nums hover:bg-accent focus-visible:outline-offset-[-2px]",
        selected: "[&>button]:bg-primary [&>button]:text-primary-foreground [&>button]:hover:bg-primary",
        today: "[&>button]:shadow-[inset_0_-2px_0_var(--brand-ink)] [&>button]:font-medium",
        outside: "text-muted-foreground",
        disabled: "text-disabled [&>button]:cursor-not-allowed [&>button]:hover:bg-transparent",
        range_start: "",
        range_middle: "[&>button]:bg-accent! [&>button]:text-foreground!",
        range_end: "",
        hidden: "invisible",
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation }) =>
          orientation === "left" ? <ChevronLeft className="size-4" strokeWidth={1.5} /> : <ChevronRight className="size-4" strokeWidth={1.5} />,
      }}
      {...props}
    />
  )
}

export { Calendar }

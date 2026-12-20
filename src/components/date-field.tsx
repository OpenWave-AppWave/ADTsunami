"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { cn } from "cn";
import { format as formatDate } from "date-fns";
import { CalendarDays, Clock } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { type DateMode, displayValue, parseValue, toDate } from "@/components/date-parse";
import { Calendar } from "@/components/ui/calendar";
import { controlClass, fieldHitClass } from "@/components/ui/control";
import { Label } from "@/components/ui/label";
import { useNamedValue } from "@/components/ui/named-field";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/*
 * DateField: one family for a day, a day with a time, and a time alone (`mode`). Replaces every native date, datetime and
 * time input (owner #28). State map (STATE-MAPS.md): empty · typed (pending read) · read · unreadable (error, text kept)
 * · open · hover · focus · invalid (server) · disabled.
 *
 * - You can type it: whatever a Polish or English speaker writes ("20.12", "jutro 9", "20 grudnia 2026 14:30",
 *   "12/20/2026 2pm") is read on blur or Enter and written back in one form ("20 gru 2026, 14:30"). Text that cannot be
 *   read stays as typed with a plain-language error; the posted value does not change.
 * - Or pick it: the calendar (and the times column) opens from the button at the field's end; `presets` puts quick
 *   picks such as "Jutro 9:00" first.
 * - The form posts the same `name` and format as the native input did: yyyy-MM-dd, HH:mm or yyyy-MM-ddTHH:mm.
 */
export type DatePreset = { label: string; value: string };

const STEP_MINUTES = 30;
const TIMES = Array.from({ length: (24 * 60) / STEP_MINUTES }, (_, i) => {
  const m = i * STEP_MINUTES;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
});

export function DateField({
  name,
  label,
  mode = "date",
  defaultValue = "",
  value: controlled,
  onValueChange,
  presets,
  required,
  disabled,
  error,
  help,
  min,
  max,
  id: givenId,
  className,
  hideLabel = false,
  invalid = false,
  describedBy: extraDescribedBy,
  defaultOpen = false,
}: {
  name: string;
  label: string;
  mode?: DateMode;
  defaultValue?: string;
  value?: string;
  onValueChange?: (value: string) => void;
  presets?: DatePreset[];
  required?: boolean;
  disabled?: boolean;
  error?: string;
  /** One line under the field: what to type or what the date is for. */
  help?: string;
  min?: string;
  max?: string;
  id?: string;
  className?: string;
  hideLabel?: boolean;
  /** Marked invalid without its own message (the message sits with the pair, e.g. a date range). */
  invalid?: boolean;
  /** Id of a help text outside the field (a range's shared help). */
  describedBy?: string;
  /** Specimens and tests only: render open. */
  defaultOpen?: boolean;
}) {
  const t = useTranslations("date");
  const lang = useLocale() === "en" ? "en" : "pl";
  const autoId = useId();
  const id = givenId ?? autoId;
  const { value, setValue, inputRef } = useNamedValue({ value: controlled, defaultValue, onValueChange });
  const [text, setText] = useState<string | null>(null); // null = showing the value, string = what is being typed
  const [unreadable, setUnreadable] = useState(false);
  const [open, setOpen] = useState(defaultOpen);
  const field = useRef<HTMLInputElement>(null);

  const shown = text ?? displayValue(value, mode, lang);
  const commit = () => {
    if (text === null) return;
    const next = parseValue(text, mode, lang, new Date());
    if (next === null) {
      setUnreadable(true);
      return;
    }
    setUnreadable(false);
    setText(null);
    setValue(next);
  };
  const choose = (next: string) => {
    setUnreadable(false);
    setText(null);
    setValue(next);
  };

  const day = toDate(value);
  const time = mode === "time" ? value : value.slice(11, 16);
  const bound = (s?: string) => (s ? toDate(s) : undefined);
  const message = unreadable ? t(`unreadable.${mode}`) : error;
  const Icon = mode === "time" ? Clock : CalendarDays;
  const describedBy = [help ? `${id}-help` : "", message ? `${id}-error` : "", extraDescribedBy ?? ""].filter(Boolean).join(" ") || undefined;

  return (
    <div className={cn("grid min-w-0 gap-1.5", className)}>
      <Label htmlFor={id} className={cn(hideLabel && "sr-only")}>
        {label}
      </Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <div className="relative">
            <input
              ref={field}
              id={id}
              type="text"
              inputMode="text"
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              required={required}
              value={shown}
              placeholder={t(`placeholder.${mode}`)}
              aria-invalid={message || invalid ? true : undefined}
              aria-describedby={describedBy}
              onChange={(e) => {
                setText(e.target.value);
                if (unreadable) setUnreadable(false);
              }}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commit();
                }
                if (e.key === "ArrowDown" && e.altKey) {
                  e.preventDefault();
                  setOpen(true);
                }
                if (e.key === "Escape" && text !== null) {
                  setText(null);
                  setUnreadable(false);
                }
              }}
              className={cn(controlClass, fieldHitClass, "pr-9 pl-2.5", mode !== "time" && "min-w-0")}
            />
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={disabled}
                aria-label={t(mode === "time" ? "pickTime" : "pick")}
                className="press absolute top-1/2 right-0 inline-grid size-8 -translate-y-1/2 place-items-center text-muted-foreground after:absolute after:-inset-1 after:content-[''] pointer-coarse:after:-inset-1.5 hover:text-foreground disabled:text-disabled"
              >
                <Icon aria-hidden="true" className="size-4" />
              </button>
            </PopoverTrigger>
          </div>
        </PopoverAnchor>
        <PopoverContent
          align="start"
          className="w-auto p-0"
          onOpenAutoFocus={(e) => {
            // From the keyboard the calendar takes focus (arrows move days); from a pointer the field keeps it.
            if (document.documentElement.dataset.input !== "keyboard") e.preventDefault();
          }}
        >
          {presets && presets.length > 0 && (
            <ul aria-label={t("presets")} className="grid p-1 shadow-[inset_0_-1px_0_var(--border)]">
              {presets.map((p) => (
                <li key={p.value}>
                  <button
                    type="button"
                    onClick={() => {
                      choose(p.value);
                      setOpen(false);
                    }}
                    aria-current={p.value === value ? "true" : undefined}
                    className="flex h-8 w-full items-center justify-between gap-6 px-2 text-sm hover:bg-accent aria-[current]:shadow-[inset_2px_0_0_var(--foreground)] aria-[current]:font-medium"
                  >
                    {p.label}
                    <span className="text-xs text-muted-foreground tabular-nums">{displayValue(p.value, mode, lang)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex">
            {mode !== "time" && (
              <div className="p-2">
                <Calendar
                  mode="single"
                  selected={day}
                  defaultMonth={day}
                  disabled={[...(min ? [{ before: bound(min)! }] : []), ...(max ? [{ after: bound(max)! }] : [])]}
                  onSelect={(d) => {
                    if (!d) return;
                    const ymd = formatDate(d, "yyyy-MM-dd");
                    choose(mode === "datetime" ? `${ymd}T${time || "09:00"}` : ymd);
                    if (mode === "date") setOpen(false);
                  }}
                />
              </div>
            )}
            {mode !== "date" && (
              <TimeColumn
                label={t("time")}
                value={time}
                className={mode === "datetime" ? "shadow-[inset_1px_0_0_var(--border)]" : undefined}
                onPick={(hhmm) => {
                  if (mode === "time") choose(hhmm);
                  else choose(`${formatDate(day ?? new Date(), "yyyy-MM-dd")}T${hhmm}`);
                  setOpen(false);
                  field.current?.focus();
                }}
              />
            )}
          </div>
        </PopoverContent>
      </Popover>
      <input ref={inputRef} type="hidden" name={name} value={value} />
      {help && (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
      {message && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {message}
        </p>
      )}
    </div>
  );
}

function TimeColumn({ label, value, onPick, className }: { label: string; value: string; onPick: (v: string) => void; className?: string }) {
  return (
    <ul
      aria-label={label}
      className={cn("grid max-h-72 w-24 content-start overflow-y-auto p-1", className)}
      ref={(el) => {
        // Open scrolled to the chosen time (or 9:00), not to midnight.
        const target = el?.querySelector<HTMLElement>(`[data-time="${value || "09:00"}"]`);
        if (el && target) el.scrollTop = target.offsetTop - el.clientHeight / 2 + target.clientHeight / 2;
      }}
    >
      {TIMES.map((hhmm) => (
        <li key={hhmm}>
          <button
            type="button"
            data-time={hhmm}
            aria-current={hhmm === value ? "true" : undefined}
            onClick={() => onPick(hhmm)}
            className="flex h-8 w-full items-center px-2 text-sm tabular-nums hover:bg-accent aria-[current]:bg-foreground aria-[current]:text-background"
          >
            {hhmm}
          </button>
        </li>
      ))}
    </ul>
  );
}

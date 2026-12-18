"use client";

import { Check, ChevronsUpDown } from "lucide-react";
import { useId, useRef, useState } from "react";
import { cn } from "cn";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type PickerOption = { id: string; name: string; detail: string };

const SHOWN = 50;
// Search ignores case and Polish letters' marks ("zimowa" finds "Zimowa wyprzedaż", "wyprzedaz" too).
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/Ł/g, "L").toLocaleLowerCase();

/**
 * A searchable picker (WAI-ARIA combobox with a listbox): typing filters the options by name and details, arrow keys
 * move, Enter or a click picks, Escape closes. The pick goes into a hidden field `name` and submits the surrounding
 * live filter form, so the URL keeps the state.
 */
export function ObjectPicker({
  name,
  label,
  options,
  value,
  hint,
  noMatches,
  placeholder,
}: {
  name: string;
  label: string;
  options: PickerOption[];
  value: PickerOption | null;
  hint: string;
  noMatches: string;
  placeholder: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const hidden = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(value?.name ?? "");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const typed = plain(query.trim());
  const matches = (typed && typed !== plain(value?.name ?? "") ? options.filter((o) => plain(`${o.name} ${o.detail}`).includes(typed)) : options).slice(0, SHOWN);

  const pick = (option: PickerOption, input: HTMLInputElement) => {
    setQuery(option.name);
    setOpen(false);
    if (option.id === value?.id || !hidden.current) return;
    // The hidden field is read by the form at once, before React renders the new value.
    hidden.current.value = option.id;
    input.form?.requestSubmit();
  };

  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && matches[active] ? `${id}-${matches[active].id}` : undefined}
          aria-describedby={`${id}-hint`}
          autoComplete="off"
          placeholder={placeholder}
          value={query}
          className="pr-9"
          onChange={(e) => {
            // Typing only filters: the live form must not apply it.
            e.stopPropagation();
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={(e) => e.currentTarget.select()}
          onClick={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            setQuery(value?.name ?? "");
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!open) return setOpen(true);
              const step = e.key === "ArrowDown" ? 1 : -1;
              setActive((i) => (matches.length ? (i + step + matches.length) % matches.length : 0));
            } else if (e.key === "Enter") {
              // Never submits the form with what was typed.
              e.preventDefault();
              if (open && matches[active]) pick(matches[active], e.currentTarget);
            } else if (e.key === "Escape" && open) {
              e.preventDefault();
              setOpen(false);
              setQuery(value?.name ?? "");
            }
          }}
        />
        <ChevronsUpDown aria-hidden className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <ul
          id={listId}
          role="listbox"
          aria-label={label}
          hidden={!open}
          className="absolute top-full right-0 left-0 z-30 mt-1 grid max-h-80 overflow-y-auto rounded-md border border-border bg-dense-solid p-1 text-popover-foreground shadow-lg"
        >
          {matches.length === 0 ? (
            <li role="presentation" className="px-3 py-2 text-sm text-muted-foreground">
              {noMatches}
            </li>
          ) : (
            matches.map((o, i) => (
              <li
                key={o.id}
                id={`${id}-${o.id}`}
                role="option"
                aria-selected={o.id === value?.id}
                // Keeps focus in the field, so blur does not close the list before the click lands.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(o, document.getElementById(id) as HTMLInputElement)}
                onMouseMove={() => setActive(i)}
                className={cn("flex cursor-pointer items-start gap-2 rounded-sm px-2 py-1.5 text-sm", i === active && "bg-accent")}
              >
                <Check aria-hidden className={cn("mt-0.5 size-4 shrink-0", o.id === value?.id ? "opacity-100" : "opacity-0")} />
                <span className="grid min-w-0">
                  <span className="truncate font-medium">{o.name}</span>
                  <span className="truncate text-xs text-muted-foreground">{o.detail}</span>
                </span>
              </li>
            ))
          )}
        </ul>
      </div>
      <input ref={hidden} type="hidden" name={name} defaultValue={value?.id ?? ""} />
      <p id={`${id}-hint`} className="truncate text-xs text-muted-foreground">
        {value ? value.detail : hint}
      </p>
    </div>
  );
}

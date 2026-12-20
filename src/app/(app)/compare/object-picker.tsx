"use client";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "cn";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** One object to pick: its name, where it sits (campaign, account, status) and its spend over 30 days. */
export type PickerOption = { id: string; name: string; meta: string[]; figure?: string };

const SHOWN = 50;
// Search ignores case and Polish letters' marks ("zimowa" finds "Zimowa wyprzedaż", "wyprzedaz" too).
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/Ł/g, "L").toLocaleLowerCase();

/**
 * The Combobox you type into (WAI-ARIA combobox with a listbox), for objects named alike in several accounts: each
 * option carries a second line (campaign, account, status) the DS Combobox has no room for. Same field, list and marks
 * as Select and Combobox: the list unrolls from the field, the picked option has the ink bar, the one under the pointer
 * or keys is filled. Typing filters by name and details, arrows move, Enter or a click picks, Escape closes. The pick
 * goes into a hidden field `name` and submits the surrounding live filter form, so the URL keeps the state.
 */
export function ObjectPicker({ name, label, options, value, placeholder }: { name: string; label: string; options: PickerOption[]; value: PickerOption | null; placeholder: string }) {
  const t = useTranslations("select");
  const id = useId();
  const listId = `${id}-list`;
  const hidden = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState(value?.name ?? "");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const typed = plain(query.trim());
  const matches = (typed && typed !== plain(value?.name ?? "") ? options.filter((o) => plain([o.name, ...o.meta, o.figure ?? ""].join(" ")).includes(typed)) : options).slice(0, SHOWN);
  const optionId = (o: PickerOption) => `${id}-${o.id}`;
  const keyed = useRef(false);

  // The option moved to with the arrow keys stays in view; the pointer never scrolls the list under itself.
  useEffect(() => {
    if (!open || !keyed.current) return;
    keyed.current = false;
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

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
          aria-activedescendant={open && matches[active] ? optionId(matches[active]) : undefined}
          aria-describedby={value ? `${id}-detail` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={query}
          className={cn("pr-8", open && "shadow-[inset_0_0_0_1px_var(--foreground)]")}
          onChange={(e) => {
            // Typing only filters: the live form must not apply it.
            e.stopPropagation();
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
            if (list.current) list.current.scrollTop = 0;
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
              keyed.current = true;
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
        <ChevronDown
          aria-hidden
          className={cn("pointer-events-none absolute top-2 right-2 size-4 text-muted-foreground transition-transform duration-(--duration-menu-in)", open && "rotate-180")}
        />
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-label={label}
          hidden={!open}
          data-open={open || undefined}
          className="surface-float unroll absolute top-full right-0 left-0 z-(--z-popover) mt-1 max-h-80 overflow-y-auto py-1 text-popover-foreground"
        >
          {matches.length === 0 ? (
            <li role="presentation" className="px-2 py-1.5 text-sm text-muted-foreground">
              {options.length === 0 ? t("none") : t("empty", { query: query.trim() })}
            </li>
          ) : (
            matches.map((o, i) => (
              <li
                key={o.id}
                id={optionId(o)}
                role="option"
                data-index={i}
                aria-selected={o.id === value?.id}
                // Keeps focus in the field, so blur does not close the list before the click lands.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(o, document.getElementById(id) as HTMLInputElement)}
                onMouseMove={() => setActive(i)}
                className={cn(
                  "grid cursor-default gap-0.5 px-2 py-1.5 text-sm select-none",
                  i === active && "bg-accent",
                  "aria-selected:shadow-[inset_2px_0_0_var(--foreground)]",
                )}
              >
                <span className="flex min-w-0 items-baseline justify-between gap-4">
                  <span className={cn("truncate", o.id === value?.id && "font-medium")}>{o.name}</span>
                  {o.figure && <span className="figure shrink-0 text-xs text-muted-foreground">{o.figure}</span>}
                </span>
                {o.meta.length > 0 && <Meta parts={o.meta} className="text-muted-foreground" />}
              </li>
            ))
          )}
        </ul>
      </div>
      <input ref={hidden} type="hidden" name={name} defaultValue={value?.id ?? ""} />
      {value && <Meta id={`${id}-detail`} parts={[...value.meta, ...(value.figure ? [value.figure] : [])]} className="text-text-secondary" />}
    </div>
  );
}

/** Details set apart by space, each truncated on its own, so a long account name never hides the status. */
function Meta({ parts, id, className }: { parts: string[]; id?: string; className?: string }) {
  return (
    <span id={id} className={cn("flex min-w-0 gap-x-3 text-xs", className)}>
      {parts.map((part, i) => (
        <span key={i} className="min-w-0 truncate">
          {part}
        </span>
      ))}
    </span>
  );
}

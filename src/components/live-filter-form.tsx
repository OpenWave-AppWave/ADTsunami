"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type ComponentProps, useEffect, useRef, useTransition } from "react";
import { FIELD_EVENT, SYNC_EVENT } from "@/components/ui/named-field";

/**
 * A filter form that applies itself: selects and checkboxes at once, typing after a short pause. The URL holds the
 * state, so views can be bookmarked and the back button works. Parameters named in `keep` (sort order) survive a
 * change; the page number never does. While the new view loads the form carries `data-pending`, which a parent
 * `group/live` uses to dim stale results.
 */
export function LiveFilterForm({ keep = [], children, ...props }: Omit<ComponentProps<"form">, "onChange" | "onSubmit"> & { keep?: string[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const current = useSearchParams();
  const [pending, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const apply = (form: HTMLFormElement) => {
    clearTimeout(timer.current);
    const query = new URLSearchParams();
    for (const key of keep) {
      const value = current.get(key);
      if (value) query.set(key, value);
    }
    const data = new FormData(form);
    for (const key of new Set(data.keys())) {
      // Repeated names (checkbox groups) travel as one comma-separated value.
      const value = data
        .getAll(key)
        .map((v) => String(v).trim())
        .filter(Boolean)
        .join(",");
      if (value) query.set(key, value);
    }
    const href = query.size ? `${pathname}?${query}` : pathname;
    startTransition(() => router.replace(href, { scroll: false }));
  };

  // Custom controls (Select, Combobox, DateField) keep their value in a hidden named input and announce changes with
  // FIELD_EVENT instead of a native change.
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const onField = () => apply(form);
    form.addEventListener(FIELD_EVENT, onField);
    return () => form.removeEventListener(FIELD_EVENT, onField);
  });

  // "/" jumps to the search box, as in mail clients, unless the member is already typing somewhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      const search = formRef.current?.querySelector<HTMLInputElement>('input[type="search"]');
      if (!search) return;
      e.preventDefault();
      search.focus();
      search.select();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Links elsewhere (filter chips, quick views, back button) change the URL: mirror it in the fields, except the one
  // being typed in.
  const hydrated = useRef(false);
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    if (!hydrated.current) {
      hydrated.current = true;
      // A field changed before hydration (slow connection) fired no handler: apply it now instead of losing it.
      if ([...form.elements].some(changedFromDefault)) apply(form);
      return;
    }
    syncFields(form, current);
    // Only a URL change should run this; `apply` is a fresh closure every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  return (
    <form
      role="search"
      data-live-filter=""
      {...props}
      ref={formRef}
      data-pending={pending ? "" : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        apply(e.currentTarget);
      }}
      onChange={(e) => {
        const form = e.currentTarget;
        const target = e.target;
        // Unnamed inputs (a DateField's visible text, a Combobox search box whose events bubble out of the portal)
        // post nothing: typing in them must not re-run the view.
        if ((target instanceof HTMLInputElement || target instanceof HTMLSelectElement) && !target.name) return;
        if (target instanceof HTMLInputElement && (target.type === "search" || target.type === "text")) {
          clearTimeout(timer.current);
          timer.current = setTimeout(() => apply(form), 300);
        } else apply(form);
      }}
    >
      {children}
    </form>
  );
}

function syncFields(form: HTMLFormElement, params: URLSearchParams) {
  for (const element of form.elements) {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement) || !element.name || element === document.activeElement) continue;
    // An absent parameter means the control's "all" option, which is not always "" (a Select's `allValue`).
    const value = params.get(element.name) ?? element.dataset.allValue ?? "";
    // A select without that option (a default left out of the URL) keeps what the server rendered.
    if (element instanceof HTMLSelectElement && ![...element.options].some((o) => o.value === value)) continue;
    if (element instanceof HTMLInputElement && element.type === "checkbox") element.checked = value.split(",").includes(element.value);
    else if (element instanceof HTMLInputElement && element.type === "hidden") {
      if (element.value === value) continue;
      element.value = value;
      element.dispatchEvent(new Event(SYNC_EVENT));
    } else element.value = value;
  }
}

function changedFromDefault(element: Element) {
  // Only fields the form sends count. Radix Select renders its own unnamed, aria-hidden <select> whose value React sets
  // without `defaultSelected`; read as "changed", it made every page with a Select replace its URL on load, and a
  // filter section that mounts again after that replace did it again, without end (DECISIONS #74).
  if (element instanceof HTMLSelectElement) return element.name !== "" && [...element.options].some((o) => o.selected !== o.defaultSelected);
  if (!(element instanceof HTMLInputElement) || !element.name || element.type === "hidden") return false;
  return element.type === "checkbox" ? element.checked !== element.defaultChecked : element.value !== element.defaultValue;
}

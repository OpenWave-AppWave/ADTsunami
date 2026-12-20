"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The bridge between a custom control (Select, Combobox, DateField) and the form it sits in. The value lives in a real
 * `<input type="hidden" name>`, so a Server Action or a GET form posts exactly what a native field posted.
 *
 * - On change the control writes the input and dispatches `ocean:field` (bubbling). LiveFilterForm listens for it and
 *   writes the URL, the same as for a native `change`.
 * - When the URL changes from elsewhere (chips, back button) LiveFilterForm sets the input and dispatches `ocean:sync`
 *   on it; the control reads the new value back into its state.
 * - A form reset restores the value the page rendered.
 */
export const FIELD_EVENT = "ocean:field";
export const SYNC_EVENT = "ocean:sync";

export function useNamedValue({
  value: controlled,
  defaultValue = "",
  onValueChange,
}: {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [own, setOwn] = useState(defaultValue);
  const value = controlled ?? own;

  const setValue = useCallback(
    (next: string) => {
      if (controlled === undefined) setOwn(next);
      onValueChange?.(next);
      const input = inputRef.current;
      if (!input || input.value === next) return;
      input.value = next;
      input.dispatchEvent(new Event(FIELD_EVENT, { bubbles: true }));
    },
    [controlled, onValueChange],
  );

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const onSync = () => {
      if (controlled === undefined) setOwn(input.value);
      onValueChange?.(input.value);
    };
    const form = input.form;
    const onReset = () => {
      if (controlled === undefined) setOwn(defaultValue);
    };
    input.addEventListener(SYNC_EVENT, onSync);
    form?.addEventListener("reset", onReset);
    return () => {
      input.removeEventListener(SYNC_EVENT, onSync);
      form?.removeEventListener("reset", onReset);
    };
  }, [controlled, defaultValue, onValueChange]);

  return { value, setValue, inputRef };
}

/** Radix Select reserves the empty string; "all" options travel as this sentinel inside the control only. */
export const EMPTY_SENTINEL = "__ocean_empty__";
export const toControl = (v: string) => (v === "" ? EMPTY_SENTINEL : v);
export const fromControl = (v: string) => (v === EMPTY_SENTINEL ? "" : v);

"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

type Form = {
  /** Call it once the new value is stored: the fields go away. */
  done: () => void;
  /** "Cancel", to stand beside the save button; nothing while there is no saved value to go back to. */
  cancel: (disabled?: boolean) => ReactNode;
};

/**
 * Something there is only one of (a provider's key, the mail server). State map: missing (the form, open) · saved (the
 * summary, "Change" and the other actions; no field) · changing (the form with "Cancel").
 * The form must keep what is typed in its own state: closing unmounts it, so a secret does not stay on the page. Its
 * success goes to a toast, since the form is gone by then; its errors stay in it. Opening puts the focus in the first
 * field, closing puts it back on "Change".
 */
export function Replaceable({
  name,
  saved,
  summary,
  actions,
  attention = false,
  children,
}: {
  /** What it is, for screen readers: a page has many "Change" buttons. */
  name: string;
  saved: boolean;
  /** What is saved, without the secret: its last characters, who changed it and when. */
  summary?: ReactNode;
  /** Test, remove: what else can be done with the saved one. */
  actions?: ReactNode;
  /** The saved one no longer works, so replacing it is the next step. */
  attention?: boolean;
  children: (form: Form) => ReactNode;
}) {
  const t = useTranslations("replaceable");
  const [changing, setChanging] = useState(false);
  const fields = useRef<HTMLDivElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const [focusNext, setFocusNext] = useState<"field" | "change" | null>(null);
  const formShown = !saved || changing;

  // Removed while the form was open: the next one saved starts closed again.
  if (!saved && changing) setChanging(false);

  // Also when `saved` turns true: after the first save the button is there only once the page knows about it.
  useEffect(() => {
    if (focusNext === "field") fields.current?.querySelector<HTMLElement>("input:not([type=hidden]):not(:disabled), textarea, button")?.focus();
    if (focusNext === "change") change.current?.focus();
  }, [focusNext, formShown]);

  const close = () => {
    setFocusNext("change");
    setChanging(false);
  };

  return (
    <div className="grid gap-4">
      {saved && summary}
      {formShown ? (
        <div ref={fields} className="grid">
          {children({
            done: close,
            cancel: (disabled) =>
              saved && (
                <Button type="button" variant="ghost" disabled={disabled} onClick={close}>
                  {t("cancel")}
                </Button>
              ),
          })}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            ref={change}
            type="button"
            variant={attention ? "default" : "secondary"}
            aria-label={t("changeFor", { name })}
            onClick={() => {
              setFocusNext("field");
              setChanging(true);
            }}
          >
            {t("change")}
          </Button>
          {actions}
        </div>
      )}
    </div>
  );
}

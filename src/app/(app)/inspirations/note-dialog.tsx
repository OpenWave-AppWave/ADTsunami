"use client";

import { useTranslations } from "next-intl";
import { type RefObject, useState } from "react";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { type LibraryAd, MAX_NOTE } from "@/lib/ad-library-rows";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { saveNoteAction } from "./actions";
import { answered } from "./browser";

/** The team's note on a saved ad. */
export function NoteDialog({ ad, saved, onSaved, onClose, opener }: { ad: LibraryAd; saved: NonNullable<LibraryAd["saved"]>; onSaved: (saved: NonNullable<LibraryAd["saved"]>) => void; onClose: () => void; opener: RefObject<HTMLButtonElement | null> }) {
  const t = useTranslations("inspirations.note");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const [note, setNote] = useState(saved.note);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useLongTask();
  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener.current?.focus();
        }}
      >
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (pending) return;
            start(async () => {
              const result = await answered(saveNoteAction(ad.id, note, saved.note));
              if (!result.ok) {
                // The card shows the teammate's note from now on, and the next try is made knowing it.
                if (!("saved" in result && result.saved)) return setError(errorText(result.error));
                onSaved(result.saved);
                return setError(result.saved.note ? t("changed", { note: result.saved.note }) : t("changedEmpty"));
              }
              onSaved(result.saved);
              onClose();
            });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <Textarea id="library-note" label={t("label")} placeholder={t("placeholder")} rows={4} maxLength={MAX_NOTE} value={note} onChange={(e) => setNote(e.target.value)} />
          <FormMessage error={error} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{common("cancel")}</AlertDialogCancel>
            <Button type="submit" pending={pending}>
              {common("save")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

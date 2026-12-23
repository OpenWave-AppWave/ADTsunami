"use client";

import { useTranslations } from "next-intl";
import type { ReactNode, RefObject } from "react";
import { TideProgress } from "@/components/tide-progress";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { ChangeLine } from "@/lib/ad-edit-words";
import { Refusal, type Refused } from "../refusal";

type Line = Omit<ChangeLine, "before" | "after"> & { before: ReactNode; after: ReactNode };

/** What an edit changes, the values of now and after the change side by side, before anything is written (feature 022). */
export function ReviewDialog({
  open,
  name,
  lines,
  warnings,
  saving,
  refused,
  onSave,
  onClose,
  opener,
}: {
  open: boolean;
  name: string;
  lines: Line[];
  warnings: string[];
  saving: boolean;
  refused: Refused | null;
  onSave: () => void;
  onClose: () => void;
  /** Gets the focus back. */
  opener: RefObject<HTMLButtonElement | null>;
}) {
  const t = useTranslations("adEdit.review");
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto data-[size=default]:sm:max-w-2xl"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener.current?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("title", { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t("description", { count: lines.length })}</AlertDialogDescription>
        </AlertDialogHeader>
        {/* Focusable so that a long list scrolls from the keyboard. */}
        <div role="group" aria-label={t("list")} tabIndex={0} className="grid max-h-[max(12rem,100dvh-24rem)] gap-5 overflow-y-auto">
          {lines.map((line) => (
            <section key={line.label} aria-label={line.label} className="grid gap-1.5 text-sm">
              <h3 className="font-medium">{line.label}</h3>
              <dl className="grid grid-cols-2 gap-x-6">
                <div className="grid min-w-0 content-start gap-0.5">
                  <dt className="text-xs text-muted-foreground">{t("before")}</dt>
                  <dd className="[overflow-wrap:anywhere] whitespace-pre-line text-text-secondary tabular-nums">{line.before}</dd>
                </div>
                <div className="grid min-w-0 content-start gap-0.5">
                  <dt className="text-xs text-muted-foreground">{t("after")}</dt>
                  <dd className="[overflow-wrap:anywhere] whitespace-pre-line tabular-nums">{line.after}</dd>
                </div>
              </dl>
            </section>
          ))}
        </div>
        {warnings.map((warning) => (
          <p key={warning} className="text-sm text-warning">
            {warning}
          </p>
        ))}
        <TideProgress active={saving} label={t("saving")} />
        <Refusal refused={refused} />
        <AlertDialogFooter>
          <AlertDialogCancel type="button" disabled={saving}>
            {t("keepEditing")}
          </AlertDialogCancel>
          <Button type="button" pending={saving} onClick={onSave}>
            {t("save")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

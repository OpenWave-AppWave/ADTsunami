"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { sameName, strayName } from "@/lib/ad-change-text";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { Refusal, type Refused } from "../refusal";
import { unanswered, usePreview } from "../use-preview";
import type { FormDialogProps } from "./form-menu";

/** Archives a form (feature 022): what stops, what stays, and its name typed in. */
export function ArchiveDialog({ form, open, onClose, opener }: FormDialogProps) {
  const t = useTranslations("forms.archive");
  const common = useTranslations("common");
  const errorText = useErrorText("adActions");
  const toast = useToast();
  const router = useRouter();
  const [preview, again] = usePreview("previewArchiveForm", form.pageId, form.id);
  const [typed, setTyped] = useState("");
  const [refused, setRefused] = useState<Refused | null>(null);
  const [pending, start] = useLongTask();

  const ready = preview?.ok ? preview : null;
  const name = ready?.name ?? form.name;
  const confirmable = ready !== null && sameName(typed, ready.name);
  const closing = preview !== null && !preview.ok;

  const confirm = () =>
    start(async () => {
      if (!ready) return;
      setRefused(null);
      const result = await runLong("applyArchiveForm", { key: ready.key, id: form.id, confirmName: typed });
      if (result.ok) {
        toast({ title: t("done", { name }) });
        onClose();
        router.refresh();
        return;
      }
      setRefused(result);
      if (!unanswered(result.error)) again();
    });

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !pending && onClose()}>
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          // The row leaves the list when archived forms are not shown.
          (opener?.isConnected ? opener : document.getElementById("main"))?.focus();
        }}
      >
        <form
          className="grid min-w-0 gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (confirmable && !pending) confirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("title", { name })}</AlertDialogTitle>
            <AlertDialogDescription>{t("description")}</AlertDialogDescription>
          </AlertDialogHeader>
          {ready && (
            <ul className="grid gap-1.5 text-sm">
              <li className={ready.running > 0 ? "text-warning" : undefined}>{t("ads", { ads: ready.ads, running: ready.running })}</li>
              <li>{t("leads", { count: ready.leads })}</li>
            </ul>
          )}
          {!closing && <Field id={`archive-name-${form.id}`} label={t("confirmName", { name })} autoComplete="off" maxLength={500} value={typed} error={strayName(typed, name) ? errorText("name_mismatch") : undefined} disabled={pending} onChange={(e) => setTyped(e.target.value)} />}
          <TideProgress active={preview === null || pending} label={t(pending ? "archiving" : "reading")} />
          <Refusal refused={refused ?? (preview && !preview.ok ? preview : null)} />
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {closing ? common("close") : common("cancel")}
            </AlertDialogCancel>
            {!closing && (
              <Button type="submit" variant="destructive" pending={pending} disabled={!confirmable}>
                {t("confirm")}
              </Button>
            )}
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

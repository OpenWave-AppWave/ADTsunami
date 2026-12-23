"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useErrorText } from "@/lib/error-text";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";

/** "Spróbuj dalej" and "Usuń utworzone" (the deletion after a confirmation) for one publish. */
export function PublishActions({ id, adOnly, canContinue, canDelete }: { id: string; /** The ad joined an ad set: nothing above it is this publish's. */ adOnly: boolean; canContinue: boolean; canDelete: boolean }) {
  const t = useTranslations("publish.result");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pending, startTransition] = useLongTask();
  if (!canContinue && !canDelete) return null;

  const run = (action: "continuePublish" | "deletePublished") =>
    startTransition(async () => {
      setError(null);
      const result = await runLong(action, id);
      router.refresh();
      if (!result.ok) return setError(errorText(result.error));
      setDeleting(false);
      // With a video on the way the page itself shows how it goes.
      if (!("running" in result && result.running)) toast({ title: t(action === "continuePublish" ? "continued" : "deleted") });
    });

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        {canContinue && (
          <Button type="button" pending={pending && !deleting} disabled={pending} onClick={() => run("continuePublish")}>
            {t("continue")}
          </Button>
        )}
        {canDelete && (
          <Button type="button" variant="destructive-ghost" disabled={pending} onClick={() => setDeleting(true)}>
            {t("delete")}
          </Button>
        )}
      </div>
      {!deleting && <FormMessage error={error} />}
      <AlertDialog
        open={deleting}
        onOpenChange={(next) => {
          if (!next && !pending) setDeleting(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t(adOnly ? "deleteAdBody" : "deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <FormMessage error={error} />
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {common("cancel")}
            </AlertDialogCancel>
            <Button type="button" variant="destructive" pending={pending} onClick={() => run("deletePublished")}>
              {t("deleteConfirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

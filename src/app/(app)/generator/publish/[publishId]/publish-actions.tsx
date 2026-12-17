"use client";

import { RotateCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useErrorText } from "@/app/(app)/integrations/meta-form";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";

/** "Spróbuj dalej" and "Usuń utworzone" (the deletion after a confirmation) for one publish. */
export function PublishActions({ id, canContinue, canDelete }: { id: string; canContinue: boolean; canDelete: boolean }) {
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
      toast({ title: t(action === "continuePublish" ? "continued" : "deleted") });
    });

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        {canContinue && (
          <Button type="button" pending={pending && !deleting} disabled={pending} onClick={() => run("continuePublish")}>
            <RotateCw aria-hidden />
            {t("continue")}
          </Button>
        )}
        {canDelete && (
          <Button type="button" variant="outline" disabled={pending} onClick={() => setDeleting(true)}>
            <Trash2 aria-hidden />
            {t("delete")}
          </Button>
        )}
      </div>
      {error && !deleting && <FormMessage error={error} />}
      <AlertDialog
        open={deleting}
        onOpenChange={(next) => {
          if (!next && !pending) setDeleting(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <FormMessage error={error} />}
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

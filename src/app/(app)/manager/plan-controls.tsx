"use client";

import { RefreshCw, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { dismissRecommendationAction } from "./actions";

/** "Przelicz plan": the account's plan now (the AI writes its texts at most once an hour). */
export function RecomputeButton({ accountId, name }: { accountId: string; name: string }) {
  const t = useTranslations("manager");
  const errorText = useErrorText("manager");
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useLongTask();
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      pending={pending}
      onClick={() =>
        start(async () => {
          const result = await runLong("recomputePlan", accountId);
          if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
          const ai = result.ai === "done" ? t("recomputed.ai") : result.ai === "limited" ? t("recomputed.limited") : result.ai === "skipped" ? "" : t("recomputed.aiFailed", { error: errorText(result.ai) });
          toast({ title: [t("recomputed.title", { count: result.count }), ai].filter(Boolean).join(" ") });
          router.refresh();
        })
      }
    >
      <RefreshCw aria-hidden />
      {t("recompute")}
      <span className="sr-only">: {name}</span>
    </Button>
  );
}

/** "Odrzuć" with an optional reason. */
export function DismissButton({ id, title }: { id: string; title: string }) {
  const t = useTranslations("manager");
  const common = useTranslations("common");
  const errorText = useErrorText("manager");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useLongTask();
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm">
          <X aria-hidden />
          {t("dismiss")}
          <span className="sr-only">: {title}</span>
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              setError(null);
              const result = await dismissRecommendationAction(id, reason);
              if (!result.ok) return setError(errorText(result.error));
              setOpen(false);
              router.refresh();
            });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("dismissTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{title}</AlertDialogDescription>
          </AlertDialogHeader>
          <Textarea id={`dismiss-${id}`} label={t("dismissReason")} maxLength={300} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          {error && <FormMessage error={error} />}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {common("cancel")}
            </AlertDialogCancel>
            <Button type="submit" pending={pending}>
              {t("dismiss")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

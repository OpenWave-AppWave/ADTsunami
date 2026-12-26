"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { answered, readAgain } from "@/lib/answered";
import { useErrorText } from "@/lib/error-text";
import { DISMISSED_DAYS } from "@/lib/manager/engine";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import type { ManagerAccount } from "@/lib/manager/view";
import { dismissRecommendationAction, saveGoalAction } from "./actions";
import { amount, typedNumber } from "./typed";

/**
 * One account's target cost per lead right on the plan, prefilled with its 30-day average when there is one. Sends the
 * target alone (the account's other goal settings are not touched), then recomputes the plan against it, without the AI:
 * its one run an hour stays for "Refresh".
 */
export function TargetForm({ account: a, body }: { account: Pick<ManagerAccount, "id" | "name" | "currency" | "average30">; body: string }) {
  const t = useTranslations("manager");
  const errorText = useErrorText("manager");
  const toast = useToast();
  const router = useRouter();
  const locale = useLocale();
  const [value, setValue] = useState(a.average30 === null ? "" : typedNumber(a.average30, locale));
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  return (
    <form
      aria-label={t("setTarget.label", { name: a.name })}
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(undefined);
          const result = await answered(saveGoalAction(a.id, { targetCpl: amount(value) ?? Number.NaN }));
          if (!result.ok) {
            readAgain(result.error, router.refresh);
            return setError(errorText(result.error));
          }
          const plan = await runLong("recomputePlan", a.id, false);
          toast(plan.ok ? { title: t("setTarget.saved") } : { title: t("setTarget.notRecomputed", { error: errorText(plan.error) }), variant: "warning" });
          router.refresh();
        });
      }}
    >
      <div className="grid max-w-prose gap-1 text-sm">
        <h3 className="font-medium break-words">{a.name}</h3>
        <p className="text-text-secondary">{body}</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-48">
          <Field id={`target-${a.id}-cpl`} label={t("settings.goal.fields.targetCpl", { currency: a.currency })} inputMode="decimal" autoComplete="off" maxLength={20} required value={value} onChange={(e) => setValue(e.target.value)} />
        </div>
        <Button type="submit" pending={pending}>
          {t("setTarget.save")}
        </Button>
      </div>
      <FormMessage error={error} />
    </form>
  );
}

/** "Odśwież": the plan of the accounts shown, now (the AI writes its texts at most once an hour per account). */
export function RecomputeButton({ accounts }: { accounts: { id: string; name: string }[] }) {
  const t = useTranslations("manager");
  const errorText = useErrorText("manager");
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useLongTask();
  return (
    <Button
      type="button"
      variant="secondary"
      pending={pending}
      pendingLabel={t("progress.recomputing")}
      onClick={() =>
        start(async () => {
          const results = await Promise.all(accounts.map((a) => runLong("recomputePlan", a.id)));
          const failed = results.flatMap((r, i) => (r.ok ? [] : [`${accounts[i].name}: ${errorText(r.error)}`]));
          if (failed.length) toast({ title: failed.join(" "), variant: "error" });
          const done = results.filter((r) => r.ok);
          if (!done.length) return results.forEach((r) => !r.ok && readAgain(r.error, router.refresh));
          const states = new Set(done.map((r) => r.ai));
          const aiError = [...states].find((s) => s !== "done" && s !== "limited" && s !== "skipped");
          const ai = aiError ? t("recomputed.aiFailed", { error: errorText(aiError) }) : states.has("done") ? t("recomputed.ai") : states.has("limited") ? t("recomputed.limited") : "";
          toast({ title: [t("recomputed.title", { count: done.reduce((sum, r) => sum + r.count, 0) }), ai].filter(Boolean).join(" ") });
          router.refresh();
        })
      }
    >
      {t("recompute")}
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
        <Button type="button" variant="ghost">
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
              const result = await answered(dismissRecommendationAction(id, reason));
              if (!result.ok) {
                readAgain(result.error, router.refresh);
                return setError(errorText(result.error));
              }
              setOpen(false);
              router.refresh();
            });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("dismissTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{title}</AlertDialogDescription>
          </AlertDialogHeader>
          <p className="text-sm">{t("dismissHolds", { days: DISMISSED_DAYS })}</p>
          <Textarea id={`dismiss-${id}`} label={t("dismissReason")} maxLength={300} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          <FormMessage error={error} />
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

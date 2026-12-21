"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import type { ManagerAccount } from "@/lib/manager/view";
import { dismissRecommendationAction, saveGoalAction } from "./actions";

const num = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));

/**
 * The plan's first step: the target CPL right here, prefilled with the last 30 days' CPL when there is one. Saves the
 * account's other goal settings as they are, so only the target changes.
 */
export function TargetForm({ account: a, title, body }: { account: Pick<ManagerAccount, "id" | "currency" | "cpl30" | "goal">; title: string; body: string }) {
  const t = useTranslations("manager");
  const errorText = useErrorText("manager");
  const router = useRouter();
  const [value, setValue] = useState(a.cpl30 === null ? "" : String(Math.round(a.cpl30 * 100) / 100));
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  const g = a.goal;
  return (
    <form
      aria-labelledby={`target-${a.id}-title`}
      className="grid max-w-prose gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(undefined);
          const result = await saveGoalAction(a.id, {
            targetCpl: Number(value.replace(/[\s\u00a0]/g, "").replace(",", ".")),
            profit30d: num(g?.profit30d),
            closeRate: num(g?.closeRate),
            monthlyLeadGoal: num(g?.monthlyLeadGoal),
            dailySpendCap: num(g?.dailySpendCap),
            weeklySpendCap: num(g?.weeklySpendCap),
          });
          if (!result.ok) return setError(errorText(result.error));
          router.refresh();
        });
      }}
    >
      <div className="grid gap-1">
        <h3 id={`target-${a.id}-title`} className="text-base font-medium">
          {title}
        </h3>
        <p className="text-sm text-text-secondary">{body}</p>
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
      pendingLabel={t("progress.recomputing")}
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

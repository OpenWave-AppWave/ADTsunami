"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Gauge } from "@/components/gauge";
import { Replaceable } from "@/components/replaceable";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { removeRunwareKeyAction, setRunwareBudgetAction } from "./actions";
import { KeyForm } from "./key-form";
import { ConfirmRemove } from "./meta-form";
import { useErrorText } from "@/lib/error-text";

type RunwareView = { last4: string; budgetUsd: number; monthSpentUsd: number; updatedAt: Date; updatedBy: string | null } | null;

/** Runware: the team's API key (images and copy for the ad generator) and the monthly budget that stops generations. */
export function RunwareSection({ saved, defaultBudget }: { saved: RunwareView; defaultBudget: number }) {
  const t = useTranslations("integrations");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const [budget, setBudget] = useState(String(saved?.budgetUsd ?? defaultBudget));
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useLongTask();
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });

  return (
    <div className="grid gap-8">
      <div className="grid gap-5">
        <div className="grid gap-1.5 text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {saved ? <Badge variant="success">{t("status.on")}</Badge> : <Badge variant="neutral">{t("status.off")}</Badge>}
            {saved && <span className="font-medium">{t("runware.keyLast4", { last4: saved.last4 })}</span>}
          </div>
          {saved && (
            <p className="text-xs text-muted-foreground">
              {t("changed", { name: saved.updatedBy ?? t("system"), date: format.dateTime(saved.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
            </p>
          )}
        </div>
        <Replaceable
          name={t("runware.fields.key")}
          saved={Boolean(saved)}
          actions={
            <ConfirmRemove
              label={t("runware.removeKey")}
              title={t("runware.removeKeyTitle")}
              body={t("runware.removeKeyBody")}
              confirm={t("runware.removeKey")}
              disabled={pending}
              onConfirm={async () => {
                const result = await removeRunwareKeyAction();
                if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
                setMessage({});
                toast({ title: t("runware.keyRemoved") });
                router.refresh();
              }}
            />
          }
        >
          {(form) => (
            <KeyForm
              id="runware"
              label={t("runware.fields.key")}
              help={t("runware.keyHelp")}
              submit={t("runware.save")}
              cancel={form.cancel}
              save={async (key, own) => {
                // Another key keeps the budget that is saved.
                const result = await runLong("saveRunwareKey", key, saved?.budgetUsd ?? defaultBudget, own);
                if (!result.ok) return errorText(result.error);
                toast({ title: t("runware.saved") });
                router.refresh();
                form.done();
              }}
            />
          )}
        </Replaceable>
      </div>

      {saved && (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            startTransition(async () => {
              setMessage({});
              const result = await setRunwareBudgetAction(Number(budget));
              if (!result.ok) return setMessage({ error: errorText(result.error) });
              setMessage({ success: t("runware.budgetSaved") });
              router.refresh();
            });
          }}
        >
          {/* Spend against the budget that stops generations: a real denominator, so the gauge draws it. */}
          <div className="grid max-w-sm gap-1.5">
            <p className="text-sm text-text-secondary tabular-nums">{t("runware.spent", { spent: usd(saved.monthSpentUsd), budget: usd(saved.budgetUsd) })}</p>
            <Gauge value={saved.monthSpentUsd} of={saved.budgetUsd} />
          </div>
          <Field
            id="runware-budget"
            type="number"
            inputMode="decimal"
            label={t("runware.fields.budget")}
            help={t("runware.budgetHelp")}
            required
            min={0}
            max={10000}
            step={0.01}
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
            className="max-w-40"
          />
          <Button type="submit" variant="secondary" pending={pending} className="justify-self-start">
            {t("runware.saveBudget")}
          </Button>
          <FormMessage error={message.error} success={message.success} />
        </form>
      )}
    </div>
  );
}

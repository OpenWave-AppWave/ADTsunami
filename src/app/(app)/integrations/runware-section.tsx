"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Gauge } from "@/components/gauge";
import { OwnPasswordField } from "@/components/own-password-field";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { removeRunwareKeyAction, setRunwareBudgetAction } from "./actions";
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
  const [key, setKey] = useState("");
  const [own, setOwn] = useState("");
  const [budget, setBudget] = useState(String(saved?.budgetUsd ?? defaultBudget));
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useLongTask();
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });

  return (
    <div className="grid gap-6">
      <div className="grid gap-1.5 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {saved ? <Badge variant="success">{t("status.on")}</Badge> : <Badge variant="neutral">{t("status.off")}</Badge>}
          {saved && <span className="font-medium">{t("runware.keyLast4", { last4: saved.last4 })}</span>}
        </div>
        {saved && (
          <>
            {/* Spend against the budget that stops generations: a real denominator, so the gauge draws it. */}
            <div className="mt-1 grid max-w-sm gap-1.5">
              <p className="text-text-secondary tabular-nums">{t("runware.spent", { spent: usd(saved.monthSpentUsd), budget: usd(saved.budgetUsd) })}</p>
              <Gauge value={saved.monthSpentUsd} of={saved.budgetUsd} />
            </div>
            <p className="text-xs text-muted-foreground">
              {t("changed", { name: saved.updatedBy ?? t("system"), date: format.dateTime(saved.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
            </p>
          </>
        )}
      </div>

      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            setMessage({});
            const budgetUsd = Number(budget);
            // With a key saved and the key field empty, only the budget changes.
            const result = key.trim() || !saved ? await runLong("saveRunwareKey", key, budgetUsd, own) : await setRunwareBudgetAction(budgetUsd);
            setOwn("");
            if (!result.ok) return setMessage({ error: errorText(result.error) });
            setKey("");
            setMessage({ success: key.trim() || !saved ? t("runware.saved") : t("runware.budgetSaved") });
            router.refresh();
          });
        }}
      >
        <Field
          id="runware-key"
          type="password"
          label={t("runware.fields.key")}
          help={saved ? t("runware.keyHelpSaved") : t("runware.keyHelp")}
          required={!saved}
          maxLength={500}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          autoComplete="new-password"
        />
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
        {/* Another key only: the budget alone sends nothing anywhere else. */}
        {(key.trim() || !saved) && <OwnPasswordField id="runware-own-password" value={own} onChange={setOwn} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" pending={pending}>
            {key.trim() || !saved ? t("runware.save") : t("runware.saveBudget")}
          </Button>
          {saved && (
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
          )}
        </div>
        <FormMessage error={message.error} success={message.success} />
      </form>
    </div>
  );
}

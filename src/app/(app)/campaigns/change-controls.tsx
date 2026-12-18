"use client";

import { Pause, Play, Wallet } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useErrorText } from "@/lib/error-text";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
// Types only: the server modules stay out of the browser bundle.
import type { AdObject } from "@/db/schema";
import type { ChangePreview } from "@/lib/ad-changes";
import { changeEffect, changeValue, money, needsNameConfirmation, sameName } from "@/lib/ad-change-text";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";

type BudgetField = "daily_budget" | "lifetime_budget";
export type ChangeControlsProps = {
  type: AdObject;
  id: string;
  name: string;
  currency: string;
  /** The switch this page shows (null: unknown or neither, no status control). */
  status: "active" | "paused" | null;
  /** The budget this object holds as the page shows it (offset units); null: no budget control. */
  budget: { field: BudgetField; units: string } | null;
  /** Resume reads "Activate" (feature 015: an object just created paused). */
  activate?: boolean;
  /**
   * Feature 019: one button carrying out an AI manager recommendation (pause, or the budget prefilled with its
   * proposal); the confirmed change marks the recommendation applied.
   */
  recommendation?: { id: string; label: string; amount?: string };
};

/**
 * Pause or Resume and Change budget for one campaign, ad set or ad (feature 014). Each opens a dialog that reads the
 * object live from Meta, shows what the change does and asks for a confirmation (and the object's name for a large
 * budget change); only then is anything written.
 */
export function ChangeControls(props: ChangeControlsProps) {
  const { type, id, name, currency, status, budget, activate, recommendation } = props;
  const t = useTranslations("changes");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const [mode, setMode] = useState<"status" | "budget" | null>(null);
  const [preview, setPreview] = useState<ChangePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [typedName, setTypedName] = useState("");
  const [loading, startLoading] = useLongTask();
  const [pending, startTransition] = useLongTask();

  const load = (message: string | null = null) =>
    startLoading(async () => {
      setPreview(null);
      setError(null);
      const result = await runLong("previewAdChange", type, id);
      if (!result.ok) return setError(errorText(result.error));
      const held = result.preview.dailyBudget ?? result.preview.lifetimeBudget;
      setPreview(result.preview);
      setAmount(recommendation?.amount ?? (held ? metaAmountToMajor(BigInt(held), currency) : ""));
      setTypedName("");
      setError(message);
    });
  const open = (next: "status" | "budget") => {
    setMode(next);
    load();
  };

  // What the confirmation would change, from the live preview.
  const intent = status === "active" ? "paused" : "active";
  const field: BudgetField | null = preview?.dailyBudget ? "daily_budget" : preview?.lifetimeBudget ? "lifetime_budget" : null;
  const current = mode === "status" ? (preview?.status ?? null) : field && preview ? (preview[field === "daily_budget" ? "dailyBudget" : "lifetimeBudget"] as string) : null;
  const typed = mode === "budget" ? majorToMetaAmount(amount, currency) : null;
  const after = mode === "status" ? intent : typed?.toString() ?? null;
  let note: string | null = null;
  if (preview && mode === "status" && preview.status === "other") note = t("dialog.notChangeable");
  else if (preview && mode === "status" && preview.status === intent) note = t(intent === "paused" ? "dialog.alreadyPaused" : "dialog.alreadyActive");
  else if (preview && mode === "budget" && !field) note = t("dialog.noBudget");
  const ready = Boolean(preview && current && !note);
  const changes = ready && after !== null && after !== current;
  const needsName = mode === "budget" && changes && needsNameConfirmation(BigInt(current as string), BigInt(after as string));
  const confirmable = changes && (!needsName || sameName(typedName, preview?.name ?? name));
  const differs =
    preview && !note
      ? mode === "status"
        ? status !== preview.status && changeValue(t, format, "status", status ?? "other", null)
        : budget && field && (budget.field !== field || budget.units !== current) && money(format, budget.units, currency)
      : null;
  const effect =
    preview && changes && current && after
      ? changeEffect(t, format, { type, field: mode === "status" ? "status" : (field as BudgetField), before: current, after, currency, spendToday: preview.spendToday, budgetRemaining: preview.budgetRemaining })
      : null;
  const shownName = preview?.name ?? name;
  const title = mode === "budget" ? t("dialog.budgetTitle", { name: shownName }) : t(intent === "paused" ? "dialog.pauseTitle" : "dialog.resumeTitle", { name: shownName });
  const value = (v: string) => changeValue(t, format, mode === "status" ? "status" : (field ?? "daily_budget"), v, currency);

  const confirm = () =>
    startTransition(async () => {
      if (!preview || !current || !after) return;
      const request = {
        key: preview.key,
        type,
        id,
        field: mode === "status" ? ("status" as const) : (field as BudgetField),
        before: current,
        after,
        ...(needsName && { confirmName: typedName }),
      };
      const result = recommendation ? await runLong("applyRecommendation", recommendation.id, request) : await runLong("applyAdChange", request);
      if (result.ok) {
        toast({ title: t(mode === "budget" ? "dialog.budgetChanged" : intent === "paused" ? "dialog.paused" : "dialog.resumed", { name: shownName }) });
        setMode(null);
        router.refresh();
      } else if (result.error === "changed_meanwhile" || result.error === "preview_expired") load(errorText(result.error));
      else setError(errorText(result.error));
    });

  const statusLabel = t(status === "active" ? "controls.pause" : activate ? "controls.activate" : "controls.resume");

  return (
    <span className="flex flex-wrap justify-end gap-1.5">
      {recommendation && (
        <Button type="button" size="sm" onClick={() => open(status ? "status" : "budget")}>
          {status ? <Pause aria-hidden /> : <Wallet aria-hidden />}
          {recommendation.label}
          <span className="sr-only">: {name}</span>
        </Button>
      )}
      {!recommendation && status && (
        <Button type="button" variant="outline" size="sm" title={statusLabel} onClick={() => open("status")}>
          {status === "active" ? <Pause aria-hidden /> : <Play aria-hidden />}
          <span data-label>{statusLabel}</span>
          <span className="sr-only">: {name}</span>
        </Button>
      )}
      {!recommendation && budget && (
        <Button type="button" variant="outline" size="sm" title={t("controls.budget")} onClick={() => open("budget")}>
          <Wallet aria-hidden />
          <span data-label>{t("controls.budget")}</span>
          <span className="sr-only">: {name}</span>
        </Button>
      )}
      <AlertDialog
        open={mode !== null}
        onOpenChange={(next) => {
          if (!next && !pending) setMode(null);
        }}
      >
        <AlertDialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (confirmable) confirm();
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{title}</AlertDialogTitle>
              <AlertDialogDescription>{loading ? t("dialog.reading") : (note ?? effect ?? "")}</AlertDialogDescription>
            </AlertDialogHeader>
            {loading && (
              <p role="status" className="sr-only">
                {t("dialog.reading")}
              </p>
            )}
            {preview && ready && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-muted-foreground">{t("dialog.object")}</dt>
                <dd className="min-w-0 break-words">
                  {t(`objects.${type}`)} · {shownName}
                </dd>
                <dt className="text-muted-foreground">{t("dialog.now")}</dt>
                <dd className="tabular-nums">{value(current as string)}</dd>
                <dt className="text-muted-foreground">{t("dialog.after")}</dt>
                <dd className="font-medium tabular-nums">{after && after !== current ? value(after) : "—"}</dd>
              </dl>
            )}
            {differs && <p className="text-sm text-warning">{t("dialog.differs", { shown: differs })}</p>}
            {preview && ready && mode === "budget" && field && (
              <Field
                id={`budget-${type}-${id}`}
                label={t("dialog.amount", { field, currency })}
                help={t("dialog.amountHelp")}
                inputMode="decimal"
                autoComplete="off"
                maxLength={20}
                required
                value={amount}
                error={amount && typed === null ? errorText("budget_invalid") : undefined}
                onChange={(e) => setAmount(e.target.value)}
              />
            )}
            {needsName && (
              <Field
                id={`confirm-${type}-${id}`}
                label={t("dialog.confirmName", { name: shownName })}
                help={t("dialog.confirmNameHelp")}
                autoComplete="off"
                maxLength={500}
                value={typedName}
                onChange={(e) => setTypedName(e.target.value)}
              />
            )}
            {error && <FormMessage error={error} />}
            <AlertDialogFooter>
              <AlertDialogCancel type="button" disabled={pending}>
                {ready ? common("cancel") : t("dialog.close")}
              </AlertDialogCancel>
              {ready && (
                <Button type="submit" pending={pending} disabled={!confirmable}>
                  {mode === "budget" ? t("dialog.confirmBudget") : t(intent === "paused" ? "dialog.confirmPause" : "dialog.confirmResume", { type })}
                </Button>
              )}
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </span>
  );
}

/** Instead of the controls: the connection only reads (native token without ads_management) or does not work. */
export function ChangeNotice({ access }: { access: "read_only" | "unavailable" }) {
  const t = useTranslations("changes.controls");
  return <p className="text-sm text-warning">{t(access === "read_only" ? "readOnly" : "unavailable")}</p>;
}

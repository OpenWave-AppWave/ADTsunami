"use client";

import { Pause, Play, Wallet } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { useErrorText } from "@/lib/error-text";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Skeleton } from "@/components/skeleton";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
// Types only: the server modules stay out of the browser bundle.
import type { AdObject } from "@/db/schema";
import type { ChangePreview } from "@/lib/ad-changes";
import { changeEffect, changeValue, heldText, money, needsNameConfirmation, nothingToConfirm, sameName, strayName } from "@/lib/ad-change-text";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { MetaSays, type Refused } from "./refusal";
import { unanswered } from "./use-preview";

type BudgetField = "daily_budget" | "lifetime_budget";
export type ChangeMode = "status" | "budget";
/** Opens the dialog; the focus returns to `opener` when it closes. */
export type ShowChange = (mode: ChangeMode, opener?: HTMLElement | null) => void;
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
  /** `default` beside a page's other header actions (32 px); `sm` in table rows and lists. */
  size?: "sm" | "default";
  /** Once a change went through, instead of reading the page again: the caller goes on from there. */
  onChanged?: () => void;
  /** The caller's own triggers instead of the buttons (a table row with a switch, a budget and a menu). */
  children?: (show: ShowChange) => ReactNode;
};

/** What was shown is over, or may be: the bulk dialog offers to read it anew. */
export const READ_AGAIN = ["changed_meanwhile", "preview_expired", "resume_budget_changed", "resume_budget_unknown", "change_unknown", "change_settling"];

const labelHidden = (trigger: HTMLElement | null) => {
  const label = trigger?.querySelector("[data-label]");
  return Boolean(label) && (label as HTMLElement).getBoundingClientRect().width <= 1;
};

/**
 * Names an action whose label a narrow table hides (`actionLabelsFrom`): the tooltip opens only while the trigger shows
 * its icon alone, so a labelled button never repeats its own word.
 */
export function ActionHint({ label, children }: { label: string; children: ReactElement }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && labelHidden(ref.current))}>
      <TooltipTrigger asChild ref={ref}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Pause or Resume and Change budget for one campaign, ad set or ad (feature 014). Each opens a dialog that reads the
 * object live from Meta, shows what the change does and asks for a confirmation (and the object's name for a large
 * budget change); only then is anything written.
 */
export function ChangeControls(props: ChangeControlsProps) {
  const { type, id, name, status, budget, activate, recommendation, size = "sm", onChanged, children } = props;
  const t = useTranslations("changes");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const errors = useTranslations("errors");
  const reasonText = useErrorText("changes.spends");
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  // `mode` outlives `open`, so the dialog keeps its words while it fades out.
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<ChangeMode>("status");
  // What the member asked for: the page may learn the live state while the dialog is open, and the question stays the same.
  const [intent, setIntent] = useState<"active" | "paused">("paused");
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [preview, setPreview] = useState<ChangePreview | null>(null);
  // The account's own, once it was read: the page may be older than a correction of it.
  const currency = preview?.currency ?? props.currency;
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  /** The budget the member typed an amount for: it stays while the dialog reads anew. */
  const [typedFor, setTypedFor] = useState<BudgetField | null>(null);
  const [amount, setAmount] = useState("");
  const [typedName, setTypedName] = useState("");
  const [loading, startLoading] = useLongTask();
  const [pending, startTransition] = useLongTask();
  const amountId = `budget-${type}-${id}`;

  /** Reads the object live under a new key; `after`: again in the open dialog, where a typed amount stays, with what was refused under the last key. */
  const load = (after?: { message?: string } & Pick<Refused, "detail">) =>
    startLoading(async () => {
      setPreview(null);
      setError(null);
      setDetail(null);
      const result = await runLong("previewAdChange", type, id);
      setDetail(after?.detail ?? null);
      if (!result.ok) return setError([after?.message, errorText(result.error)].filter(Boolean).join(" "));
      const held = result.preview.dailyBudget ?? result.preview.lifetimeBudget;
      setPreview(result.preview);
      if (!after || typedFor !== (result.preview.dailyBudget ? "daily_budget" : "lifetime_budget")) setAmount(recommendation?.amount ?? (held ? metaAmountToMajor(BigInt(held), result.preview.currency) : ""));
      setTypedName("");
      setError(after?.message ?? null);
    });
  const show: ShowChange = (next, from = null) => {
    // Cleared here, not only in `load`: the dialog's first frame must not show the last preview.
    setPreview(null);
    setError(null);
    setDetail(null);
    setTypedFor(null);
    setMode(next);
    setIntent(status === "active" ? "paused" : "active");
    setOpener(from);
    setOpen(true);
    load();
  };

  // What the confirmation would change, from the live preview.
  const field: BudgetField | null = preview?.dailyBudget ? "daily_budget" : preview?.lifetimeBudget ? "lifetime_budget" : null;
  const current = mode === "status" ? (preview?.status ?? null) : field && preview ? (preview[field === "daily_budget" ? "dailyBudget" : "lifetimeBudget"] as string) : null;
  const typed = mode === "budget" ? majorToMetaAmount(amount, currency) : null;
  const after = mode === "status" ? intent : typed?.toString() ?? null;
  const nothing = preview && nothingToConfirm(mode, intent, preview, props.currency);
  let note = nothing ? t(`dialog.${nothing}`) : null;
  // Without its budget nobody can say what they confirm: it may only be read again.
  const blocked = note === null && preview !== null && mode === "status" && intent === "active" && preview.spends === null;
  if (blocked) note = t("spends.blocked", { reason: reasonText(preview.spendsError ?? "change_read_failed") });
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
      ? changeEffect(t, format, { type, field: mode === "status" ? "status" : (field as BudgetField), before: current, after, currency, spendToday: preview.spendToday, budgetRemaining: preview.budgetRemaining, spends: preview.spends, running: preview.status === "active" })
      : null;
  const shownName = preview?.name ?? name;
  const title = mode === "budget" ? t("dialog.budgetTitle", { name: shownName }) : t(intent === "paused" ? "dialog.pauseTitle" : "dialog.resumeTitle", { name: shownName });
  const value = (v: string) => changeValue(t, format, mode === "status" ? "status" : (field ?? "daily_budget"), v, currency);
  const description = loading ? t("dialog.reading") : (note ?? effect);
  // Nothing left to confirm (a note or a failed read): the dialog only closes.
  const closing = !loading && !ready;

  // The amount is what a budget change is about: once the live value is in, the field takes focus with it selected,
  // so typing replaces it.
  useEffect(() => {
    if (!open || loading || mode !== "budget" || !field) return;
    const input = document.getElementById(amountId);
    if (input instanceof HTMLInputElement) {
      input.focus();
      input.select();
    }
  }, [open, loading, mode, field, preview, amountId]);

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
        const held = mode === "status" && intent === "active" && preview.spends ? heldText(t, { heldBy: ("heldBy" in result && result.heldBy) || preview.spends.heldBy }) : "";
        toast({ title: `${t(mode === "budget" ? "dialog.budgetChanged" : intent === "paused" ? "dialog.paused" : "dialog.resumed", { name: shownName })}${held && ` ${held}`}` });
        setOpen(false);
        if (onChanged) onChanged();
        else router.refresh();
      } else if (unanswered(result.error)) setError(errorText(result.error));
      else {
        const most = "most" in result ? result.most : undefined;
        const fits = most === undefined ? null : most === null ? errors("raise_none") : errors("raise_most", { amount: format.number(most, { style: "currency", currency }) });
        load({ message: [errorText(result.error), fits].filter(Boolean).join(" "), detail: "detail" in result ? result.detail : undefined });
      }
    });

  const statusLabel = t(status === "active" ? "controls.pause" : activate ? "controls.activate" : "controls.resume");
  const StatusIcon = status === "active" ? Pause : Play;

  const dialog = (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) setOpen(false);
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(e) => {
          if (!opener) return;
          e.preventDefault();
          opener.focus();
        }}
      >
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            // React hands it on to a form this dialog was opened from.
            e.stopPropagation();
            if (confirmable) confirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">{title}</AlertDialogTitle>
            {/* The effect in words, read live; empty until a new amount differs from Meta's. */}
            <AlertDialogDescription className={cn("text-text-secondary", !description && "sr-only")}>{description}</AlertDialogDescription>
          </AlertDialogHeader>
          {loading && (
            <p role="status" className="sr-only">
              {t("dialog.reading")}
            </p>
          )}
          {(loading || ready) && (
            // dt and dd touch (no text between): the e2e reads "Now at MetaActive" from the dialog's text.
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-6 gap-y-2 text-sm">
              <dt className="text-muted-foreground">{t("dialog.object")}</dt>
              <dd className="flex min-w-0 flex-wrap gap-x-2 break-words">
                <span className="text-text-secondary">{t(`objects.${type}`)}</span>
                <span className="min-w-0">{shownName}</span>
              </dd>
              <dt className="text-muted-foreground">{t("dialog.now")}</dt>
              <dd className="tabular-nums">{loading ? <Skeleton className="skeleton-delay h-3.5 w-24" /> : value(current as string)}</dd>
              <dt className="text-muted-foreground">{t("dialog.after")}</dt>
              <dd className="font-medium tabular-nums">{loading ? <Skeleton className="skeleton-delay h-3.5 w-24" /> : after && after !== current ? value(after) : "—"}</dd>
            </dl>
          )}
          {differs && <p className="text-sm text-warning">{t("dialog.differs", { shown: differs })}</p>}
          {preview && ready && mode === "budget" && field && (
            <Field
              id={amountId}
              label={t("dialog.amount", { field, currency })}
              help={t("dialog.amountHelp")}
              inputMode="decimal"
              autoComplete="off"
              maxLength={20}
              required
              value={amount}
              error={amount && typed === null ? errorText("budget_invalid") : undefined}
              onChange={(e) => {
                setTypedFor(field);
                setAmount(e.target.value);
              }}
              className="tabular-nums"
            />
          )}
          {needsName && (
            <Field
              id={`confirm-${type}-${id}`}
              label={t("dialog.confirmName", { name: shownName })}
              help={t("dialog.confirmNameHelp")}
              error={strayName(typedName, shownName) ? errorText("name_mismatch") : undefined}
              autoComplete="off"
              maxLength={500}
              value={typedName}
              onChange={(e) => setTypedName(e.target.value)}
            />
          )}
          {error && (
            <div className="grid gap-1">
              <FormMessage error={error} />
              <MetaSays detail={detail} />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {closing ? t("dialog.close") : common("cancel")}
            </AlertDialogCancel>
            {(blocked || (error && !preview)) && !loading && (
              <Button type="button" onClick={() => load({})}>
                {t("spends.again")}
              </Button>
            )}
            {!closing && (
              <Button type="submit" pending={pending} disabled={!confirmable}>
                {mode === "budget" ? t("dialog.confirmBudget") : t(intent === "paused" ? "dialog.confirmPause" : "dialog.confirmResume", { type })}
              </Button>
            )}
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );

  if (children) {
    return (
      <>
        {children(show)}
        {dialog}
      </>
    );
  }
  return (
    <span className={size === "sm" ? "flex flex-wrap justify-end gap-1.5" : "flex flex-wrap gap-2"}>
      {recommendation && (
        <Button type="button" size={size} onClick={() => show(status ? "status" : "budget")}>
          {recommendation.label}
          <span className="sr-only">: {name}</span>
        </Button>
      )}
      {/* Icons show only where a table hides the label (`actionLabelsFrom`); beside the word they would be decoration. */}
      {!recommendation && status && (
        <ActionHint label={statusLabel}>
          <Button type="button" variant="secondary" size={size} onClick={() => show("status")}>
            <StatusIcon aria-hidden data-icon className="hidden" />
            <span data-label>{statusLabel}</span>
            <span className="sr-only">: {name}</span>
          </Button>
        </ActionHint>
      )}
      {!recommendation && budget && (
        <ActionHint label={t("controls.budget")}>
          <Button type="button" variant="secondary" size={size} onClick={() => show("budget")}>
            <Wallet aria-hidden data-icon className="hidden" />
            <span data-label>{t("controls.budget")}</span>
            <span className="sr-only">: {name}</span>
          </Button>
        </ActionHint>
      )}
      {dialog}
    </span>
  );
}

/** Instead of the controls: the connection only reads (native token without ads_management) or does not work. */
export function ChangeNotice({ access }: { access: "read_only" | "unavailable" }) {
  const t = useTranslations("changes.controls");
  return <p className="max-w-prose text-sm text-warning">{t(access === "read_only" ? "readOnly" : "unavailable")}</p>;
}

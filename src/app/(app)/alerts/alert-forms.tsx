"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { useErrorText } from "@/lib/error-text";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { useToast } from "@/components/toast";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
// Types only: the schema module (drizzle) stays out of the browser bundle; the page passes the values.
import type { AlertChannel, AlertKind } from "@/db/schema";
import { deleteRuleAction, saveRuleAction, snoozeAlertAction } from "./actions";

const CHECKBOX = "size-4 accent-[var(--brand-ink)]";

export type RuleValues = { id: string; kind: AlertKind; scope: string; threshold: number; windowDays: number; channels: AlertChannel[]; active: boolean };
type Option = { id: string; name: string; currency: string };

/**
 * Adds a rule, or changes `rule`: kind with its explanation, scope (all tracked accounts, one account or one campaign),
 * threshold with its unit, period, channels and on/off. Validated again on the server.
 */
export function RuleForm({
  rule,
  kinds,
  windows,
  channels,
  defaults,
  accounts,
  campaigns,
}: {
  rule?: RuleValues;
  kinds: readonly AlertKind[];
  windows: readonly number[];
  channels: readonly AlertChannel[];
  defaults: Partial<Record<AlertKind, number>>;
  accounts: Option[];
  campaigns: (Option & { accountName: string })[];
}) {
  const t = useTranslations("alerts");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [kind, setKind] = useState<AlertKind>(rule?.kind ?? kinds[0]);
  const [scope, setScope] = useState(rule?.scope ?? "all");
  const [threshold, setThreshold] = useState(rule ? String(rule.threshold) : String(defaults[kinds[0]] ?? ""));
  const [windowDays, setWindowDays] = useState(rule?.windowDays ?? 7);
  const [sendBy, setSendBy] = useState<AlertChannel[]>(rule?.channels ?? ["email"]);
  const [active, setActive] = useState(rule?.active ?? true);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  const [scopeKind, scopeId] = scope.split(":");
  const currency = (scopeKind === "account" ? accounts : campaigns).find((o) => o.id === scopeId)?.currency;
  const unit =
    kind === "frequency_above" ? t("form.unitTimes") : kind === "budget_ending" ? t("form.unitPercent") : currency ? t("form.unitCurrency", { currency }) : t("form.unitAccountCurrency");
  const budget = kind === "budget_ending";

  return (
    <form
      id="rule-form"
      aria-labelledby="rule-form-title"
      className="grid max-w-xl scroll-mt-6 gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setError(undefined);
          const result = await saveRuleAction(rule?.id ?? null, { kind, scope, threshold: Number(threshold.replace(",", ".")), windowDays, channels: sendBy, active });
          if (!result.ok) return setError(errorText(result.error));
          toast({ title: rule ? t("form.saved") : t("form.created") });
          if (rule) return router.replace("/alerts");
          setThreshold(String(defaults[kind] ?? ""));
          router.refresh();
        });
      }}
    >
      <h3 id="rule-form-title" className="text-sm font-semibold">
        {rule ? t("form.editTitle") : t("form.newTitle")}
      </h3>
      <div className="grid gap-1.5">
        <Label htmlFor="rule-kind">{t("form.kind")}</Label>
        <NativeSelect
          id="rule-kind"
          value={kind}
          aria-describedby="rule-kind-help"
          onChange={(e) => {
            const next = e.target.value as AlertKind;
            // A default threshold follows the kind until the member types their own.
            if (threshold === "" || Number(threshold) === defaults[kind]) setThreshold(String(defaults[next] ?? ""));
            setKind(next);
          }}
        >
          {kinds.map((k) => (
            <option key={k} value={k}>
              {t(`kinds.${k}.name`)}
            </option>
          ))}
        </NativeSelect>
        <p id="rule-kind-help" className="text-xs text-muted-foreground">
          {t(`kinds.${kind}.help`)}
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="rule-scope">{t("form.scope")}</Label>
        <NativeSelect id="rule-scope" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="all">{t("scope.all")}</option>
          {accounts.length > 0 && (
            <optgroup label={t("scope.accounts")}>
              {accounts.map((a) => (
                <option key={a.id} value={`account:${a.id}`}>
                  {a.name}
                </option>
              ))}
            </optgroup>
          )}
          {campaigns.length > 0 && (
            <optgroup label={t("scope.campaigns")}>
              {campaigns.map((c) => (
                <option key={c.id} value={`campaign:${c.id}`}>
                  {`${c.name} · ${c.accountName}`}
                </option>
              ))}
            </optgroup>
          )}
        </NativeSelect>
      </div>
      <Field
        id="rule-threshold"
        label={unit}
        type="number"
        inputMode="decimal"
        min={0}
        step="any"
        required
        value={threshold}
        onChange={(e) => setThreshold(e.target.value)}
        className="max-w-40"
      />
      <div className="grid gap-1.5">
        <Label htmlFor="rule-window">{t("form.window")}</Label>
        <NativeSelect
          id="rule-window"
          value={windowDays}
          disabled={budget}
          aria-describedby={budget ? "rule-window-help" : undefined}
          onChange={(e) => setWindowDays(Number(e.target.value))}
          className="max-w-xs"
        >
          {windows.map((w) => (
            <option key={w} value={w}>
              {t("windowValue", { days: w })}
            </option>
          ))}
        </NativeSelect>
        {budget && (
          <p id="rule-window-help" className="text-xs text-muted-foreground">
            {t("form.windowBudget")}
          </p>
        )}
      </div>
      <fieldset className="grid gap-2" aria-describedby="rule-channels-help">
        <legend className="mb-2 text-sm font-medium">{t("form.channels")}</legend>
        {channels.map((c) => (
          <label key={c} className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              className={CHECKBOX}
              checked={sendBy.includes(c)}
              onChange={(e) => setSendBy((current) => (e.target.checked ? [...current, c] : current.filter((x) => x !== c)))}
            />
            {t(`channels.${c}`)}
          </label>
        ))}
        <p id="rule-channels-help" className="text-xs text-muted-foreground">
          {t("form.slackHelp")}
        </p>
      </fieldset>
      <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm font-medium">
        <input type="checkbox" className={CHECKBOX} checked={active} onChange={(e) => setActive(e.target.checked)} />
        {t("form.active")}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" pending={pending}>
          {rule ? t("form.save") : t("form.create")}
        </Button>
        {rule && (
          <Link href="/alerts" className={buttonVariants({ variant: "ghost" })}>
            {t("form.cancel")}
          </Link>
        )}
      </div>
      {error && <FormMessage error={error} />}
    </form>
  );
}

/** "Snooze for 24 h" on an open alert. */
export function SnoozeButton({ id, label }: { id: string; label: string }) {
  const t = useTranslations("alerts.open");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      pending={pending}
      aria-label={label}
      onClick={() =>
        startTransition(async () => {
          const result = await snoozeAlertAction(id);
          toast(result.ok ? { title: t("snoozedToast") } : { title: errorText(result.error), variant: "error" });
          router.refresh();
        })
      }
    >
      {t("snooze")}
    </Button>
  );
}

/** Delete with a confirmation; the rule's alerts go with it. */
export function DeleteRuleButton({ id, label }: { id: string; label: string }) {
  const t = useTranslations("alerts.rules");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  return (
    <ConfirmRemove
      label={t("delete")}
      ariaLabel={label}
      title={t("deleteTitle")}
      body={t("deleteBody")}
      confirm={t("delete")}
      onConfirm={async () => {
        const result = await deleteRuleAction(id);
        toast(result.ok ? { title: t("deleted") } : { title: errorText(result.error), variant: "error" });
        router.replace("/alerts");
      }}
    />
  );
}

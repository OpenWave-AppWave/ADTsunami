"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { useErrorText } from "@/lib/error-text";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { MailOff } from "@/components/mail-off";
import { useToast } from "@/components/toast";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
// Types only: the schema module (drizzle) stays out of the browser bundle; the page passes the values.
import type { AlertChannel, AlertKind } from "@/db/schema";
import type { RuleSeen } from "@/lib/alerts";
import type { Result } from "@/lib/team";
import { deleteRuleAction, saveRuleAction, snoozeAlertAction, switchRuleOffAction } from "./actions";

// A checkbox row: the label around the box is the hit area (40 px on a fine pointer, 44 px on touch).
const CHECK_ROW = "flex min-h-10 w-fit cursor-pointer items-center gap-2 text-sm pointer-coarse:min-h-11";

export type RuleValues = { id: string; kind: AlertKind; scope: string; threshold: number; windowDays: number; channels: AlertChannel[]; active: boolean };
type Option = { id: string; name: string; currency: string };

/**
 * Adds a rule, or changes `rule`: kind with its explanation, scope (all tracked accounts, one account or one campaign),
 * threshold with its unit, period, channels and on/off. Validated again on the server. A new rule starts on
 * `initialKind` (picked on the page's teaching list) with that kind's default threshold.
 */
export function RuleForm({
  rule,
  initialKind,
  kinds,
  windows,
  channels,
  mailOff,
  defaults,
  accounts,
  campaigns,
}: {
  rule?: RuleValues;
  initialKind?: AlertKind;
  kinds: readonly AlertKind[];
  windows: readonly number[];
  channels: readonly AlertChannel[];
  /** The team has no mail server. */
  mailOff: boolean;
  defaults: Partial<Record<AlertKind, number>>;
  accounts: Option[];
  campaigns: (Option & { accountName: string })[];
}) {
  const t = useTranslations("alerts");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const startKind = rule?.kind ?? initialKind ?? kinds[0];
  const [kind, setKind] = useState<AlertKind>(startKind);
  const [scope, setScope] = useState(rule?.scope ?? "all");
  const [threshold, setThreshold] = useState(rule ? String(rule.threshold) : String(defaults[startKind] ?? ""));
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
      className="grid max-w-xl scroll-mt-6 content-start gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setError(undefined);
          const result = await saveRuleAction(rule?.id ?? null, { kind, scope, threshold: Number(threshold.replace(",", ".")), windowDays, channels: sendBy, active });
          if (!result.ok) return setError(errorText(result.error));
          toast({ title: rule ? t("form.saved") : t("form.created") });
          if (rule) return router.replace("/alerts");
          // Empty, so that another press adds nothing.
          setScope("all");
          setThreshold("");
          setWindowDays(7);
          setSendBy(["email"]);
          setActive(true);
          router.refresh();
        });
      }}
    >
      <h3 id="rule-form-title" className="text-sm font-medium">
        {rule ? t("form.editTitle") : t("form.newTitle")}
      </h3>
      <div className="grid gap-1.5">
        <Label htmlFor="rule-kind">{t("form.kind")}</Label>
        <Select
          id="rule-kind"
          value={kind}
          aria-describedby="rule-kind-help"
          options={kinds.map((k) => ({ value: k, label: t(`kinds.${k}.name`) }))}
          onValueChange={(value) => {
            const next = value as AlertKind;
            // A default threshold follows the kind until the member types their own.
            if (threshold === "" || Number(threshold) === defaults[kind]) setThreshold(String(defaults[next] ?? ""));
            setKind(next);
          }}
        />
        <p id="rule-kind-help" className="text-xs text-muted-foreground">
          {t(`kinds.${kind}.help`)}
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="rule-scope">{t("form.scope")}</Label>
        {/* Every tracked campaign can be a scope, so the list is searched by name; a campaign also matches its account. */}
        <Combobox
          id="rule-scope"
          value={scope}
          onValueChange={setScope}
          options={[
            { value: "all", label: t("scope.all") },
            ...accounts.map((a) => ({ value: `account:${a.id}`, label: t("scope.account", { name: a.name }) })),
            ...campaigns.map((c) => ({ value: `campaign:${c.id}`, label: t("scope.campaign", { name: c.name }), hint: c.accountName, keywords: [c.accountName] })),
          ]}
        />
      </div>
      <Field
        id="rule-threshold"
        label={unit}
        inputMode="decimal"
        autoComplete="off"
        required
        value={threshold}
        onChange={(e) => setThreshold(e.target.value)}
        className="tabular-nums"
      />
      <div className="grid gap-1.5">
        <Label htmlFor="rule-window">{t("form.window")}</Label>
        <Select
          id="rule-window"
          value={String(windowDays)}
          disabled={budget}
          aria-describedby={budget ? "rule-window-help" : undefined}
          options={windows.map((w) => ({ value: String(w), label: t("windowValue", { days: w }) }))}
          onValueChange={(value) => setWindowDays(Number(value))}
        />
        {budget && (
          <p id="rule-window-help" className="text-xs text-muted-foreground">
            {t("form.windowBudget")}
          </p>
        )}
      </div>
      <fieldset className="grid" aria-describedby="rule-channels-help">
        <legend className="mb-1 text-sm font-medium">{t("form.channels")}</legend>
        {channels.map((c) => (
          <label key={c} className={CHECK_ROW}>
            <Checkbox checked={sendBy.includes(c)} onChange={(e) => setSendBy((current) => (e.target.checked ? [...current, c] : current.filter((x) => x !== c)))} />
            {t(`channels.${c}`)}
          </label>
        ))}
        <p id="rule-channels-help" className="text-xs text-muted-foreground">
          {t("form.slackHelp")}
        </p>
        {mailOff && sendBy.includes("email") && (
          <div className="mt-2">
            <MailOff />
          </div>
        )}
      </fieldset>
      <label className={CHECK_ROW}>
        <Checkbox checked={active} onChange={(e) => setActive(e.target.checked)} />
        {t("form.active")}
      </label>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button type="submit" pending={pending}>
          {rule ? t("form.save") : t("form.create")}
        </Button>
        {rule && (
          <Link href="/alerts" className={buttonVariants({ variant: "secondary" })}>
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

/** Deletes `rule` (what it watches, in words) after a question that says what goes with it, or only switches it off. */
export function DeleteRuleButton({ id, rule, active, seen }: { id: string; rule: string; active: boolean; seen: RuleSeen }) {
  const t = useTranslations("alerts.rules");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const told = async (action: Promise<Result>, done: string) => {
    const result = await action.catch(() => ({ ok: false as const, error: "network" }));
    toast(result.ok ? { title: done } : { title: errorText(result.error), variant: "error" });
    // A form open on the rule would save it as it was.
    router.replace("/alerts");
  };
  return (
    <ConfirmRemove
      label={t("delete")}
      ariaLabel={t("deleteLabel", { rule })}
      size="sm"
      title={t("deleteTitle")}
      body={
        <span className="grid gap-2">
          <span className="font-medium [overflow-wrap:anywhere] text-foreground">{rule}</span>
          {seen.alerts > 0 && <span>{t("deleteHistory", { count: seen.alerts })}</span>}
          {active && <span>{t("switchOffInstead", { count: seen.alerts })}</span>}
        </span>
      }
      confirm={t("delete")}
      instead={active ? { label: t("switchOff"), onPress: () => told(switchRuleOffAction(id, seen.at), t("switchedOff")) } : undefined}
      onConfirm={() => told(deleteRuleAction(id, seen), t("deleted"))}
    />
  );
}

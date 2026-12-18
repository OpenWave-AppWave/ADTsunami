"use client";

import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { AiProvider } from "@/db/schema";
import { useErrorText } from "@/lib/error-text";
import { hormozi, type ManagerRules } from "@/lib/manager/engine";
import type { ManagerAccount } from "@/lib/manager/view";
import { useLongTask } from "@/lib/use-long-task";
import { saveAiTextAction, saveAutopilotAction, saveGoalAction, saveRulesAction, setAutopilotAllowedAction } from "./actions";

type Ai = { available: AiProvider[]; setting: { provider: AiProvider; model: string }; saved: boolean; defaults: Record<AiProvider, string>; suggestions: Record<AiProvider, string[]> };
type Message = { error?: string; success?: string };
const PROVIDERS = ["runware", "openrouter"] as const;
const MODEL_PATTERN: Record<AiProvider, string> = { runware: "[a-z0-9\\-]+:[a-z0-9._@\\-]+", openrouter: "[a-z0-9._\\-]+/[a-z0-9._:\\-]+" };
/** A typed amount ("1 500,50") as a number; empty is null, anything else NaN (refused by the server). */
const amount = (v: string) => (v.trim() === "" ? null : Number(v.replace(/[\s\u00a0]/g, "").replace(",", ".")));
const text = (v: string | number | null | undefined) => (v === null || v === undefined ? "" : String(Number(v)));

/** Shared by the forms: a long task that shows its outcome under the form and refreshes the page. */
function useSave(okText: string) {
  const errorText = useErrorText("manager");
  const router = useRouter();
  const [message, setMessage] = useState<Message>({});
  const [pending, start] = useLongTask();
  const save = (run: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      setMessage({});
      const result = await run();
      if (!result.ok) return setMessage({ error: errorText(result.error ?? "generic") });
      setMessage({ success: okText });
      router.refresh();
    });
  return { message, pending, save };
}

export function SettingsTab({ accounts, allowed, rules, ai }: { accounts: ManagerAccount[]; allowed: boolean; rules: ManagerRules; ai: Ai }) {
  return (
    <>
      <AiCard ai={ai} />
      {accounts.map((a) => (
        <AccountCard key={a.id} account={a} />
      ))}
      <TeamSwitch allowed={allowed} />
      <RulesCard rules={rules} />
    </>
  );
}

function AiCard({ ai }: { ai: Ai }) {
  const t = useTranslations("manager.settings.ai");
  const [provider, setProvider] = useState<AiProvider>(ai.setting.provider);
  const [model, setModel] = useState(ai.setting.model);
  const { message, pending, save } = useSave(t("saved"));
  return (
    <section aria-labelledby="manager-ai" className="glass-dense grid gap-4 rounded-lg p-5">
      <div className="grid gap-1">
        <h2 id="manager-ai" className="text-base font-semibold">
          {t("title")}
        </h2>
        <p className="text-sm text-text-secondary">{t("body")}</p>
      </div>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save(() => saveAiTextAction(provider, model));
        }}
      >
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t("provider")}</legend>
          {PROVIDERS.map((p) => {
            const enabled = ai.available.includes(p);
            return (
              <div key={p} className="flex flex-wrap items-center gap-2 text-sm">
                <input
                  type="radio"
                  id={`ai-${p}`}
                  name="provider"
                  value={p}
                  checked={provider === p}
                  disabled={!enabled}
                  onChange={() => {
                    setProvider(p);
                    setModel(ai.setting.provider === p ? ai.setting.model : ai.defaults[p]);
                  }}
                  className="size-4 accent-brand-ink"
                />
                <Label htmlFor={`ai-${p}`}>{t(`providers.${p}`)}</Label>
                {!enabled && (
                  <Link href="/integrations" className="text-xs underline underline-offset-2">
                    {t("addKey")}
                  </Link>
                )}
              </div>
            );
          })}
        </fieldset>
        <Field
          id="ai-model"
          label={t("model")}
          help={t("modelHelp", { model: ai.defaults[provider], suggestions: ai.suggestions[provider].join(", ") })}
          list="ai-model-suggestions"
          required
          maxLength={100}
          pattern={MODEL_PATTERN[provider]}
          spellCheck={false}
          autoCapitalize="none"
          value={model}
          onChange={(e) => setModel(e.target.value)}
        />
        <datalist id="ai-model-suggestions">
          {ai.suggestions[provider].map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        {!ai.available.length && <p className="text-sm text-warning">{t("noKey")}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" pending={pending} disabled={!ai.available.includes(provider)}>
            {t("save")}
          </Button>
          <FormMessage error={message.error} success={message.success} />
        </div>
      </form>
    </section>
  );
}

function AccountCard({ account: a }: { account: ManagerAccount }) {
  const t = useTranslations("manager.settings");
  return (
    <section aria-labelledby={`settings-${a.id}`} className="glass-dense grid gap-6 rounded-lg p-5">
      <h2 id={`settings-${a.id}`} className="text-base font-semibold break-words">
        {t("accountTitle", { name: a.name })}
      </h2>
      <GoalForm account={a} />
      <AutopilotForm account={a} />
    </section>
  );
}

function GoalForm({ account: a }: { account: ManagerAccount }) {
  const t = useTranslations("manager.settings.goal");
  const format = useFormatter();
  const g = a.goal;
  const [values, setValues] = useState({
    targetCpl: text(g?.targetCpl),
    profit30d: text(g?.profit30d),
    closeRate: text(g?.closeRate),
    monthlyLeadGoal: text(g?.monthlyLeadGoal),
    dailySpendCap: text(g?.dailySpendCap),
    weeklySpendCap: text(g?.weeklySpendCap),
  });
  const { message, pending, save } = useSave(t("saved"));
  const money = (v: number) => format.number(v, { style: "currency", currency: a.currency });
  const closeRate = amount(values.closeRate) ?? a.closeRate90;
  const helper = hormozi(amount(values.profit30d), closeRate);
  const field = (name: keyof typeof values, help?: string) => (
    <Field
      id={`goal-${a.id}-${name}`}
      label={t(`fields.${name}`, { currency: a.currency })}
      help={help}
      inputMode="decimal"
      autoComplete="off"
      maxLength={20}
      value={values[name]}
      onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
    />
  );
  return (
    <form
      id={`goal-${a.id}`}
      aria-labelledby={`goal-${a.id}-title`}
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save(() =>
          saveGoalAction(a.id, {
            targetCpl: amount(values.targetCpl),
            profit30d: amount(values.profit30d),
            closeRate: amount(values.closeRate),
            monthlyLeadGoal: amount(values.monthlyLeadGoal),
            dailySpendCap: amount(values.dailySpendCap),
            weeklySpendCap: amount(values.weeklySpendCap),
          }),
        );
      }}
    >
      <h3 id={`goal-${a.id}-title`} className="text-sm font-semibold">
        {t("title")}
      </h3>
      <div className="grid gap-4 @xl/main:grid-cols-3 *:min-w-0">
        {field("targetCpl", a.cpl30 === null ? t("targetHelpNoData") : t("targetHelp", { cpl: money(a.cpl30) }))}
        {field("profit30d", t("profitHelp"))}
        {field("closeRate", a.closeRate90 === null ? t("closeRateHelp") : t("closeRateHelp90", { rate: format.number(a.closeRate90 / 100, { style: "percent", maximumFractionDigits: 1 }) }))}
        {field("monthlyLeadGoal")}
        {field("dailySpendCap", t("capHelp"))}
        {field("weeklySpendCap", t("capHelp"))}
      </div>
      <div className="grid gap-2 rounded-md bg-brand/6 p-3 text-sm" aria-live="polite">
        <p className="font-medium">{t("hormozi.title")}</p>
        {helper ? (
          <>
            <p className="tabular-nums">{helper.maxCpl === null ? t("hormozi.cacOnly", { cac: money(helper.maxCac) }) : t("hormozi.result", { cac: money(helper.maxCac), cpl: money(helper.maxCpl) })}</p>
            {helper.maxCpl !== null && (
              <div>
                <Button type="button" variant="secondary" size="sm" onClick={() => setValues((v) => ({ ...v, targetCpl: String(helper.maxCpl) }))}>
                  {t("hormozi.use")}
                </Button>
              </div>
            )}
          </>
        ) : (
          <p className="text-text-secondary">{t("hormozi.empty")}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
        <FormMessage error={message.error} success={message.success} />
      </div>
    </form>
  );
}

const ACTIONS = ["pause_ad", "scale_budget", "cut_budget"] as const;

function AutopilotForm({ account: a }: { account: ManagerAccount }) {
  const t = useTranslations("manager.settings.autopilot");
  const tk = useTranslations("manager.kinds");
  const common = useTranslations("common");
  const format = useFormatter();
  const p = a.autopilot;
  const enabled = p?.enabled ?? false;
  const [actions, setActions] = useState<string[]>(p?.actions ?? ["pause_ad"]);
  const [caps, setCaps] = useState({ maxStepPct: String(p?.maxStepPct ?? 20), cooldownDays: String(p?.cooldownDays ?? 3), maxChangesPerDay: String(p?.maxChangesPerDay ?? 5) });
  const [confirming, setConfirming] = useState(false);
  const { message, pending, save } = useSave(t("saved"));
  const input = (on: boolean) => ({ enabled: on, actions, maxStepPct: Number(caps.maxStepPct), cooldownDays: Number(caps.cooldownDays), maxChangesPerDay: Number(caps.maxChangesPerDay) });
  const money = (v: string | null | undefined) => (v ? format.number(Number(v), { style: "currency", currency: a.currency }) : "—");
  const ready = a.access === "ok" && a.goal?.targetCpl && a.goal.dailySpendCap && a.goal.weeklySpendCap;
  const cap = (name: keyof typeof caps, min: number, max: number) => (
    <Field
      id={`autopilot-${a.id}-${name}`}
      label={t(`fields.${name}`)}
      help={t("range", { min, max })}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      required
      value={caps[name]}
      onChange={(e) => setCaps((c) => ({ ...c, [name]: e.target.value }))}
    />
  );
  return (
    <form
      aria-labelledby={`autopilot-${a.id}-title`}
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (enabled) save(() => saveAutopilotAction(a.id, input(true)));
        else setConfirming(true);
      }}
    >
      <div className="grid gap-1">
        <h3 id={`autopilot-${a.id}-title`} className="text-sm font-semibold">
          {t("title")}
        </h3>
        <p className="text-sm text-text-secondary">{t("body")}</p>
        <p className={enabled ? "text-sm font-medium" : "text-sm font-medium text-warning"}>{enabled ? t("stateOn") : t("stateOff")}</p>
      </div>
      {a.access !== "ok" && <p className="text-sm text-warning">{t("readOnly")}</p>}
      {a.access === "ok" && !ready && <p className="text-sm text-warning">{t("needsGoals")}</p>}
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t("actions")}</legend>
        {ACTIONS.map((k) => (
          <div key={k} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              id={`autopilot-${a.id}-${k}`}
              checked={actions.includes(k)}
              onChange={(e) => setActions((list) => (e.target.checked ? [...list, k] : list.filter((x) => x !== k)))}
              className="size-4 accent-brand-ink"
            />
            <Label htmlFor={`autopilot-${a.id}-${k}`}>{tk(`${k}.title`)}</Label>
          </div>
        ))}
      </fieldset>
      <div className="grid gap-4 @xl/main:grid-cols-3 *:min-w-0">
        {cap("maxStepPct", 5, 30)}
        {cap("cooldownDays", 1, 14)}
        {cap("maxChangesPerDay", 1, 20)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" pending={pending} disabled={!actions.length || (!enabled && !ready)}>
          {enabled ? t("save") : t("turnOn")}
        </Button>
        {enabled && (
          <Button type="button" variant="outline" disabled={pending} onClick={() => save(() => saveAutopilotAction(a.id, input(false)))}>
            {t("turnOff")}
          </Button>
        )}
        <FormMessage error={message.error} success={message.success} />
      </div>
      <AlertDialog open={confirming} onOpenChange={(next) => !pending && setConfirming(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("confirmTitle", { name: a.name })}</AlertDialogTitle>
            <AlertDialogDescription>{t("confirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="grid list-disc gap-1 pl-5 text-sm">
            <li>{t("confirmActions", { actions: actions.map((k) => tk(`${k}.title`)).join(", ") })}</li>
            <li>{t("confirmStep", { step: caps.maxStepPct })}</li>
            <li>{t("confirmCooldown", { days: caps.cooldownDays })}</li>
            <li>{t("confirmPerDay", { count: caps.maxChangesPerDay })}</li>
            <li>{t("confirmCaps", { target: money(a.goal?.targetCpl), daily: money(a.goal?.dailySpendCap), weekly: money(a.goal?.weeklySpendCap) })}</li>
            <li>{t("confirmNever")}</li>
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {common("cancel")}
            </AlertDialogCancel>
            <Button
              type="button"
              pending={pending}
              onClick={() => {
                save(() => saveAutopilotAction(a.id, input(true)));
                setConfirming(false);
              }}
            >
              {t("confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

function TeamSwitch({ allowed }: { allowed: boolean }) {
  const t = useTranslations("manager.settings.team");
  const { message, pending, save } = useSave(t("saved"));
  return (
    <section aria-labelledby="manager-team" className="glass-dense grid gap-3 rounded-lg p-5">
      <h2 id="manager-team" className="text-base font-semibold">
        {t("title")}
      </h2>
      <p className="text-sm text-text-secondary">{t("body")}</p>
      <p className={allowed ? "text-sm font-medium" : "text-sm font-medium text-warning"}>{allowed ? t("on") : t("off")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant={allowed ? "destructive" : "secondary"} pending={pending} onClick={() => save(() => setAutopilotAllowedAction(!allowed))}>
          {allowed ? t("stopAll") : t("allow")}
        </Button>
        <FormMessage error={message.error} success={message.success} />
      </div>
    </section>
  );
}

const RULE_KEYS = [
  "pauseNoLeadsSpend",
  "pauseHighSpend",
  "pauseHighCpl",
  "minDeliveryDays",
  "quietDays",
  "cutCpl",
  "cutSpend",
  "scaleCpl",
  "scaleMinLeads",
  "scaleSpentShare",
  "scaleDays",
  "stepPct",
  "nurtureMedianMinutes",
  "nurtureUncontacted",
  "moreAdsMin",
  "ceilingShare",
  "ctrDrop",
] as const satisfies readonly (keyof ManagerRules)[];

function RulesCard({ rules }: { rules: ManagerRules }) {
  const t = useTranslations("manager.settings.rules");
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(RULE_KEYS.map((k) => [k, String(rules[k])])));
  const { message, pending, save } = useSave(t("saved"));
  return (
    <section aria-labelledby="manager-rules" className="glass-dense grid gap-4 rounded-lg p-5">
      <div className="grid gap-1">
        <h2 id="manager-rules" className="text-base font-semibold">
          {t("title")}
        </h2>
        <p className="text-sm text-text-secondary">{t("body")}</p>
      </div>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save(() => saveRulesAction(Object.fromEntries(RULE_KEYS.map((k) => [k, amount(values[k]) ?? Number.NaN]))));
        }}
      >
        <div className="grid gap-4 @xl/main:grid-cols-3 *:min-w-0">
          {RULE_KEYS.map((k) => (
            <Field key={k} id={`rule-${k}`} label={t(`fields.${k}`)} inputMode="decimal" autoComplete="off" maxLength={10} required value={values[k]} onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))} />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" pending={pending}>
            {t("save")}
          </Button>
          <FormMessage error={message.error} success={message.success} />
        </div>
      </form>
    </section>
  );
}

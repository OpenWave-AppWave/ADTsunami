"use client";

import { ChevronRight } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Panel } from "@/components/panel";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox, Radio, Switch } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { AiProvider } from "@/db/schema";
import { answered, readAgain } from "@/lib/answered";
import { useErrorText } from "@/lib/error-text";
import { hormozi, type ManagerRules } from "@/lib/manager/engine";
import type { TeamAutopilot } from "@/lib/manager/settings";
import type { ManagerAccount } from "@/lib/manager/view";
import { useLongTask } from "@/lib/use-long-task";
import { allowAutopilotAction, saveAiTextAction, saveAutopilotAction, saveGoalAction, saveRulesAction, stopAutopilotAction } from "./actions";
import { amount, typedNumber } from "./typed";

type Ai = { available: AiProvider[]; setting: { provider: AiProvider; model: string }; saved: boolean; defaults: Record<AiProvider, string>; suggestions: Record<AiProvider, string[]> };
type Message = { error?: string; success?: string };
const PROVIDERS = ["runware", "openrouter"] as const;
const MODEL_PATTERN: Record<AiProvider, string> = { runware: "[a-z0-9\\-]+:[a-z0-9._@\\-]+", openrouter: "[a-z0-9._\\-]+/[a-z0-9._:\\-]+" };

/** Shared by the forms: a long task that shows its outcome under the form and refreshes the page. */
function useSave(okText: string) {
  const errorText = useErrorText("manager");
  const router = useRouter();
  const [message, setMessage] = useState<Message>({});
  const [pending, start] = useLongTask();
  const save = (run: () => Promise<{ ok: boolean; error?: string }>, failed?: () => void) =>
    start(async () => {
      setMessage({});
      const result = await answered(run());
      if (!result.ok) {
        failed?.();
        readAgain(result.error, router.refresh);
        return setMessage({ error: errorText(result.error ?? "generic") });
      }
      setMessage({ success: okText });
      router.refresh();
    });
  return { message, pending, save };
}

export function SettingsTab({ accounts, team, rules, ai }: { accounts: ManagerAccount[]; team: TeamAutopilot; rules: ManagerRules; ai: Ai }) {
  return (
    <>
      <AiCard ai={ai} />
      {accounts.map((a) => (
        <AccountCard key={a.id} account={a} held={!team.allowed} />
      ))}
      <TeamSwitch team={team} />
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
    <Panel variant="plain" aria-labelledby="manager-ai" title={<span id="manager-ai">{t("title")}</span>} description={t("body")}>
      <form
        className="grid gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          save(() => saveAiTextAction(provider, model));
        }}
      >
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">{t("provider")}</legend>
          {PROVIDERS.map((p) => {
            const enabled = ai.available.includes(p);
            return (
              <div key={p} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <Radio
                  id={`ai-${p}`}
                  name="provider"
                  value={p}
                  checked={provider === p}
                  disabled={!enabled}
                  onChange={() => {
                    setProvider(p);
                    setModel(ai.setting.provider === p ? ai.setting.model : ai.defaults[p]);
                  }}
                />
                <Label htmlFor={`ai-${p}`}>{t(`providers.${p}`)}</Label>
                {!enabled && (
                  <Link href="/integrations" className="ml-2 text-xs text-text-secondary underline underline-offset-4 hover:text-foreground">
                    {t("addKey")}
                  </Link>
                )}
              </div>
            );
          })}
        </fieldset>
        <div className="grid max-w-md gap-2">
          <Field
            id="ai-model"
            label={t("model")}
            help={t("modelDefault", { model: ai.defaults[provider] })}
            required
            maxLength={100}
            pattern={MODEL_PATTERN[provider]}
            spellCheck={false}
            autoCapitalize="none"
            autoComplete="off"
            className="font-mono"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
          {/* The known models as one-click fills; the field still takes any model id. */}
          <div role="group" aria-labelledby="ai-model-suggestions" className="flex flex-wrap items-center gap-1">
            <span id="ai-model-suggestions" className="mr-1 text-xs text-muted-foreground">
              {t("suggestions")}
            </span>
            {ai.suggestions[provider].map((m) => (
              <Button
                key={m}
                type="button"
                variant="ghost"
                size="xs"
                aria-pressed={model === m}
                onClick={() => setModel(m)}
                className="font-mono font-normal aria-pressed:bg-foreground aria-pressed:text-background"
              >
                {m}
              </Button>
            ))}
          </div>
        </div>
        {!ai.available.length && <p className="text-sm text-warning">{t("noKey")}</p>}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" pending={pending} disabled={!ai.available.includes(provider)}>
            {t("save")}
          </Button>
          <FormMessage error={message.error} success={message.success} />
        </div>
      </form>
    </Panel>
  );
}

function AccountCard({ account: a, held }: { account: ManagerAccount; /** The team stopped every autopilot. */ held: boolean }) {
  const t = useTranslations("manager.settings");
  return (
    <Panel
      variant="plain"
      aria-labelledby={`settings-${a.id}`}
      title={
        <span id={`settings-${a.id}`} className="break-words">
          {t("accountTitle", { name: a.name })}
        </span>
      }
      bodyClassName="grid gap-10"
    >
      <GoalForm account={a} />
      <AutopilotForm account={a} held={held} />
    </Panel>
  );
}

function GoalForm({ account: a }: { account: ManagerAccount }) {
  const t = useTranslations("manager.settings.goal");
  const format = useFormatter();
  const locale = useLocale();
  const text = (v: string | number | null | undefined) => typedNumber(v, locale);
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
      className="grid scroll-mt-20 gap-5"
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
      <h3 id={`goal-${a.id}-title`} className="text-sm font-medium">
        {t("title")}
      </h3>
      <div className="grid items-start gap-5 @xl/main:grid-cols-3 *:min-w-0">
        {field("targetCpl", a.average30 === null ? t(a.leadsUnread ? "targetHelpUnread" : "targetHelpNoData") : t("targetHelp", { cpl: money(a.average30) }))}
        {field("profit30d", t("profitHelp"))}
        {field("closeRate", a.closeRate90 === null ? t("closeRateHelp") : t("closeRateHelp90", { rate: format.number(a.closeRate90 / 100, { style: "percent", maximumFractionDigits: 1 }) }))}
        {field("monthlyLeadGoal")}
        {field("dailySpendCap", t("capHelp"))}
        {field("weeklySpendCap", t("capHelp"))}
      </div>
      {/* The formula follows the typed numbers; the result is read out when it changes. */}
      <div className="grid max-w-prose justify-items-start gap-2 text-sm" aria-live="polite">
        <p className="text-xs text-muted-foreground">{t("hormozi.title")}</p>
        {helper ? (
          <>
            <p className="tabular-nums">{helper.maxCpl === null ? t("hormozi.cacOnly", { cac: money(helper.maxCac) }) : t("hormozi.result", { cac: money(helper.maxCac), cpl: money(helper.maxCpl) })}</p>
            {helper.maxCpl !== null && (
              <Button type="button" variant="secondary" size="sm" onClick={() => setValues((v) => ({ ...v, targetCpl: text(helper.maxCpl) }))}>
                {t("hormozi.use")}
              </Button>
            )}
          </>
        ) : (
          <p className="text-text-secondary">{t("hormozi.empty")}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
        <FormMessage error={message.error} success={message.success} />
      </div>
    </form>
  );
}

const ACTIONS = ["pause_ad", "scale_budget", "cut_budget"] as const;

function AutopilotForm({ account: a, held }: { account: ManagerAccount; held: boolean }) {
  const t = useTranslations("manager.settings.autopilot");
  const waits = useTranslations("manager.settings.team.waits");
  const tk = useTranslations("manager.kinds");
  const common = useTranslations("common");
  const format = useFormatter();
  const p = a.autopilot;
  const enabled = p?.enabled ?? false;
  const [actions, setActions] = useState<string[]>(p?.actions ?? ["pause_ad"]);
  const [caps, setCaps] = useState({ maxStepPct: String(p?.maxStepPct ?? 20), cooldownDays: String(p?.cooldownDays ?? 3), maxChangesPerDay: String(p?.maxChangesPerDay ?? 5) });
  const [confirming, setConfirming] = useState(false);
  // The switch follows the member's hand at once (on waits in the confirmation); a failed save, a cancel or a new state
  // from the server hands it back to the saved state.
  const [want, setWant] = useState<boolean | null>(null);
  const [seen, setSeen] = useState(enabled);
  if (seen !== enabled) {
    setSeen(enabled);
    setWant(null);
  }
  const router = useRouter();
  const { message, pending, save } = useSave(t("saved"));
  const input = (on: boolean) => ({ enabled: on, actions, maxStepPct: Number(caps.maxStepPct), cooldownDays: Number(caps.cooldownDays), maxChangesPerDay: Number(caps.maxChangesPerDay) });
  const money = (v: string | null | undefined) => (v ? format.number(Number(v), { style: "currency", currency: a.currency }) : "—");
  const ready = a.access === "ok" && a.goal?.targetCpl && a.goal.dailySpendCap && a.goal.weeklySpendCap;
  const turnOn = () => {
    setWant(true);
    setConfirming(true);
  };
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
      id={`autopilot-${a.id}`}
      aria-labelledby={`autopilot-${a.id}-title`}
      className="grid scroll-mt-20 gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (enabled) save(() => saveAutopilotAction(a.id, { ...input(true), onlyIfOn: true }), () => router.refresh());
        else if (ready && actions.length) turnOn();
      }}
    >
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h3 id={`autopilot-${a.id}-title`} className="text-sm font-medium">
            {t("title")}
          </h3>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm has-[:disabled]:cursor-not-allowed">
            <Switch
              aria-labelledby={`autopilot-${a.id}-title`}
              aria-describedby={`autopilot-${a.id}-state`}
              checked={want ?? enabled}
              disabled={pending || (!enabled && (!ready || !actions.length))}
              onChange={(e) => {
                // On: the caps are checked first, as the old submit button did; an invalid cap keeps the switch off.
                if (e.target.checked) return e.target.form?.reportValidity() && turnOn();
                setWant(false);
                save(
                  () => saveAutopilotAction(a.id, input(false)),
                  () => setWant(null),
                );
              }}
            />
            <span id={`autopilot-${a.id}-state`} className={enabled ? "font-medium" : "text-text-secondary"}>
              {t(enabled ? (held ? "stateHeld" : "stateOn") : "stateOff")}
            </span>
          </label>
        </div>
        <p className="max-w-prose text-sm text-text-secondary">{t("body")}</p>
      </div>
      {a.access !== "ok" && <p className="text-sm text-warning">{a.access === "unavailable" ? waits("connection") : t("readOnly")}</p>}
      {a.access === "ok" && !ready && <p className="text-sm text-warning">{t("needsGoals")}</p>}
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">{t("actions")}</legend>
        {ACTIONS.map((k) => (
          <div key={k} className="flex items-center gap-2 text-sm">
            <Checkbox id={`autopilot-${a.id}-${k}`} checked={actions.includes(k)} onChange={(e) => setActions((list) => (e.target.checked ? [...list, k] : list.filter((x) => x !== k)))} />
            <Label htmlFor={`autopilot-${a.id}-${k}`}>{tk(`${k}.title`)}</Label>
          </div>
        ))}
      </fieldset>
      <div className="grid items-start gap-5 @xl/main:grid-cols-3 *:min-w-0">
        {cap("maxStepPct", 5, 30)}
        {cap("cooldownDays", 1, 14)}
        {cap("maxChangesPerDay", 1, 20)}
      </div>
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
        {/* On, changes to the actions and caps are saved here; off, they are saved with the switch's confirmation. */}
        {enabled ? (
          <Button type="submit" variant="secondary" pending={pending} disabled={!actions.length}>
            {t("save")}
          </Button>
        ) : (
          <p className="text-sm text-text-secondary">{t("offHint")}</p>
        )}
        <FormMessage error={message.error} success={message.success} />
      </div>
      <AlertDialog
        open={confirming}
        onOpenChange={(next) => {
          if (pending) return;
          setConfirming(next);
          if (!next) setWant(null);
        }}
      >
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
            <li>{t("confirmAdset")}</li>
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
                save(
                  () => saveAutopilotAction(a.id, input(true)),
                  () => setWant(null),
                );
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

/**
 * Stopping is one press, without a question. Where its button was, it then says who stopped it: the button that allows
 * it again is somewhere else and asks, so no press too many starts anything.
 */
function TeamSwitch({ team }: { team: TeamAutopilot }) {
  const t = useTranslations("manager.settings.team");
  const tk = useTranslations("manager.kinds");
  const common = useTranslations("common");
  const format = useFormatter();
  const router = useRouter();
  const { message, pending, save } = useSave(t("saved"));
  // What the dialog shows is what is confirmed, also when the page learns something newer meanwhile.
  const [asked, setAsked] = useState(team);
  const [asking, setAsking] = useState(false);
  const state = useRef<HTMLParagraphElement>(null);
  const pressed = useRef(false);
  // The pressed button went with the state it was for: the focus goes to the new one.
  useEffect(() => {
    if (pressed.current && document.activeElement === document.body) state.current?.focus();
    pressed.current = false;
  }, [team.allowed]);
  const starting = asked.on.filter((a) => !a.waits);
  const waiting = asked.on.filter((a) => a.waits);
  const line = (a: TeamAutopilot["on"][number]) => {
    const money = (v: string | null) => (v ? format.number(Number(v), { style: "currency", currency: a.currency }) : t("noLimit"));
    return (
      <li key={a.id}>
        {t("allowAccount", { name: a.name, actions: a.actions.map((k) => tk(`${k}.title`)).join(", "), step: a.maxStepPct, count: a.maxChangesPerDay, days: a.cooldownDays })}{" "}
        {t("allowCaps", { target: money(a.targetCpl), daily: money(a.dailySpendCap), weekly: money(a.weeklySpendCap) })}
        {a.waits && ` ${t(`waits.${a.waits}`)}`}
      </li>
    );
  };
  const change = (run: () => Promise<{ ok: boolean; error?: string }>) => {
    pressed.current = true;
    save(run, () => router.refresh());
  };
  return (
    <Panel variant="plain" aria-labelledby="manager-team" title={<span id="manager-team">{t("title")}</span>} description={t("body")} bodyClassName="grid justify-items-start gap-3">
      <p ref={state} tabIndex={-1} className={team.allowed ? "text-sm" : "text-sm font-medium text-warning"}>
        {team.allowed ? t("on") : t("off")}
      </p>
      {team.allowed ? (
        <Button type="button" variant="destructive" pending={pending} onClick={() => change(stopAutopilotAction)}>
          {t("stopAll")}
        </Button>
      ) : (
        <p className="flex min-h-8 items-center text-sm text-text-secondary">{t("stoppedBy", { name: team.by ?? "—", date: team.at ? format.dateTime(team.at, { dateStyle: "medium", timeStyle: "short" }) : "—" })}</p>
      )}
      <FormMessage error={message.error} success={message.success} />
      {!team.allowed && (
        <div className="mt-3 grid w-full justify-items-start gap-3 border-t border-border pt-4">
          <p className="max-w-prose text-sm text-text-secondary">{t("allowHelp")}</p>
          <Button
            type="button"
            variant="secondary"
            pending={pending}
            onClick={() => {
              setAsked(team);
              setAsking(true);
            }}
          >
            {t("allow")}
          </Button>
        </div>
      )}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(e) => {
            if (!team.allowed) return;
            e.preventDefault();
            state.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("allowTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t(starting.length ? "allowBody" : waiting.length ? "allowNoneNow" : "allowNone")}</AlertDialogDescription>
          </AlertDialogHeader>
          {asked.on.length > 0 && (
            <div className="grid max-h-[50dvh] gap-3 overflow-y-auto text-sm [overflow-wrap:anywhere]" tabIndex={0} role="region" aria-label={t("allowTitle")}>
              {starting.length > 0 && <ul className="grid list-disc gap-1 pl-5">{starting.map(line)}</ul>}
              {waiting.length > 0 && (
                <div className="grid gap-1">
                  <p className="font-medium">{t("allowLater")}</p>
                  <ul className="grid list-disc gap-1 pl-5">{waiting.map(line)}</ul>
                </div>
              )}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel type="button">{common("cancel")}</AlertDialogCancel>
            <Button
              type="button"
              onClick={() => {
                setAsking(false);
                change(() => allowAutopilotAction(asked.seen));
              }}
            >
              {t("allow")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Panel>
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
  const locale = useLocale();
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(RULE_KEYS.map((k) => [k, typedNumber(rules[k], locale)])));
  const { message, pending, save } = useSave(t("saved"));
  // Most teams never change these: folded, so that the page ends with what they do set.
  return (
    <details className="group/fold border-y border-border">
      <summary className="flex min-h-11 w-full cursor-pointer list-none items-center gap-2 py-2 hover:bg-accent [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground group-open/fold:rotate-90" />
        <h2 className="text-base font-medium">{t("title")}</h2>
      </summary>
      <form
        className="grid gap-5 pt-2 pb-6"
        onSubmit={(e) => {
          e.preventDefault();
          save(() => saveRulesAction(Object.fromEntries(RULE_KEYS.map((k) => [k, amount(values[k]) ?? Number.NaN]))));
        }}
      >
        <p className="max-w-prose text-sm text-text-secondary">{t("body")}</p>
        {/* One under another: some sentences go on from the one above. */}
        <div className="grid gap-5">
          {RULE_KEYS.map((k) => (
            <Field key={k} id={`rule-${k}`} label={t(`fields.${k}`)} inputMode="decimal" autoComplete="off" maxLength={10} required value={values[k]} onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))} className="max-w-32 tabular-nums" />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" pending={pending}>
            {t("save")}
          </Button>
          <FormMessage error={message.error} success={message.success} />
        </div>
      </form>
    </details>
  );
}

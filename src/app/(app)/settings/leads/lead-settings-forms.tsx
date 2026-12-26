"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { useErrorText } from "@/lib/error-text";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { SCORE_WINDOWS, type ScoreRules, scoreRulesSchema } from "@/lib/ad-score-rules";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { removeSlackAction, saveAlertSettingsAction, saveChangeNotificationsAction, saveReportSettingsAction, saveRoutingAction, saveScoreRulesAction, saveSlackAction } from "./actions";

type Message = { error?: string; success?: string };
// A checkbox and its words as one 32 px target; the words step to the disabled tier with the box.
const CHECK_ROW = "flex min-h-8 w-fit cursor-pointer items-center gap-2 text-sm has-disabled:cursor-not-allowed has-disabled:text-disabled";

/** Round-robin on/off and one checkbox per active member. */
export function RoutingForm({ enabled, members, selected }: { enabled: boolean; members: { id: string; name: string }[]; selected: string[] }) {
  const t = useTranslations("leadSettings.routing");
  const errorText = useErrorText();
  const [on, setOn] = useState(enabled);
  const [ids, setIds] = useState(selected);
  const [message, setMessage] = useState<Message>({});
  const [pending, startTransition] = useLongTask();
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setMessage({});
          const result = await saveRoutingAction(on, ids);
          setMessage(result.ok ? { success: t("saved") } : { error: errorText(result.error) });
        });
      }}
    >
      <label className={`${CHECK_ROW} font-medium`}>
        <Checkbox checked={on} onChange={(e) => setOn(e.target.checked)} />
        {t("enabled")}
      </label>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-1.5 text-sm font-medium">{t("members")}</legend>
        {/*
         * Focusable like a table's scroll box: with routing off the checkboxes are disabled, yet the list still scrolls
         * (WCAG 2.1.1). They are disabled one by one, since a disabled fieldset would take the box out of the tab order too.
         */}
        <div tabIndex={0} className="@container max-h-80 overflow-y-auto px-3 py-1 shadow-[inset_0_0_0_1px_var(--border)] focus-visible:outline-offset-0">
          <div className="grid gap-x-6 @md:grid-cols-2 @2xl:grid-cols-3">
            {members.map((m) => (
              <label key={m.id} className="flex min-h-8 min-w-0 cursor-pointer items-start gap-2 py-1.5 text-sm has-disabled:cursor-not-allowed has-disabled:text-disabled">
                {/* The box sits on the first line of a name that wraps (the whole name shows; no tooltip needed). */}
                <span className="flex h-5 shrink-0 items-center">
                  <Checkbox
                    disabled={!on}
                    checked={ids.includes(m.id)}
                    onChange={(e) => setIds((current) => (e.target.checked ? [...current, m.id] : current.filter((id) => id !== m.id)))}
                  />
                </span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{m.name}</span>
              </label>
            ))}
          </div>
        </div>
      </fieldset>
      <div>
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
      </div>
      <FormMessage error={message.error} success={message.success} />
    </form>
  );
}

/** SLA minutes and the contact-details switch with its privacy note. */
export function AlertsForm({ slaMinutes, includeContact, meetingReminderMinutes }: { slaMinutes: number; includeContact: boolean; meetingReminderMinutes: number }) {
  const t = useTranslations("leadSettings.alerts");
  const errorText = useErrorText();
  const [minutes, setMinutes] = useState(String(slaMinutes));
  const [reminder, setReminder] = useState(String(meetingReminderMinutes));
  const [contact, setContact] = useState(includeContact);
  const [message, setMessage] = useState<Message>({});
  const [pending, startTransition] = useLongTask();
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setMessage({});
          const result = await saveAlertSettingsAction(Number(minutes), contact, Number(reminder));
          setMessage(result.ok ? { success: t("saved") } : { error: errorText(result.error) });
        });
      }}
    >
      <Field
        id="lead-sla"
        type="number"
        inputMode="numeric"
        label={t("sla")}
        help={t("slaHelp")}
        required
        min={1}
        max={1440}
        step={1}
        value={minutes}
        onChange={(e) => setMinutes(e.target.value)}
        className="max-w-32"
      />
      <Field
        id="lead-meeting-reminder"
        type="number"
        inputMode="numeric"
        label={t("meetingReminder")}
        help={t("meetingReminderHelp")}
        required
        min={5}
        max={1440}
        step={1}
        value={reminder}
        onChange={(e) => setReminder(e.target.value)}
        className="max-w-32"
      />
      <div className="grid gap-1">
        <label className={`${CHECK_ROW} font-medium`}>
          <Checkbox checked={contact} aria-describedby="lead-contact-help" onChange={(e) => setContact(e.target.checked)} />
          {t("includeContact")}
        </label>
        <p id="lead-contact-help" className="text-xs text-muted-foreground">
          {t("includeContactHelp")}
        </p>
      </div>
      <div>
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
      </div>
      <FormMessage error={message.error} success={message.success} />
    </form>
  );
}

/** The Slack incoming webhook: last 4 characters when saved, a new URL replaces it, a test message, removal. */
export function SlackSection({ saved }: { saved: { last4: string; updatedAt: Date; updatedBy: string | null; refusedAt: Date | null } | null }) {
  const t = useTranslations("leadSettings");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [own, setOwn] = useState("");
  const [message, setMessage] = useState<Message>({});
  const [pending, startTransition] = useLongTask();
  return (
    <div className="grid gap-5">
      <div className="grid gap-1.5 text-sm">
        <span className="font-medium">{saved ? t("slack.saved", { last4: saved.last4 }) : t("slack.none")}</span>
        {saved && (
          <p className="text-xs text-muted-foreground">
            {t("changed", { name: saved.updatedBy ?? "—", date: format.dateTime(saved.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
          </p>
        )}
        {saved?.refusedAt && <p className="max-w-prose text-destructive">{t("slack.refused", { date: format.dateTime(saved.refusedAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>}
      </div>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            setMessage({});
            const result = await saveSlackAction(url, own);
            setOwn("");
            if (!result.ok) return setMessage({ error: errorText(result.error) });
            setUrl("");
            setMessage({ success: t("slack.savedToast") });
            router.refresh();
          });
        }}
      >
        <Field
          id="slack-url"
          type="password"
          label={t("slack.url")}
          help={saved ? t("slack.urlHelpSaved") : t("slack.urlHelp")}
          required
          maxLength={500}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
        <OwnPasswordField id="slack-own-password" value={own} onChange={setOwn} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" pending={pending}>
            {t("slack.save")}
          </Button>
          {saved && (
            <>
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    setMessage({});
                    const result = await runLong("sendSlackTest");
                    setMessage(result.ok ? { success: t("slack.testSent") } : { error: errorText(result.error) });
                    // Whether Slack takes messages is known anew.
                    router.refresh();
                  })
                }
              >
                {t("slack.test")}
              </Button>
              <ConfirmRemove
                label={t("slack.remove")}
                title={t("slack.removeTitle")}
                body={t("slack.removeBody")}
                confirm={t("slack.remove")}
                disabled={pending}
                onConfirm={async () => {
                  const result = await removeSlackAction();
                  if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
                  setMessage({});
                  toast({ title: t("slack.removed") });
                  router.refresh();
                }}
              />
            </>
          )}
        </div>
        <FormMessage error={message.error} success={message.success} />
      </form>
    </div>
  );
}

/** Email (and Slack) to the team about every change to campaigns, ad sets and ads (feature 014). */
export function ChangeNotificationsForm({ enabled }: { enabled: boolean }) {
  const t = useTranslations("leadSettings.changes");
  const errorText = useErrorText();
  const [on, setOn] = useState(enabled);
  const [message, setMessage] = useState<Message>({});
  const [pending, startTransition] = useLongTask();
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setMessage({});
          const result = await saveChangeNotificationsAction(on);
          setMessage(result.ok ? { success: t("saved") } : { error: errorText(result.error) });
        });
      }}
    >
      <div className="grid gap-1">
        <label className={`${CHECK_ROW} font-medium`}>
          <Checkbox checked={on} aria-describedby="change-notifications-help" onChange={(e) => setOn(e.target.checked)} />
          {t("enabled")}
        </label>
        <p id="change-notifications-help" className="text-xs text-muted-foreground">
          {t("help")}
        </p>
      </div>
      <div>
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
      </div>
      <FormMessage error={message.error} success={message.success} />
    </form>
  );
}

/** The team time zone digests follow and the weekly Slack summary switch (feature 010). */
export function ReportsForm({ timeZone, slackWeekly, timeZones }: { timeZone: string; slackWeekly: boolean; timeZones: string[] }) {
  const t = useTranslations("leadSettings.reports");
  const errorText = useErrorText();
  const [zone, setZone] = useState(timeZone);
  const [slack, setSlack] = useState(slackWeekly);
  const [message, setMessage] = useState<Message>({});
  const [pending, startTransition] = useLongTask();
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setMessage({});
          const result = await saveReportSettingsAction(zone, slack);
          setMessage(result.ok ? { success: t("saved") } : { error: errorText(result.error) });
        });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="team-time-zone">{t("timeZone")}</Label>
        {/* Some 400 zones: found by typing a city ("warsaw", "new york") instead of scrolling. */}
        <Combobox
          id="team-time-zone"
          name="timeZone"
          value={zone}
          onValueChange={setZone}
          aria-describedby="team-time-zone-help"
          className="max-w-xs"
          options={(timeZones.includes(zone) ? timeZones : [zone, ...timeZones]).map((z) => ({ value: z, label: z.replaceAll("_", " ") }))}
        />
        <p id="team-time-zone-help" className="text-xs text-muted-foreground">
          {t("timeZoneHelp")}
        </p>
      </div>
      <div className="grid gap-1">
        <label className={`${CHECK_ROW} font-medium`}>
          <Checkbox checked={slack} aria-describedby="slack-weekly-help" onChange={(e) => setSlack(e.target.checked)} />
          {t("slackWeekly")}
        </label>
        <p id="slack-weekly-help" className="text-xs text-muted-foreground">
          {t("slackWeeklyHelp")}
        </p>
      </div>
      <div>
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
      </div>
      <FormMessage error={message.error} success={message.success} />
    </form>
  );
}

const SCORE_GROUPS = [
  { key: "data", fields: ["minSpendMultiple", "minLeads"] },
  { key: "winner", fields: ["winnerRatio", "winnerMinLeads", "winnerMinQualified"] },
  { key: "loser", fields: ["loserRatio", "loserNoLeadsMultiple"] },
  { key: "tired", fields: ["tiredFrequency", "tiredCtrRatio", "tiredCplRatio"] },
] as const satisfies { key: string; fields: Exclude<keyof ScoreRules, "windowDays">[] }[];
const WHOLE = new Set<keyof ScoreRules>(["minLeads", "winnerMinLeads", "winnerMinQualified"]);

/** Winner, loser and fatigue rules (feature 012): the window, minimum data and each threshold, in groups. */
export function ScoringForm({ rules }: { rules: ScoreRules }) {
  const t = useTranslations("leadSettings.scoring");
  const errorText = useErrorText();
  const [values, setValues] = useState<Record<keyof ScoreRules, string>>(() => Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, String(v)])) as Record<keyof ScoreRules, string>);
  const [message, setMessage] = useState<Message>({});
  const [pending, startTransition] = useLongTask();
  const set = (key: keyof ScoreRules) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });
  return (
    <form
      className="grid gap-8"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setMessage({});
          const result = await saveScoreRulesAction(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Number(v)])));
          setMessage(result.ok ? { success: t("saved") } : { error: errorText(result.error) });
        });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="scoring-windowDays">{t("windowDays")}</Label>
        <Select
          id="scoring-windowDays"
          name="windowDays"
          value={values.windowDays}
          onValueChange={(next) => setValues({ ...values, windowDays: next })}
          aria-describedby="scoring-windowDays-help"
          className="max-w-40"
          options={SCORE_WINDOWS.map((n) => ({ value: String(n), label: t("days", { count: n }) }))}
        />
        <p id="scoring-windowDays-help" className="text-xs text-muted-foreground">
          {t("windowDaysHelp")}
        </p>
      </div>
      {SCORE_GROUPS.map((group) => (
        <fieldset key={group.key} className="grid gap-3">
          <legend className="float-left text-xs text-muted-foreground">{t(`groups.${group.key}`)}</legend>
          {/*
           * From three columns up each field spans three subgrid rows (label, input, help), so a label that wraps keeps
           * every input in the row on one line; a one-line label sits on its input, not at the top of the row.
           */}
          <div className="clear-left grid items-start gap-4 @lg/main:grid-cols-3 @lg/main:gap-y-1.5 @lg/main:*:row-span-3 @lg/main:*:grid-rows-subgrid @lg/main:[&>*>label]:self-end">
            {group.fields.map((key) => (
              <Field
                key={key}
                id={`scoring-${key}`}
                type="number"
                inputMode={WHOLE.has(key) ? "numeric" : "decimal"}
                label={t(`fields.${key}`)}
                help={t(`help.${key}`)}
                required
                step={WHOLE.has(key) ? 1 : "any"}
                min={scoreRulesSchema.shape[key].unwrap().minValue ?? undefined}
                max={scoreRulesSchema.shape[key].unwrap().maxValue ?? undefined}
                value={values[key]}
                onChange={set(key)}
                className="max-w-32"
              />
            ))}
          </div>
        </fieldset>
      ))}
      <div className="grid gap-3">
        <div>
          <Button type="submit" pending={pending}>
            {t("save")}
          </Button>
        </div>
        <FormMessage error={message.error} success={message.success} />
      </div>
    </form>
  );
}

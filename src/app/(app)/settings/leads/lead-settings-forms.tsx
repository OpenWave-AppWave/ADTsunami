"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { useErrorText } from "@/lib/error-text";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SCORE_WINDOWS, type ScoreRules, scoreRulesSchema } from "@/lib/ad-score-rules";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { removeSlackAction, saveAlertSettingsAction, saveChangeNotificationsAction, saveReportSettingsAction, saveRoutingAction, saveScoreRulesAction, saveSlackAction } from "./actions";

type Message = { error?: string; success?: string };
const CHECKBOX = "size-4 accent-[var(--brand-ink)]";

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
      <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium">
        <input type="checkbox" className={CHECKBOX} checked={on} onChange={(e) => setOn(e.target.checked)} />
        {t("enabled")}
      </label>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-2 text-sm font-medium">{t("members")}</legend>
        {/*
         * Focusable like a table's scroll box: with routing off the checkboxes are disabled, yet the list still scrolls
         * (WCAG 2.1.1). They are disabled one by one, since a disabled fieldset would take the box out of the tab order too.
         */}
        <div tabIndex={0} className="@container max-h-80 overflow-y-auto rounded-md border border-border px-3 py-1">
          <div className="grid gap-x-4 @md:grid-cols-2 @2xl:grid-cols-3">
            {members.map((m) => (
              <label key={m.id} className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2 text-sm has-disabled:cursor-not-allowed has-disabled:opacity-50">
                <input
                  type="checkbox"
                  className={CHECKBOX}
                  disabled={!on}
                  checked={ids.includes(m.id)}
                  onChange={(e) => setIds((current) => (e.target.checked ? [...current, m.id] : current.filter((id) => id !== m.id)))}
                />
                <span className="truncate" title={m.name}>
                  {m.name}
                </span>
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
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium">
          <input type="checkbox" className={CHECKBOX} checked={contact} aria-describedby="lead-contact-help" onChange={(e) => setContact(e.target.checked)} />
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
export function SlackSection({ saved }: { saved: { last4: string; updatedAt: Date; updatedBy: string | null } | null }) {
  const t = useTranslations("leadSettings");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const [url, setUrl] = useState("");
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
      </div>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            setMessage({});
            const result = await saveSlackAction(url);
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
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium">
          <input type="checkbox" className={CHECKBOX} checked={on} aria-describedby="change-notifications-help" onChange={(e) => setOn(e.target.checked)} />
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
        <NativeSelect id="team-time-zone" value={zone} onChange={(e) => setZone(e.target.value)} aria-describedby="team-time-zone-help" className="max-w-xs">
          {(timeZones.includes(zone) ? timeZones : [zone, ...timeZones]).map((z) => (
            <option key={z} value={z}>
              {z.replaceAll("_", " ")}
            </option>
          ))}
        </NativeSelect>
        <p id="team-time-zone-help" className="text-xs text-muted-foreground">
          {t("timeZoneHelp")}
        </p>
      </div>
      <div className="grid gap-1">
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium">
          <input type="checkbox" className={CHECKBOX} checked={slack} aria-describedby="slack-weekly-help" onChange={(e) => setSlack(e.target.checked)} />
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
      className="grid gap-5"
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
        <NativeSelect id="scoring-windowDays" value={values.windowDays} onChange={set("windowDays")} aria-describedby="scoring-windowDays-help" className="max-w-40">
          {SCORE_WINDOWS.map((n) => (
            <option key={n} value={n}>
              {t("days", { count: n })}
            </option>
          ))}
        </NativeSelect>
        <p id="scoring-windowDays-help" className="text-xs text-muted-foreground">
          {t("windowDaysHelp")}
        </p>
      </div>
      {SCORE_GROUPS.map((group) => (
        <fieldset key={group.key} className="grid gap-3 border-t border-border pt-4">
          <legend className="float-left mb-1 text-sm font-semibold">{t(`groups.${group.key}`)}</legend>
          <div className="clear-left grid items-start gap-4 @lg/main:grid-cols-3">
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
      <div>
        <Button type="submit" pending={pending}>
          {t("save")}
        </Button>
      </div>
      <FormMessage error={message.error} success={message.success} />
    </form>
  );
}

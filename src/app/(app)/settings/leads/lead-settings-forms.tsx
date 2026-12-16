"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmRemove, useErrorText } from "@/app/(app)/integrations/meta-form";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { removeSlackAction, saveAlertSettingsAction, saveRoutingAction, saveSlackAction } from "./actions";

type Message = { error?: string; success?: string };
const CHECKBOX = "size-4 accent-[var(--brand-ink)]";

/** Round-robin on/off and one checkbox per active member. */
export function RoutingForm({ enabled, members, selected }: { enabled: boolean; members: { id: string; name: string }[]; selected: string[] }) {
  const t = useTranslations("leadSettings.routing");
  const errorText = useErrorText();
  const [on, setOn] = useState(enabled);
  const [ids, setIds] = useState(selected);
  const [message, setMessage] = useState<Message>({});
  const [pending, startTransition] = useTransition();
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
      <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm font-medium">
        <input type="checkbox" className={CHECKBOX} checked={on} onChange={(e) => setOn(e.target.checked)} />
        {t("enabled")}
      </label>
      <fieldset className="grid gap-2" disabled={!on}>
        <legend className="mb-2 text-sm font-medium">{t("members")}</legend>
        {members.map((m) => (
          <label key={m.id} className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm has-disabled:cursor-not-allowed has-disabled:opacity-50">
            <input
              type="checkbox"
              className={CHECKBOX}
              checked={ids.includes(m.id)}
              onChange={(e) => setIds((current) => (e.target.checked ? [...current, m.id] : current.filter((id) => id !== m.id)))}
            />
            {m.name}
          </label>
        ))}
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
export function AlertsForm({ slaMinutes, includeContact }: { slaMinutes: number; includeContact: boolean }) {
  const t = useTranslations("leadSettings.alerts");
  const errorText = useErrorText();
  const [minutes, setMinutes] = useState(String(slaMinutes));
  const [contact, setContact] = useState(includeContact);
  const [message, setMessage] = useState<Message>({});
  const [pending, startTransition] = useTransition();
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setMessage({});
          const result = await saveAlertSettingsAction(Number(minutes), contact);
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
      <div className="grid gap-1">
        <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm font-medium">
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
  const [pending, startTransition] = useTransition();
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

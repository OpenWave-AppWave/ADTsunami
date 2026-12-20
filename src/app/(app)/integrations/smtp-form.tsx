"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { clearSmtpAction, type SmtpInput } from "./actions";
import { ConfirmRemove } from "./meta-form";

type Saved = { host: string; port: number; username: string; fromEmail: string; fromName: string } | null;

/** The SMTP server ADTsunami sends its own mail through (password reset links, invites). */
export function SmtpForm({ saved }: { saved: Saved }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const router = useRouter();
  const [values, setValues] = useState<SmtpInput>({
    host: saved?.host ?? "",
    port: String(saved?.port ?? 587),
    username: saved?.username ?? "",
    password: "",
    fromEmail: saved?.fromEmail ?? "",
    fromName: saved?.fromName ?? "ADTsunami",
  });
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  // Saving and the test mail are separate tasks, so only the pressed button shows progress.
  const [saving, startSave] = useLongTask();
  const [testing, startTest] = useLongTask();
  const busy = saving || testing;
  const set = (key: keyof SmtpInput) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });
  const run = (start: (task: () => unknown) => void, work: () => Promise<{ error?: string; success?: string }>) =>
    start(async () => {
      setMessage({});
      setMessage(await work());
    });

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(startSave, async () => {
          const result = await runLong("saveSmtp", values);
          if (result.ok) {
            setValues({ ...values, password: "" });
            router.refresh();
            return { success: t("integrations.smtp.saved") };
          }
          if ("detail" in result) return { error: t("integrations.smtp.connection", { reason: t(`connection.${result.detail}`) }) };
          if ("field" in result) return { error: t("integrations.smtp.invalid", { field: t(`integrations.smtp.fields.${result.field || "host"}`) }) };
          return { error: errorText(result.error) };
        });
      }}
    >
      <div className="grid items-start gap-4 @2xl/main:grid-cols-2">
        <Field id="smtp-host" label={t("integrations.smtp.fields.host")} placeholder="smtp.postmarkapp.com" required maxLength={253} value={values.host} onChange={set("host")} autoComplete="off" />
        <Field id="smtp-port" type="number" inputMode="numeric" min={1} max={65535} label={t("integrations.smtp.fields.port")} help={t("integrations.smtp.portHelp")} required value={String(values.port)} onChange={set("port")} />
      </div>
      <div className="grid items-start gap-4 @2xl/main:grid-cols-2">
        <Field id="smtp-username" label={t("integrations.smtp.fields.username")} required maxLength={254} value={values.username} onChange={set("username")} autoComplete="off" />
        <Field
          id="smtp-password"
          type="password"
          label={t("integrations.smtp.fields.password")}
          help={saved ? t("integrations.smtp.passwordKeep") : undefined}
          required={!saved}
          maxLength={500}
          value={values.password}
          onChange={set("password")}
          autoComplete="new-password"
        />
        <Field id="smtp-from-email" type="email" label={t("integrations.smtp.fields.fromEmail")} help={t("integrations.smtp.fromHelp")} required maxLength={254} value={values.fromEmail} onChange={set("fromEmail")} />
        <Field id="smtp-from-name" label={t("integrations.smtp.fields.fromName")} required maxLength={100} value={values.fromName} onChange={set("fromName")} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" pending={saving} disabled={busy && !saving}>
          {t("integrations.smtp.save")}
        </Button>
        {saved && (
          <>
            <Button
              type="button"
              variant="secondary"
              pending={testing}
              disabled={busy && !testing}
              onClick={() =>
                run(startTest, async () => {
                  const result = await runLong("sendSmtpTest");
                  if (result.ok) return { success: t("integrations.smtp.test.sent", { email: result.to }) };
                  return { error: result.error === "rate_limited" ? t("errors.rate_limited") : t("integrations.smtp.connection", { reason: t(`connection.${result.error}`) }) };
                })
              }
            >
              {t("integrations.smtp.test.send")}
            </Button>
            <ConfirmRemove
              label={t("integrations.smtp.remove")}
              title={t("integrations.smtp.removeTitle")}
              body={t("integrations.smtp.removeBody")}
              confirm={t("integrations.smtp.removeConfirm")}
              disabled={busy}
              onConfirm={async () => {
                setMessage({});
                const result = await clearSmtpAction();
                router.refresh();
                setMessage(result.ok ? { success: t("integrations.smtp.removed") } : { error: errorText(result.error) });
              }}
            />
          </>
        )}
      </div>
      <FormMessage error={message.error} success={message.success} />
    </form>
  );
}

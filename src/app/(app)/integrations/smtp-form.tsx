"use client";

import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Replaceable } from "@/components/replaceable";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { confirmSmtpAction, type SmtpInput } from "./actions";
import type { ReplaceableForm } from "./key-form";
import { ConfirmRemove } from "./meta-form";

type Saved = { host: string; port: number; username: string; fromEmail: string; fromName: string; trusted: boolean; readable: boolean } | null;

/** Shown while nobody answers for the server: the one who did lost access or changed their password. */
export function SmtpConfirm({ host, seen }: { host: string; seen: string }) {
  const t = useTranslations("integrations.smtp");
  const errorText = useErrorText();
  const router = useRouter();
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(undefined);
      const result = await confirmSmtpAction(own, seen);
      setOwn("");
      router.refresh();
      if (!result.ok) setError(errorText(result.error));
    });
  };
  return (
    <form method="post" onSubmit={submit} className="grid gap-4">
      <p className="max-w-prose text-sm">{t("confirm.why", { host })}</p>
      <div className="grid items-end gap-4 @2xl/main:grid-cols-2">
        <Field id="smtp-confirm-password" type="password" label={t("ownPassword")} required maxLength={1024} value={own} onChange={(e) => setOwn(e.target.value)} autoComplete="current-password" />
        <Button type="submit" pending={pending} className="justify-self-start">
          {t("confirm.submit")}
        </Button>
      </div>
      <FormMessage error={error} />
    </form>
  );
}

/** The SMTP server ADTsunami sends its own mail through (password reset links, invites): the test and remove, the fields behind "Change". */
export function SmtpSection({ saved }: { saved: Saved }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [testing, startTest] = useLongTask();
  return (
    <Replaceable
      name={t("integrations.smtp.title")}
      saved={Boolean(saved)}
      attention={saved?.readable === false}
      actions={
        <>
          {saved?.trusted && saved.readable && (
            <Button
              type="button"
              variant="secondary"
              pending={testing}
              onClick={() =>
                startTest(async () => {
                  const result = await runLong("sendSmtpTest");
                  if (result.ok) return toast({ title: t("integrations.smtp.test.sent", { email: result.to }) });
                  toast({ title: result.error === "rate_limited" ? t("errors.rate_limited") : t("integrations.smtp.connection", { reason: t(`connection.${result.error}`) }), variant: "error" });
                })
              }
            >
              {t("integrations.smtp.test.send")}
            </Button>
          )}
          <ConfirmRemove
            label={t("integrations.smtp.remove")}
            title={t("integrations.smtp.removeTitle")}
            body={t("integrations.smtp.removeBody")}
            confirm={t("integrations.smtp.removeConfirm")}
            disabled={testing}
            onConfirm={async () => {
              const result = await runLong("clearSmtp");
              toast(result.ok ? { title: t("integrations.smtp.removed") } : { title: errorText(result.error), variant: "error" });
              router.refresh();
            }}
          />
        </>
      }
    >
      {(form) => <SmtpForm saved={saved} done={form.done} cancel={form.cancel} />}
    </Replaceable>
  );
}

function SmtpForm({ saved, done, cancel }: { saved: Saved } & ReplaceableForm) {
  const t = useTranslations();
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [values, setValues] = useState<SmtpInput>({
    host: saved?.host ?? "",
    port: String(saved?.port ?? 587),
    username: saved?.username ?? "",
    password: "",
    fromEmail: saved?.fromEmail ?? "",
    fromName: saved?.fromName ?? "ADTsunami",
  });
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [saving, startSave] = useLongTask();
  const set = (key: keyof SmtpInput) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });

  return (
    <form
      className="grid max-w-3xl gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        startSave(async () => {
          setError(undefined);
          const result = await runLong("saveSmtp", values, own);
          setOwn("");
          if (result.ok) {
            toast({ title: t("integrations.smtp.saved") });
            router.refresh();
            return done();
          }
          if ("detail" in result) return setError(t("integrations.smtp.connection", { reason: t(`connection.${result.detail}`) }));
          if ("field" in result) return setError(t("integrations.smtp.invalid", { field: t(`integrations.smtp.fields.${result.field || "host"}`) }));
          setError(errorText(result.error));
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
          help={saved?.readable ? t("integrations.smtp.passwordKeep") : undefined}
          required={!saved?.readable}
          maxLength={500}
          value={values.password}
          onChange={set("password")}
          autoComplete="new-password"
        />
        <Field id="smtp-from-email" type="email" label={t("integrations.smtp.fields.fromEmail")} help={t("integrations.smtp.fromHelp")} required maxLength={254} value={values.fromEmail} onChange={set("fromEmail")} />
        <Field id="smtp-from-name" label={t("integrations.smtp.fields.fromName")} required maxLength={100} value={values.fromName} onChange={set("fromName")} />
        <Field id="smtp-own-password" type="password" label={t("integrations.smtp.ownPassword")} help={t("integrations.smtp.ownPasswordHelp")} required maxLength={1024} value={own} onChange={(e) => setOwn(e.target.value)} autoComplete="current-password" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" pending={saving}>
          {t("integrations.smtp.save")}
        </Button>
        {cancel(saving)}
      </div>
      <FormMessage error={error} />
    </form>
  );
}

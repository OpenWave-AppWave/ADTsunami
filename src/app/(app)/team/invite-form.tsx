"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useActionState } from "react";
import { useErrorText } from "@/lib/error-text";
import { CopyField } from "@/components/copy-field";
import { Field } from "@/components/field";
import { Button } from "@/components/ui/button";
import { createInviteAction } from "./actions";

export function InviteForm({ canEmail }: { canEmail: boolean }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const format = useFormatter();
  const [state, action, pending] = useActionState(createInviteAction, {});
  const ofPassword = state.error === "wrong_password";
  return (
    <div className="grid gap-5">
      {/* The button sits on the field's line (label 20 px + 10 px gap above it), so an error under the field never moves it. */}
      <form action={action} className="grid max-w-2xl gap-3 @2xl/main:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] @2xl/main:items-start">
        <Field id="invite-email" name="email" type="email" required maxLength={254} label={t("common.email")} defaultValue={state.error && state.email} error={state.error && !ofPassword ? errorText(state.error) : undefined} />
        <Field id="invite-own-password" name="ownPassword" type="password" required maxLength={1024} autoComplete="current-password" label={t("team.ownPassword")} error={ofPassword ? errorText("wrong_password") : undefined} />
        <Button pending={pending} type="submit" className="justify-self-start @2xl/main:mt-7.5">
          {canEmail ? t("team.invite.submitMail") : t("team.invite.submit")}
        </Button>
        {canEmail && <input type="hidden" name="send" value="on" />}
      </form>
      {state.link && state.expiresAt && (
        <div className="grid max-w-xl gap-2" role="status">
          <p className="text-sm font-medium">{t("team.invite.created", { email: state.email ?? "" })}</p>
          {state.mailed && <p className="text-sm text-success">{t("team.invite.mailed", { email: state.email ?? "" })}</p>}
          {state.mailError && (
            <p className="text-sm text-warning">
              {t("team.invite.mailFailed", { reason: state.mailError === "rate_limited" ? t("errors.rate_limited") : t(`connection.${state.mailError}`) })}
            </p>
          )}
          <CopyField value={state.link} label={t("team.invite.created", { email: state.email ?? "" })} />
          <p className="text-xs text-muted-foreground">
            {t("team.invite.shownOnce", { date: format.dateTime(new Date(state.expiresAt), { dateStyle: "medium", timeStyle: "short" }) })}
          </p>
        </div>
      )}
    </div>
  );
}

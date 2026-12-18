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
  return (
    <div className="grid gap-4">
      <form action={action} className="flex flex-col gap-3 @xl/main:flex-row @xl/main:items-end">
        <div className="flex-1">
          <Field id="invite-email" name="email" type="email" required maxLength={254} label={t("common.email")} error={state.error && errorText(state.error)} />
        </div>
        <Button pending={pending} type="submit">
          {pending ? t("common.saving") : canEmail ? t("team.invite.submitMail") : t("team.invite.submit")}
        </Button>
        {canEmail && <input type="hidden" name="send" value="on" />}
      </form>
      {state.link && state.expiresAt && (
        <div className="grid gap-2 rounded-lg bg-muted p-4" role="status">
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

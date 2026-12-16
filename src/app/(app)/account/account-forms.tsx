"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
// Types only: the schema module (drizzle) stays out of the browser bundle; the page passes the values.
import type { LeadAlertPreference } from "@/db/schema";
import { changePasswordAction, saveNotificationsAction, updateProfileAction } from "./actions";

export function ProfileForm({ name, email }: { name: string; email: string }) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(updateProfileAction, {});
  return (
    <form action={action} className="grid max-w-md gap-4">
      <Field id="account-email" type="email" value={email} readOnly label={t("common.email")} />
      <Field id="account-name" name="name" defaultValue={name} required maxLength={100} autoComplete="name" label={t("common.name")} error={state.error && t(`errors.${state.error}`)} />
      <div className="flex items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("common.saving") : t("common.save")}
        </Button>
        <FormMessage success={state.ok ? t("account.saved") : null} />
      </div>
    </form>
  );
}

export function PasswordForm() {
  const t = useTranslations();
  const [state, action, pending] = useActionState(changePasswordAction, {});
  return (
    <form action={action} className="grid max-w-md gap-4">
      <Field id="current-password" name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} label={t("account.currentPassword")} />
      <Field id="new-password" name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} label={t("account.newPassword")} help={t("account.passwordHelp")} />
      <Field id="repeat-password" name="repeatPassword" type="password" autoComplete="new-password" required maxLength={128} label={t("account.repeatPassword")} />
      {state.error && <FormMessage error={t(`errors.${state.error}`)} />}
      <div className="flex items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("common.saving") : t("account.changePassword")}
        </Button>
        <FormMessage success={state.ok ? t("account.passwordChanged") : null} />
      </div>
    </form>
  );
}

export function NotificationsForm({ leadAlerts, options }: { leadAlerts: LeadAlertPreference; options: readonly LeadAlertPreference[] }) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(saveNotificationsAction, {});
  return (
    <form action={action} className="grid max-w-md gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor="lead-alerts">{t("account.notifications.leadAlerts")}</Label>
        <NativeSelect id="lead-alerts" name="leadAlerts" defaultValue={leadAlerts} aria-describedby="lead-alerts-help">
          {options.map((o) => (
            <option key={o} value={o}>
              {t(`account.notifications.options.${o}`)}
            </option>
          ))}
        </NativeSelect>
        <p id="lead-alerts-help" className="text-xs text-muted-foreground">
          {t("account.notifications.leadAlertsHelp")}
        </p>
      </div>
      {state.error && <FormMessage error={t(`errors.${state.error}`)} />}
      <div className="flex items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("common.saving") : t("common.save")}
        </Button>
        <FormMessage success={state.ok ? t("account.notifications.saved") : null} />
      </div>
    </form>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import Link from "next/link";
import { useActionState, useState, useSyncExternalStore } from "react";
import { useErrorText } from "@/lib/error-text";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { SegmentedControl } from "@/components/segmented-control";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
// Types only: the schema module (drizzle) stays out of the browser bundle; the page passes the values.
import type { DIGEST_PREFERENCES, LeadAlertPreference } from "@/db/schema";
import type { NotificationPreferences } from "@/lib/lead-alerts";
import { changePasswordAction, saveNotificationsAction, updateProfileAction } from "./actions";

export function ProfileForm({ name, email }: { name: string; email: string }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const [state, action, pending] = useActionState(updateProfileAction, {});
  return (
    <form action={action} className="grid max-w-md gap-4">
      <Field id="account-email" type="email" value={email} readOnly label={t("common.email")} />
      <Field id="account-name" name="name" defaultValue={name} required maxLength={100} autoComplete="name" label={t("common.name")} error={state.error && errorText(state.error)} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button pending={pending} pendingLabel={t("common.saving")} type="submit">
          {t("common.save")}
        </Button>
        <FormMessage success={state.ok ? t("account.saved") : null} />
      </div>
    </form>
  );
}

/** `keys`: the member's working API keys, which a password change does not stop. */
export function PasswordForm({ keys, assistants, mailWaits }: { keys: number; assistants: number; /** The mail server this member answered for stopped with the old password. */ mailWaits: boolean }) {
  const t = useTranslations();
  const errorText = useErrorText();
  const [state, action, pending] = useActionState(changePasswordAction, {});
  return (
    <form action={action} className="grid max-w-md gap-4">
      <Field id="current-password" name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} label={t("account.currentPassword")} />
      <Field id="new-password" name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} label={t("account.newPassword")} help={t("account.passwordHelp")} />
      <Field id="repeat-password" name="repeatPassword" type="password" autoComplete="new-password" required maxLength={128} label={t("account.repeatPassword")} />
      {keys + assistants > 0 && (
        <p className="text-sm text-text-secondary">
          {t.rich("account.workingKeys", {
            keys,
            assistants,
            link: (chunks) => (
              <Link href="/integrations#api" className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">
                {chunks}
              </Link>
            ),
          })}
        </p>
      )}
      {state.error && <FormMessage error={errorText(state.error)} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button pending={pending} pendingLabel={t("common.saving")} type="submit">
          {t("account.changePassword")}
        </Button>
        <FormMessage success={state.ok ? t("account.passwordChanged") : null} />
      </div>
      {mailWaits && (
        <p role="status" className="text-sm">
          {t.rich("account.mailWaits", {
            link: (chunks) => (
              <Link href="/integrations#mail" className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">
                {chunks}
              </Link>
            ),
          })}
        </p>
      )}
    </form>
  );
}

export function NotificationsForm({
  preferences,
  leadAlertOptions,
  digestOptions,
}: {
  preferences: NotificationPreferences;
  leadAlertOptions: readonly LeadAlertPreference[];
  digestOptions: typeof DIGEST_PREFERENCES;
}) {
  const t = useTranslations();
  const errorText = useErrorText();
  const [state, action, pending] = useActionState(saveNotificationsAction, {});
  // React resets a form after its action, back to each field's default. The defaults follow the choices, so the form
  // keeps showing what was just saved instead of jumping back to the values the page loaded with.
  const [leadAlerts, setLeadAlerts] = useState<string>(preferences.leadAlerts);
  const [digest, setDigest] = useState<string>(preferences.digest);
  const [alerts, setAlerts] = useState(preferences.alerts);
  return (
    <form action={action} className="grid max-w-md gap-5">
      <div className="grid gap-1.5">
        <Label htmlFor="lead-alerts">{t("account.notifications.leadAlerts")}</Label>
        <Select
          id="lead-alerts"
          name="leadAlerts"
          defaultValue={leadAlerts}
          onValueChange={setLeadAlerts}
          aria-describedby="lead-alerts-help"
          options={leadAlertOptions.map((o) => ({ value: o, label: t(`account.notifications.options.${o}`) }))}
        />
        <p id="lead-alerts-help" className="text-xs text-muted-foreground">
          {t("account.notifications.leadAlertsHelp")}
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="digest">{t("account.notifications.digest")}</Label>
        <Select
          id="digest"
          name="digest"
          defaultValue={digest}
          onValueChange={setDigest}
          aria-describedby="digest-help"
          options={digestOptions.map((o) => ({ value: o, label: t(`account.notifications.digestOptions.${o}`) }))}
        />
        <p id="digest-help" className="text-xs text-muted-foreground">
          {t("account.notifications.digestHelp")}
        </p>
      </div>
      {/* The help line starts under the label's text, not under the box: 16 px box + 8 px gap. */}
      <div className="grid gap-0.5">
        <label className="flex min-h-8 w-fit cursor-pointer items-center gap-2 text-sm font-medium">
          <Checkbox name="alerts" defaultChecked={alerts} onChange={(e) => setAlerts(e.target.checked)} aria-describedby="alerts-help" />
          {t("account.notifications.alerts")}
        </label>
        <p id="alerts-help" className="pl-6 text-xs text-muted-foreground">
          {t("account.notifications.alertsHelp")}
        </p>
      </div>
      {state.error && <FormMessage error={errorText(state.error)} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button pending={pending} pendingLabel={t("common.saving")} type="submit">
          {t("common.save")}
        </Button>
        <FormMessage success={state.ok ? t("account.notifications.saved") : null} />
      </div>
    </form>
  );
}

const THEMES = ["system", "light", "dark"] as const;
const subscribe = () => () => {};

/**
 * The theme on this browser, the same setting as the theme menu in the sidebar. The stored choice is known only after
 * hydration, so nothing is marked as chosen until then (marking "System" first would flash the wrong choice).
 */
export function ThemeChoice() {
  const t = useTranslations("theme");
  const { theme, setTheme } = useTheme();
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  return (
    <SegmentedControl
      label={t("label")}
      value={hydrated ? (theme ?? "system") : ""}
      onValueChange={setTheme}
      items={THEMES.map((value) => ({ value, label: t(value) }))}
    />
  );
}

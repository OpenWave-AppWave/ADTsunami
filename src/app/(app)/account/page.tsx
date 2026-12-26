import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { MailOff } from "@/components/mail-off";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { DIGEST_PREFERENCES, LEAD_ALERT_PREFERENCES } from "@/db/schema";
import { workingKeys } from "@/lib/connect/keys";
import { notificationPreferences } from "@/lib/lead-alerts";
import { workingGrants } from "@/lib/oauth-grants";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { NotificationsForm, PasswordForm, ProfileForm, ThemeChoice } from "./account-forms";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("account"))("title") };
}

export default async function AccountPage() {
  const [{ user }, t] = await Promise.all([requireMember(), getTranslations()]);
  const [mail, preferences, keys, assistants] = await Promise.all([smtpStatus(), notificationPreferences(user.id), workingKeys(user.id), workingGrants(user.id)]);
  return (
    <div className="grid max-w-3xl gap-10">
      <PageHeader title={t("account.title")} />
      <Panel variant="plain" aria-labelledby="profile-title" title={<span id="profile-title">{t("account.profile")}</span>}>
        <ProfileForm name={user.name} email={user.email} />
      </Panel>
      <Panel variant="plain" aria-labelledby="password-title" title={<span id="password-title">{t("account.passwordTitle")}</span>}>
        <PasswordForm keys={keys} assistants={assistants} mailWaits={mail !== null && !mail.trusted && mail.updatedById === user.id} />
      </Panel>
      <Panel variant="plain" aria-labelledby="notifications-title" title={<span id="notifications-title">{t("account.notifications.title")}</span>} bodyClassName="grid gap-5">
        {mail === null && <MailOff />}
        <NotificationsForm preferences={preferences} leadAlertOptions={LEAD_ALERT_PREFERENCES} digestOptions={DIGEST_PREFERENCES} />
        <p className="max-w-prose text-sm text-text-secondary">
          {t.rich("inspirations.news.account", {
            link: (chunks) => (
              <Link href="/inspirations/competitors" className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">
                {chunks}
              </Link>
            ),
          })}
        </p>
      </Panel>
      <Panel variant="plain" aria-labelledby="display-title" title={<span id="display-title">{t("account.display")}</span>} bodyClassName="grid gap-6">
        {/* Each setting takes effect at once, so neither has a save button. Each is one field, so its name is set like
            the field labels above (14/500), not like a group subheading. */}
        <div className="grid justify-items-start gap-1.5">
          <h3 className="text-sm leading-5 font-medium">{t("language.label")}</h3>
          <LocaleSwitcher />
          <p className="text-xs text-muted-foreground">{t("account.languageHelp")}</p>
        </div>
        <div className="grid justify-items-start gap-1.5">
          <h3 className="text-sm leading-5 font-medium">{t("theme.label")}</h3>
          <ThemeChoice />
          <p className="text-xs text-muted-foreground">{t("account.themeHelp")}</p>
        </div>
      </Panel>
    </div>
  );
}

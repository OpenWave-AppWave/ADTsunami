import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { DIGEST_PREFERENCES, LEAD_ALERT_PREFERENCES } from "@/db/schema";
import { notificationPreferences } from "@/lib/lead-alerts";
import { requireMember } from "@/lib/session";
import { NotificationsForm, PasswordForm, ProfileForm } from "./account-forms";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("account"))("title") };
}

export default async function AccountPage() {
  const [{ user }, t] = await Promise.all([requireMember(), getTranslations()]);
  const preferences = await notificationPreferences(user.id);
  return (
    <div className="grid max-w-3xl gap-6">
      <h1 className="text-xl font-semibold tracking-tight">{t("account.title")}</h1>
      <section aria-labelledby="profile-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <h2 id="profile-title" className="text-base font-semibold">
          {t("account.profile")}
        </h2>
        <ProfileForm name={user.name} email={user.email} />
      </section>
      <section aria-labelledby="password-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <h2 id="password-title" className="text-base font-semibold">
          {t("account.passwordTitle")}
        </h2>
        <PasswordForm />
      </section>
      <section aria-labelledby="notifications-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <h2 id="notifications-title" className="text-base font-semibold">
          {t("account.notifications.title")}
        </h2>
        <NotificationsForm preferences={preferences} leadAlertOptions={LEAD_ALERT_PREFERENCES} digestOptions={DIGEST_PREFERENCES} />
      </section>
      <section aria-labelledby="language-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="language-title" className="text-base font-semibold">
          {t("language.label")}
        </h2>
        <p className="text-sm text-text-secondary">{t("account.languageHelp")}</p>
        <LocaleSwitcher withLabel />
      </section>
    </div>
  );
}

import { Mail } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { SmtpForm } from "./smtp-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("integrations"))("title") };
}

export default async function IntegrationsPage() {
  await requireMember();
  const [smtp, t, format] = await Promise.all([smtpStatus(), getTranslations("integrations"), getFormatter()]);
  return (
    <div className="grid max-w-3xl gap-6">
      <PageHeader title={t("title")} description={t("intro")} />
      <section aria-labelledby="mail-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Mail aria-hidden className="size-6 text-text-secondary" />
            <h2 id="mail-title" className="text-base font-semibold">
              {t("smtp.title")}
            </h2>
            <span className={smtp ? "inline-flex items-center gap-1.5 text-xs font-medium text-success" : "text-xs text-text-secondary"}>
              {smtp && <span aria-hidden className="size-1.5 rounded-full bg-current" />}
              {smtp ? t("smtp.on") : t("smtp.off")}
            </span>
          </div>
          <p className="text-sm text-text-secondary">{t("smtp.intro")}</p>
        </div>
        {smtp?.updatedAt && (
          <p className="text-xs text-muted-foreground">
            {t("changed", { name: smtp.updatedBy ?? t("system"), date: format.dateTime(smtp.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
          </p>
        )}
        <SmtpForm saved={smtp && { host: smtp.host, port: smtp.port, username: smtp.username, fromEmail: smtp.fromEmail, fromName: smtp.fromName }} />
      </section>
    </div>
  );
}

import { Mail, Megaphone, Waves } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { connectionStatus, connectionWarnings, zernioStatus } from "@/lib/connections";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { MetaForm } from "./meta-form";
import { SmtpForm } from "./smtp-form";
import { ZernioSection } from "./zernio-section";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("integrations"))("title") };
}

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ zernio?: string | string[] }> }) {
  await requireMember();
  const [smtp, connections, zernioKey, warnings, query, t, format] = await Promise.all([
    smtpStatus(),
    connectionStatus(),
    zernioStatus(),
    connectionWarnings(),
    searchParams,
    getTranslations("integrations"),
    getFormatter(),
  ]);
  const native = connections.find((c) => c.kind === "native") ?? null;
  const callback = typeof query.zernio === "string" ? query.zernio : null;

  return (
    <div className="grid max-w-3xl gap-6">
      <PageHeader title={t("title")} description={t("intro")} />
      <section id="meta" aria-labelledby="meta-title" className="glass-dense grid scroll-mt-6 gap-4 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Megaphone aria-hidden className="size-6 text-text-secondary" />
            <h2 id="meta-title" className="text-base font-semibold">
              {t("meta.title")}
            </h2>
          </div>
          <p className="text-sm text-text-secondary">{t("meta.intro")}</p>
        </div>
        <MetaForm saved={native} expiresSoon={Boolean(native && warnings.expiring.some((w) => w.label === native.label))} />
      </section>

      <section id="zernio" aria-labelledby="zernio-title" className="glass-dense grid scroll-mt-6 gap-4 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Waves aria-hidden className="size-6 text-text-secondary" />
            <h2 id="zernio-title" className="text-base font-semibold">
              {t("zernio.title")}
            </h2>
          </div>
          <p className="text-sm text-text-secondary">{t("zernio.intro")}</p>
        </div>
        <ZernioSection zernioKey={zernioKey} connections={connections.filter((c) => c.kind === "zernio")} callback={callback} />
      </section>

      <section id="mail" aria-labelledby="mail-title" className="glass-dense grid scroll-mt-6 gap-4 rounded-lg p-5">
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

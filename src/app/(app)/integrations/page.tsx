import { AudioLines, Mail, Megaphone, Sparkles, Waves } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { DEFAULT_BUDGET_USD } from "@/lib/ad-generator/constants";
import { runwareStatus } from "@/lib/ad-generator/service";
import { connectionStatus, LEAD_SCOPES, zernioStatus } from "@/lib/connections";
import { DEFAULT_LLM_MODEL, DEFAULT_STT_MODEL } from "@/lib/openrouter";
import { openRouterStatus } from "@/lib/recordings";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { webhookPanel } from "@/lib/zernio-webhooks";
import { MetaForm } from "./meta-form";
import { OpenRouterSection } from "./openrouter-section";
import { RunwareSection } from "./runware-section";
import { SmtpForm } from "./smtp-form";
import { WebhookSection, WebhookSectionSkeleton } from "./webhook-section";
import { ZernioSection } from "./zernio-section";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("integrations"))("title") };
}

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ zernio?: string | string[] }> }) {
  await requireMember();
  const [smtp, connections, zernioKey, runware, openRouter, query, t, format] = await Promise.all([
    smtpStatus(),
    connectionStatus(),
    zernioStatus(),
    runwareStatus(),
    openRouterStatus(),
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
        <MetaForm saved={native} expiresSoon={native?.status === "ok" && native.expiresSoon} leadScopes={LEAD_SCOPES} />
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
        <ZernioSection
          zernioKey={zernioKey}
          connections={connections.filter((c) => c.kind === "zernio")}
          callback={callback}
          webhooks={
            zernioKey && (
              <Suspense fallback={<WebhookSectionSkeleton />}>
                <Webhooks />
              </Suspense>
            )
          }
        />
      </section>

      <section id="runware" aria-labelledby="runware-title" className="glass-dense grid scroll-mt-6 gap-4 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Sparkles aria-hidden className="size-6 text-text-secondary" />
            <h2 id="runware-title" className="text-base font-semibold">
              {t("runware.title")}
            </h2>
          </div>
          <p className="text-sm text-text-secondary">{t("runware.intro")}</p>
        </div>
        <RunwareSection saved={runware} defaultBudget={DEFAULT_BUDGET_USD} />
      </section>

      <section id="openrouter" aria-labelledby="openrouter-title" className="glass-dense grid scroll-mt-6 gap-4 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <AudioLines aria-hidden className="size-6 text-text-secondary" />
            <h2 id="openrouter-title" className="text-base font-semibold">
              {t("openrouter.title")}
            </h2>
          </div>
          <p className="text-sm text-text-secondary">{t("openrouter.intro")}</p>
        </div>
        <OpenRouterSection saved={openRouter} defaults={{ sttModel: DEFAULT_STT_MODEL, llmModel: DEFAULT_LLM_MODEL }} />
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

/** The webhook's live state asks Zernio (up to 5 s): streamed in, so the rest of the page does not wait for it. */
async function Webhooks() {
  return <WebhookSection panel={await webhookPanel()} />;
}

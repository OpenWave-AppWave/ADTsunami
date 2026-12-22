import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { type ReactNode, Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { DEFAULT_BUDGET_USD } from "@/lib/ad-generator/constants";
import { runwareStatus } from "@/lib/ad-generator/service";
import { PEER_APPS } from "@/db/schema";
import { FOLLOWED_STAGES } from "@/lib/connect/status";
import { listConnections } from "@/lib/connect/connections";
import { listKeys } from "@/lib/connect/keys";
import { listGrants, oauthPossible } from "@/lib/oauth-grants";
import { connectionStatus, LEAD_SCOPES, zernioStatus } from "@/lib/connections";
import { DEFAULT_LLM_MODEL, DEFAULT_STT_MODEL } from "@/lib/openrouter";
import { openRouterStatus } from "@/lib/recordings";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { webhookPanel } from "@/lib/zernio-webhooks";
import { ApiSection } from "./api-section";
import { McpSection } from "./mcp-section";
import { MetaForm } from "./meta-form";
import { OceanSection } from "./ocean-section";
import { OpenRouterSection } from "./openrouter-section";
import { RunwareSection } from "./runware-section";
import { SmtpConfirm, SmtpForm } from "./smtp-form";
import { WebhookSection, WebhookSectionSkeleton } from "./webhook-section";
import { ZernioSection } from "./zernio-section";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("integrations"))("title") };
}

/**
 * One service per section, in the same order every time: what the service does, its state (a status badge and the
 * facts that go with it), then its one form. The `id`s are anchors other pages link to (`/integrations#openrouter`).
 */
function Section({ id, title, intro, children }: { id: string; title: string; intro: ReactNode; children: ReactNode }) {
  return (
    <Panel variant="plain" id={id} aria-labelledby={`${id}-title`} title={<span id={`${id}-title`}>{title}</span>} className="scroll-mt-6" bodyClassName="grid gap-5">
      <p className="max-w-prose text-sm text-text-secondary">{intro}</p>
      {children}
    </Panel>
  );
}

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ zernio?: string | string[] }> }) {
  await requireMember();
  const [smtp, connections, zernioKey, runware, openRouter, keys, assistants, oceanApps, query, t, format] = await Promise.all([
    smtpStatus(),
    connectionStatus(),
    zernioStatus(),
    runwareStatus(),
    openRouterStatus(),
    listKeys(),
    listGrants(),
    listConnections(),
    searchParams,
    getTranslations("integrations"),
    getFormatter(),
  ]);
  const native = connections.find((c) => c.kind === "native") ?? null;
  const callback = typeof query.zernio === "string" ? query.zernio : null;

  return (
    <div className="grid max-w-3xl gap-10">
      <PageHeader title={t("title")} />

      <Section id="meta" title={t("meta.title")} intro={t("meta.intro")}>
        <MetaForm saved={native} expiresSoon={native?.status === "ok" && native.expiresSoon} leadScopes={LEAD_SCOPES} />
      </Section>

      <Section id="zernio" title={t("zernio.title")} intro={t("zernio.intro")}>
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
      </Section>

      <Section id="runware" title={t("runware.title")} intro={t("runware.intro")}>
        <RunwareSection saved={runware} defaultBudget={DEFAULT_BUDGET_USD} />
      </Section>

      <Section id="openrouter" title={t("openrouter.title")} intro={t("openrouter.intro")}>
        <OpenRouterSection saved={openRouter} defaults={{ sttModel: DEFAULT_STT_MODEL, llmModel: DEFAULT_LLM_MODEL }} />
      </Section>

      <Section id="mail" title={t("smtp.title")} intro={t("smtp.intro")}>
        <div className="grid gap-1.5 text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {!smtp ? <Badge variant="neutral">{t("status.off")}</Badge> : smtp.trusted ? <Badge variant="success">{t("status.on")}</Badge> : <Badge variant="warning">{t("smtp.confirm.badge")}</Badge>}
            {smtp ? <span className="font-medium">{smtp.host}</span> : <span className="text-text-secondary">{t("smtp.off")}</span>}
          </div>
          {smtp?.updatedAt && (
            <p className="text-xs text-muted-foreground">
              {t("changed", { name: smtp.updatedBy ?? t("system"), date: format.dateTime(smtp.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
            </p>
          )}
        </div>
        {smtp && !smtp.trusted && <SmtpConfirm host={smtp.host} seen={smtp.updatedAt.toISOString()} />}
        <SmtpForm trusted={smtp?.trusted === true} saved={smtp && { host: smtp.host, port: smtp.port, username: smtp.username, fromEmail: smtp.fromEmail, fromName: smtp.fromName }} />
      </Section>

      <Section id="ocean" title={t("ocean.title")} intro={t("ocean.intro")}>
        <OceanSection apps={PEER_APPS} connections={oceanApps} stages={FOLLOWED_STAGES} />
      </Section>

      <Section
        id="api"
        title={t("api.title")}
        intro={t.rich("api.intro", {
          link: (chunks) => (
            <a href="/api/v1/openapi.json" className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">
              {chunks}
            </a>
          ),
        })}
      >
        <ApiSection keys={keys} />
        <McpSection signIn={oauthPossible()} assistants={assistants} address={new URL("/api/mcp", process.env.BETTER_AUTH_URL).href} />
      </Section>
    </div>
  );
}

/** The webhook's live state asks Zernio (up to 5 s): streamed in, so the rest of the page does not wait for it. */
async function Webhooks() {
  return <WebhookSection panel={await webhookPanel()} />;
}

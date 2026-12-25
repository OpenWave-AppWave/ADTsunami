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
import { reportBrand } from "@/lib/report-brand";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { webhookPanel } from "@/lib/zernio-webhooks";
import { ApiSection } from "./api-section";
import { McpSection } from "./mcp-section";
import { Unreadable } from "./key-form";
import { ConnectionStatus, MetaSection } from "./meta-form";
import { OceanSection } from "./ocean-section";
import { OpenRouterSection } from "./openrouter-section";
import { ReportSection } from "./report-section";
import { RunwareSection } from "./runware-section";
import { SmtpConfirm, SmtpSection } from "./smtp-form";
import { WebhookSection, WebhookSectionSkeleton } from "./webhook-section";
import { ZernioSection } from "./zernio-section";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("integrations"))("title") };
}

// One group per purpose, as in the other Ocean apps. Other pages link to the groups and to the cards in them
// (`/integrations#openrouter`), so the ids stay.
const GROUPS = ["ads", "ai", "mail", "reports", "ocean", "api"] as const;
type GroupId = (typeof GROUPS)[number];

function Group({ id, title, intro, status, children }: { id: GroupId; title: string; intro: ReactNode; status?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="grid scroll-mt-6 gap-3">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id={`${id}-title`} className="text-base font-medium">
            {title}
          </h2>
          {status}
        </div>
        <p className="max-w-prose text-sm text-text-secondary">{intro}</p>
      </div>
      {children}
    </section>
  );
}

/** One service: what it does, its state, then its form or "Change". */
function Card({ id, title, intro, status, children }: { id: string; title: string; intro: ReactNode; status: ReactNode; children: ReactNode }) {
  return (
    <Panel id={id} headingLevel={3} aria-labelledby={`${id}-title`} title={<span id={`${id}-title`}>{title}</span>} action={status} className="scroll-mt-6" bodyClassName="grid gap-5 pt-1">
      <p className="max-w-prose text-sm text-text-secondary">{intro}</p>
      {children}
    </Panel>
  );
}

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ zernio?: string | string[] }> }) {
  await requireMember();
  const [smtp, connections, zernioKey, runware, openRouter, keys, assistants, oceanApps, brand, query, t, format] = await Promise.all([
    smtpStatus(),
    connectionStatus(),
    zernioStatus(),
    runwareStatus(),
    openRouterStatus(),
    listKeys(),
    listGrants(),
    listConnections(),
    reportBrand(),
    searchParams,
    getTranslations("integrations"),
    getFormatter(),
  ]);
  const native = connections.find((c) => c.kind === "native") ?? null;
  const callback = typeof query.zernio === "string" ? query.zernio : null;

  const off = <Badge variant="neutral">{t("status.off")}</Badge>;
  const key = (saved: { last4: string; readable: boolean } | null) => (saved ? <Badge variant={saved.readable ? "success" : "warning"}>{t("status.key", { last4: saved.last4 })}</Badge> : off);
  const titles: Record<GroupId, string> = { ads: t("groups.ads.title"), ai: t("groups.ai.title"), mail: t("smtp.title"), reports: t("reports.title"), ocean: t("ocean.title"), api: t("api.title") };

  return (
    <div className="grid max-w-work gap-10">
      <div className="grid gap-4">
        <PageHeader title={t("title")} description={t("intro")} />
        <nav aria-label={t("groups.nav")}>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {GROUPS.map((group) => (
              <li key={group}>
                <a href={`#${group}`} className="text-text-secondary underline decoration-1 underline-offset-4 transition-colors duration-150 hover:text-foreground">
                  {titles[group]}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>

      <Group id="ads" title={titles.ads} intro={t("groups.ads.intro")}>
        <Card id="meta" title={t("meta.title")} intro={t("meta.intro")} status={native ? <ConnectionStatus connection={native} /> : off}>
          <MetaSection saved={native} expiresSoon={native?.status === "ok" && native.expiresSoon} leadScopes={LEAD_SCOPES} />
        </Card>
        <Card id="zernio" title={t("zernio.title")} intro={t("zernio.intro")} status={key(zernioKey)}>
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
        </Card>
      </Group>

      <Group id="ai" title={titles.ai} intro={t("groups.ai.intro")}>
        <Card id="openrouter" title={t("openrouter.title")} intro={t("openrouter.intro")} status={key(openRouter)}>
          <OpenRouterSection saved={openRouter} defaults={{ sttModel: DEFAULT_STT_MODEL, llmModel: DEFAULT_LLM_MODEL }} />
        </Card>
        <Card id="runware" title={t("runware.title")} intro={t("runware.intro")} status={key(runware)}>
          <RunwareSection saved={runware} defaultBudget={DEFAULT_BUDGET_USD} />
        </Card>
      </Group>

      <Group
        id="mail"
        title={titles.mail}
        intro={t("smtp.intro")}
        status={!smtp ? off : !smtp.readable ? <Badge variant="warning">{t("status.broken")}</Badge> : smtp.trusted ? <Badge variant="success">{t("status.on")}</Badge> : <Badge variant="warning">{t("smtp.confirm.badge")}</Badge>}
      >
        <div className="surface-panel grid gap-5 p-4">
          {smtp ? (
            <div className="grid gap-1 text-sm">
              <p className="font-medium [overflow-wrap:anywhere]">{`${smtp.host}:${smtp.port}`}</p>
              <p className="text-text-secondary [overflow-wrap:anywhere]">{t("smtp.sender", { login: smtp.username, sender: `${smtp.fromName} <${smtp.fromEmail}>` })}</p>
              <p className="text-xs text-muted-foreground">{t("changed", { name: smtp.updatedBy ?? t("system"), date: format.dateTime(smtp.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>
            </div>
          ) : (
            <p className="text-sm text-text-secondary">{t("smtp.off")}</p>
          )}
          {smtp && !smtp.readable && <Unreadable>{t("smtp.unreadable")}</Unreadable>}
          {smtp && smtp.readable && !smtp.trusted && <SmtpConfirm host={smtp.host} seen={smtp.updatedAt.toISOString()} />}
          <SmtpSection saved={smtp && { host: smtp.host, port: smtp.port, username: smtp.username, fromEmail: smtp.fromEmail, fromName: smtp.fromName, trusted: smtp.trusted, readable: smtp.readable }} />
        </div>
      </Group>

      <Group id="reports" title={titles.reports} intro={t("reports.intro")}>
        <div className="surface-panel p-4">
          <ReportSection saved={{ ...brand, logo: brand.logo && { width: brand.logo.width, height: brand.logo.height } }} />
        </div>
      </Group>

      <Group id="ocean" title={titles.ocean} intro={t("ocean.intro")}>
        <OceanSection apps={PEER_APPS} connections={oceanApps} stages={FOLLOWED_STAGES} />
      </Group>

      <Group
        id="api"
        title={titles.api}
        intro={t.rich("api.intro", {
          link: (chunks) => (
            <a href="/api/v1/openapi.json" className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">
              {chunks}
            </a>
          ),
        })}
      >
        <div className="surface-panel p-4">
          <ApiSection keys={keys} />
        </div>
        <div className="surface-panel grid gap-5 p-4">
          <McpSection signIn={oauthPossible()} assistants={assistants} address={new URL("/api/mcp", process.env.BETTER_AUTH_URL).href} />
        </div>
      </Group>
    </div>
  );
}

/** The webhook's live state asks Zernio (up to 5 s): streamed in, so the rest of the page does not wait for it. */
async function Webhooks() {
  return <WebhookSection panel={await webhookPanel()} />;
}

"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { removeConnectionAction } from "./actions";
import { ConfirmRemove, ConnectionProblem, ConnectionStatus, type ConnectionView, RefreshAccountsButton } from "./meta-form";
import { useErrorText } from "@/lib/error-text";

type KeyView = { last4: string; updatedAt: Date; updatedBy: string | null } | null;
type Message = { error?: string; success?: string };

/** The Pages a login's lead ads collect on; a Page the login was not granted brings no leads, and says how to fix it. */
function LeadPages({ connection }: { connection: ConnectionView }) {
  const t = useTranslations("integrations.zernio.leadPages");
  const pages = connection.leadPages ?? [];
  if (!pages.length) return null;
  return (
    <div className="grid gap-1.5">
      <h4 className="text-xs text-muted-foreground">{t("title")}</h4>
      <ul className="grid gap-1.5">
        {pages.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0">{p.name || t("unnamed", { id: p.id })}</span>
            <Badge variant={p.readable ? "success" : "warning"}>{p.readable ? t("readable") : t("notReadable")}</Badge>
            {p.campaign && <span className="text-xs text-muted-foreground">{t("campaign", { name: p.campaign })}</span>}
          </li>
        ))}
      </ul>
      {pages.some((p) => !p.readable) && <p className="max-w-prose text-warning">{t(connection.zernioMode === "personal" ? "missingPersonal" : "missingBusiness")}</p>}
    </div>
  );
}

/** Zernio: the team's API key, its webhook (`webhooks`, while a key is saved), its Meta connections and the hosted "Connect with Meta" round trip. */
export function ZernioSection({
  zernioKey,
  connections,
  callback,
  webhooks,
}: {
  zernioKey: KeyView;
  connections: ConnectionView[];
  callback: string | null;
  webhooks: ReactNode;
}) {
  const t = useTranslations("integrations");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const [key, setKey] = useState("");
  const [own, setOwn] = useState("");
  // Each result stands under the action that produced it: saving the key (with the webhook it set up, or why not; the
  // key is saved either way) under the key form, the return from Zernio (?zernio=ok|<code>) and connect errors under
  // the connect buttons.
  const [keyMessage, setKeyMessage] = useState<Message & { webhook?: { ok: boolean; text: string } }>({});
  const [connectMessage, setConnectMessage] = useState<Message>(
    callback === null ? {} : callback === "ok" ? { success: t("zernio.callbackOk") } : { error: errorText(callback) },
  );
  const [pending, startTransition] = useLongTask();
  const [connecting, startConnect] = useLongTask();
  // Which button started the login (its progress): business, personal or a connection's reconnect.
  const [connectingWith, setConnectingWith] = useState<string | null>(null);
  const connect = (mode: "business" | "personal", connectionId?: string) => {
    setConnectingWith(connectionId ?? mode);
    startConnect(async () => {
      setConnectMessage({});
      const result = await runLong("startZernioConnect", mode, connectionId);
      if (!result.ok) return setConnectMessage({ error: errorText(result.error) });
      window.location.assign(result.url);
    });
  };
  const [refreshing, startRefresh] = useLongTask();
  const busy = pending || connecting || refreshing;
  const changed = (name: string | null, date: Date) => t("changed", { name: name ?? t("system"), date: format.dateTime(date, { dateStyle: "medium", timeStyle: "short" }) });

  return (
    <div className="grid gap-8">
      <div className="grid gap-6">
        <div className="grid gap-1.5 text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {zernioKey ? <Badge variant="success">{t("status.on")}</Badge> : <Badge variant="neutral">{t("status.off")}</Badge>}
            {zernioKey && <span className="font-medium">{t("zernio.keyLast4", { last4: zernioKey.last4 })}</span>}
          </div>
          {zernioKey && <p className="text-xs text-muted-foreground">{changed(zernioKey.updatedBy, zernioKey.updatedAt)}</p>}
        </div>

        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            startTransition(async () => {
              setKeyMessage({});
              const result = await runLong("saveZernioKey", key, own);
              setOwn("");
              if (!result.ok) return setKeyMessage({ error: errorText(result.error) });
              setKey("");
              setKeyMessage({
                success: t("zernio.saved"),
                webhook:
                  result.webhook === "set_up"
                    ? { ok: true, text: t("zernio.webhookSetUp") }
                    : { ok: false, text: t("zernio.webhookFailed", { reason: errorText(result.webhook) }) },
              });
              router.refresh();
            });
          }}
        >
          <Field
            id="zernio-key"
            type="password"
            label={t("zernio.fields.key")}
            help={t("zernio.keyHelp")}
            required
            maxLength={500}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            autoComplete="new-password"
          />
          <OwnPasswordField id="zernio-own-password" value={own} onChange={setOwn} />
          <div className="flex flex-wrap items-center gap-2">
            {/* With a key saved, the next step is connecting, so saving another key steps back to secondary. */}
            <Button type="submit" variant={zernioKey ? "secondary" : "default"} pending={pending}>
              {t("zernio.save")}
            </Button>
            {zernioKey && (
              <ConfirmRemove
                label={t("zernio.removeKey")}
                title={t("zernio.removeKeyTitle")}
                body={t("zernio.removeKeyBody")}
                confirm={t("zernio.removeKey")}
                disabled={busy}
                onConfirm={async () => {
                  const result = await runLong("removeZernioKey");
                  if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
                  setKeyMessage({});
                  setConnectMessage({});
                  toast({ title: t("zernio.keyRemoved") });
                  router.refresh();
                }}
              />
            )}
          </div>
          <FormMessage error={keyMessage.error} success={keyMessage.success} />
          {keyMessage.webhook && (
            <p role="status" className={keyMessage.webhook.ok ? "-mt-3 text-sm text-text-secondary" : "-mt-3 text-sm text-warning"}>
              {keyMessage.webhook.text}
            </p>
          )}
        </form>
      </div>

      {webhooks}

      <div className="grid gap-4">
        <h3 className="text-xs text-muted-foreground">{t("zernio.connectionsTitle")}</h3>
        {connections.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("zernio.noConnections")}</p>
        ) : (
          <ul className="grid gap-6">
            {connections.map((c) => (
              <li key={c.id} className="grid gap-3 text-sm">
                <div className="grid gap-1.5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <ConnectionStatus connection={c} />
                    <span className="min-w-0 font-medium">{c.label}</span>
                    <Badge variant="outline">{t(c.zernioMode === "personal" ? "zernio.modePersonal" : "zernio.modeBusiness")}</Badge>
                  </div>
                  <ConnectionProblem connection={c} />
                  <ul className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
                    <li>{t("accounts", { count: c.accounts })}</li>
                    <li>{changed(c.updatedBy, c.updatedAt)}</li>
                  </ul>
                </div>
                <LeadPages connection={c} />
                <div className="flex flex-wrap items-center gap-2">
                  {/* A personal login opens Meta's dialog again, where a missing Page can be granted. */}
                  {(c.status === "needs_reconnect" || (c.zernioMode === "personal" && c.leadPages?.some((p) => !p.readable))) && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      pending={connecting && connectingWith === c.id}
                      aria-label={t("zernio.reconnectFor", { label: c.label })}
                      onClick={() => connect(c.zernioMode === "personal" ? "personal" : "business", c.id)}
                    >
                      {t("zernio.reconnect")}
                    </Button>
                  )}
                  <RefreshAccountsButton size="sm" connectionId={c.id} label={c.label} disabled={busy || c.status !== "ok"} />
                  <ConfirmRemove
                    size="sm"
                    label={t("remove")}
                    ariaLabel={t("removeFor", { label: c.label })}
                    title={t("zernio.removeTitle", { label: c.label })}
                    body={t("zernio.removeBody")}
                    confirm={t("zernio.removeConfirm")}
                    disabled={busy}
                    onConfirm={async () => {
                      const result = await removeConnectionAction(c.id);
                      if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
                      toast({ title: t("zernio.removed", { label: c.label }) });
                    }}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={zernioKey ? "default" : "secondary"}
              disabled={!zernioKey || busy}
              pending={connecting && connectingWith === "business"}
              aria-describedby={zernioKey ? "zernio-connect-modes" : "zernio-connect-help"}
              onClick={() => connect("business")}
            >
              {t("zernio.connect")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={!zernioKey || busy}
              pending={connecting && connectingWith === "personal"}
              aria-describedby={zernioKey ? "zernio-connect-modes" : "zernio-connect-help"}
              onClick={() => connect("personal")}
            >
              {t("zernio.connectPersonal")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={!zernioKey || busy}
              pending={refreshing}
              onClick={() =>
                startRefresh(async () => {
                  const result = await runLong("refreshConnection");
                  if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
                  toast({ title: result.finished ? t("zernio.added", { count: result.finished }) : t("zernio.nothingNew") });
                  router.refresh();
                })
              }
            >
              {t("zernio.refreshAll")}
            </Button>
          </div>
          <FormMessage error={connectMessage.error} success={connectMessage.success} />
          {zernioKey ? (
            <p id="zernio-connect-modes" className="max-w-prose text-xs text-muted-foreground">
              {t("zernio.connectModes")}
            </p>
          ) : (
            <p id="zernio-connect-help" className="text-xs text-muted-foreground">
              {t("zernio.connectNeedsKey")}
            </p>
          )}
          <p className="max-w-prose text-xs text-muted-foreground">{t("zernio.leadsHint")}</p>
        </div>
      </div>
    </div>
  );
}

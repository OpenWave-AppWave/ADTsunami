"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { removeConnectionAction } from "./actions";
import { ConfirmRemove, ConnectionStatus, type ConnectionView, RefreshAccountsButton } from "./meta-form";
import { useErrorText } from "@/lib/error-text";

type KeyView = { last4: string; updatedAt: Date; updatedBy: string | null } | null;

/** The Pages a login's lead ads collect on; a Page the login was not granted brings no leads, and says how to fix it. */
function LeadPages({ connection }: { connection: ConnectionView }) {
  const t = useTranslations("integrations.zernio.leadPages");
  const pages = connection.leadPages ?? [];
  if (!pages.length) return null;
  return (
    <div className="grid gap-1.5 pt-1">
      <h4 className="text-xs font-medium text-muted-foreground">{t("title")}</h4>
      <ul className="grid gap-1">
        {pages.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{p.name || t("unnamed", { id: p.id })}</span>
            {p.campaign && <span className="text-xs text-muted-foreground">{t("campaign", { name: p.campaign })}</span>}
            <Badge variant={p.readable ? "success" : "warning"}>{p.readable ? t("readable") : t("notReadable")}</Badge>
          </li>
        ))}
      </ul>
      {pages.some((p) => !p.readable) && <p className="text-warning">{t(connection.zernioMode === "personal" ? "missingPersonal" : "missingBusiness")}</p>}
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
  // The result of the return from Zernio (?zernio=ok|<code>) until the next action here.
  // `webhook`: the second line after saving a key, the webhook set up or why not (the key is saved either way).
  const [message, setMessage] = useState<{ error?: string; success?: string; webhook?: { ok: boolean; text: string } }>(
    callback === null ? {} : callback === "ok" ? { success: t("zernio.callbackOk") } : { error: errorText(callback) },
  );
  const [pending, startTransition] = useLongTask();
  const [connecting, startConnect] = useLongTask();
  // Which button started the login (its spinner): business, personal or a connection's reconnect.
  const [connectingWith, setConnectingWith] = useState<string | null>(null);
  const connect = (mode: "business" | "personal", connectionId?: string) => {
    setConnectingWith(connectionId ?? mode);
    startConnect(async () => {
      setMessage({});
      const result = await runLong("startZernioConnect", mode, connectionId);
      if (!result.ok) return setMessage({ error: errorText(result.error) });
      window.location.assign(result.url);
    });
  };
  const [refreshing, startRefresh] = useLongTask();
  const busy = pending || connecting || refreshing;

  return (
    <div className="grid gap-5">
      <div className="grid gap-1.5 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium">{zernioKey ? t("zernio.keyLast4", { last4: zernioKey.last4 }) : t("zernio.noKey")}</span>
        </div>
        {zernioKey && (
          <p className="text-xs text-muted-foreground">
            {t("changed", { name: zernioKey.updatedBy ?? t("system"), date: format.dateTime(zernioKey.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
          </p>
        )}
      </div>

      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            setMessage({});
            const result = await runLong("saveZernioKey", key);
            if (!result.ok) return setMessage({ error: errorText(result.error) });
            setKey("");
            setMessage({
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
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" pending={pending}>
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
                setMessage({});
                toast({ title: t("zernio.keyRemoved") });
                router.refresh();
              }}
            />
          )}
        </div>
      </form>

      {webhooks}

      <div className="grid gap-3">
        <h3 className="text-sm font-semibold">{t("zernio.connectionsTitle")}</h3>
        {connections.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("zernio.noConnections")}</p>
        ) : (
          <ul className="grid gap-2">
            {connections.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3 text-sm">
                <div className="grid gap-1">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-medium">{c.label}</span>
                    <span className="rounded-sm border border-border px-1.5 py-0.5 text-xs text-muted-foreground">
                      {t(c.zernioMode === "personal" ? "zernio.modePersonal" : "zernio.modeBusiness")}
                    </span>
                    <ConnectionStatus connection={c} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t("accounts", { count: c.accounts })}
                    {" · "}
                    {t("changed", { name: c.updatedBy ?? t("system"), date: format.dateTime(c.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
                  </p>
                  <LeadPages connection={c} />
                </div>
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
                  <RefreshAccountsButton connectionId={c.id} label={c.label} disabled={busy || c.status !== "ok"} />
                  <ConfirmRemove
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
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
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
        {!zernioKey && (
          <p id="zernio-connect-help" className="text-xs text-muted-foreground">
            {t("zernio.connectNeedsKey")}
          </p>
        )}
        {zernioKey && (
          <p id="zernio-connect-modes" className="text-xs text-muted-foreground">
            {t("zernio.connectModes")}
          </p>
        )}
        <p className="text-xs text-muted-foreground">{t("zernio.leadsHint")}</p>
        <FormMessage error={message.error} success={message.success} />
        {message.webhook && (
          <p role="status" className={message.webhook.ok ? "text-sm text-success" : "text-sm text-warning"}>
            {message.webhook.text}
          </p>
        )}
      </div>
    </div>
  );
}

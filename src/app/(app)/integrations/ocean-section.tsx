"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CopyField } from "@/components/copy-field";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { PeerApp } from "@/db/schema";
import type { ConnectionRow } from "@/lib/connect/connections";
import type { FollowedStage } from "@/lib/connect/status";
import { useErrorText } from "@/lib/error-text";
import { APP_NAMES } from "@/lib/ocean-apps";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { createConnectionCodeAction } from "./actions";
import { ConfirmRemove } from "./meta-form";
import { StageMatch } from "./stage-match";

/** The other Ocean apps: each connected, with its state, or with the two ways to connect it. */
export function OceanSection({ apps, connections, stages }: { apps: readonly PeerApp[]; connections: ConnectionRow[]; stages: readonly FollowedStage[] }) {
  const t = useTranslations("integrations.ocean");
  return (
    <ul className="grid divide-y divide-border">
      {apps.map((app) => {
        const connection = connections.find((c) => c.app === app);
        return (
          <li key={app} className="py-5 first:pt-0">
            <section aria-labelledby={`ocean-${app}`} className="grid gap-4">
              <div className="grid gap-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h3 id={`ocean-${app}`} className="text-sm font-medium">
                    {APP_NAMES[app]}
                  </h3>
                  {connection ? <Badge variant={connection.lastError ? "warning" : "success"}>{t(connection.lastError ? "trouble" : "connected")}</Badge> : <Badge variant="neutral">{t("off")}</Badge>}
                </div>
                <p className="max-w-prose text-sm text-text-secondary">{t(`about.${app}`)}</p>
              </div>
              {connection ? <Connected name={APP_NAMES[app]} connection={connection} stages={stages} /> : <Connect app={app} name={APP_NAMES[app]} />}
            </section>
          </li>
        );
      })}
    </ul>
  );
}

function Connected({ name, connection, stages }: { name: string; connection: ConnectionRow; stages: readonly FollowedStage[] }) {
  const t = useTranslations("integrations.ocean");
  const format = useFormatter();
  const errorText = useErrorText("integrations.ocean");
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useLongTask();
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="grid gap-3">
      <div className="grid gap-1 text-sm">
        <span className="font-medium break-all">{connection.baseUrl}</span>
        <p className="text-xs text-muted-foreground">
          {t("since", { name: connection.connectedBy ?? "—", date: connection.activatedAt ? when(connection.activatedAt) : "—" })}
          {connection.lastSuccessAt && ` · ${t("lastSuccess", { date: when(connection.lastSuccessAt) })}`}
        </p>
        {connection.lastError && connection.lastErrorAt && <p className="text-text-secondary">{t("lastError", { date: when(connection.lastErrorAt), error: errorText(connection.lastError) })}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          pending={pending}
          aria-label={t("testNamed", { name })}
          onClick={() =>
            start(async () => {
              const result = await runLong("testAppConnection", connection.id);
              toast(result.ok ? { title: t("tested", { name }) } : { title: errorText(result.error), variant: "error" });
              router.refresh();
            })
          }
        >
          {t("test")}
        </Button>
        {connection.app === "hydrophone" && <StageMatch connectionId={connection.id} stages={stages} disabled={pending} />}
        <ConfirmRemove
          label={t("disconnect")}
          ariaLabel={t("disconnectNamed", { name })}
          title={t("disconnectTitle", { name })}
          body={t("disconnectBody", { name })}
          confirm={t("disconnect")}
          disabled={pending}
          onConfirm={async () => {
            const result = await runLong("disconnectApp", connection.id);
            toast(result.ok ? { title: t(result.told ? "disconnected" : "disconnectedAlone", { name }) } : { title: errorText(result.error), variant: "error" });
            router.refresh();
          }}
        />
      </div>
    </div>
  );
}

function Connect({ app, name }: { app: PeerApp; name: string }) {
  const t = useTranslations("integrations.ocean");
  const tTeam = useTranslations("team");
  const format = useFormatter();
  const errorText = useErrorText("integrations.ocean");
  const toast = useToast();
  const router = useRouter();
  const [made, setMade] = useState<{ code: string; address: string; for: string; expiresAt: Date } | null>(null);
  const [making, startMaking] = useLongTask();
  const [codeError, setCodeError] = useState<string>();
  const [address, setAddress] = useState("");
  const [own, setOwn] = useState("");
  const [code, setCode] = useState("");
  const [connecting, startConnecting] = useLongTask();
  const [error, setError] = useState<string>();
  return (
    <div className="grid gap-5">
      {/* Both ways need these: a code works only for the app at this address, and a session alone connects nothing. */}
      <Field id={`ocean-${app}-address`} label={t("theirAddress", { name })} type="url" inputMode="url" placeholder="https://" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} />
      <Field id={`ocean-${app}-own-password`} type="password" label={tTeam("ownPassword")} maxLength={1024} value={own} onChange={(e) => setOwn(e.target.value)} autoComplete="current-password" />
      <div className="grid gap-3">
        <p className="max-w-prose text-sm text-text-secondary">{t("give", { name })}</p>
        <div>
          <Button
            type="button"
            variant="secondary"
            pending={making}
            aria-label={`${t(made ? "makeAgain" : "make")}: ${name}`}
            onClick={() =>
              startMaking(async () => {
                setCodeError(undefined);
                const result = await createConnectionCodeAction(app, address, own);
                setOwn("");
                if (result.ok) setMade(result);
                else setCodeError(errorText(result.error));
              })
            }
          >
            {t(made ? "makeAgain" : "make")}
          </Button>
        </div>
        {made && (
          <div role="status" className="grid gap-3">
            <div className="grid gap-1.5">
              <span className="text-sm">{t("address")}</span>
              <CopyField value={made.address} label={t("addressNamed", { name })} />
            </div>
            <div className="grid gap-1.5">
              <span className="text-sm">{t("code")}</span>
              <CopyField value={made.code} label={t("codeNamed", { name })} />
            </div>
            <p className="text-xs text-muted-foreground">{t("codeUntil", { name, address: made.for, time: format.dateTime(made.expiresAt, { timeStyle: "short" }) })}</p>
          </div>
        )}
        <FormMessage error={codeError} />
      </div>
      <form
        noValidate
        aria-label={t("haveCode", { name })}
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          startConnecting(async () => {
            setError(undefined);
            const result = await runLong("connectApp", app, address, code, own);
            setOwn("");
            if (!result.ok) return setError(errorText(result.error));
            toast({ title: t("connectedNow", { name }) });
            router.refresh();
          });
        }}
      >
        <p className="text-sm font-medium">{t("haveCode", { name })}</p>
        <Field id={`ocean-${app}-code`} label={t("theirCode")} autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
        <div>
          <Button type="submit" pending={connecting} aria-label={t("connectNamed", { name })}>
            {t("connect")}
          </Button>
        </div>
        <FormMessage error={error} />
      </form>
    </div>
  );
}

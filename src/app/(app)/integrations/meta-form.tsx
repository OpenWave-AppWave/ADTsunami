"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { problemKey } from "@/app/(app)/accounts/problems";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { removeConnectionAction } from "./actions";

export type ConnectionView = {
  id: string;
  label: string;
  status: "ok" | "needs_reconnect";
  problem: string | null;
  appId: string | null;
  secretLast4: string | null;
  tokenExpiresAt: Date | null;
  updatedAt: Date;
  updatedBy: string | null;
  accounts: number;
  /** Native only: whether the token has the lead permissions (null until checked) and the Pages it reaches. */
  leadScopesOk: boolean | null;
  leadPages: { id: string; name: string; readable: boolean }[] | null;
  /** Native only (feature 014): whether the token holds ads_management, so campaigns may be changed. */
  canWrite: boolean | null;
  /** Zernio only: a business login or a person's ad accounts. */
  zernioMode?: "business" | "personal" | null;
};

/** Native leads: the permissions the token lacks, or the Pages it can and cannot read leads from (FR-012). */
function LeadAccess({ connection, leadScopes }: { connection: ConnectionView; leadScopes: readonly string[] }) {
  const t = useTranslations("integrations.meta.leads");
  const pages = connection.leadPages ?? [];
  return (
    <div className="grid gap-2 border-t border-border pt-3">
      <h4 className="font-medium">{t("title")}</h4>
      {connection.leadScopesOk === null ? (
        <p className="text-text-secondary">{t("unknown")}</p>
      ) : !connection.leadScopesOk ? (
        <p className="text-warning">{t("missing", { scopes: leadScopes.join(", ") })}</p>
      ) : (
        <>
          <p className="text-text-secondary">{t("ok")}</p>
          {pages.length === 0 ? (
            <p className="text-warning">{t("noPages")}</p>
          ) : (
            <div className="grid gap-1.5">
              <h5 className="text-xs font-medium text-muted-foreground">{t("pagesTitle")}</h5>
              <ul className="grid gap-1.5">
                {pages.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>{p.name}</span>
                    <Badge variant={p.readable ? "success" : "warning"}>{p.readable ? t("readable") : t("notReadable")}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** An error code as a sentence; unknown codes get the generic one. */
export function useErrorText() {
  const t = useTranslations();
  // An unknown code (a new answer from Meta or Zernio) stays visible next to the generic text, so it can be reported.
  return (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : /^[a-z0-9_]{1,80}$/.test(code) ? `${t("errors.generic")} (${code})` : t("errors.generic"));
}

/** Working / Needs reconnect (with the translated reason) for one connection. */
export function ConnectionStatus({ connection }: { connection: Pick<ConnectionView, "status" | "problem"> }) {
  const t = useTranslations();
  if (connection.status === "ok") return <Badge variant="success">{t("integrations.status.ok")}</Badge>;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Badge variant="danger">{t("integrations.status.needs_reconnect")}</Badge>
      <span className="text-sm text-text-secondary">{t(problemKey(connection.problem, t.has))}</span>
    </span>
  );
}

/** A destructive action behind a confirmation dialog. */
export function ConfirmRemove({
  label,
  ariaLabel,
  title,
  body,
  confirm,
  disabled,
  onConfirm,
}: {
  label: string;
  ariaLabel?: string;
  title: string;
  body: ReactNode;
  confirm: string;
  disabled?: boolean;
  onConfirm: () => Promise<void>;
}) {
  const t = useTranslations("common");
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useLongTask();
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" className="text-destructive" disabled={disabled} aria-label={ariaLabel}>
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              startTransition(async () => {
                await onConfirm();
                setOpen(false);
              });
            }}
          >
            {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** "Refresh accounts" for one connection: lists its ad accounts now. */
export function RefreshAccountsButton({ connectionId, label, disabled }: { connectionId: string; label?: string; disabled?: boolean }) {
  const t = useTranslations("integrations");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [pending, startTransition] = useLongTask();
  return (
    <Button
      type="button"
      variant="secondary"
      pending={pending}
      disabled={disabled}
      aria-label={label ? t("refreshAccountsFor", { label }) : undefined}
      onClick={() =>
        startTransition(async () => {
          const result = await runLong("refreshConnection", connectionId);
          if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
          toast({ title: t("refreshed") });
          router.refresh();
        })
      }
    >
      {t("refreshAccounts")}
    </Button>
  );
}

/** The team's native Meta connection: setup guide, status, and the app ID / secret / token form. */
export function MetaForm({ saved, expiresSoon, leadScopes }: { saved: ConnectionView | null; expiresSoon: boolean; leadScopes: readonly string[] }) {
  const t = useTranslations("integrations");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const [values, setValues] = useState({ appId: saved?.appId ?? "", appSecret: "", token: "" });
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useLongTask();
  const set = (key: keyof typeof values) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });
  const date = (value: Date) => format.dateTime(value, { dateStyle: "medium" });
  const keep = Boolean(saved) && values.appId.trim() === saved?.appId;

  return (
    <div className="grid gap-5">
      <div className="grid gap-2">
        <h3 className="text-sm font-semibold">{t("meta.guideTitle")}</h3>
        <ol className="grid list-decimal gap-1 pl-5 text-sm text-text-secondary">
          <li>{t("meta.guide.app")}</li>
          <li>{t("meta.guide.user")}</li>
          <li>{t("meta.guide.token")}</li>
          <li>{t("meta.guide.secret")}</li>
          <li>{t("meta.guide.leads")}</li>
        </ol>
      </div>

      {saved ? (
        <div className="grid gap-1.5 rounded-md border border-border p-4 text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium">{saved.label}</span>
            <ConnectionStatus connection={saved} />
          </div>
          <p className="text-text-secondary">
            {t("meta.token", { last4: saved.secretLast4 ?? "" })}
            {" · "}
            {saved.tokenExpiresAt ? (
              <span className={expiresSoon ? "font-medium text-warning" : undefined}>
                {t(expiresSoon ? "meta.expiresSoon" : "meta.expires", { date: date(saved.tokenExpiresAt) })}
              </span>
            ) : (
              t("meta.noExpiry")
            )}
            {" · "}
            {t("accounts", { count: saved.accounts })}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("changed", { name: saved.updatedBy ?? t("system"), date: format.dateTime(saved.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
          </p>
          <div className="grid gap-2 border-t border-border pt-3">
            <h4 className="font-medium">{t("meta.changes.title")}</h4>
            <p className={saved.canWrite ? "text-text-secondary" : "text-warning"}>{t(saved.canWrite ? "meta.changes.ok" : "meta.changes.readOnly")}</p>
          </div>
          <LeadAccess connection={saved} leadScopes={leadScopes} />
        </div>
      ) : (
        <p className="text-sm text-text-secondary">{t("status.off")}</p>
      )}

      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            setMessage({});
            const result = await runLong("saveNativeConnection", values);
            if (!result.ok) return setMessage({ error: errorText(result.error) });
            setValues({ ...values, appSecret: "", token: "" });
            setMessage({ success: t("meta.saved", { count: result.accounts }) });
            router.refresh();
          });
        }}
      >
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Field id="meta-app-id" label={t("meta.fields.appId")} required inputMode="numeric" maxLength={32} value={values.appId} onChange={set("appId")} autoComplete="off" />
          <Field
            id="meta-app-secret"
            type="password"
            label={t("meta.fields.appSecret")}
            help={keep ? t("meta.keepSecret") : undefined}
            required={!keep}
            maxLength={32}
            value={values.appSecret}
            onChange={set("appSecret")}
            autoComplete="new-password"
          />
        </div>
        <Field
          id="meta-token"
          type="password"
          label={t("meta.fields.token")}
          help={keep ? t("meta.keepToken") : t("meta.tokenHelp")}
          required={!keep}
          maxLength={1000}
          value={values.token}
          onChange={set("token")}
          autoComplete="new-password"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" pending={pending}>
            {t("meta.save")}
          </Button>
          {saved && (
            <>
              <RefreshAccountsButton connectionId={saved.id} disabled={pending || saved.status !== "ok"} />
              <ConfirmRemove
                label={t("remove")}
                title={t("meta.removeTitle")}
                body={t("meta.removeBody")}
                confirm={t("meta.removeConfirm")}
                disabled={pending}
                onConfirm={async () => {
                  const result = await removeConnectionAction(saved.id);
                  if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
                  setValues({ appId: "", appSecret: "", token: "" });
                  setMessage({});
                  toast({ title: t("meta.removed") });
                }}
              />
            </>
          )}
        </div>
        <FormMessage error={message.error} success={message.success} />
      </form>
    </div>
  );
}

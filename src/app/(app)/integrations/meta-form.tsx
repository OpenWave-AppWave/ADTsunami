"use client";

import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { problemKey } from "@/app/(app)/accounts/problems";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { OwnPasswordField } from "@/components/own-password-field";
import { Replaceable } from "@/components/replaceable";
import { useToast } from "@/components/toast";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useErrorText } from "@/lib/error-text";
import { removeConnectionAction } from "./actions";
import type { ReplaceableForm } from "./key-form";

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
  /** How many of them the team follows. */
  tracked: number;
  /** Native only: whether the token has the lead permissions (null until checked). Both: the Pages leads come from. */
  leadScopesOk: boolean | null;
  leadPages: { id: string; name: string; readable: boolean; campaign?: string | null }[] | null;
  /** Native only (feature 014): whether the token holds ads_management, so campaigns may be changed. */
  canWrite: boolean | null;
  /** Zernio only: a business login or a person's ad accounts. */
  zernioMode?: "business" | "personal" | null;
};

/** Native leads: the permissions the token lacks, or the Pages it can and cannot read leads from (FR-012). */
function LeadAccess({ connection, leadScopes }: { connection: ConnectionView; leadScopes: readonly string[] }) {
  const t = useTranslations("integrations.meta.leads");
  const pages = connection.leadPages;
  return (
    <div className="grid gap-1.5 text-sm">
      <h4 className="text-xs text-muted-foreground">{t("title")}</h4>
      {connection.leadScopesOk === null ? (
        <p className="max-w-prose text-text-secondary">{t("unknown")}</p>
      ) : !connection.leadScopesOk ? (
        <p className="max-w-prose text-warning">{t("missing", { scopes: leadScopes.join(", ") })}</p>
      ) : (
        <>
          <p className="text-text-secondary">{t("ok")}</p>
          {pages === null ? (
            <p role="status" className="max-w-prose text-text-secondary">
              {t("checkingPages")}
            </p>
          ) : pages.length === 0 ? (
            <p className="max-w-prose text-warning">{t("noPages")}</p>
          ) : (
            <ul aria-label={t("pagesTitle")} className="mt-1 grid gap-1.5">
              {pages.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0">{p.name}</span>
                  <Badge variant={p.readable ? "success" : "warning"}>{p.readable ? t("readable") : t("notReadable")}</Badge>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/** The next step after connecting, until an account of the connection is followed: without one nothing is read. */
export function PickAccounts({ connection }: { connection: Pick<ConnectionView, "accounts" | "tracked"> }) {
  const t = useTranslations("integrations.pickAccounts");
  if (connection.accounts === 0 || connection.tracked > 0) return null;
  return (
    <div className="grid justify-items-start gap-2 text-sm">
      <p className="max-w-prose text-text-secondary">{t("body")}</p>
      <Link href="/accounts" className={buttonVariants()}>
        {t("action")}
      </Link>
    </div>
  );
}

/** Working / Needs reconnect for one connection; the reason, when there is one, is `ConnectionProblem`. */
export function ConnectionStatus({ connection }: { connection: Pick<ConnectionView, "status"> }) {
  const t = useTranslations("integrations.status");
  return connection.status === "ok" ? <Badge variant="success">{t("ok")}</Badge> : <Badge variant="danger">{t("needs_reconnect")}</Badge>;
}

/** Why a connection needs reconnecting, in the words of the provider error it last hit. */
export function ConnectionProblem({ connection }: { connection: Pick<ConnectionView, "status" | "problem"> }) {
  const t = useTranslations();
  if (connection.status === "ok") return null;
  return <p className="max-w-prose text-sm text-text-secondary">{t(problemKey(connection.problem, t.has))}</p>;
}

/** What a dialog asks before something is removed; `cancel` is the button that has the focus. */
export function RemoveQuestion({ title, body, confirm, instead, pending, cancel, onConfirm }: { title: string; body: ReactNode; confirm: string; /** Something milder that does as well, such as switching off. */ instead?: { label: string; onPress: () => void }; pending: boolean; cancel: ReactNode; onConfirm: () => void }) {
  // Which of the two was pressed: that one shows the progress.
  const [milder, setMilder] = useState(false);
  const press = (instead: boolean, go: () => void) => () => {
    setMilder(instead);
    go();
  };
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle className="[overflow-wrap:anywhere]">{title}</AlertDialogTitle>
        <AlertDialogDescription>{body}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        {cancel}
        {instead && (
          <Button type="button" variant="secondary" pending={pending && milder} disabled={pending && !milder} onClick={press(true, instead.onPress)}>
            {instead.label}
          </Button>
        )}
        <Button type="button" variant="destructive" pending={pending && !milder} disabled={pending && milder} onClick={press(false, onConfirm)}>
          {confirm}
        </Button>
      </AlertDialogFooter>
    </>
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
  size,
  instead,
  onConfirm,
}: {
  label: string;
  ariaLabel?: string;
  title: string;
  body: ReactNode;
  confirm: string;
  disabled?: boolean;
  /** `sm` in a list row, beside the row's other small actions. */
  size?: "default" | "sm";
  instead?: { label: string; onPress: () => Promise<void> };
  onConfirm: () => Promise<void>;
}) {
  const t = useTranslations("common");
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useLongTask();
  // While it fades out the buttons are still there, perhaps with another one moved to the same place.
  const press = (task: () => Promise<void>) => () =>
    open &&
    startTransition(async () => {
      await task();
      setOpen(false);
    });
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="destructive-ghost" size={size} disabled={disabled} aria-label={ariaLabel}>
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <RemoveQuestion
          title={title}
          body={body}
          confirm={confirm}
          instead={instead && { label: instead.label, onPress: press(instead.onPress) }}
          pending={pending}
          cancel={<AlertDialogCancel disabled={pending}>{t("cancel")}</AlertDialogCancel>}
          onConfirm={press(onConfirm)}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** "Refresh accounts" for one connection: lists its ad accounts now. */
export function RefreshAccountsButton({ connectionId, label, disabled, size }: { connectionId: string; label?: string; disabled?: boolean; size?: "default" | "sm" }) {
  const t = useTranslations("integrations");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [pending, startTransition] = useLongTask();
  return (
    <Button
      type="button"
      variant="secondary"
      size={size}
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

/** The team's native Meta connection: its status and what the token can do; the setup guide and the fields while there is none, or behind "Change". */
export function MetaSection({ saved, expiresSoon, leadScopes }: { saved: ConnectionView | null; expiresSoon: boolean; leadScopes: readonly string[] }) {
  const t = useTranslations("integrations");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const date = (value: Date) => format.dateTime(value, { dateStyle: "medium" });

  return (
    <div className="grid gap-5">
      {saved && (
        <>
          <div className="grid gap-1.5 text-sm">
            <p className="font-medium">{saved.label}</p>
            <ConnectionProblem connection={saved} />
            {/* Separate facts, spaced apart (no middot chain): the token, when it expires, what it reaches. */}
            <ul className="flex flex-wrap gap-x-6 gap-y-1 text-text-secondary">
              <li>{t("meta.token", { last4: saved.secretLast4 ?? "" })}</li>
              <li className={expiresSoon ? "font-medium text-warning" : undefined}>
                {saved.tokenExpiresAt ? t(expiresSoon ? "meta.expiresSoon" : "meta.expires", { date: date(saved.tokenExpiresAt) }) : t("meta.noExpiry")}
              </li>
              <li>{t("accounts", { count: saved.accounts })}</li>
            </ul>
            <p className="text-xs text-muted-foreground">
              {t("changed", { name: saved.updatedBy ?? t("system"), date: format.dateTime(saved.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
            </p>
          </div>
          <div className="grid gap-1.5 text-sm">
            <h4 className="text-xs text-muted-foreground">{t("meta.changes.title")}</h4>
            <p className={saved.canWrite ? "max-w-prose text-text-secondary" : "max-w-prose text-warning"}>{t(saved.canWrite ? "meta.changes.ok" : "meta.changes.readOnly")}</p>
          </div>
          <LeadAccess connection={saved} leadScopes={leadScopes} />
          <PickAccounts connection={saved} />
        </>
      )}
      <Replaceable
        name={t("meta.title")}
        saved={Boolean(saved)}
        attention={saved?.status === "needs_reconnect"}
        actions={
          saved && (
            <>
              <RefreshAccountsButton connectionId={saved.id} disabled={saved.status !== "ok"} />
              <ConfirmRemove
                label={t("remove")}
                title={t("meta.removeTitle")}
                body={t("meta.removeBody")}
                confirm={t("meta.removeConfirm")}
                onConfirm={async () => {
                  const result = await removeConnectionAction(saved.id);
                  if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
                  toast({ title: t("meta.removed") });
                }}
              />
            </>
          )
        }
      >
        {(form) => <MetaForm savedAppId={saved?.appId ?? null} done={form.done} cancel={form.cancel} />}
      </Replaceable>
    </div>
  );
}

/** App ID, secret and token, with the guide to getting them. */
function MetaForm({ savedAppId, done, cancel }: { savedAppId: string | null } & ReplaceableForm) {
  const t = useTranslations("integrations");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [values, setValues] = useState({ appId: savedAppId ?? "", appSecret: "", token: "" });
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useLongTask();
  const set = (key: keyof typeof values) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });
  const keep = savedAppId !== null && values.appId.trim() === savedAppId;

  return (
    <div className="grid max-w-3xl gap-5">
      {/* Open until a connection exists; afterwards one click away, for the day the token is replaced. */}
      <details open={savedAppId === null || undefined}>
        <summary className="w-fit cursor-pointer text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">{t("meta.guideTitle")}</summary>
        <ol className="mt-2 grid max-w-prose list-decimal gap-1.5 pl-5 text-sm text-text-secondary marker:text-muted-foreground">
          <li>{t("meta.guide.app")}</li>
          <li>{t("meta.guide.user")}</li>
          <li>{t("meta.guide.token")}</li>
          <li>{t("meta.guide.secret")}</li>
          <li>{t("meta.guide.leads")}</li>
        </ol>
      </details>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            setError(undefined);
            const result = await runLong("saveNativeConnection", values, own);
            setOwn("");
            if (!result.ok) return setError(errorText(result.error));
            toast({ title: t("meta.saved", { count: result.accounts }) });
            router.refresh();
            done();
          });
        }}
      >
        <div className="grid items-start gap-4 @2xl/main:grid-cols-2">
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
        <OwnPasswordField id="meta-own-password" value={own} onChange={setOwn} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" pending={pending}>
            {t("meta.save")}
          </Button>
          {cancel(pending)}
        </div>
        <FormMessage error={error} />
      </form>
    </div>
  );
}

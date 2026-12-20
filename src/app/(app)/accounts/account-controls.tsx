"use client";

import { History, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useOptimistic, useTransition } from "react";
import { NativeSelect } from "@/components/native-select";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { ConfirmRemove } from "../integrations/meta-form";
import { removeAdAccountAction, requestBackfillAction, requestRefreshAction, restoreAdAccountAction, setSourceAction, setTrackedAction } from "./actions";

function useRun() {
  const errorText = useErrorText();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const run = (work: () => Promise<{ ok: boolean; error?: string }>, success?: string) =>
    startTransition(async () => {
      const result = await work();
      if (!result.ok) toast({ title: errorText(result.error ?? "generic"), variant: "error" });
      else if (success) toast({ title: success });
    });
  return [pending, run] as const;
}

/** The Track checkbox of one account; its label names the account for screen readers. */
export function TrackSwitch({ id, name, tracked }: { id: string; name: string; tracked: boolean }) {
  const t = useTranslations("accounts");
  const [pending, run] = useRun();
  const [on, setOn] = useOptimistic(tracked);
  return (
    <label className="inline-flex cursor-pointer items-center p-1">
      <input
        type="checkbox"
        className="size-4 accent-[var(--brand-ink)]"
        checked={on}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.checked;
          run(async () => {
            setOn(next);
            return setTrackedAction(id, next);
          }, next ? t("tracked", { name }) : t("untracked", { name }));
        }}
      />
      <span className="sr-only">{t("trackLabel", { name })}</span>
    </label>
  );
}

/** Which connection supplies an account's data, when more than one reaches it. */
export function SourceSelect({ id, name, value, options }: { id: string; name: string; value: string | null; options: { id: string; label: string }[] }) {
  const t = useTranslations("accounts");
  const [pending, run] = useRun();
  const [current, setCurrent] = useOptimistic(value ?? "");
  const selectId = `source-${id}`;
  return (
    <>
      <label htmlFor={selectId} className="sr-only">
        {t("sourceFor", { name })}
      </label>
      <NativeSelect
        id={selectId}
        className="h-8 max-w-48"
        value={current}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.value;
          run(async () => {
            setCurrent(next);
            return setSourceAction(id, next);
          }, t("sourceChanged", { name }));
        }}
      >
        {!value && <option value="">{t("noSource")}</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </NativeSelect>
    </>
  );
}

/** Asks for a fresh sync of one account. */
export function RefreshButton({ id }: { id: string }) {
  const t = useTranslations("adAccount");
  const [pending, run] = useRun();
  return (
    <Button type="button" variant="secondary" pending={pending} onClick={() => run(() => requestRefreshAction(id), t("refreshRequested"))}>
      {!pending && <RefreshCw aria-hidden />}
      {t("refresh")}
    </Button>
  );
}

/** Asks the worker to fetch older data of one account (feature 020). */
export function BackfillButton({ id, again }: { id: string; again: boolean }) {
  const t = useTranslations("adAccount.backfill");
  const [pending, run] = useRun();
  return (
    <Button type="button" variant="secondary" size="sm" pending={pending} onClick={() => run(() => requestBackfillAction(id), t("requested"))}>
      {!pending && <History aria-hidden />}
      {again ? t("again") : t("request")}
    </Button>
  );
}

/** Starts tracking one account (its page, when it is not tracked yet). */
export function TrackButton({ id, name }: { id: string; name: string }) {
  const t = useTranslations("accounts");
  const [pending, run] = useRun();
  return (
    <Button type="button" pending={pending} onClick={() => run(() => setTrackedAction(id, true), t("tracked", { name }))}>
      {t("track")}
    </Button>
  );
}

/** Removes an account from ADTsunami after a confirmation (its results go, its leads stay; it can be restored). */
export function RemoveAccount({ id, name }: { id: string; name: string }) {
  const t = useTranslations("accounts");
  const errorText = useErrorText();
  const toast = useToast();
  return (
    <ConfirmRemove
      label={t("remove")}
      ariaLabel={t("removeFor", { name })}
      title={t("removeTitle", { name })}
      body={t("removeBody")}
      confirm={t("removeConfirm")}
      onConfirm={async () => {
        const result = await removeAdAccountAction(id);
        if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
        toast({ title: t("removed", { name }) });
      }}
    />
  );
}

export function RestoreAccount({ id, name }: { id: string; name: string }) {
  const t = useTranslations("accounts");
  const [pending, run] = useRun();
  return (
    <Button type="button" variant="secondary" size="sm" disabled={pending} aria-label={t("restoreFor", { name })} onClick={() => run(() => restoreAdAccountAction(id), t("restored", { name }))}>
      {t("restore")}
    </Button>
  );
}

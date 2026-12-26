"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Field } from "@/components/field";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Radio } from "@/components/ui/checkbox";
import { sameName, strayName } from "@/lib/ad-change-text";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { ChangeControls } from "./change-controls";
import type { ObjectDialogProps } from "./object-menu";
import { Refusal, type Refused } from "./refusal";
import { unanswered, usePreview } from "./use-preview";

/** Archives or deletes a campaign, an ad set or an ad (feature 022): what goes with it, what stays, and its name typed in. One that is switched on is paused from here first. */
export function RemoveDialog({ type, id, name, accountId, currency, open, onClose, opener, ownPage }: ObjectDialogProps & { /** Opened on the object's own page, which has nothing left to show afterwards. */ ownPage: boolean }) {
  const t = useTranslations("adActions.remove");
  const common = useTranslations("common");
  const controls = useTranslations("changes.controls");
  const errorText = useErrorText("adActions");
  const toast = useToast();
  const router = useRouter();
  const [preview, again] = usePreview("previewRemove", type, id);
  const [choice, setChoice] = useState<"archived" | "deleted">("archived");
  const [typed, setTyped] = useState("");
  const [refused, setRefused] = useState<Refused | null>(null);
  const [pending, start] = useLongTask();
  const removed = useRef(false);
  const paused = useRef(false);

  const ready = preview?.ok ? preview : null;
  const how = ready?.canArchive ? choice : "deleted";
  const shownName = ready?.name ?? name;
  const confirmable = ready !== null && sameName(typed, ready.name);
  const closing = preview !== null && !preview.ok;
  const active = closing && preview.error === "remove_active";

  const close = () => {
    onClose();
    // Not before: the row this dialog hangs on may leave the list with its new state.
    if (paused.current) router.refresh();
  };
  const confirm = () =>
    start(async () => {
      if (!ready) return;
      setRefused(null);
      const result = await runLong("applyRemove", { key: ready.key, type, id, how, confirmName: typed });
      if (result.ok) {
        removed.current = true;
        toast({ title: t("done", { how, name: ready.name }) });
        onClose();
        if (ownPage) router.push(`/campaigns?${new URLSearchParams({ account: accountId })}`);
        else router.refresh();
        return;
      }
      setRefused(result);
      if (!unanswered(result.error)) again();
    });

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !pending && close()}>
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          // The row and its menu are about to go.
          (removed.current ? document.getElementById("main") : opener)?.focus();
        }}
      >
        <form
          className="grid min-w-0 gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (confirmable && !pending) confirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("title", { name: shownName })}</AlertDialogTitle>
            <AlertDialogDescription>{active ? t("pauseFirst", { type }) : t("description")}</AlertDialogDescription>
          </AlertDialogHeader>
          {ready && (
            <>
              <ul className="grid gap-1.5 text-sm">
                {type !== "ad" && <li>{t("goes", { type, adsets: ready.adsets, ads: ready.ads })}</li>}
                <li>{t("stays", { leads: ready.leads })}</li>
              </ul>
              {ready.canArchive ? (
                <fieldset className="grid gap-3" disabled={pending}>
                  <legend className="mb-2 text-sm font-medium">{t("choice")}</legend>
                  {(["archived", "deleted"] as const).map((value) => (
                    <label key={value} className="flex cursor-pointer items-start gap-3 text-sm">
                      <Radio name={`remove-${id}`} className="mt-0.5" checked={how === value} onChange={() => setChoice(value)} />
                      <span className="grid gap-0.5">
                        {t(`options.${value}`)}
                        <span className="text-xs text-muted-foreground">{t(`optionHelp.${value}`)}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              ) : (
                <div className="grid gap-1.5 text-sm text-text-secondary">
                  {type === "ad" && <p>{t("emptied")}</p>}
                  <p>{t("noArchive")}</p>
                </div>
              )}
            </>
          )}
          {!closing && <Field id={`remove-name-${id}`} label={t("confirmName", { name: shownName })} autoComplete="off" maxLength={500} value={typed} error={strayName(typed, shownName) ? errorText("name_mismatch") : undefined} disabled={pending} onChange={(e) => setTyped(e.target.value)} />}
          <TideProgress active={preview === null || pending} label={pending ? t("removing", { how }) : t("reading")} />
          <Refusal refused={active ? null : (refused ?? (preview && !preview.ok ? preview : null))} />
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {closing ? common("close") : common("cancel")}
            </AlertDialogCancel>
            {active && (
              <ChangeControls
                type={type}
                id={id}
                name={name}
                currency={currency}
                status="active"
                budget={null}
                onChanged={() => {
                  paused.current = true;
                  setRefused(null);
                  again();
                }}
              >
                {(show) => (
                  <Button type="button" onClick={(e) => show("status", e.currentTarget)}>
                    {controls("pause")}
                  </Button>
                )}
              </ChangeControls>
            )}
            {!closing && (
              <Button type="submit" variant="destructive" pending={pending} disabled={!confirmable}>
                {t("confirm", { how, type })}
              </Button>
            )}
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

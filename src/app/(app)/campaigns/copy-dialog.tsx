"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { adsManagerUrl } from "@/lib/ad-publish-plan";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import type { ObjectDialogProps } from "./object-menu";
import { Refusal, type Refused } from "./refusal";
import { unanswered, usePreview } from "./use-preview";

const MAX_NAME = 200;
/** After these something exists at Meta or still may, so the dialog does not offer to copy again. */
const FINAL = ["copy_incomplete", "copy_not_named", "copy_not_paused", "copy_unchecked", "copy_unknown", "copy_running", "change_in_progress"];

/** Duplicates a campaign, an ad set or an ad (feature 022): its name, what comes along, and that the copy starts paused. */
export function CopyDialog({ type, id, name, accountId, open, onClose, opener }: ObjectDialogProps) {
  const t = useTranslations("adActions.copy");
  const common = useTranslations("common");
  const page = useTranslations("publish.result");
  const toast = useToast();
  const router = useRouter();
  const [preview, again] = usePreview("previewCopy", type, id);
  const [typed, setTyped] = useState<string | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [made, setMade] = useState<{ made: number; of: number | null } | null>(null);
  // Zernio made it switched on and it was paused at once.
  const [wasOn, setWasOn] = useState(false);
  /** A copy somebody has to look at in Meta. */
  const [toCheck, setToCheck] = useState<string | null>(null);
  const [pending, start] = useLongTask();

  const ready = preview?.ok ? preview : null;
  const source = ready?.name ?? name;
  const copyName = typed ?? t("defaultName", { name: source.slice(0, MAX_NAME - 20).trimEnd() });
  const problem = refused ?? (preview && !preview.ok ? preview : null);
  const over = made !== null || wasOn || (problem !== null && FINAL.includes(problem.error));
  const closing = over || (preview !== null && !preview.ok);

  const close = () => {
    onClose();
    if (over) router.refresh();
  };
  const confirm = () =>
    start(async () => {
      if (!ready) return;
      setRefused(null);
      const result = await runLong("applyCopy", { key: ready.key, type, id, name: copyName.trim() });
      if (result.ok && result.wasOn) return setWasOn(true);
      if (result.ok && result.made >= result.of) {
        toast({ title: t("done", { name: copyName.trim(), type }) });
        onClose();
        router.refresh();
        return;
      }
      if (result.ok) return setMade({ made: result.made, of: result.of });
      setRefused(result);
      if ((result.error === "copy_unchecked" || result.error === "copy_not_paused") && "id" in result && result.id) setToCheck(result.id);
      if (result.error === "copy_incomplete" && "made" in result && result.made) setMade({ made: result.made, of: null });
      // The key was used up; the next try needs its own.
      if (!FINAL.includes(result.error) && !unanswered(result.error)) again();
    });

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !pending && close()}>
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener?.focus();
        }}
      >
        <form
          className="grid min-w-0 gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !over && copyName.trim() && !pending) confirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("title", { name: source })}</AlertDialogTitle>
            <AlertDialogDescription>{t("paused", { type })}</AlertDialogDescription>
          </AlertDialogHeader>
          {ready && !over && type !== "ad" && <p className="text-sm">{t("contents", { type, adsets: ready.adsets, ads: ready.ads })}</p>}
          {!closing && <Field id={`copy-name-${id}`} label={t("name")} autoComplete="off" maxLength={MAX_NAME} required value={copyName} disabled={pending} onChange={(e) => setTyped(e.target.value)} />}
          <TideProgress active={preview === null || pending} label={t(pending ? "copying" : "reading")} expect={t(pending ? "copyingExpect" : "readingExpect")} />
          <Refusal refused={problem} />
          {toCheck && (
            <a href={adsManagerUrl(accountId, type, toCheck)} target="_blank" rel="noopener noreferrer" className="w-fit text-sm underline underline-offset-4">
              {page("openAdsManager")}
              <span className="sr-only"> {page("opensNewTab")}</span>
            </a>
          )}
          {wasOn && (
            <p role="status" className="text-sm text-warning">
              {t("wasOn", { name: copyName.trim() })}
            </p>
          )}
          {made && (
            <p role="status" className="text-sm">
              {made.of === null ? t("madeSome", { made: made.made }) : t("madeOf", { made: made.made, of: made.of })}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {closing ? common("close") : common("cancel")}
            </AlertDialogCancel>
            {over ? (
              <Link href={`/campaigns?${new URLSearchParams({ account: accountId, level: type, q: problem?.error === "copy_not_named" ? source : copyName.trim() })}`} onClick={onClose} className={buttonVariants()}>
                {t("show")}
              </Link>
            ) : (
              !closing && (
                <Button type="submit" pending={pending} disabled={!ready || !copyName.trim()}>
                  {t("confirm", { type })}
                </Button>
              )
            )}
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

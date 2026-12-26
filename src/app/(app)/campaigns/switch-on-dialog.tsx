"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { budgetsInWords, spendingText } from "@/lib/ad-change-text";
// Types only: the server modules stay out of the browser bundle.
import type { SwitchOnPreview, SwitchOnResult, SwitchOnStep } from "@/lib/ad-switch-on";
import { adsManagerUrl } from "@/lib/ads-manager-url";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import type { ObjectDialogProps } from "./object-menu";
import { MetaSays } from "./refusal";
import { unanswered, usePreview } from "./use-preview";

// The same key may be sent again: the run is still going, or nobody knows whether it began.
const sameAgain = (error: string) => unanswered(error) || error === "change_in_progress" || error === "rate_limited";
const TONE = { on: "text-success", unsure: "text-warning", failed: "text-destructive", left: "text-text-secondary" } as const;

/** Switches an ad on with the ad set and the campaign that hold it back (feature 032): one live preview, one confirmation. */
export function SwitchOnDialog({ type, id, name, accountId, open, onClose, opener }: ObjectDialogProps) {
  const t = useTranslations("switchOn");
  const common = useTranslations("common");
  const errorText = useErrorText("switchOn");
  const toast = useToast();
  const router = useRouter();
  const [preview, readAgain] = usePreview("previewSwitchOn", type, id);
  const [result, setResult] = useState<SwitchOnResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Something was sent, so the page behind may show what is no longer so.
  const [sent, setSent] = useState(false);
  const [pending, start] = useLongTask();

  const ready = preview?.ok ? preview : null;
  const missing = ready?.levels.filter((l) => !l.on) ?? [];
  const spent = error !== null && !sameAgain(error);
  const problem = error ?? (preview && !preview.ok ? preview.error : null);
  // The water outlasts what it waits for by a moment, and keeps its words.
  const switching = pending || result !== null || error !== null;
  const confirmable = missing.length > 0 && !spent;
  const again = () => {
    setResult(null);
    setError(null);
    readAgain();
  };
  const close = () => {
    onClose();
    if (sent) router.refresh();
  };
  const confirm = () =>
    start(async () => {
      if (!ready) return;
      setError(null);
      setSent(true);
      const answer = await runLong("applySwitchOn", { key: ready.key, id });
      if (!answer.ok) return setError(answer.error);
      if (answer.runs !== "yes" || answer.steps.some((s) => s.state !== "on")) return setResult(answer);
      const held = [...new Set([...ready.heldBy, ...answer.heldBy])].map((hold) => t(`held.${hold as "ended"}`));
      toast({ title: [t("done", { names: answer.steps.map((s) => `${t(`levels.${s.type}`)} „${s.name}”`).join(", ") }), ...held].join(" ") });
      onClose();
      router.refresh();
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
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{t(result ? "resultTitle" : "title", { name })}</AlertDialogTitle>
          <AlertDialogDescription>{result ? t("resultIntro") : t("intro")}</AlertDialogDescription>
        </AlertDialogHeader>
        <TideProgress active={preview === null || pending} label={t(switching ? "switching" : "reading")} expect={t(switching ? "switchingExpect" : "readingExpect")} />
        {result && ready ? <Outcome result={result} levels={ready.levels} accountId={accountId} /> : ready && <Plan preview={ready} missing={missing} />}
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {errorText(problem)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel type="button" disabled={pending}>
            {!result && confirmable ? common("cancel") : common("close")}
          </AlertDialogCancel>
          {(result?.steps.some((s) => s.state !== "on") || spent || ready?.blocked || (preview && !preview.ok)) && (
            <Button type="button" variant={result ? "default" : "secondary"} onClick={again}>
              {t(result ? "goOn" : "again")}
            </Button>
          )}
          {!result && confirmable && (
            <Button type="button" pending={pending} disabled={ready?.blocked !== null} onClick={confirm}>
              {t("confirm")}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const Heading = ({ children }: { children: React.ReactNode }) => <h3 className="text-sm font-medium">{children}</h3>;

function Plan({ preview, missing }: { preview: SwitchOnPreview; missing: SwitchOnPreview["levels"] }) {
  const t = useTranslations("switchOn");
  const changes = useTranslations("changes");
  const format = useFormatter();
  const reasonText = useErrorText("switchOn.reasons");
  const { spends, currency, others, heldBy, start, end } = preview;
  if (!missing.length) return <p className="text-sm">{t("nothing")}</p>;
  const starting = others.filter((o) => !o.rejected).length;
  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const inWords = spends && (!spends.budgets.length ? t("noBudget") : spends.from === "adsets" ? t("adsets", { count: spends.budgets.length, budget: budgetsInWords(changes, format, spends.budgets, currency) }) : spendingText(changes, format, "ad", spends, currency));
  return (
    <div className="grid gap-4 text-sm">
      <div className="grid gap-1">
        <Heading>{t("toSwitchOn")}</Heading>
        <ul className="grid gap-1">
          {preview.levels.map((l) => (
            <li key={l.id} className="flex min-w-0 flex-wrap justify-between gap-x-3">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="text-text-secondary">{t(`levels.${l.type}`)}</span> {l.name}
              </span>
              {l.on && <span className="text-text-secondary">{t("already")}</span>}
            </li>
          ))}
        </ul>
      </div>
      {preview.blocked ? (
        <p role="alert" className="text-destructive">
          {t("blocked", { reason: reasonText(preview.blocked) })}
        </p>
      ) : (
        <>
          <div className="grid gap-1">
            <Heading>{t("money")}</Heading>
            <p>{inWords}</p>
          </div>
          <div className="grid gap-1">
            <Heading>{t("when")}</Heading>
            {start ? <p>{t("starts", { date: date(start) })}</p> : !heldBy.length && !preview.accountOff && <p>{t("startsNow")}</p>}
            {heldBy.map((hold) => (
              <p key={hold} className="text-warning">
                {t(`held.${hold as "ended"}`)}
              </p>
            ))}
            {preview.accountOff && <p className="text-warning">{t("held.account")}</p>}
            {end && !heldBy.includes("ended") && <p>{t("ends", { date: date(end) })}</p>}
          </div>
          {starting === 0 && <p className="text-text-secondary">{t("noOthers")}</p>}
          {others.length > 0 && (
            <div className="grid gap-1">
              {starting > 0 && <Heading>{t("others", { count: starting })}</Heading>}
              {/* Focusable, so that a long list scrolls with the keyboard too. */}
              <ul tabIndex={0} aria-label={t("othersList")} className="grid max-h-40 gap-1 overflow-y-auto text-warning">
                {others.toSorted((a, b) => Number(a.rejected) - Number(b.rejected)).map((o) => (
                  <li key={o.id} className="[overflow-wrap:anywhere]">
                    {o.name}
                    {o.rejected && <span className="text-text-secondary"> ({t("rejectedOther")})</span>}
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

function Outcome({ result: { steps, runs }, levels, accountId }: { result: SwitchOnResult; levels: SwitchOnPreview["levels"]; accountId: string }) {
  const t = useTranslations("switchOn");
  const page = useTranslations("publish.result");
  const errorText = useErrorText("switchOn");
  const stateOf = (l: { type: string; on: boolean }): SwitchOnStep["state"] => (l.on ? "on" : (steps.find((s) => s.type === l.type)?.state ?? "left"));
  const [ad, adset, campaign] = levels.map(stateOf);
  const unsure = steps.find((s) => s.state === "unsure");
  return (
    <div className="grid gap-4 text-sm">
      <div role="status" className="grid gap-2">
        <p className={runs === "no" ? "font-medium" : "font-medium text-warning"}>{t(`runs.${runs}`)}</p>
        {runs === "no" && ad === "on" && adset === "on" && (campaign === "failed" || campaign === "left") && <p className="text-warning">{t("campaignLeft")}</p>}
        {unsure && <p>{t("syncing")}</p>}
      </div>
      <ul aria-label={t("steps")} className="grid gap-1.5">
        {steps.map((s) => (
          <li key={s.id} className="flex min-w-0 flex-wrap justify-between gap-x-3">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="text-text-secondary">{t(`levels.${s.type}`)}</span> {s.name}
            </span>
            <span className={TONE[s.state]}>{t(`states.${s.state}`)}</span>
            {(s.error || s.state === "unsure") && <span className="w-full text-xs text-text-secondary">{errorText(s.error ?? "not_shown_yet")}</span>}
            <MetaSays detail={s.detail} />
          </li>
        ))}
      </ul>
      {(unsure || runs === "unknown") && (
        <a href={adsManagerUrl(accountId, unsure?.type ?? "campaign", unsure?.id ?? levels[2].id)} target="_blank" rel="noopener noreferrer" className="w-fit underline underline-offset-4">
          {page("openAdsManager")}
          <span className="sr-only"> {page("opensNewTab")}</span>
        </a>
      )}
    </div>
  );
}

/** The dialog behind a button of its own, on a finished publish and on an ad's page (`label`: beside the ad's own "Turn on"). */
export function SwitchOnButton({ label, ...object }: Pick<ObjectDialogProps, "id" | "name" | "accountId" | "currency"> & { label?: string }) {
  const t = useTranslations("switchOn");
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const [dialog, setDialog] = useState({ run: 0, open: false });
  return (
    <>
      <Button ref={setOpener} type="button" onClick={() => setDialog({ run: dialog.run + 1, open: true })}>
        {label ?? t("button")}
      </Button>
      {dialog.run > 0 && <SwitchOnDialog key={dialog.run} type="ad" {...object} open={dialog.open} onClose={() => setDialog({ ...dialog, open: false })} opener={opener} />}
    </>
  );
}

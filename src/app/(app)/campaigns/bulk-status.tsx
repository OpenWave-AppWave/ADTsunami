"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
// Types only: the server modules stay out of the browser bundle.
import type { AdObject } from "@/db/schema";
import type { BulkPreviewObject } from "@/lib/ad-changes";
import { ENDS_BULK, heldText, type Hold, LIMITS, spendingText, spendingTotal } from "@/lib/ad-change-text";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { READ_AGAIN } from "./change-controls";
import { MetaSays } from "./refusal";

type Outcome = { id: string; outcome: { ok: true; heldBy?: Hold[] } | { ok: false; error: string; detail?: string } };

/**
 * Pause or resume the selected campaigns, ad sets or ads after one confirmation: each is read live now, the ones that
 * would change are listed, the rest are left out and said so. Each change is still its own 014 change.
 */
export function BulkStatus({
  accountId,
  type,
  after,
  ids,
  label,
  variant,
  disabled,
  onChanged,
}: {
  accountId: string;
  type: AdObject;
  after: "active" | "paused";
  ids: string[];
  label: string;
  variant?: "default" | "secondary";
  disabled: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations("adAccount.analysis.bulk");
  const common = useTranslations("common");
  const changes = useTranslations("changes");
  const format = useFormatter();
  const errorText = useErrorText("adAccount.analysis.bulk");
  const reasonText = useErrorText("changes.spends");
  const toast = useToast();
  const trigger = useRef<HTMLButtonElement>(null);
  // Something went through before what was left was read again.
  const changed = useRef(false);
  const [preview, setPreview] = useState<BulkPreviewObject[] | null>(null);
  const [currency, setCurrency] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Outcome[] | null>(null);
  const [loading, startLoading] = useLongTask();
  const [pending, startPending] = useLongTask();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);

  const start = (selected: string[]) => {
    setOpen(true);
    setPreview(null);
    setResults(null);
    setError(null);
    setCount(selected.length);
    startLoading(async () => {
      const result = await runLong("previewBulkStatus", accountId, type, selected);
      if (!result.ok) return setError(errorText(result.error));
      setCurrency(result.currency);
      setPreview(result.objects);
    });
  };
  const close = () => {
    setOpen(false);
    if (changed.current) onChanged();
    changed.current = false;
  };

  const before = after === "paused" ? "active" : "paused";
  const resuming = after === "active";
  const paused = preview?.filter((o) => o.status === before && o.key) ?? [];
  // Nothing is resumed without the budget it would spend.
  const noBudget = resuming ? paused.filter((o) => o.spends === null) : [];
  const changing = paused.filter((o) => !noBudget.includes(o));
  const already = preview?.filter((o) => o.status === after) ?? [];
  const other = preview?.filter((o) => o.status === "other") ?? [];
  const unreadable = preview?.filter((o) => o.error) ?? [];
  const names = new Map(preview?.map((o) => [o.id, o.name]));
  /** What still holds an object back once it is switched on, as it was right before that. */
  const heldOf = ({ id, outcome }: Outcome) => {
    const heldBy = resuming && outcome.ok && (outcome.heldBy ?? preview?.find((o) => o.id === id)?.spends?.heldBy);
    return heldBy ? heldText(changes, { heldBy }) : "";
  };
  const objects = (n: number) => t("objects", { type, count: n });

  const confirm = () =>
    startPending(async () => {
      const result = await runLong("applyBulkStatus", { type, after, items: changing.map((o) => ({ key: o.key as string, id: o.id })) });
      if (!result.ok) return setError(errorText(result.error));
      setResults(result.results);
      const done = result.results.filter((r) => r.outcome.ok).length;
      if (done) changed.current = true;
      const waiting = result.results.filter((r) => heldOf(r)).length;
      if (done === result.results.length) toast({ title: `${t("done", { after, objects: objects(done) })}${waiting ? ` ${t("held", { count: waiting })}` : ""}` });
      else toast({ title: t("partial", { after, done, count: result.results.length }), variant: "error" });
    });

  // A limit, or the end of the session, stopped the run: what is left was not asked for.
  const left = results?.filter((r) => !r.outcome.ok && ENDS_BULK.includes(r.outcome.error)) ?? [];
  const end = left[0]?.outcome;
  const again = results ? results.filter((r) => !r.outcome.ok && (READ_AGAIN.includes(r.outcome.error) || LIMITS.includes(r.outcome.error))).map((r) => r.id) : noBudget.length > 0 && preview ? preview.map((o) => o.id) : [];
  const group = (title: string, list: BulkPreviewObject[], line: (o: BulkPreviewObject) => string | null, below?: (o: BulkPreviewObject) => string | null) =>
    list.length > 0 && (
      <div className="grid gap-1">
        <h3 className="text-sm font-medium">{title}</h3>
        <ul className="grid gap-1 text-sm">
          {list.map((o) => (
            <li key={o.id} className="flex min-w-0 flex-wrap justify-between gap-x-3">
              <span className="min-w-0 break-words">{o.name}</span>
              {line(o) && <span className="figure text-text-secondary">{line(o)}</span>}
              {below?.(o) && <span className="w-full text-xs text-text-secondary">{below(o)}</span>}
            </li>
          ))}
        </ul>
      </div>
    );

  return (
    <>
      <Button ref={trigger} type="button" variant={variant} disabled={disabled} onClick={() => start(ids)}>
        {label}
      </Button>
      <AlertDialog open={open} onOpenChange={(next) => !next && !pending && close()}>
        <AlertDialogContent
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            trigger.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("title", { after, objects: objects(count) })}</AlertDialogTitle>
            <AlertDialogDescription>{results ? t("resultsIntro") : t("description", { after })}</AlertDialogDescription>
          </AlertDialogHeader>
          {/* The run as stages: read each one live, the member confirms, each is changed on its own. Mounted for the
              whole dialog so the status line exists before its words arrive; the water shows only while Meta is working.
              The phase follows the preview, not `pending`, so the words do not flip back during the water's short hold. */}
          <TideProgress
            active={loading || pending}
            label={preview ? t("changing", { after, objects: objects(changing.length) }) : t("reading")}
            expect={preview ? t("changingExpect") : t("readingExpect")}
            stages={(["read", "confirm", "change"] as const).map((key) => ({ key, label: t(`stages.${key}`, { after }) }))}
            current={preview ? "change" : "read"}
          />
          <div className="grid max-h-[50dvh] gap-4 overflow-y-auto">
            {results ? (
              <>
                {end && !end.ok && (
                  <p className="text-sm text-warning">
                    {t("left", { after, done: results.filter((r) => r.outcome.ok).length, count: results.length, left: left.length })} {errorText(end.error)}
                  </p>
                )}
                <ul aria-label={t("results")} className="grid gap-1 text-sm">
                  {results.map((r) => (
                    <li key={r.id} className="flex min-w-0 flex-wrap justify-between gap-x-3">
                      <span className="min-w-0 break-words">{names.get(r.id) ?? r.id}</span>
                      <span className={r.outcome.ok ? "text-success" : "text-destructive"}>{r.outcome.ok ? t(after === "paused" ? "paused" : "resumed") : ENDS_BULK.includes(r.outcome.error) ? t("notAsked") : errorText(r.outcome.error)}</span>
                      {heldOf(r) && <span className="w-full text-xs text-text-secondary">{heldOf(r)}</span>}
                      {!r.outcome.ok && <MetaSays detail={r.outcome.detail} />}
                    </li>
                  ))}
                </ul>
                {results.some((r) => r.outcome.ok) && <p className="text-xs text-muted-foreground">{t("next")}</p>}
              </>
            ) : (
              preview && (
                <>
                  {group(t(after === "paused" ? "toPause" : "toResume"), changing, () => t("now", { type, after }), (o) => o.spends && spendingText(changes, format, type, o.spends, currency))}
                  {changing.length > 1 && <p className="text-sm font-medium empty:hidden">{spendingTotal(changes, format, changing.flatMap((o) => o.spends ?? []), currency)}</p>}
                  {group(t("noBudget"), noBudget, () => null, (o) => reasonText(o.spendsError ?? "change_read_failed"))}
                  {group(t(after === "paused" ? "alreadyPaused" : "alreadyActive"), already, () => null)}
                  {group(t("notChangeable"), other, () => null)}
                  {group(t("unreadable"), unreadable, (o) => errorText(o.error as string))}
                  {paused.length === 0 && <p className="text-sm text-text-secondary">{t("nothing", { after })}</p>}
                </>
              )
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {results || !changing.length ? t("close") : common("cancel")}
            </AlertDialogCancel>
            {again.length > 0 && !loading && (
              <Button type="button" variant={results ? "default" : "secondary"} disabled={pending} onClick={() => start(again)}>
                {changes("spends.again")}
              </Button>
            )}
            {!results && changing.length > 0 && (
              <Button type="button" pending={pending} onClick={confirm}>
                {t("confirm", { after, objects: objects(changing.length) })}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

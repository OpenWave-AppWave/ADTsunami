"use client";

import { ChevronDown } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { createContext, type ReactNode, useContext, useState } from "react";
import { Facts } from "@/components/facts";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { SendableRecording } from "@/lib/connect/recordings";
import type { SendPreview } from "@/lib/connect/send";
import { useErrorText } from "@/lib/error-text";
import { fromMinor } from "@/lib/ocean/contract";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useCounting } from "./counting";
import { resendErasureAction, resendLeadAction, sendLeadsAction, sendRecordingAction } from "./actions";

type Shown = SendPreview["leads"][number];

/** "Send to Hydrophone": reads what would leave and where it can go, shows exactly that, and sends on one confirmation. */
export function SendToHydrophone({ ids, label, variant = "secondary", onSent }: { ids: string[]; label: string; variant?: "default" | "secondary"; onSent?: () => void }) {
  const t = useTranslations("leads.send");
  const errorText = useErrorText("leads.send");
  const toast = useToast();
  const [reading, startReading] = useLongTask();
  const [preview, setPreview] = useState<SendPreview | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant={variant}
        pending={reading}
        onClick={() =>
          startReading(async () => {
            const result = await runLong("previewSend", ids);
            if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
            setPreview(result);
            setOpen(true);
          })
        }
      >
        {label}
      </Button>
      {preview && (
        <AlertDialog open={open} onOpenChange={setOpen}>
          <SendDialog
            preview={preview}
            onDone={(sent) => {
              setOpen(false);
              toast({ title: t("queued", { count: sent }) });
              onSent?.();
            }}
          />
        </AlertDialog>
      )}
    </>
  );
}

function SendDialog({ preview, onDone }: { preview: SendPreview; onDone: (sent: number) => void }) {
  const t = useTranslations("leads.send");
  const errorText = useErrorText("leads.send");
  const format = useFormatter();
  const day = (at: string | null) => (at ? format.dateTime(new Date(at), { dateStyle: "medium" }) : "");
  const { leads, left, pipelines, members, target } = preview;
  // Hydrophone erased these people: they go only when the member ticks them.
  const erased = leads.filter((l) => l.erasedThere);
  const [anyway, setAnyway] = useState<ReadonlySet<string>>(new Set());
  const going = leads.filter((l) => !l.erasedThere || anyway.has(l.ref.id));
  const shown = leads.length === 1 ? leads : going;
  const [pipelineId, setPipelineId] = useState(() => (pipelines.find((p) => p.id === target?.pipelineId) ?? pipelines[0])?.id ?? "");
  const stages = pipelines.find((p) => p.id === pipelineId)?.stages ?? [];
  const [stageId, setStageId] = useState(target?.stageId ?? "");
  // The stage of another pipeline, or one that is gone, is not a choice: the first one stands in.
  const stage = stages.find((s) => s.id === stageId)?.id ?? stages[0]?.id ?? "";
  const [ownerId, setOwnerId] = useState(() => members.find((m) => m.id === target?.ownerId)?.id ?? "");
  // Nothing is ticked beforehand: a recording of a call leaves only when someone means it to.
  const [recordings, setRecordings] = useState<ReadonlySet<string>>(new Set());
  const toggled = (now: ReadonlySet<string>, id: string, on: boolean) => {
    const next = new Set(now);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };
  const facts = (l: Shown) => (
    <div className="grid gap-5">
      <LeadFacts lead={l} />
      {l.recordings.length > 0 && (
        <fieldset className="grid gap-1 text-sm">
          <legend className="mb-1 font-medium">{t("recordings")}</legend>
          {l.recordings.map((r) => (
            <label key={r.id} className="flex min-h-8 cursor-pointer items-start gap-3 py-1 pointer-coarse:min-h-11">
              <Checkbox
                className="mt-0.5"
                checked={recordings.has(r.id)}
                onChange={(e) => setRecordings((now) => toggled(now, r.id, e.target.checked))}
              />
              <span className="grid min-w-0 gap-0.5">
                <span className="[overflow-wrap:anywhere]">{r.fileName}</span>
                <RecordingFacts recording={r} />
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
  const [pending, start] = useLongTask();
  const [error, setError] = useState<string>();
  const ready = going.length > 0 && pipelineId !== "" && stage !== "";
  return (
    <AlertDialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl!">
      <AlertDialogHeader>
        <AlertDialogTitle>{t("title", { count: going.length || leads.length })}</AlertDialogTitle>
        <AlertDialogDescription>{leads.length ? t("body") : t("nothing")}</AlertDialogDescription>
      </AlertDialogHeader>
      {/* Scrolls on its own, so the confirmation stays in sight however much leaves. */}
      <div className="-mx-6 grid content-start gap-5 overflow-y-auto px-6" tabIndex={0} role="region" aria-label={t("what")}>
        {erased.length > 0 && (
          <fieldset className="grid gap-1 text-sm">
            <legend className="mb-1 font-medium">{t("erasedThere.title")}</legend>
            <p className="text-text-secondary">{t("erasedThere.body")}</p>
            {erased.map((l) => (
              <label key={l.ref.id} className="flex min-h-8 cursor-pointer items-start gap-3 py-1 pointer-coarse:min-h-11">
                <Checkbox className="mt-0.5" checked={anyway.has(l.ref.id)} onChange={(e) => setAnyway((now) => toggled(now, l.ref.id, e.target.checked))} />
                <span className="grid min-w-0 gap-0.5">
                  <span className="[overflow-wrap:anywhere]">{t("erasedThere.anyway", { name: l.person.name ?? l.person.email ?? l.person.phone ?? t("noName") })}</span>
                  <span className="text-text-secondary">{t("erasedThere.when", { date: day(l.erasedThere) })}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {leads.length > 0 && !pipelines.length && <p className="text-sm text-text-secondary">{t("noPipelines")}</p>}
        {leads.length > 0 && pipelines.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="send-pipeline">{t("pipeline")}</Label>
              <Select id="send-pipeline" value={pipelineId} onValueChange={setPipelineId} options={pipelines.map((p) => ({ value: p.id, label: p.name }))} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="send-stage">{t("stage")}</Label>
              <Select id="send-stage" value={stage} onValueChange={setStageId} options={stages.map((s) => ({ value: s.id, label: s.name }))} />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="send-owner">{t("owner")}</Label>
              <Select id="send-owner" value={ownerId} onValueChange={setOwnerId} options={[{ value: "", label: t("nobody") }, ...members.map((m) => ({ value: m.id, label: m.name }))]} />
            </div>
          </div>
        )}
        {shown.length === 1 ? (
          facts(shown[0])
        ) : (
          shown.length > 1 && (
            <ul className="grid divide-y divide-border border-y border-border">
              {shown.map((l) => (
                <li key={l.ref.id}>
                  <details className="group/lead py-1">
                    <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [overflow-wrap:anywhere] underline-offset-4 hover:underline pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                      {l.person.name ?? l.person.email ?? l.person.phone}
                      <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground group-open/lead:rotate-180" />
                    </summary>
                    <div className="pt-2 pb-3">
                      {facts(l)}</div>
                  </details>
                </li>
              ))}
            </ul>
          )
        )}
        {left.length > 0 && (
          <div className="grid gap-1 text-sm">
            <p className="font-medium">{t("left", { count: left.length })}</p>
            <ul className="grid gap-0.5 text-text-secondary">
              {left.map((l) => (
                <li key={l.id} className="[overflow-wrap:anywhere]">
                  {t(`reasons.${l.reason}`, { name: l.name ?? t("noName"), date: day(l.erasedThere) })}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="grid gap-3">
        <FormMessage error={error} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t(leads.length ? "cancel" : "close")}</AlertDialogCancel>
          {leads.length > 0 && (
            <Button
              type="button"
              pending={pending}
              disabled={!ready}
              onClick={() =>
                start(async () => {
                  setError(undefined);
                  const result = await sendLeadsAction({ connectionId: preview.connectionId, leads: going.map((l) => ({ id: l.ref.id, print: l.print, recordings: l.recordings.filter((r) => recordings.has(r.id)).map((r) => r.id), erasedThere: l.erasedThere })), target: { pipelineId, stageId: stage, ownerId: ownerId || null } });
                  if (result.ok) onDone(result.sent);
                  else setError(errorText(result.error));
                })
              }
            >
              {t("confirm", { count: going.length || leads.length })}
            </Button>
          )}
        </AlertDialogFooter>
      </div>
    </AlertDialogContent>
  );
}

/** Length, size and whether the transcript and the summary go along. */
function RecordingFacts({ recording: r }: { recording: Pick<SendableRecording, "sizeBytes" | "durationMs" | "transcript" | "summary"> }) {
  const t = useTranslations("leads.send");
  const format = useFormatter();
  const minutes = r.durationMs === null ? null : Math.max(1, Math.round(r.durationMs / 60_000));
  return (
    <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
      {minutes !== null && <span>{format.number(minutes, { style: "unit", unit: "minute" })}</span>}
      <span>{format.number(Math.max(0.1, r.sizeBytes / 1024 ** 2), { style: "unit", unit: "megabyte", maximumFractionDigits: 1 })}</span>
      <span>{t(r.transcript ? (r.summary ? "withBoth" : "withTranscript") : "fileOnly")}</span>
    </span>
  );
}

/** One recording of a lead that is in Hydrophone already: says what leaves, then sends it. */
export function SendRecording({ recording, label }: { recording: Pick<SendableRecording, "id" | "fileName" | "sizeBytes" | "durationMs" | "transcript" | "summary">; label: string }) {
  const t = useTranslations("leads.send");
  const errorText = useErrorText("leads.send");
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, start] = useLongTask();
  return (
    <>
      <Button type="button" variant="secondary" size="sm" aria-label={`${label}: ${recording.fileName}`} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("recordingTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("recordingBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-0.5 text-sm">
            <span className="font-medium [overflow-wrap:anywhere]">{recording.fileName}</span>
            <RecordingFacts recording={recording} />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{t("cancel")}</AlertDialogCancel>
            <Button
              type="button"
              pending={pending}
              onClick={() =>
                start(async () => {
                  const result = await sendRecordingAction(recording.id);
                  setOpen(false);
                  toast(result.ok ? { title: t("recordingQueued") } : { title: errorText(result.error), variant: "error" });
                })
              }
            >
              {t("recordingConfirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Everything about one lead that leaves, and nothing else. */
function LeadFacts({ lead: l }: { lead: Shown }) {
  const t = useTranslations("leads.send");
  const format = useFormatter();
  const facts: [string, string | null | undefined][] = [
    [t("facts.name"), l.person.name],
    [t("facts.email"), l.person.email],
    [t("facts.phone"), l.person.phone],
    [t("facts.company"), l.person.company],
    [t("facts.deal"), l.deal.title],
    [t("facts.value"), l.deal.amountMinor !== null && l.deal.currency ? format.number(Number(fromMinor(l.deal.amountMinor, l.deal.currency)), { style: "currency", currency: l.deal.currency }) : null],
    [t("facts.received"), l.attribution && format.dateTime(new Date(l.attribution.createdAt), { dateStyle: "medium", timeStyle: "short" })],
    [t("facts.platform"), l.attribution?.platform],
    [t("facts.form"), l.attribution?.form?.name],
    [t("facts.campaign"), l.attribution?.campaign?.name],
    [t("facts.adset"), l.attribution?.adset?.name],
    [t("facts.ad"), l.attribution?.ad?.name],
    [t("facts.url"), l.url],
  ];
  return (
    <Facts
      items={[
        ...facts.flatMap(([label, value]) => (value ? [{ key: label, label, value }] : [])),
        ...l.answers.map((a, i) => ({ key: `answer-${i}`, label: a.question, value: <span className="whitespace-pre-wrap">{a.answer}</span>, wide: a.answer.length > 60 })),
      ]}
    />
  );
}

/** Once more for a lead that could not be delivered; Hydrophone recognises it if one did arrive. */
export const ResendLead = ({ id }: { id: string }) => <Resend run={() => resendLeadAction(id)} done="queued" />;
/** Once more for the apps that could not be told about an erasure. */
export const ResendErasure = ({ id }: { id: string }) => <Resend run={() => resendErasureAction(id)} done="againQueued" />;

function Resend({ run, done }: { run: () => Promise<{ ok: true } | { ok: false; error: string }>; done: "queued" | "againQueued" }) {
  const t = useTranslations("leads.send");
  const errorText = useErrorText("leads.send");
  const toast = useToast();
  const [pending, start] = useLongTask();
  return (
    <Button
      type="button"
      variant="secondary"
      pending={pending}
      onClick={() =>
        start(async () => {
          const result = await run();
          toast(result.ok ? { title: t(done, { count: 1 }) } : { title: errorText(result.error), variant: "error" });
        })
      }
    >
      {t("again")}
    </Button>
  );
}

/** What the bar may do with a picked lead. */
type Picked = { sendable: boolean; excluded: boolean };
const Selection = createContext<{ rows: ReadonlyMap<string, Picked>; toggle: (id: string, picked: Picked | null) => void }>({ rows: new Map(), toggle: () => {} });

/** The list with leads to pick and, once some are picked, the bar that sends them or takes them out of the statistics. */
export function LeadSelection({ max, children }: { max: number; children: ReactNode }) {
  const t = useTranslations("leads.send");
  const c = useTranslations("leads.counting");
  const [rows, setRows] = useState<ReadonlyMap<string, Picked>>(new Map());
  const [pending, count] = useCounting();
  const toggle = (id: string, picked: Picked | null) =>
    setRows((now) => {
      const next = new Map(now);
      if (picked) next.set(id, picked);
      else next.delete(id);
      return next;
    });
  const clear = () => setRows(new Map());
  const which = (test: (row: Picked) => boolean) => [...rows].filter(([, row]) => test(row)).map(([id]) => id);
  const [sendable, counted, excluded] = [which((r) => r.sendable), which((r) => !r.excluded), which((r) => r.excluded)];
  return (
    <Selection value={{ rows, toggle }}>
      {children}
      {rows.size > 0 && (
        <div role="region" aria-label={t("selection")} className="sticky bottom-3 z-(--z-sticky,10) flex flex-wrap items-center gap-x-4 gap-y-2 surface-float px-4 py-3 text-sm">
          <span className="font-medium">{t("selected", { count: rows.size })}</span>
          {sendable.length > max ? <span className="text-destructive">{t("tooMany", { max })}</span> : sendable.length > 0 && <SendToHydrophone ids={sendable} label={t("open")} variant="default" onSent={clear} />}
          {counted.length > 0 && (
            <Button type="button" variant="secondary" pending={pending} onClick={() => count(counted, false, clear)}>
              {c("takeOut")}
            </Button>
          )}
          {excluded.length > 0 && (
            <Button type="button" variant="secondary" pending={pending} onClick={() => count(excluded, true, clear)}>
              {c("putBack")}
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={clear}>
            {t("clear")}
          </Button>
        </div>
      )}
    </Selection>
  );
}

/** Picks one row; above the link that covers the row. */
export function SelectLead({ id, name, sendable, excluded }: { id: string; name: string } & Picked) {
  const t = useTranslations("leads.send");
  const { rows, toggle } = useContext(Selection);
  return (
    <label className="relative z-[1] -m-2 inline-flex size-8 cursor-pointer items-center justify-center pointer-coarse:size-11">
      <Checkbox aria-label={t("select", { name })} checked={rows.has(id)} onChange={(e) => toggle(id, e.target.checked ? { sendable, excluded } : null)} />
    </label>
  );
}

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
import type { SendPreview } from "@/lib/connect/send";
import { useErrorText } from "@/lib/error-text";
import { fromMinor } from "@/lib/ocean/contract";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { resendErasureAction, resendLeadAction, sendLeadsAction } from "./actions";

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
  const { leads, left, pipelines, members, target } = preview;
  const [pipelineId, setPipelineId] = useState(() => (pipelines.find((p) => p.id === target?.pipelineId) ?? pipelines[0])?.id ?? "");
  const stages = pipelines.find((p) => p.id === pipelineId)?.stages ?? [];
  const [stageId, setStageId] = useState(target?.stageId ?? "");
  // The stage of another pipeline, or one that is gone, is not a choice: the first one stands in.
  const stage = stages.find((s) => s.id === stageId)?.id ?? stages[0]?.id ?? "";
  const [ownerId, setOwnerId] = useState(() => members.find((m) => m.id === target?.ownerId)?.id ?? "");
  const [pending, start] = useLongTask();
  const [error, setError] = useState<string>();
  const ready = leads.length > 0 && pipelineId !== "" && stage !== "";
  return (
    <AlertDialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl!">
      <AlertDialogHeader>
        <AlertDialogTitle>{t("title", { count: leads.length })}</AlertDialogTitle>
        <AlertDialogDescription>{leads.length ? t("body") : t("nothing")}</AlertDialogDescription>
      </AlertDialogHeader>
      {/* Scrolls on its own, so the confirmation stays in sight however much leaves. */}
      <div className="-mx-6 grid content-start gap-5 overflow-y-auto px-6" tabIndex={0} role="region" aria-label={t("what")}>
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
        {leads.length === 1 ? (
          <LeadFacts lead={leads[0]} />
        ) : (
          leads.length > 1 && (
            <ul className="grid divide-y divide-border border-y border-border">
              {leads.map((l) => (
                <li key={l.ref.id}>
                  <details className="group/lead py-1">
                    <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [overflow-wrap:anywhere] underline-offset-4 hover:underline pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                      {l.person.name ?? l.person.email ?? l.person.phone}
                      <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground group-open/lead:rotate-180" />
                    </summary>
                    <div className="pt-2 pb-3">
                      <LeadFacts lead={l} />
                    </div>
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
                  {t(`reasons.${l.reason}`, { name: l.name ?? t("noName") })}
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
                  const result = await sendLeadsAction({ connectionId: preview.connectionId, leads: leads.map((l) => ({ id: l.ref.id, print: l.print })), target: { pipelineId, stageId: stage, ownerId: ownerId || null } });
                  if (result.ok) onDone(result.sent);
                  else setError(errorText(result.error));
                })
              }
            >
              {t("confirm", { count: leads.length })}
            </Button>
          )}
        </AlertDialogFooter>
      </div>
    </AlertDialogContent>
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

const Selection = createContext<{ ids: ReadonlySet<string>; toggle: (id: string, on: boolean) => void }>({ ids: new Set(), toggle: () => {} });

/** The list with leads to pick and, once some are picked, the bar that sends them. */
export function LeadSelection({ max, children }: { max: number; children: ReactNode }) {
  const t = useTranslations("leads.send");
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string, on: boolean) =>
    setIds((now) => {
      const next = new Set(now);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <Selection value={{ ids, toggle }}>
      {children}
      {ids.size > 0 && (
        <div role="region" aria-label={t("selection")} className="sticky bottom-3 z-(--z-sticky,10) flex flex-wrap items-center gap-x-4 gap-y-2 surface-float px-4 py-3 text-sm">
          <span className="font-medium">{t("selected", { count: ids.size })}</span>
          {ids.size > max ? <span className="text-destructive">{t("tooMany", { max })}</span> : <SendToHydrophone ids={[...ids]} label={t("open")} variant="default" onSent={() => setIds(new Set())} />}
          <Button type="button" variant="ghost" onClick={() => setIds(new Set())}>
            {t("clear")}
          </Button>
        </div>
      )}
    </Selection>
  );
}

/** Picks one row; above the link that covers the row. */
export function SelectLead({ id, name }: { id: string; name: string }) {
  const t = useTranslations("leads.send");
  const { ids, toggle } = useContext(Selection);
  return (
    <label className="relative z-[1] -m-2 inline-flex size-8 cursor-pointer items-center justify-center pointer-coarse:size-11">
      <Checkbox aria-label={t("select", { name })} checked={ids.has(id)} onChange={(e) => toggle(id, e.target.checked)} />
    </label>
  );
}

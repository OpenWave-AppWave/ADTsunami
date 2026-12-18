"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { useErrorText } from "@/lib/error-text";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
// Types only: the schema module (drizzle) stays out of the browser bundle; the page passes the enum values.
import type { ContactKind, LeadStage } from "@/db/schema";
import { addNoteAction, eraseLeadAction, type LeadChangeInput, logContactAction, setFollowUpAction, updateLeadAction } from "../actions";

type Outcome = { ok: true } | { ok: false; error: string };
type Run = (work: () => Promise<Outcome>, success: string, done?: () => void, inline?: (text: string) => void) => void;

/**
 * Runs one change and answers it: a toast on success, the error as a toast (or `inline`). A lead changed meanwhile
 * (`changed`) or gone is reloaded so the member sees its current state; successful changes refresh through the action.
 */
function useLeadMutation() {
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const run: Run = (work, success, done, inline) =>
    startTransition(async () => {
      const result = await work();
      if (result.ok) {
        toast({ title: success });
        done?.();
        return;
      }
      if (result.error === "changed" || result.error === "not_found") {
        toast({ title: errorText(result.error), variant: "error" });
        done?.();
        router.refresh();
      } else if (inline) inline(errorText(result.error));
      else toast({ title: errorText(result.error), variant: "error" });
    });
  return [pending, run] as const;
}

const CRM_STAGES: readonly LeadStage[] = ["qualified", "won"];

/** Only http(s) CRM links become links (SR-004); anything else is an id shown as text. */
function crmHref(ref: string | null) {
  if (!ref) return null;
  try {
    const url = new URL(ref);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export type LeadControlsProps = {
  id: string;
  stages: readonly LeadStage[];
  version: number;
  stage: LeadStage;
  ownerId: string | null;
  ownerName: string | null;
  owners: { id: string; name: string }[];
  memberId: string;
  inCrm: boolean;
  crmRef: string | null;
  value: string | null;
  currency: string | null;
  defaultCurrency: string | null;
  erased: boolean;
};

/** Stage (Won asks for the value), owner and In CRM; every change carries the version the member saw. */
export function LeadControls(props: LeadControlsProps) {
  const { id, version, stage, ownerId, ownerName, owners, memberId, value, currency } = props;
  const t = useTranslations("leads");
  const format = useFormatter();
  const [pending, run] = useLeadMutation();
  const [shownStage, setShownStage] = useOptimistic(stage);
  const [shownOwner, setShownOwner] = useOptimistic(ownerId ?? "");
  const [wonDialog, setWonDialog] = useState<"won" | "value" | null>(null);
  const [meetingDialog, setMeetingDialog] = useState(false);
  const update = (change: LeadChangeInput) => updateLeadAction(id, version, change);

  const changeStage = (next: LeadStage) => {
    if (next === "won") return setWonDialog("won");
    if (next === "meeting_booked") return setMeetingDialog(true);
    run(async () => {
      setShownStage(next);
      return update({ stage: next });
    }, t("detail.stageChanged", { stage: t(`stages.${next}`) }));
  };
  const changeOwner = (next: string) =>
    run(async () => {
      setShownOwner(next);
      return update({ ownerId: next || null });
    }, t("detail.ownerChanged"));
  const ownerKnown = !ownerId || owners.some((o) => o.id === ownerId);

  return (
    <div className="grid gap-5">
      <div className="grid gap-1.5">
        <Label htmlFor="lead-stage">{t("detail.stage")}</Label>
        <NativeSelect id="lead-stage" value={shownStage} disabled={pending} onChange={(e) => changeStage(e.target.value as LeadStage)}>
          {props.stages.map((s) => (
            <option key={s} value={s}>
              {t(`stages.${s}`)}
            </option>
          ))}
        </NativeSelect>
      </div>

      {value !== null && currency && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="grid gap-0.5">
            <span className="text-xs text-muted-foreground">{t("detail.value")}</span>
            <span className="font-medium tabular-nums">{format.number(Number(value), { style: "currency", currency })}</span>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setWonDialog("value")}>
            {t("detail.won.edit")}
          </Button>
        </div>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="lead-owner">{t("detail.owner")}</Label>
        <div className="flex flex-wrap gap-2">
          <NativeSelect id="lead-owner" className="min-w-0 flex-[1_1_12rem]" value={shownOwner} disabled={pending} onChange={(e) => changeOwner(e.target.value)}>
            <option value="">{t("nobody")}</option>
            {!ownerKnown && ownerId && <option value={ownerId}>{ownerName ?? t("detail.history.formerMember")}</option>}
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </NativeSelect>
          {ownerId !== memberId && owners.some((o) => o.id === memberId) && (
            <Button type="button" variant="secondary" disabled={pending} onClick={() => changeOwner(memberId)}>
              {t("detail.takeIt")}
            </Button>
          )}
        </div>
      </div>

      <CrmControl {...props} stage={shownStage} pending={pending} run={run} update={update} />

      <WonDialog
        mode={wonDialog}
        onClose={() => setWonDialog(null)}
        value={value}
        currency={currency ?? props.defaultCurrency}
        onSave={(change, inline) =>
          run(() => update(wonDialog === "won" ? { stage: "won", ...change } : change), t(wonDialog === "won" ? "detail.won.saved" : "detail.won.valueSaved"), () => setWonDialog(null), inline)
        }
        pending={pending}
      />

      <MeetingDialog
        open={meetingDialog}
        onClose={() => setMeetingDialog(false)}
        onSave={(meetingAt, inline) => run(() => update({ stage: "meeting_booked", meetingAt }), t("detail.meeting.saved"), () => setMeetingDialog(false), inline)}
        pending={pending}
      />
    </div>
  );
}

/** The meeting's date and time, asked when a lead moves to Meeting booked (read in the browser's time zone). */
function MeetingDialog({ open, onClose, onSave, pending }: { open: boolean; onClose: () => void; onSave: (meetingAt: string, inline: (text: string) => void) => void; pending: boolean }) {
  const t = useTranslations("leads.detail.meeting");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (next || pending) return;
        setError(null);
        onClose();
      }}
    >
      <AlertDialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const at = new Date(value);
            if (!value || Number.isNaN(at.getTime())) return setError(errorText("meeting_required"));
            setError(null);
            onSave(at.toISOString(), setError);
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("dialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("dialogBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <Field id="lead-meeting-at" type="datetime-local" label={t("dialogLabel")} required value={value} onChange={(e) => setValue(e.target.value)} />
          {error && <FormMessage error={error} />}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {common("cancel")}
            </AlertDialogCancel>
            <Button type="submit" pending={pending}>
              {t("save")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * The meeting's time on the lead page: reschedule (a new time re-arms the reminder) or remove it. The page shows the saved
 * time (formatted on the server), so the field starts empty.
 */
export function MeetingForm({ id, version, booked }: { id: string; version: number; booked: boolean }) {
  const t = useTranslations("leads.detail.meeting");
  const [pending, run] = useLeadMutation();
  const [value, setValue] = useState("");
  const save = (at: Date | null) => run(() => updateLeadAction(id, version, { meetingAt: at ? at.toISOString() : null }), t(at ? "rescheduled" : "cleared"), () => setValue(""));
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) save(new Date(value));
      }}
    >
      <Field id="lead-meeting-new" type="datetime-local" label={t("label")} help={t("help")} value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="secondary" pending={pending && Boolean(value)} disabled={!value}>
          {t("reschedule")}
        </Button>
        {booked && (
          <Button type="button" variant="ghost" disabled={pending} onClick={() => save(null)}>
            {t("clear")}
          </Button>
        )}
      </div>
    </form>
  );
}

/** "Did the meeting take place?" once a booked meeting is 2 h past: Qualified, or No-show; the stage never moves by itself. */
export function MeetingOutcome({ id, version }: { id: string; version: number }) {
  const t = useTranslations("leads");
  const [pending, run] = useLeadMutation();
  const move = (stage: LeadStage) => run(() => updateLeadAction(id, version, { stage }), t("detail.stageChanged", { stage: t(`stages.${stage}`) }));
  return (
    <section aria-labelledby="lead-meeting-outcome-title" className="grid gap-3 rounded-lg border border-warning/30 bg-warning/10 p-4 sm:flex sm:items-center sm:justify-between">
      <div className="grid gap-0.5">
        <h2 id="lead-meeting-outcome-title" className="text-sm font-semibold">
          {t("detail.meeting.outcomeTitle")}
        </h2>
        <p className="text-sm text-text-secondary">{t("detail.meeting.outcomeBody")}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={pending} onClick={() => move("qualified")}>
          {t("detail.meeting.happened")}
        </Button>
        <Button type="button" variant="secondary" disabled={pending} onClick={() => move("no_show")}>
          {t("detail.meeting.noShow")}
        </Button>
      </div>
    </section>
  );
}

function CrmControl({
  stage,
  inCrm,
  crmRef,
  erased,
  pending,
  run,
  update,
}: LeadControlsProps & { pending: boolean; run: Run; update: (change: LeadChangeInput) => Promise<Outcome> }) {
  const t = useTranslations("leads.detail.crm");
  const [on, setOn] = useState(inCrm);
  const [ref, setRef] = useState(crmRef ?? "");
  const allowed = CRM_STAGES.includes(stage) || inCrm;
  const dirty = on !== inCrm || (on && !erased && ref.trim() !== (crmRef ?? ""));
  const href = crmHref(crmRef);
  return (
    <form
      className="grid gap-3 border-t border-border pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => update(on && !erased ? { inCrm: on, crmRef: ref.trim() || null } : { inCrm: on }), t("saved"));
      }}
    >
      <div className="grid gap-1">
        <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm font-medium has-disabled:cursor-not-allowed has-disabled:opacity-50">
          <input
            type="checkbox"
            className="size-4 accent-[var(--brand-ink)]"
            checked={on}
            disabled={pending || !allowed}
            aria-describedby="lead-crm-help"
            onChange={(e) => setOn(e.target.checked)}
          />
          {t("label")}
        </label>
        <p id="lead-crm-help" className="text-xs text-muted-foreground">
          {t("help")}
        </p>
      </div>
      {on && !erased && <Field id="lead-crm-ref" label={t("ref")} help={t("refHelp")} maxLength={500} value={ref} onChange={(e) => setRef(e.target.value)} autoComplete="off" />}
      {inCrm && crmRef && (
        <p className="text-sm break-all">
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-2">
              {t("open")}
            </a>
          ) : (
            crmRef
          )}
        </p>
      )}
      <div>
        <Button type="submit" variant="secondary" size="sm" disabled={!dirty} pending={pending && dirty}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}

/** The deal value and currency: asked when a lead becomes Won, and to change it later. */
function WonDialog({
  mode,
  onClose,
  value,
  currency,
  onSave,
  pending,
}: {
  mode: "won" | "value" | null;
  onClose: () => void;
  value: string | null;
  currency: string | null;
  onSave: (change: { value: string; currency: string }, inline: (text: string) => void) => void;
  pending: boolean;
}) {
  const t = useTranslations("leads.detail.won");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const [amount, setAmount] = useState(value ?? "");
  const [code, setCode] = useState(currency ?? "");
  const [error, setError] = useState<string | null>(null);
  return (
    <AlertDialog
      open={mode !== null}
      onOpenChange={(open) => {
        if (open || pending) return;
        setError(null);
        onClose();
      }}
    >
      <AlertDialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const normalized = { value: amount.replace(/\s/g, "").replace(",", "."), currency: code.trim().toUpperCase() };
            if (!/^\d{1,13}(\.\d{1,2})?$/.test(normalized.value) || !/^[A-Z]{3}$/.test(normalized.currency)) return setError(errorText("value_invalid"));
            setError(null);
            onSave(normalized, setError);
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{mode === "value" ? t("editTitle") : t("title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid items-start gap-4 sm:grid-cols-[1fr_8rem]">
            <Field id="lead-won-value" label={t("value")} help={t("valueHelp")} required inputMode="decimal" maxLength={20} value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" />
            <Field
              id="lead-won-currency"
              label={t("currency")}
              help={t("currencyHelp")}
              required
              maxLength={3}
              className="uppercase"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="off"
            />
          </div>
          {error && <FormMessage error={error} />}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {common("cancel")}
            </AlertDialogCancel>
            <Button type="submit" pending={pending}>
              {mode === "value" ? t("editSave") : t("save")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A time in the member's own time zone: `days` from today at 9:00. */
function nineAm(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(9, 0, 0, 0);
  return date;
}

/**
 * The next contact time: a date and time picker read in the browser's time zone, quick picks and Clear. The page shows
 * the saved time (formatted on the server), so this form starts empty.
 */
export function FollowUpForm({ id, version, planned }: { id: string; version: number; planned: boolean }) {
  const t = useTranslations("leads.detail.followUp");
  const [pending, run] = useLeadMutation();
  const [value, setValue] = useState("");
  const save = (at: Date | null) => run(() => setFollowUpAction(id, version, at ? at.toISOString() : null), t(at ? "saved" : "cleared"), () => setValue(""));
  const quick = [
    { label: t("in1h"), at: () => new Date(Date.now() + 3_600_000) },
    { label: t("tomorrow"), at: () => nineAm(1) },
    { label: t("in3days"), at: () => nineAm(3) },
  ];
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) save(new Date(value));
      }}
    >
      <div className="grid gap-1.5" role="group" aria-labelledby="lead-follow-up-quick">
        <span id="lead-follow-up-quick" className="text-xs text-muted-foreground">
          {t("quickLabel")}
        </span>
        <div className="flex flex-wrap gap-2">
          {quick.map((q) => (
            <Button key={q.label} type="button" variant="outline" size="sm" disabled={pending} onClick={() => save(q.at())}>
              {q.label}
            </Button>
          ))}
        </div>
      </div>
      <Field id="lead-follow-up" type="datetime-local" label={t("label")} help={t("help")} value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="secondary" pending={pending && Boolean(value)} disabled={!value}>
          {t("save")}
        </Button>
        {planned && (
          <Button type="button" variant="ghost" disabled={pending} onClick={() => save(null)}>
            {t("clear")}
          </Button>
        )}
      </div>
    </form>
  );
}

/** Log a call, email, message or meeting (the note is left out once the lead's personal data is deleted). */
export function LogContactForm({ id, erased, kinds }: { id: string; erased: boolean; kinds: readonly ContactKind[] }) {
  const t = useTranslations("leads.detail.contact");
  const [pending, run] = useLeadMutation();
  const [kind, setKind] = useState<ContactKind>(kinds[0]);
  const [note, setNote] = useState("");
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => logContactAction(id, kind, erased ? "" : note), t("saved"), () => setNote(""));
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="lead-contact-kind">{t("kind")}</Label>
        <NativeSelect id="lead-contact-kind" value={kind} onChange={(e) => setKind(e.target.value as ContactKind)}>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {t(`kinds.${k}`)}
            </option>
          ))}
        </NativeSelect>
      </div>
      {!erased && <Textarea id="lead-contact-note" label={t("note")} rows={2} maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} />}
      <div>
        <Button type="submit" variant="secondary" pending={pending}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}

export function NoteForm({ id }: { id: string }) {
  const t = useTranslations("leads.detail.note");
  const [pending, run] = useLeadMutation();
  const [body, setBody] = useState("");
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addNoteAction(id, body), t("saved"), () => setBody(""));
      }}
    >
      <Textarea id="lead-note" label={t("label")} rows={3} required maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} />
      <div>
        <Button type="submit" variant="secondary" pending={pending} disabled={!body.trim()}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}

/** Erases the lead's personal data after a confirmation; the page then shows the deleted lead. */
export function DeleteLead({ id }: { id: string }) {
  const t = useTranslations("leads.detail.delete");
  const errorText = useErrorText();
  const toast = useToast();
  return (
    <ConfirmRemove
      label={t("button")}
      title={t("title")}
      body={t("body")}
      confirm={t("confirm")}
      onConfirm={async () => {
        const result = await eraseLeadAction(id);
        if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
        toast({ title: t("done") });
      }}
    />
  );
}

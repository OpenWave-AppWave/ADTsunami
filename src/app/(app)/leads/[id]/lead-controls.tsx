"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { useErrorText } from "@/lib/error-text";
import { DateField } from "@/components/date-field";
import { Field } from "@/components/field";
import { Figure } from "@/components/figure";
import { FormMessage } from "@/components/form-message";
import { useLeaveGuard } from "@/components/leave-guard";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
// Types only: the schema module (drizzle) stays out of the browser bundle; the page passes the enum values.
import type { ContactKind, LeadStage } from "@/db/schema";
import { useSendingKey } from "@/lib/use-sending-key";
import { addNoteAction, eraseLeadAction, type LeadChangeInput, logContactAction, setFollowUpAction, updateLeadAction } from "../actions";

type Outcome = { ok: true } | { ok: false; error: string };
type Run = (work: () => Promise<Outcome>, success: string | (() => string), done?: () => void, inline?: (text: string) => void) => void;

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
        toast({ title: typeof success === "string" ? success : success() });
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

/** Moves focus to a field that needs an answer, so its error (in the field's description) is read out. */
const focusField = (id: string) => document.getElementById(id)?.focus();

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
  /** Hydrophone keeps the stage, the value and the CRM link: shown, not changed here. */
  managed: boolean;
};

/**
 * Stage (Won asks for the value, Meeting booked for the time), owner and In CRM; every change carries the version the
 * member saw. While one change is on its way the controls ignore the next instead of greying out: a change takes a
 * moment, and a control that flashes disabled for it would flicker on every pick.
 */
export function LeadControls(props: LeadControlsProps) {
  const { id, version, stage, ownerId, ownerName, owners, memberId, value, currency } = props;
  const t = useTranslations("leads");
  const format = useFormatter();
  const [pending, run] = useLeadMutation();
  const [shownStage, setShownStage] = useOptimistic(stage);
  const [shownOwner, setShownOwner] = useOptimistic(ownerId ?? "");
  const [taking, setTaking] = useState(false);
  const [wonDialog, setWonDialog] = useState<"won" | "value" | null>(null);
  const [meetingDialog, setMeetingDialog] = useState(false);
  const update = (change: LeadChangeInput) => updateLeadAction(id, version, change);

  const changeStage = (next: LeadStage) => {
    if (pending) return;
    if (next === "won") return setWonDialog("won");
    if (next === "meeting_booked") return setMeetingDialog(true);
    run(async () => {
      setShownStage(next);
      return update({ stage: next });
    }, t("detail.stageChanged", { stage: t(`stages.${next}`) }));
  };
  const changeOwner = (next: string, take = false) => {
    if (pending) return;
    setTaking(take);
    run(async () => {
      setShownOwner(next);
      return update({ ownerId: next || null });
    }, t("detail.ownerChanged"));
  };
  const ownerKnown = !ownerId || owners.some((o) => o.id === ownerId);

  return (
    <div className="grid gap-6">
      <div className="grid gap-1.5">
        <Label htmlFor="lead-stage">{t("detail.stage")}</Label>
        <Select id="lead-stage" disabled={props.managed} aria-describedby={props.managed ? "lead-managed" : undefined} value={shownStage} onValueChange={(next) => changeStage(next as LeadStage)} options={props.stages.map((s) => ({ value: s, label: t(`stages.${s}`) }))} />
        {props.managed && (
          <p id="lead-managed" className="text-xs text-muted-foreground">
            {t("send.managed")}
          </p>
        )}
      </div>

      {value !== null && currency && (
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <Figure label={t("detail.value")} value={format.number(Number(value), { style: "currency", currency })} />
          {!props.managed && (
            <Button type="button" variant="secondary" size="sm" onClick={() => !pending && setWonDialog("value")}>
              {t("detail.won.edit")}
            </Button>
          )}
        </div>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="lead-owner">{t("detail.owner")}</Label>
        <div className="flex flex-wrap gap-2">
          <Select
            id="lead-owner"
            className="min-w-0 flex-[1_1_12rem]"
            value={shownOwner}
            onValueChange={(next) => changeOwner(next)}
            options={[
              { value: "", label: t("nobody") },
              ...(!ownerKnown && ownerId ? [{ value: ownerId, label: ownerName ?? t("detail.history.formerMember") }] : []),
              ...owners.map((o) => ({ value: o.id, label: o.name })),
            ]}
          />
          {ownerId !== memberId && owners.some((o) => o.id === memberId) && (
            <Button type="button" variant="secondary" pending={pending && taking} onClick={() => changeOwner(memberId, true)}>
              {t("detail.takeIt")}
            </Button>
          )}
        </div>
      </div>

      {!props.managed && <CrmControl {...props} stage={shownStage} pending={pending} run={run} update={update} />}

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
  const [error, setError] = useState<string>();
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (next || pending) return;
        setError(undefined);
        onClose();
      }}
    >
      <AlertDialogContent
        onOpenAutoFocus={(e) => {
          // The dialog asks for one thing: start in its field.
          e.preventDefault();
          focusField("lead-meeting-at");
        }}
      >
        <form
          noValidate
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            const at = new Date(value);
            if (!value || Number.isNaN(at.getTime())) {
              setError(errorText("meeting_required"));
              return focusField("lead-meeting-at");
            }
            setError(undefined);
            onSave(at.toISOString(), setError);
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("dialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("dialogBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <DateField
            id="lead-meeting-at"
            name="meetingAt"
            mode="datetime"
            label={t("dialogLabel")}
            required
            value={value}
            onValueChange={(next) => {
              setValue(next);
              setError(undefined);
            }}
            error={error}
          />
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
  const errorText = useErrorText();
  const [pending, run] = useLeadMutation();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const [clearing, setClearing] = useState(false);
  const save = (at: Date | null) => {
    if (pending) return;
    setClearing(at === null);
    run(() => updateLeadAction(id, version, { meetingAt: at ? at.toISOString() : null }), t(at ? "rescheduled" : "cleared"), () => setValue(""));
  };
  return (
    <form
      noValidate
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!value) {
          setError(errorText("meeting_required"));
          return focusField("lead-meeting-new");
        }
        save(new Date(value));
      }}
    >
      <div className="grid gap-1.5">
        <DateField
          id="lead-meeting-new"
          name="meetingAt"
          mode="datetime"
          label={t("label")}
          value={value}
          onValueChange={(next) => {
            setValue(next);
            setError(undefined);
          }}
          error={error}
          describedBy="lead-meeting-new-help"
        />
        <p id="lead-meeting-new-help" className="text-xs text-muted-foreground">
          {t("help")}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="secondary" pending={pending && !clearing}>
          {t("reschedule")}
        </Button>
        {booked && (
          <Button type="button" variant="ghost" pending={pending && clearing} onClick={() => save(null)}>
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
  const [target, setTarget] = useState<LeadStage | null>(null);
  const move = (stage: LeadStage) => {
    if (pending) return;
    setTarget(stage);
    run(() => updateLeadAction(id, version, { stage }), t("detail.stageChanged", { stage: t(`stages.${stage}`) }));
  };
  return (
    <section aria-labelledby="lead-meeting-outcome-title" className="grid gap-4 @2xl/main:flex @2xl/main:items-center @2xl/main:justify-between @2xl/main:gap-8">
      {/* The warning's legend mark on the question's first line, as in a status line; the words say it too. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
        <span aria-hidden="true" className="flex h-lh items-center text-sm">
          <span className="size-1.5 bg-warning" />
        </span>
        <h2 id="lead-meeting-outcome-title" className="text-sm font-medium">
          {t("detail.meeting.outcomeTitle")}
        </h2>
        <p className="col-start-2 text-sm text-text-secondary">{t("detail.meeting.outcomeBody")}</p>
      </div>
      <div className="flex flex-wrap gap-2 pl-3.5 @2xl/main:pl-0">
        <Button type="button" pending={pending && target === "qualified"} onClick={() => move("qualified")}>
          {t("detail.meeting.happened")}
        </Button>
        <Button type="button" variant="secondary" pending={pending && target === "no_show"} onClick={() => move("no_show")}>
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
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        run(() => update(on && !erased ? { inCrm: on, crmRef: ref.trim() || null } : { inCrm: on }), t("saved"));
      }}
    >
      <div className="grid gap-0.5">
        <label className="inline-flex min-h-8 w-fit cursor-pointer items-center gap-2 text-sm font-medium has-disabled:cursor-not-allowed has-disabled:text-disabled">
          <Checkbox checked={on} disabled={!allowed} aria-describedby="lead-crm-help" onChange={(e) => setOn(e.target.checked)} />
          {t("label")}
        </label>
        <p id="lead-crm-help" className="text-xs text-muted-foreground">
          {t("help")}
        </p>
      </div>
      {on && !erased && <Field id="lead-crm-ref" label={t("ref")} help={t("refHelp")} maxLength={500} value={ref} onChange={(e) => setRef(e.target.value)} autoComplete="off" />}
      {inCrm && crmRef && (
        <p className="text-sm [overflow-wrap:anywhere]">
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer" className="underline decoration-text-decor underline-offset-4 hover:decoration-current">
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
      <AlertDialogContent
        onOpenAutoFocus={(e) => {
          // The amount is what the dialog is for: start there.
          e.preventDefault();
          focusField("lead-won-value");
        }}
      >
        <form
          className="grid gap-5"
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
            <Field id="lead-won-value" label={t("value")} help={t("valueHelp")} required inputMode="decimal" maxLength={20} value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" className="tabular-nums" />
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
          <FormMessage error={error} />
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

/** Quick picks of the next contact, each read when pressed: in an hour, or 9:00 tomorrow or in three days. */
const QUICK = [
  { key: "in1h", at: () => new Date(Date.now() + 3_600_000) },
  { key: "tomorrow", at: () => nineAm(1) },
  { key: "in3days", at: () => nineAm(3) },
] as const;

/**
 * The next contact time: quick picks that save at once, or a date and time typed or picked (read in the browser's time
 * zone), and Clear. The page shows the saved time (formatted on the server), so this form starts empty.
 */
export function FollowUpForm({ id, version, planned }: { id: string; version: number; planned: boolean }) {
  const t = useTranslations("leads.detail.followUp");
  const [pending, run] = useLeadMutation();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const [target, setTarget] = useState<string | null>(null);
  const save = (at: Date | null, key: string) => {
    if (pending) return;
    setTarget(key);
    run(() => setFollowUpAction(id, version, at ? at.toISOString() : null), t(at ? "saved" : "cleared"), () => setValue(""));
  };
  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!value) {
          setError(t("required"));
          return focusField("lead-follow-up");
        }
        save(new Date(value), "save");
      }}
    >
      <div className="grid gap-2" role="group" aria-labelledby="lead-follow-up-quick">
        <span id="lead-follow-up-quick" className="text-xs text-muted-foreground">
          {t("quickLabel")}
        </span>
        <div className="flex flex-wrap gap-2">
          {QUICK.map((q) => (
            <Button key={q.key} type="button" variant="secondary" size="sm" pending={pending && target === q.key} onClick={() => save(q.at(), q.key)}>
              {t(q.key)}
            </Button>
          ))}
        </div>
      </div>
      <div className="grid gap-3">
        <div className="grid gap-1.5">
          <DateField
            id="lead-follow-up"
            name="followUpAt"
            mode="datetime"
            label={t("label")}
            value={value}
            onValueChange={(next) => {
              setValue(next);
              setError(undefined);
            }}
            error={error}
            describedBy="lead-follow-up-help"
          />
          <p id="lead-follow-up-help" className="text-xs text-muted-foreground">
            {t("help")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* The next contact is the lead page's one primary action: it keeps the lead moving. */}
          <Button type="submit" pending={pending && target === "save"}>
            {t("save")}
          </Button>
          {planned && (
            <Button type="button" variant="ghost" pending={pending && target === "clear"} onClick={() => save(null, "clear")}>
              {t("clear")}
            </Button>
          )}
        </div>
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
  const guard = useLeaveGuard(note.trim() !== "");
  const sending = useSendingKey();
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        let again = false;
        const log = async () => {
          const result = await logContactAction(id, kind, erased ? "" : note, sending.take(JSON.stringify([kind, note])));
          again = result.ok && Boolean(result.again);
          return result;
        };
        run(log, () => t(again ? "already" : "saved"), () => {
          sending.done(JSON.stringify([kind, ""]));
          setNote("");
        });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="lead-contact-kind">{t("kind")}</Label>
        <Select id="lead-contact-kind" value={kind} onValueChange={(next) => setKind(next as ContactKind)} options={kinds.map((k) => ({ value: k, label: t(`kinds.${k}`) }))} />
      </div>
      {!erased && <Textarea id="lead-contact-note" label={t("note")} rows={2} maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} />}
      <div>
        <Button type="submit" variant="secondary" pending={pending}>
          {t("save")}
        </Button>
      </div>
      {guard}
    </form>
  );
}

export function NoteForm({ id }: { id: string }) {
  const t = useTranslations("leads.detail.note");
  const [pending, run] = useLeadMutation();
  const [body, setBody] = useState("");
  const guard = useLeaveGuard(body.trim() !== "");
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        run(() => addNoteAction(id, body), t("saved"), () => setBody(""));
      }}
    >
      <Textarea id="lead-note" label={t("label")} rows={3} required maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} />
      <div>
        <Button type="submit" variant="secondary" pending={pending} disabled={!body.trim()}>
          {t("save")}
        </Button>
      </div>
      {guard}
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

"use client";

import { useTranslations } from "next-intl";
import { Fragment, useState } from "react";
import { CopiedNote, NoteText } from "@/app/(app)/generator/parts";
import { useAdsetFacts } from "@/app/(app)/generator/adset-facts";
import { clock } from "@/components/audio-player";
import { TideProgress } from "@/components/tide-progress";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { Summary } from "@/lib/ad-generator/flow";
import { noteKey, tickedNotes } from "@/lib/ad-generator/steps";
import { missingAcknowledgements } from "@/lib/ad-publish-plan";
import { taggedAddress } from "@/lib/url-tags";

/** What will be made and where, the notes to tick, and the one confirmation; nothing is written before it. */
export function CreateDialog({ summary: { plan, compliance, copied, pageName, instagram, dsaMissing }, open, creating, error, onCreate, onClose, opener }: { summary: Summary; open: boolean; creating: boolean; error: string | null; onCreate: (acknowledged: number[]) => void; onClose: () => void; opener: HTMLElement | null }) {
  const t = useTranslations("oneAd.create");
  const all = useTranslations("newAd");
  const common = useTranslations("common");
  const adsetFacts = useAdsetFacts(plan.currency);
  // By what they say: a summary that comes back with other notes comes back unticked.
  const [ticked, setTicked] = useState<string[]>([]);
  const [unread, setUnread] = useState(false);
  const notes = [...compliance, ...copied];
  const acknowledged = tickedNotes(notes, ticked);
  const { form, chat, video } = plan;
  const confirm = () => {
    const [first] = missingAcknowledgements(notes, acknowledged);
    setUnread(first !== undefined);
    if (first === undefined) onCreate(acknowledged);
    else document.getElementById(`one-ad-note-${first}`)?.focus();
  };
  const facts = [
    { key: "ad", label: all("check.ad"), value: plan.adName },
    { key: "campaign", label: all("check.campaign"), value: plan.campaign.name },
    { key: "adset", label: all("check.adset"), value: plan.adsetName },
    { key: "where", label: all("check.where"), value: instagram ? t("both", { page: pageName, instagram }) : t("facebook", { page: pageName }) },
    ...(video ? [{ key: "video", label: all("check.video"), value: all("check.videoValue", { length: clock(video.durationMs / 1000) }) }] : []),
    ...(form ? [{ key: "form", label: all("check.formTitle"), value: form.name }] : []),
    ...(chat ? [{ key: "chat", label: all("place.chat.title"), value: all(`place.chat.apps.${chat.app}`) }] : []),
    ...(plan.goal === "traffic" || plan.goal === "sales" ? [{ key: "site", label: all("check.site"), value: taggedAddress(plan.websiteUrl, plan.urlTags ?? []) }] : []),
    // Meta takes no address with a film that opens a form.
    ...(plan.goal === "leads" && !(video && plan.source === "native") ? [{ key: "site", label: t("site"), value: plan.websiteUrl }] : []),
    ...(plan.adset ? adsetFacts(plan.adset).filter(({ key }) => key === "adset-budget") : []),
  ];
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !creating && onClose()}>
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("body")}</AlertDialogDescription>
        </AlertDialogHeader>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-6 gap-y-2 text-sm">
          {facts.map(({ key, label, value }) => (
            <Fragment key={key}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
            </Fragment>
          ))}
        </dl>
        {dsaMissing && <p className="text-sm text-warning">{all("check.dsaMissing")}</p>}
        {video && <p className="text-sm text-text-secondary">{t("videoLater")}</p>}
        {notes.length > 0 && (
          <fieldset className="grid gap-4">
            <legend className="mb-1 text-sm font-medium">{all("check.notes")}</legend>
            <p className="text-sm text-text-secondary">{all("check.notesIntro")}</p>
            {notes.map((note, i) => (
              <label key={i} className="flex cursor-pointer items-start gap-3">
                <Checkbox id={`one-ad-note-${i}`} className="mt-0.5" checked={acknowledged.includes(i)} disabled={creating} onChange={(e) => setTicked(e.target.checked ? [...ticked, noteKey(note)] : ticked.filter((key) => key !== noteKey(note)))} />
                {"where" in note ? <CopiedNote passages={[note.passage]} where={note.where} /> : <NoteText note={note} />}
              </label>
            ))}
          </fieldset>
        )}
        <TideProgress active={creating} label={t("creating")} expect={t("creatingExpect")} />
        {(unread || error) && (
          <p role="alert" className="text-sm text-destructive">
            {error ?? t("ticks")}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel type="button" disabled={creating}>
            {common("cancel")}
          </AlertDialogCancel>
          <Button type="button" pending={creating} onClick={confirm}>
            {t("confirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

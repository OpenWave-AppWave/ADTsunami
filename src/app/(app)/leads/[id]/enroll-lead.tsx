"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { Facts } from "@/components/facts";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { EnrolPreview } from "@/lib/connect/enroll";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { enrolLeadAction } from "../actions";

/** "Add to a campaign": MailOcean's campaigns as they are now, what leaves, and the member's own statement. */
export function EnrolLead({ id }: { id: string }) {
  const t = useTranslations("leads.enroll");
  const errorText = useErrorText("leads.enroll");
  const toast = useToast();
  const [reading, startReading] = useLongTask();
  const [preview, setPreview] = useState<EnrolPreview | null>(null);
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        pending={reading}
        onClick={() =>
          startReading(async () => {
            const result = await runLong("previewEnrolment", id);
            if (result.ok) setPreview(result);
            else toast({ title: errorText(result.error), variant: "error" });
          })
        }
      >
        {t("open")}
      </Button>
      {preview && (
        <AlertDialog open onOpenChange={(open) => !open && setPreview(null)}>
          <EnrolDialog
            leadId={id}
            preview={preview}
            onDone={() => {
              setPreview(null);
              toast({ title: t("queued") });
            }}
          />
        </AlertDialog>
      )}
    </>
  );
}

function EnrolDialog({ leadId, preview, onDone }: { leadId: string; preview: EnrolPreview; onDone: () => void }) {
  const t = useTranslations("leads.enroll");
  const errorText = useErrorText("leads.enroll");
  const format = useFormatter();
  const { campaigns, person, consents, accepts, erasedThere } = preview;
  const date = erasedThere && format.dateTime(new Date(erasedThere.at), { dateStyle: "medium" });
  const [campaignId, setCampaignId] = useState("");
  const campaign = campaigns.find((c) => c.id === campaignId);
  const [basis, setBasis] = useState(false);
  const [anyway, setAnyway] = useState(false);
  const [pending, start] = useLongTask();
  const [error, setError] = useState<string>();
  const closed = date && erasedThere?.never ? t("erasedThere.never", { date }) : !accepts ? t("notAccepting") : !campaigns.length ? t("noCampaigns") : null;
  const facts = [
    [t("facts.name"), person.name],
    [t("facts.email"), person.email],
    [t("facts.phone"), person.phone],
    [t("facts.company"), person.company],
    [t("facts.url"), preview.url],
  ];
  return (
    <AlertDialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl!">
      <AlertDialogHeader>
        <AlertDialogTitle>{t("title")}</AlertDialogTitle>
        <AlertDialogDescription>{closed ?? t("body")}</AlertDialogDescription>
      </AlertDialogHeader>
      <div className="-mx-6 grid content-start gap-5 overflow-y-auto px-6" tabIndex={0} role="region" aria-label={t("what")}>
        {!closed && (
          <>
            <div className="grid gap-1.5">
              <Label htmlFor="enrol-campaign">{t("campaign")}</Label>
              <Select id="enrol-campaign" value={campaignId} onValueChange={setCampaignId} placeholder={t("choose")} options={campaigns.map((c) => ({ value: c.id, label: `${c.name} (${t(`states.${c.state}`)})` }))} />
              {campaign && (
                <p role="status" className="text-sm text-text-secondary">
                  {t(`effect.${campaign.state}`)}
                </p>
              )}
            </div>
            <Facts items={facts.flatMap(([label, value]) => (value ? [{ key: label as string, label, value }] : []))} />
            <div className="grid gap-2 text-sm">
              <p className="font-medium">{t("consents")}</p>
              {consents.length ? <Facts items={consents.map((c, i) => ({ key: `${i}`, label: <span className="whitespace-pre-line [overflow-wrap:anywhere]">{c.text}</span>, value: t(c.checked ? "given" : "notGiven"), wide: true }))} /> : <p className="text-text-secondary">{t("noConsents")}</p>}
            </div>
          </>
        )}
      </div>
      <div className="grid gap-3">
        {/* Outside the scrolled part: nobody should miss what they are stating. */}
        {!closed && date && (
          <label className="flex min-h-8 cursor-pointer items-start gap-3 text-sm pointer-coarse:min-h-11">
            <Checkbox className="mt-0.5" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} aria-describedby="enrol-erased" />
            <span className="grid gap-1">
              <span className="font-medium">{t("erasedThere.anyway")}</span>
              <span id="enrol-erased" className="text-text-secondary">
                {t("erasedThere.when", { date })}
              </span>
            </span>
          </label>
        )}
        {!closed && (
          <label className="flex min-h-8 cursor-pointer items-start gap-3 text-sm pointer-coarse:min-h-11">
            <Checkbox className="mt-0.5" checked={basis} onChange={(e) => setBasis(e.target.checked)} aria-describedby="enrol-basis" />
            <span className="grid gap-1">
              <span className="font-medium">{t("basis")}</span>
              <span id="enrol-basis" className="text-text-secondary">
                {t("basisHelp")}
              </span>
            </span>
          </label>
        )}
        <FormMessage error={error} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t(closed ? "close" : "cancel")}</AlertDialogCancel>
          {!closed && (
            <Button
              type="button"
              pending={pending}
              disabled={!campaign || !basis || (date !== null && !anyway)}
              onClick={() =>
                start(async () => {
                  if (!campaign || !basis) return;
                  setError(undefined);
                  const result = await enrolLeadAction({ leadId, connectionId: preview.connectionId, print: preview.print, campaign, basis, erasedThere: erasedThere?.at ?? null });
                  if (result.ok) onDone();
                  else setError(errorText(result.error));
                })
              }
            >
              {t("confirm")}
            </Button>
          )}
        </AlertDialogFooter>
      </div>
    </AlertDialogContent>
  );
}

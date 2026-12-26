"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormPreview, type Screen } from "@/app/(app)/campaigns/forms/form-preview";
import { AdPreview } from "@/components/ad-preview";
import { clock } from "@/components/audio-player";
import { Facts } from "@/components/facts";
import { FormMessage } from "@/components/form-message";
import { MetaPreview } from "@/components/meta-preview";
import { TideProgress } from "@/components/tide-progress";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { Summary } from "@/lib/ad-generator/flow";
import { noteKey, tickedNotes } from "@/lib/ad-generator/steps";
import { builtForm, missingAcknowledgements, publishSteps } from "@/lib/ad-publish-plan";
import { useErrorText } from "@/lib/error-text";
import { metaAmountToMajor } from "@/lib/meta-currency";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useAdsetFacts } from "./adset-facts";
import { FormLook } from "./form-look";
import { CopiedFix, Fold, NoteText, StepBar, useGo } from "./parts";

/** Step 5: the ad (and its form) as people see them, what will be created, the notes to tick, and the one button that creates it all paused. */
export function CheckStep({ id, account, summary }: { id: string; account: string; summary: Summary }) {
  const { key, plan, startDate, compliance, copied, pageName, instagram, dsaMissing } = summary;
  const { goal = "leads", form, pixel, chat, video } = plan;
  const t = useTranslations("newAd.check");
  const all = useTranslations("newAd");
  const tp = useTranslations("publish");
  const errorText = useErrorText("newAd");
  const format = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  // By what they say: a summary that comes back with other notes comes back unticked.
  const [ticked, setTicked] = useState<string[]>([]);
  const notes = [...compliance, ...copied];
  const acknowledged = tickedNotes(notes, ticked);
  const [screen, setScreen] = useState<Screen>("intro");
  const [error, setError] = useState<string | null>(null);
  const [creating, startCreating] = useLongTask();
  const [going, go] = useGo();
  const names = new Intl.DisplayNames(locale, { type: "region", fallback: "code" });
  const money = format.number(Number(metaAmountToMajor(BigInt(plan.dailyBudget), plan.currency)), { style: "currency", currency: plan.currency });
  const day = format.dateTime(new Date(`${startDate}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const page = { id: plan.pageId, name: pageName };
  const adsetFacts = useAdsetFacts(plan.currency);

  const create = () =>
    startCreating(async () => {
      const [unread] = missingAcknowledgements(notes, acknowledged);
      if (unread !== undefined) {
        document.getElementById(`ad-note-${unread}`)?.focus();
        return setError(t("ticks"));
      }
      setError(null);
      const result = await runLong("createAd", id, key, acknowledged);
      if (result.ok) return go(`/generator/publish/${result.id}`);
      setError(errorText(result.error));
      // What was shown is over, or lacks a note: the page shows it anew, under a new key.
      if (result.error === "preview_expired" || result.error === "compliance_unconfirmed") router.refresh();
    });

  const tick = (i: number) => (
    <Checkbox
      id={`ad-note-${i}`}
      className="mt-0.5"
      checked={acknowledged.includes(i)}
      onChange={(e) => {
        setTicked(e.target.checked ? [...ticked, noteKey(notes[i])] : ticked.filter((k) => k !== noteKey(notes[i])));
        setError(null);
      }}
    />
  );

  const planned = (
    <section aria-labelledby="ad-plan" className="grid min-w-0 content-start gap-4">
      <h2 id="ad-plan" className="text-base font-medium">
        {t("planTitle")}
      </h2>
      <Facts
        items={[
          { key: "goal", label: t("goal"), value: all(`offer.goals.${goal}`) },
          ...(video ? [{ key: "video", label: t("video"), value: t("videoValue", { length: clock(video.durationMs / 1000) }) }] : []),
          { key: "campaign", label: t("campaign"), value: t(plan.campaign.kind === "new" ? "new" : "existing", { name: plan.campaign.name }) },
          { key: "adset", label: t("adset"), value: t(plan.adset ? "existing" : "new", { name: plan.adsetName }) },
          ...(plan.adset
            ? adsetFacts(plan.adset)
            : [
                { key: "budget", label: t("budget"), value: t("budgetValue", { budget: money, date: day }) },
                { key: "audience", label: t("audience"), value: t("audienceValue", { countries: format.list(plan.countries.map((c) => names.of(c) ?? c)), min: plan.ageMin, max: plan.ageMax }) },
              ]),
          { key: "adName", label: t("ad"), value: t("new", { name: plan.adName }) },
          ...(form ? [{ key: "form", label: t("formTitle"), value: t(form.kind === "new" ? "new" : "existing", { name: form.name }) }] : []),
          ...(goal === "traffic" || goal === "sales" ? [{ key: "site", label: t("site"), value: plan.websiteUrl }] : []),
          ...(pixel ? [{ key: "pixel", label: all("place.pixel.title"), value: all("place.pixel.value", { name: pixel.name, event: all(`place.pixel.events.${pixel.event}`) }) }] : []),
          ...(chat ? [{ key: "chat", label: all("place.chat.title"), value: [all(`place.chat.apps.${chat.app}`), chat.greeting, ...chat.questions].filter(Boolean).join(" · ") }] : []),
          { key: "where", label: t("where"), value: instagram ? t("whereBoth", { page: pageName, instagram, account }) : t("whereFacebook", { page: pageName, account }) },
        ]}
      />
      {plan.adset && <p className="max-w-prose text-sm text-text-secondary">{t("sharesBudget")}</p>}
      {dsaMissing && <p className="max-w-prose text-sm text-warning">{t("dsaMissing")}</p>}
    </section>
  );

  return (
    <form
      aria-label={t("form")}
      className="grid grid-cols-1 grid-rows-[minmax(0,1fr)_auto] gap-8"
      onSubmit={(e) => {
        e.preventDefault();
        if (!creating && !going) create();
      }}
    >
      <div className="grid content-start gap-10">
        <div className="grid items-start gap-x-10 gap-y-8 @2xl/main:grid-cols-2">
          <section aria-labelledby="ad-look" className="grid min-w-0 gap-3">
            <h2 id="ad-look" className="text-base font-medium">
              {t("ad")}
            </h2>
            <AdPreview
              adId={id}
              name={plan.headline}
              advertiser={pageName || account}
              creative={{ format: video ? "video" : "image", title: plan.headline, body: plan.primaryText, description: plan.description || null, cta: plan.cta, linkUrl: plan.websiteUrl, pageId: null, leadFormId: null, cards: [], videoId: null, bodies: [], titles: [] }}
              media={[]}
              hasThumbnail={false}
              imageSrc={`/api/generator/images/${plan.imageId}`}
              videoSrc={video && `/api/generator/videos/${video.id}`}
              className="max-w-sm"
            />
          </section>
          {form ? (
            <section aria-labelledby="ad-form-look" className="grid min-w-0 gap-3">
              <h2 id="ad-form-look" className="text-base font-medium">
                {t("formTitle")}
              </h2>
              {form.kind === "new" ? (
                <FormPreview form={builtForm({ form, websiteUrl: plan.websiteUrl })} page={pageName} screen={screen} onScreen={setScreen} />
              ) : (
                <div className="grid justify-items-start gap-3 text-sm">
                  <p className="[overflow-wrap:anywhere]">{form.name}</p>
                  <FormLook page={page} form={null} existing={form} />
                </div>
              )}
            </section>
          ) : (
            planned
          )}
        </div>

        {form && planned}

        {notes.length > 0 && (
          <fieldset className="grid gap-4">
            <legend className="mb-1 text-base font-medium">{t("notes")}</legend>
            <p className="text-sm text-text-secondary">{t("notesIntro")}</p>
            {compliance.map((note, i) => (
              <label key={i} className="flex max-w-prose cursor-pointer items-start gap-3">
                {tick(i)}
                <NoteText note={note} />
              </label>
            ))}
            {/* What is the same for all stands once: one text may have many such passages. */}
            {(["passage", "picture", "form"] as const).map((where) => {
              const marks = copied.flatMap((note, i) => (note.where === where ? [{ passage: note.passage, i: compliance.length + i }] : []));
              return (
                marks.length > 0 && (
                  <div key={where} role="group" aria-labelledby={`ad-copied-${where}`} className="grid max-w-prose justify-items-start gap-3 text-sm">
                    <div className="grid justify-items-start gap-1">
                      <Badge id={`ad-copied-${where}`} variant="warning">{all("copied.title")}</Badge>
                      <p className="text-xs text-text-secondary">{all("copied.fix")}</p>
                    </div>
                    {marks.map(({ passage, i }) => (
                      <label key={i} className="flex cursor-pointer items-start gap-3">
                        {tick(i)}
                        <span className="min-w-0 [overflow-wrap:anywhere]">{all(`copied.${where}`, { passage })}</span>
                      </label>
                    ))}
                    <CopiedFix id={id} where={where} />
                  </div>
                )
              );
            })}
          </fieldset>
        )}
        {video ? (
          <p className="max-w-prose text-sm text-text-secondary">{t("videoLater")}</p>
        ) : (
          <div>
            <Fold title={t("metaPreview")}>
              <MetaPreview load={(f) => runLong("publishPreview", id, f)} />
            </Fold>
          </div>
        )}
        <div className="grid gap-4">
          {/* The steps Meta is asked for, in order (one request: which one runs now is not known here). */}
          <TideProgress active={creating || going} label={tp("progress.label")} stages={publishSteps(plan).map((s) => ({ key: s, label: tp(`result.steps.${s}`) }))} expect={tp("progress.expectDialog")} />
          <FormMessage error={error} />
        </div>
      </div>
      <StepBar back={`/generator/${id}?step=place`}>
        <Button type="submit" size="lg" pending={creating || going}>
          {t("create")}
        </Button>
      </StepBar>
    </form>
  );
}

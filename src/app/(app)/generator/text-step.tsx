"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Control } from "@/components/picture-choice";
import { Textarea } from "@/components/textarea";
import { TideProgress } from "@/components/tide-progress";
import { Button, buttonVariants } from "@/components/ui/button";
import { Radio } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { COPY_ESTIMATE_USD } from "@/lib/ad-generator/constants";
import { LIMITS } from "@/lib/ad-generator/enforce";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import type { AdText } from "@/lib/ad-generator/steps";
import { fittingCta, type Goal, GOAL_CTAS } from "@/lib/ad-goals";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { chooseTextAction } from "./actions";
import { type AiBlock, AiNotice, NoteText, StepBar, useGo } from "./parts";
import { textsAsked, textsTaken } from "./write-next";

type Ad = CopyPackage["ads"][number];

/** The texts of an ad as fields, with its button; an ad that opens a chat has the app's own. */
function TextFields({ goal, value, onChange }: { goal: Goal; value: AdText; onChange: (change: Partial<AdText>) => void }) {
  const t = useTranslations("newAd.text");
  const tg = useTranslations("generator");
  return (
    <>
      <Textarea id="ad-primary" label={t("primaryText")} rows={7} required maxLength={3000} value={value.primaryText} onChange={(e) => onChange({ primaryText: e.target.value })} />
      <Field id="ad-headline" label={t("headline")} help={t("upTo", { max: LIMITS.headline })} required maxLength={LIMITS.headline} autoComplete="off" value={value.headline} onChange={(e) => onChange({ headline: e.target.value })} />
      <Field id="ad-description" label={t("description")} help={t("upTo", { max: LIMITS.description })} maxLength={LIMITS.description} autoComplete="off" value={value.description} onChange={(e) => onChange({ description: e.target.value })} />
      {GOAL_CTAS[goal].length > 1 && (
        <Control id="ad-cta" label={t("button")}>
          <Select id="ad-cta" value={value.cta} onValueChange={(cta) => onChange({ cta: cta as AdText["cta"] })} options={GOAL_CTAS[goal].map((c) => ({ value: c, label: tg(`ctas.${c}`) }))} />
        </Control>
      )}
    </>
  );
}

type Props = {
  id: string;
  goal: Goal;
  /** The version on screen; null while nothing is written yet. */
  versionId: string | null;
  ads: Ad[];
  /** The text picked before, when it is one of these. */
  picked: number | null;
  hint: string;
  blocked: AiBlock;
  /** History, export and the whole package, folded. */
  more?: ReactNode;
};

/** Step 2: the written versions as ads; one is picked and corrected in place. Without the AI the member writes the text. */
export function TextStep({ id, goal, versionId, ads, picked, hint: kept, blocked, more }: Props) {
  const t = useTranslations("newAd.text");
  const tg = useTranslations("generator");
  const errorText = useErrorText("newAd");
  const format = useFormatter();
  const router = useRouter();
  const [index, setIndex] = useState(picked ?? 0);
  // Texts written for another goal may have a button this one does not take.
  const [texts, setTexts] = useState(ads.map(({ primaryText, headline, description, cta }): AdText => ({ primaryText, headline, description, cta: fittingCta(goal, cta) })));
  const [editing, setEditing] = useState(false);
  const [own, setOwn] = useState<AdText>({ primaryText: "", headline: "", description: "", cta: goal === "leads" ? "learn_more" : GOAL_CTAS[goal][0] });
  // Without texts and without the AI the member writes; with the AI it is their choice.
  const [alone, setAlone] = useState(versionId === null && blocked !== null);
  const [asking, setAsking] = useState(false);
  const [hint, setHint] = useState(kept);
  const [error, setError] = useState<string | null>(null);
  // Asked for by the first step: the progress is on screen from the first frame.
  const [asked, setAsked] = useState(() => textsAsked(id));
  const [writing, startWriting] = useLongTask();
  const [saving, startSaving] = useLongTask();
  const [going, go] = useGo();
  const started = useRef(false);
  const busy = writing || asked;

  const write = (words?: string) =>
    startWriting(async () => {
      setError(null);
      const result = await runLong("writeTexts", id, words);
      setAsked(false);
      if (!result.ok) return setError(errorText(result.error));
      setAsking(false);
      // The new version is another set of cards: the page shows it under its own key.
      router.replace(`/generator/${id}?step=text`);
      router.refresh();
    });
  const writeRef = useRef(write);
  useEffect(() => {
    if (!asked || started.current) return;
    started.current = true;
    textsTaken();
    writeRef.current();
  }, [asked]);

  const next = () =>
    startSaving(async () => {
      setError(null);
      const result = await chooseTextAction(id, alone || versionId === null ? { versionId: null, adIndex: 0, text: own } : { versionId, adIndex: index, text: texts[index] });
      if (!result.ok) return setError(errorText(result.error));
      go(`/generator/${id}?step=image`);
    });
  const change = (part: Partial<AdText>) => setTexts((all) => all.map((x, i) => (i === index ? { ...x, ...part } : x)));
  const notes = ads[index]?.compliance ?? [];
  const cost = format.number(COPY_ESTIMATE_USD, { style: "currency", currency: "USD" });

  return (
    <form
      aria-label={t("form")}
      className="grid grid-cols-1 grid-rows-[minmax(0,1fr)_auto] gap-8"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || saving || going) return;
        if (versionId === null && !alone) write();
        else next();
      }}
    >
      <div className="grid content-start gap-6">
        <TideProgress active={busy} label={t(versionId ? "rewriting" : "writing")} expect={t("expect")} />
        {!busy && versionId === null && !alone && (
          <div className="grid justify-items-start gap-3">
            <p className="max-w-prose text-sm text-text-secondary">{t("none", { cost })}</p>
            <Button type="button" variant="link" className="px-0" onClick={() => setAlone(true)}>
              {t("alone")}
            </Button>
          </div>
        )}
        {!busy && versionId === null && alone && (
          <div className="grid max-w-xl gap-5">
            {blocked && <AiNotice blocked={blocked} />}
            <TextFields goal={goal} value={own} onChange={(part) => setOwn((v) => ({ ...v, ...part }))} />
          </div>
        )}

        {versionId !== null && (
          <fieldset inert={busy} className={cn("grid min-w-0 gap-4 transition-opacity", busy && "opacity-60")}>
            <legend className="sr-only">{t("legend")}</legend>
            <div className="grid items-start gap-4 @2xl/main:grid-cols-3">
              {ads.map((ad, i) => {
                const text = texts[i];
                const chosen = i === index;
                const open = chosen && editing;
                return (
                  <div key={i} className={cn("surface-panel relative grid min-w-0 content-start", chosen ? "shadow-[inset_0_0_0_2px_var(--foreground)]" : "hover:shadow-[inset_0_0_0_1px_var(--input)]")}>
                    <label className="flex min-h-11 cursor-pointer items-center gap-2 px-4 pt-1 text-sm font-medium">
                      <Radio
                        name="ad-text"
                        className="z-1"
                        aria-label={t("option", { n: i + 1, headline: text.headline })}
                        checked={chosen}
                        onChange={() => {
                          setIndex(i);
                          setEditing(false);
                        }}
                      />
                      {t("version", { n: i + 1 })}
                      {/* The whole card picks its text, except while its fields are open. */}
                      {!open && <span aria-hidden="true" className="absolute inset-0" />}
                    </label>
                    {open ? (
                      <div className="grid gap-4 px-4 pt-1 pb-4">
                        <TextFields goal={goal} value={text} onChange={change} />
                      </div>
                    ) : (
                      <>
                        <p className={cn("mx-4 mb-3 text-sm whitespace-pre-line [overflow-wrap:anywhere]", !chosen && "line-clamp-4")}>{text.primaryText}</p>
                        <div className="flex flex-wrap items-center gap-3 bg-muted mx-0.5 px-3.5 py-3">
                          <div className="grid min-w-32 flex-1 gap-0.5">
                            <p className="text-sm font-medium [overflow-wrap:anywhere]">{text.headline}</p>
                            {text.description && <p className="text-xs text-text-secondary">{text.description}</p>}
                          </div>
                          <span className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "pointer-events-none")}>{tg(`ctas.${text.cta}`)}</span>
                        </div>
                      </>
                    )}
                    {chosen && (
                      <div className="relative p-3">
                        <Button type="button" variant="secondary" size="sm" aria-expanded={editing} onClick={() => setEditing(!editing)}>
                          {t(editing ? "edited" : "edit")}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </fieldset>
        )}

        {versionId !== null && !busy && notes.length > 0 && (
          <section aria-labelledby="ad-notes" className="grid gap-3">
            <h2 id="ad-notes" className="text-sm font-medium">
              {t("notes", { n: index + 1 })}
            </h2>
            <ul className="grid max-w-prose gap-4">
              {notes.map((note, i) => (
                <li key={i}>
                  <NoteText note={note} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {versionId !== null && !busy && (
          <div className="grid justify-items-start gap-3">
            {blocked ? (
              <AiNotice blocked={blocked} />
            ) : asking ? (
              <div className="grid w-full max-w-xl gap-3">
                <Field id="ad-hint" label={t("hint")} help={t("hintHelp")} maxLength={500} autoComplete="off" value={hint} onChange={(e) => setHint(e.target.value)} onKeyDown={(e) => {
                  // Enter asks for the texts, it does not leave the step.
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  write(hint);
                }} />
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Button type="button" variant="secondary" onClick={() => write(hint)}>
                    {t("rewrite")}
                  </Button>
                  <span className="text-xs text-muted-foreground tabular-nums">{t("cost", { cost })}</span>
                </div>
              </div>
            ) : (
              <Button type="button" variant="secondary" onClick={() => setAsking(true)}>
                {t("again")}
              </Button>
            )}
          </div>
        )}
        <FormMessage error={error} />
        {!busy && more}
      </div>
      <StepBar back={`/generator/${id}?step=offer`}>
        <Button type="submit" size="lg" pending={saving || going} disabled={busy}>
          {t(versionId === null && !alone ? "write" : "next")}
        </Button>
      </StepBar>
    </form>
  );
}

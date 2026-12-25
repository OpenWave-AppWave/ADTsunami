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
import type { AdText, Picked } from "@/lib/ad-generator/steps";
import type { Writing } from "@/lib/ad-generator/writing";
import { fittingCta, type Goal, GOAL_CTAS } from "@/lib/ad-goals";
import { useErrorText } from "@/lib/error-text";
import { runLeaving, runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { chooseTextAction } from "./actions";
import { isActive, type Saved, useAutosave, useWriting } from "./live";
import { type AiBlock, AiNotice, Elsewhere, NoteText, RunCost, SaveNote, StepBar, useGo } from "./parts";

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
  /** What the AI had written, and what was kept, when the page was rendered. */
  start: Writing;
  /** An earlier version the member asked for: it stays on screen whatever is written meanwhile. */
  pinned: boolean;
  hint: string;
  blocked: AiBlock;
  /** History, export and the whole package, folded. */
  more?: ReactNode;
};

/** What the member did with one set of texts: the one they are at, and their words. */
type Mine = { set: string; index: number; edits: Record<number, AdText>; editing: boolean };
/** Words waiting to be saved; `known`: the ones they replace, for texts that have no version yet. */
type Pending = { set: string; into: "version" | "run" | "own"; adIndex: number; text: AdText; known: AdText | null };

const OWN = "own";
const isText = ({ primaryText, headline }: AdText) => Boolean(primaryText.trim() && headline.trim());
const samePick = (a: Picked | null, b: Picked | null) => a?.versionId === b?.versionId && a?.adIndex === b?.adIndex;

/** Step 2: the texts as ads, each as soon as it is written; one is picked and corrected in place. Without the AI the member writes the text. */
export function TextStep({ id, goal, versionId, ads, picked, start, pinned, hint: kept, blocked, more }: Props) {
  const t = useTranslations("newAd.text");
  const tg = useTranslations("generator");
  const errorText = useErrorText("newAd");
  const format = useFormatter();
  const router = useRouter();
  const live = useWriting(id, start);
  const { writing: now, setWriting, change, askNow } = live;
  const writing = now ?? start;
  const { draft } = writing;
  const run = writing.texts;
  const active = isActive(run);
  // The set is whole, and the page does not show its version yet.
  const arrived = run?.state === "done" && !(start.texts?.id === run.id && start.texts.state === "done");
  const stopped = (run?.state === "failed" || run?.state === "cancelled") && !run.versionId ? run : null;
  const shownRun = !pinned && run && (active || arrived || stopped?.ads.some((part) => part.ad)) ? run : null;
  // One set of texts keeps its name from its first word to its version, so nothing a member opened closes when it is whole.
  const set = shownRun?.id ?? (start.texts?.state === "done" ? start.texts.id : "first");
  const cards = shownRun
    ? shownRun.ads.map(({ text, ad }) => ({ text: { ...text, cta: fittingCta(goal, text.cta ?? GOAL_CTAS[goal][0]) }, ready: ad !== null, notes: ad?.compliance ?? [] }))
    : // Texts written for another goal may have a button this one does not take.
      ads.map(({ primaryText, headline, description, cta, compliance }) => ({ text: { primaryText, headline, description, cta: fittingCta(goal, cta) }, ready: true, notes: compliance }));

  const [mine, setMine] = useState<Mine | null>(null);
  const typed = shownRun && draft?.run === shownRun.id ? draft : null;
  const here: Mine = mine?.set === set ? mine : { set, index: shownRun ? (typed?.adIndex ?? 0) : (picked ?? 0), edits: typed?.texts ?? {}, editing: false };
  const { index, editing } = here;
  const textAt = (i: number) => here.edits[i] ?? cards[i].text;

  const ownStart: AdText = (draft?.run === null && draft.texts[0]) || { primaryText: "", headline: "", description: "", cta: goal === "leads" ? "learn_more" : GOAL_CTAS[goal][0] };
  const [own, setOwn] = useState<AdText | null>(null);
  // Without texts and without the AI the member writes; with the AI it is their choice.
  const [alone, setAlone] = useState(versionId === null && (blocked !== null || start.draft?.run === null));
  const writesOwn = alone && versionId === null && !shownRun;
  const [asking, setAsking] = useState(false);
  const [hint, setHint] = useState(kept);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [asked, startAsking] = useLongTask();
  const [saving, startSaving] = useLongTask();
  const [going, go] = useGo();

  // ---- Keeping what the member picks and types

  const pending = useRef<Pending[]>([]);
  /** Where saving has got to: the version the last words went into, and the words kept beside a run. */
  const chain = useRef<{ set: string; versionId: string; pick: Picked } | null>(null);
  const keptWords = useRef(new Map<string, AdText>());
  const force = useRef(false);
  const [basis, setBasis] = useState(start.pick);
  const at = (of: string) => (chain.current?.set === of ? chain.current : { versionId, pick: basis });

  const save = async (): Promise<Saved> => {
    for (let next = pending.current[0]; next; next = pending.current[0]) {
      const { into, adIndex, text } = next;
      if (into === "version" && !isText(text)) return "short";
      const words = `${next.set}:${adIndex}`;
      const place = at(next.set);
      const choice = {
        adIndex,
        text,
        versionId: into === "version" ? place.versionId : null,
        run: into === "run" ? next.set : null,
        ...(!force.current && (into === "version" ? { knownPick: place.pick } : { knownText: keptWords.current.get(words) ?? next.known })),
      };
      const result = await change(() => runLeaving("keepText", id, choice));
      if (!result.ok) {
        setConflict(result.error === "changed_elsewhere");
        if (result.error === "changed_elsewhere") return "conflict";
        setError(errorText(result.error));
        return "failed";
      }
      // Newer words of the same text may have come meanwhile.
      if (pending.current[0] === next) pending.current.shift();
      force.current = false;
      keptWords.current.set(words, text);
      const { pick } = result;
      if (pick && into !== "own") {
        chain.current = { set: next.set, versionId: pick.versionId, pick };
        setBasis(pick);
        setWriting((w) => w && { ...w, pick });
      }
      setConflict(false);
      setError(null);
    }
    return "saved";
  };
  const autosave = useAutosave(save);
  const keep = (into: Pending["into"], adIndex: number, text: AdText) => {
    const name = into === "own" ? OWN : set;
    const same = (p: Pending) => p.set === name && p.adIndex === adIndex;
    const known = pending.current.find(same)?.known ?? (into === "own" ? (draft?.run === null ? draft.texts[0] : null) : (typed?.texts[adIndex] ?? null)) ?? null;
    pending.current = [...pending.current.filter((p) => !same(p)), { set: name, into, adIndex, text, known }];
    autosave.later();
  };
  const into = shownRun ? "run" : "version";
  const choose = (i: number) => {
    setMine({ ...here, index: i, editing: false });
    keep(into, i, textAt(i));
  };
  const edit = (part: Partial<AdText>) => {
    const text = { ...textAt(index), ...part };
    setMine({ ...here, edits: { ...here.edits, [index]: text } });
    keep(into, index, text);
  };

  // Somebody else picked or corrected a text: shown, unless this page has words of its own to save.
  const quiet = autosave.state === null || autosave.state === "saved";
  const [elsewhere, setElsewhere] = useState(0);
  if (!samePick(writing.pick, basis) && (shownRun || quiet)) {
    setBasis(writing.pick);
    if (!shownRun) {
      setMine(null);
      setElsewhere(elsewhere + 1);
    }
  }
  useEffect(() => {
    if (!elsewhere) return;
    chain.current = null;
    router.refresh();
  }, [elsewhere, router]);
  const { flush } = autosave;
  useEffect(() => {
    if (arrived) void flush().then(() => router.refresh());
  }, [arrived, flush, router]);

  const theirs = () => {
    pending.current = [];
    chain.current = null;
    keptWords.current.clear();
    autosave.drop();
    setMine(null);
    setOwn(null);
    setConflict(false);
    askNow();
    router.refresh();
  };
  const ours = () => {
    force.current = true;
    void autosave.flush();
  };

  // ---- The AI

  const write = (options: { hint?: string; first?: boolean } = {}) =>
    startAsking(async () => {
      setError(null);
      await autosave.flush();
      const result = await change(() => runLong("startWriting", id, "texts", options));
      if (!result.ok) return setError(errorText(result.error));
      setAsking(false);
      askNow();
      if (pinned) router.replace(`/generator/${id}?step=text`);
    });
  const cancel = () =>
    startAsking(async () => {
      const result = await change(() => runLong("cancelTexts", id));
      if (!result.ok) setError(errorText(result.error));
      askNow();
    });
  const writeRef = useRef(write);
  const begin = !blocked && !alone && versionId === null && start.texts === null;
  const begun = useRef(false);
  // Nobody asked for this ad's texts yet: opening the step does. The server starts them once, whoever opens it.
  useEffect(() => {
    if (!begin || begun.current) return;
    begun.current = true;
    writeRef.current({ first: true });
  }, [begin]);

  const next = () =>
    startSaving(async () => {
      setError(null);
      const saved = await autosave.flush();
      if (saved === "short") return setError(t("short"));
      if (saved !== "saved") return;
      const place = at(set);
      const text = writesOwn ? (own ?? ownStart) : textAt(index);
      const choice = writesOwn ? { versionId: null, adIndex: 0, text } : shownRun ? { versionId: null, run: shownRun.id, adIndex: index, text } : { versionId: place.versionId, adIndex: index, text, knownPick: place.pick };
      const result = await change(() => chooseTextAction(id, choice));
      if (!result.ok) return result.error === "changed_elsewhere" ? setConflict(true) : setError(errorText(result.error));
      go(`/generator/${id}?step=image`);
    });

  const busy = active || arrived || (asked && !cards.length);
  const nothing = !busy && !cards.length;
  const ready = Boolean(cards[index]?.ready);
  const stale = !busy && !stopped && versionId !== null && writing.kept.stale;
  const notes = ready ? cards[index].notes : [];
  const cost = format.number(COPY_ESTIMATE_USD, { style: "currency", currency: "USD" });

  return (
    <form
      aria-label={t("form")}
      className="grid grid-cols-1 grid-rows-[minmax(0,1fr)_auto] gap-8"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || asked || saving || going) return;
        if (nothing && !writesOwn) write();
        else next();
      }}
    >
      <div className="grid content-start gap-6">
        <div className="contents">
          <TideProgress active={busy} label={t(versionId ? "rewriting" : "writing")} expect={t("expect")} />
          {active && !pinned && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button type="button" variant="secondary" size="sm" pending={asked} onClick={cancel}>
                {t("stop")}
              </Button>
              {cards.some((card) => card.ready) && <p className="text-xs text-muted-foreground">{t("pickAlready")}</p>}
            </div>
          )}
        </div>
        {/* Said once, when all of them are there. */}
        <p role="status" className="sr-only">
          {run?.state === "done" && start.texts?.state !== "done" ? t("done") : ""}
        </p>
        {stopped && !asked && (
          <div role={stopped.state === "failed" ? "alert" : "status"} className="grid max-w-prose justify-items-start gap-2 text-sm">
            <p className={stopped.state === "failed" ? "text-destructive" : undefined}>{stopped.state === "failed" ? errorText(stopped.error ?? "generic") : t("stopped")}</p>
            <p className="text-text-secondary">
              {shownRun && `${t("finishedStay")} `}
              <RunCost run={stopped} />
            </p>
            {!nothing && (
              <Button type="button" variant="secondary" size="sm" onClick={() => write()}>
                {t("retry")}
              </Button>
            )}
          </div>
        )}
        {((active && run?.stale) || stale) && (
          <div role="status" className="grid max-w-prose justify-items-start gap-2 text-sm">
            <p className="text-warning">{t("earlier")}</p>
            {!blocked && (
              <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button type="button" variant="secondary" size="sm" pending={asked} onClick={() => write()}>
                  {t("anew")}
                </Button>
                <span className="text-xs text-muted-foreground tabular-nums">{t("cost", { cost })}</span>
              </span>
            )}
          </div>
        )}
        {nothing && !writesOwn && (
          <div className="grid justify-items-start gap-3">
            {!stopped && <p className="max-w-prose text-sm text-text-secondary">{t("none", { cost })}</p>}
            <Button type="button" variant="link" className="px-0" onClick={() => setAlone(true)}>
              {t("alone")}
            </Button>
          </div>
        )}
        {nothing && writesOwn && (
          <div className="grid max-w-xl gap-5">
            {blocked && <AiNotice blocked={blocked} />}
            <TextFields
              goal={goal}
              value={own ?? ownStart}
              onChange={(part) => {
                const text = { ...(own ?? ownStart), ...part };
                setOwn(text);
                keep("own", 0, text);
              }}
            />
          </div>
        )}

        {cards.length > 0 && (
          <fieldset className="grid min-w-0 gap-4">
            <legend className="sr-only">{t("legend")}</legend>
            <div className="grid items-start gap-4 @2xl/main:grid-cols-3">
              {cards.map((card, i) => {
                const text = textAt(i);
                const chosen = i === index && card.ready;
                const open = chosen && editing;
                return (
                  <div key={i} aria-busy={!card.ready || undefined} className={cn("surface-panel relative grid min-w-0 content-start", chosen ? "shadow-[inset_0_0_0_2px_var(--foreground)]" : card.ready && "hover:shadow-[inset_0_0_0_1px_var(--input)]")}>
                    <label className={cn("flex min-h-11 items-center gap-2 px-4 pt-1 text-sm font-medium", card.ready && "cursor-pointer")}>
                      <Radio name="ad-text" className="z-1" aria-label={card.ready ? t("option", { n: i + 1, headline: text.headline }) : t(active ? "unfinished" : "cut", { n: i + 1 })} disabled={!card.ready} checked={chosen} onChange={() => choose(i)} />
                      {t("version", { n: i + 1 })}
                      {!card.ready && <span className="ml-auto text-xs font-normal text-muted-foreground">{t(active ? "beingWritten" : "notFinished")}</span>}
                      {/* The whole card picks its text, except while its fields are open. */}
                      {card.ready && !open && <span aria-hidden="true" className="absolute inset-0" />}
                    </label>
                    {open ? (
                      <div className="grid gap-4 px-4 pt-1 pb-4">
                        <TextFields goal={goal} value={text} onChange={edit} />
                      </div>
                    ) : (
                      <>
                        {/* While they are written nothing is cut short, so that no text jumps when it is finished. */}
                        <p className={cn("mx-4 mb-3 text-sm whitespace-pre-line [overflow-wrap:anywhere]", !chosen && !busy && "line-clamp-4")}>{text.primaryText}</p>
                        {(card.ready || text.headline) && (
                          <div className="flex flex-wrap items-center gap-3 bg-muted mx-0.5 px-3.5 py-3">
                            <div className="grid min-w-32 flex-1 gap-0.5">
                              <p className="text-sm font-medium [overflow-wrap:anywhere]">{text.headline}</p>
                              {text.description && <p className="text-xs text-text-secondary">{text.description}</p>}
                            </div>
                            {card.ready && <span className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "pointer-events-none")}>{tg(`ctas.${text.cta}`)}</span>}
                          </div>
                        )}
                      </>
                    )}
                    {chosen && (
                      <div className="relative p-3">
                        <Button type="button" variant="secondary" size="sm" aria-expanded={editing} onClick={() => setMine({ ...here, editing: !editing })}>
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
        {conflict && (
          <Elsewhere onTheirs={theirs} onMine={ours}>
            {t("changedElsewhere")}
          </Elsewhere>
        )}

        {notes.length > 0 && (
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

        {cards.length > 0 && !busy && !stopped && !stale && (
          <div className="grid justify-items-start gap-3">
            {blocked ? (
              <AiNotice blocked={blocked} />
            ) : asking ? (
              <div className="grid w-full max-w-xl gap-3">
                <Field id="ad-hint" label={t("hint")} help={t("hintHelp")} maxLength={500} autoComplete="off" value={hint} onChange={(e) => setHint(e.target.value)} onKeyDown={(e) => {
                  // Enter asks for the texts, it does not leave the step.
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  if (!asked) write({ hint });
                }} />
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Button type="button" variant="secondary" pending={asked} onClick={() => write({ hint })}>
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
        {!shownRun && more}
      </div>
      <StepBar back={`/generator/${id}?step=offer`}>
        <span className="flex items-center gap-4">
          <SaveNote state={autosave.state} />
          <Button type="submit" size="lg" pending={saving || going} disabled={busy || (cards.length > 0 && !ready)}>
            {t(nothing && !writesOwn ? (stopped ? "retry" : "write") : "next")}
          </Button>
        </span>
      </StepBar>
    </form>
  );
}

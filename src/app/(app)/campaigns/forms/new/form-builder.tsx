"use client";

import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Facts } from "@/components/facts";
import { Field } from "@/components/field";
import { useLeaveGuard } from "@/components/leave-guard";
import { Panel } from "@/components/panel";
import { SegmentedControl } from "@/components/segmented-control";
import { Textarea } from "@/components/textarea";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox, Radio } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useErrorText } from "@/lib/error-text";
import { checkForm, CONTACT_FIELDS, type ContactField, FORM_LIMITS, FORM_LOCALES, type FormLocale, formTexts, type LeadForm } from "@/lib/lead-form";
// Types only: the server modules stay out of the browser bundle.
import type { FormProposal } from "@/lib/lead-form-proposal";
import type { BuilderStart } from "@/lib/lead-forms";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { Refusal, type Refused } from "../../refusal";
import { unanswered } from "../../use-preview";
import { FormPreview, type Screen } from "../form-preview";
import { LostList } from "../lost-list";

// While it is edited, a question keeps its answers as typed (one a line) and both lists keep an identity for React.
type Question = { id: string; text: string; kind: "open" | "choice"; options: string };
type Draft = Omit<LeadForm, "questions" | "consents"> & { questions: Question[]; consents: Omit<LeadForm["consents"], "boxes"> & { boxes: { id: string; text: string; required: boolean }[] } };

const newId = () => crypto.randomUUID();
const asQuestions = (questions: LeadForm["questions"], id: (i: number) => string = newId): Question[] => questions.map((q, i) => ({ ...q, options: q.options.join("\n"), id: id(i) }));
// Numbered, not random: the server and the browser draw the first form alike.
const toDraft = (form: LeadForm): Draft => ({ ...form, questions: asQuestions(form.questions, String), consents: { ...form.consents, boxes: form.consents.boxes.map((box, i) => ({ ...box, id: String(i) })) } });
const toForm = ({ questions, consents, ...rest }: Draft): LeadForm => ({
  ...rest,
  questions: questions.map(({ text, kind, options }) => ({ text, kind, options: kind === "open" ? [] : options.split("\n").map((o) => o.trim()).filter(Boolean) })),
  consents: { ...consents, boxes: consents.boxes.map(({ text, required }) => ({ text, required })) },
});

function emptyForm(locale: FormLocale): LeadForm {
  const { privacy, thankYou } = formTexts(locale);
  return {
    name: "",
    locale,
    higherIntent: false,
    intro: { headline: "", text: "" },
    contact: ["full_name", "email", "phone_number"],
    questions: [],
    privacy: { url: "", text: privacy },
    consents: { title: "", text: "", boxes: [] },
    thankYou: { ...thankYou, button: "website", website: "", phone: "" },
  };
}

/** The parts the AI proposes, as one text each, to tell what the member wrote from what was there before. */
const PARTS = ["intro", "questions", "thankYou"] as const;
type Part = (typeof PARTS)[number];
const wording = ({ intro, questions, thankYou }: Pick<LeadForm, "intro" | "questions"> & { thankYou: FormProposal["thankYou"] }): Record<Part, string> => ({
  intro: [intro.headline, intro.text].join("\n").trim(),
  questions: questions.map((q) => [q.text, ...q.options].join("\n")).join("\n"),
  thankYou: [thankYou.headline, thankYou.text, thankYou.buttonText].join("\n").trim(),
});
const withPart = (draft: Draft, part: Part, proposal: FormProposal): Draft =>
  part === "intro" ? { ...draft, intro: proposal.intro } : part === "questions" ? { ...draft, questions: asQuestions(proposal.questions) } : { ...draft, thankYou: { ...draft.thankYou, ...proposal.thankYou } };

/** A language by name, with its country only where Meta has several of it. */
function languageName(names: Intl.DisplayNames, code: FormLocale) {
  if (code === "ES_LA") return names.of("es-419") ?? code;
  const language = code.slice(0, 2).toLowerCase();
  return names.of(FORM_LOCALES.filter((l) => l.startsWith(code.slice(0, 2))).length > 1 ? `${language}-${code.slice(3)}` : language) ?? code;
}

type Props = { pages: BuilderStart["pages"]; /** The Page to start with. */ page: string | null; /** The ad that waits for the form: it opens again with the new one. */ back: string | null; copy: BuilderStart["copy"]; /** The member's own language, for a new form. */ locale: FormLocale; aiReady: boolean };

/** Builds a lead form: every section beside a live preview, a review, then exactly one write. */
export function FormBuilder({ pages, page: asked, back, copy, locale, aiReady }: Props) {
  const t = useTranslations("forms.builder");
  const tf = useTranslations("forms");
  const contactName = useTranslations("generator.prefill");
  const common = useTranslations("common");
  const errorText = useErrorText("adActions");
  const format = useFormatter();
  const appLocale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const formElement = useRef<HTMLFormElement>(null);
  const submit = useRef<HTMLButtonElement>(null);

  const [pageId, setPageId] = useState(pages.find((p) => p.id === (copy?.pageId ?? asked))?.id ?? pages[0].id);
  const [draft, setDraft] = useState<Draft>(() => toDraft(copy ? { ...copy.form, name: t("copyName", { name: copy.form.name.slice(0, FORM_LIMITS.name - 20).trimEnd() }) } : emptyForm(locale)));
  const [screen, setScreen] = useState<Screen>("intro");
  // Counts the tries: from the first one on every field says what is wrong with it, and each moves the focus there.
  const [tries, setTries] = useState(0);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [review, setReview] = useState<{ key: string; page: string; form: LeadForm } | null>(null);
  const [open, setOpen] = useState(false);
  const [checking, startChecking] = useLongTask();
  const [saving, startSaving] = useLongTask();
  // A new object each time, so that the same control can take the focus twice.
  const [focus, setFocus] = useState<{ id: string } | null>(null);

  const [offer, setOffer] = useState("");
  const [proposing, startProposing] = useLongTask();
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<{ value: FormProposal; kept: Part[] } | null>(null);
  /** What the three parts said before the member touched them: the start of a new form, or the last proposal. */
  const [given, setGiven] = useState(() => (copy ? { intro: "", questions: "", thankYou: "" } : wording(emptyForm(locale))));

  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  }, [draft]);

  const form = toForm(draft);
  // Without the policy and the site, which fill themselves from the Page's newest form.
  const typed = JSON.stringify([{ ...form, privacy: null, thankYou: { ...form.thankYou, website: "" } }, offer]);
  const [first] = useState(typed);
  const [done, setDone] = useState(false);
  const guard = useLeaveGuard(typed !== first && !done);
  const checked = checkForm(form);
  const problems = tries > 0 && !checked.ok ? checked.problems : {};
  const problem = (path: string) => {
    const found = problems[path];
    return found && tf(`problems.${found.code as "required"}`, { max: found.max ?? 0 });
  };

  useEffect(() => {
    if (tries) formElement.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [tries]);
  useEffect(() => {
    if (!focus) return;
    const target = document.getElementById(focus.id) as HTMLButtonElement | null;
    // At the end of the list the pressed arrow is off: its pair takes the focus.
    (target?.disabled ? document.getElementById(focus.id.replace(/(up|down)$/, (end) => (end === "up" ? "down" : "up"))) : target)?.focus();
  }, [focus]);

  // The privacy policy and website of the Page's newest form, where the member has typed nothing of their own.
  const filled = useRef({ url: "", website: "" });
  useEffect(() => {
    let stale = false;
    void runLong("formDefaults", pageId).then((result) => {
      if (stale || !result.ok) return;
      const { url, website } = filled.current;
      filled.current = { url: result.privacy?.url ?? "", website: result.website };
      setDraft((d) => ({
        ...d,
        privacy: d.privacy.url.trim() === url ? (result.privacy ?? { ...d.privacy, url: "" }) : d.privacy,
        thankYou: d.thankYou.website.trim() === website ? { ...d.thankYou, website: result.website } : d.thankYou,
      }));
    });
    return () => {
      stale = true;
    };
  }, [pageId]);

  const set = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));
  const setIntro = (change: Partial<Draft["intro"]>) => setDraft((d) => ({ ...d, intro: { ...d.intro, ...change } }));
  const setPrivacy = (change: Partial<Draft["privacy"]>) => setDraft((d) => ({ ...d, privacy: { ...d.privacy, ...change } }));
  const setConsents = (change: Partial<Draft["consents"]>) => setDraft((d) => ({ ...d, consents: { ...d.consents, ...change } }));
  const setEnd = (change: Partial<Draft["thankYou"]>) => setDraft((d) => ({ ...d, thankYou: { ...d.thankYou, ...change } }));
  const setQuestion = (id: string, change: Partial<Question>) => setDraft((d) => ({ ...d, questions: d.questions.map((q) => (q.id === id ? { ...q, ...change } : q)) }));
  const setBox = (id: string, change: Partial<Draft["consents"]["boxes"][number]>) => setConsents({ boxes: draft.consents.boxes.map((b) => (b.id === id ? { ...b, ...change } : b)) });

  /** The ready texts follow the form's language until the member writes their own. */
  const chooseLocale = (next: FormLocale) => {
    const [was, is] = [formTexts(draft.locale), formTexts(next)];
    const swap = (value: string, from: string, to: string) => (value === from ? to : value);
    const thankYou = {
      headline: swap(draft.thankYou.headline, was.thankYou.headline, is.thankYou.headline),
      text: swap(draft.thankYou.text, was.thankYou.text, is.thankYou.text),
      buttonText: swap(draft.thankYou.buttonText, was.thankYou.buttonText, is.thankYou.buttonText),
    };
    if (wording(form).thankYou === given.thankYou) setGiven({ ...given, thankYou: wording({ ...form, thankYou }).thankYou });
    set({
      locale: next,
      privacy: { ...draft.privacy, text: swap(draft.privacy.text, was.privacy, is.privacy) },
      consents: { ...draft.consents, title: swap(draft.consents.title, was.consents.title, is.consents.title), text: swap(draft.consents.text, was.consents.text, is.consents.text) },
      thankYou: { ...draft.thankYou, ...thankYou },
    });
  };

  const addQuestion = () => {
    const question = { id: newId(), text: "", kind: "choice" as const, options: "" };
    set({ questions: [...draft.questions, question] });
    setFocus({ id: `form-question-${question.id}` });
  };
  const moveQuestion = (i: number, by: 1 | -1) => {
    const questions = [...draft.questions];
    [questions[i], questions[i + by]] = [questions[i + by], questions[i]];
    set({ questions });
    setFocus({ id: `form-question-${draft.questions[i].id}-${by < 0 ? "up" : "down"}` });
  };
  const addConsent = () => {
    const box = { id: newId(), text: "", required: false };
    const { consents } = formTexts(draft.locale);
    setConsents({ title: draft.consents.title || consents.title, text: draft.consents.text || consents.text, boxes: [...draft.consents.boxes, box] });
    setFocus({ id: `form-consent-${box.id}` });
  };

  const propose = () =>
    startProposing(async () => {
      setProposalError(null);
      setProposal(null);
      const result = await runLong("proposeForm", { offer, locale: draft.locale, higherIntent: draft.higherIntent });
      if (!result.ok) return setProposalError(result.error);
      const value = result.proposal;
      // What the member wrote stays, also what they typed while the AI was writing.
      const now = wording(toForm(latest.current));
      const kept = PARTS.filter((part) => now[part] !== "" && now[part] !== given[part]);
      const taken = PARTS.filter((part) => !kept.includes(part));
      setDraft((d) => taken.reduce((next, part) => withPart(next, part, value), d));
      const said = wording(value);
      setGiven((g) => ({ ...g, ...Object.fromEntries(taken.map((part) => [part, said[part]])) }));
      setProposal({ value, kept });
    });
  const replace = (part: Part) => {
    if (!proposal) return;
    setDraft((d) => withPart(d, part, proposal.value));
    setGiven({ ...given, [part]: wording(proposal.value)[part] });
    setProposal({ ...proposal, kept: proposal.kept.filter((p) => p !== part) });
    setFocus({ id: "form-proposal" });
  };

  const check = async (valid: LeadForm, told: Refused | null = null) => {
    setRefused(null);
    const result = await runLong("previewForm", { pageId, form: valid });
    if (!result.ok) {
      setOpen(false);
      return setRefused(result);
    }
    setReview({ key: result.key, page: result.page, form: valid });
    setRefused(told);
    setOpen(true);
  };
  const create = () =>
    startSaving(async () => {
      if (!review) return;
      setRefused(null);
      const result = await runLong("applyForm", review.key);
      if (result.ok) {
        setDone(true);
        toast({ title: t("done", { name: review.form.name }) });
        router.push(back ? `${back}${back.includes("?") ? "&" : "?"}form=${result.readBack}` : "/campaigns/forms");
        return;
      }
      // The review ran out: it opens again with the same form, to be confirmed once more.
      if (result.error === "preview_expired") return check(review.form, result);
      setRefused(result);
      if (!unanswered(result.error)) setOpen(false);
    });

  const section = (key: string, title: string, shows: Screen | null, children: ReactNode, description?: ReactNode) => (
    <Panel aria-labelledby={`form-${key}-title`} title={<span id={`form-${key}-title`}>{title}</span>} description={description} bodyClassName="grid gap-5" onFocusCapture={shows ? () => setScreen(shows) : undefined}>
      {children}
    </Panel>
  );
  const choice = (group: string, checkedNow: boolean, onChoose: () => void, title: string, help?: string) => (
    <label key={title} className="flex w-fit cursor-pointer items-start gap-3 text-sm">
      <Radio name={`form-${group}`} className="mt-0.5" checked={checkedNow} onChange={onChoose} />
      <span className="grid gap-0.5">
        {title}
        {help && <span className="max-w-prose text-xs text-muted-foreground">{help}</span>}
      </span>
    </label>
  );
  const iconButton = (label: string, icon: ReactNode, onClick: () => void, more: { id?: string; disabled?: boolean } = {}) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} onClick={onClick} {...more}>
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
  const note = (path: string, id?: string) => problem(path) && <p id={id} className="text-xs text-destructive">{problem(path)}</p>;

  const names = new Intl.DisplayNames(appLocale, { type: "language" });
  const { intro, questions, consents, privacy, thankYou } = draft;
  const nameTaken = refused?.error === "form_name_taken" ? errorText(refused.error) : undefined;
  const unreachable = !draft.contact.includes("email") && !draft.contact.includes("phone_number");
  const contactProblem = problem("contact");
  const quote = proposal && wording(proposal.value);

  return (
    <div className="grid items-start gap-x-10 gap-y-10 @3xl/main:grid-cols-[minmax(0,40rem)_minmax(0,22rem)]">
      <form
        ref={formElement}
        noValidate
        aria-label={t(copy ? "titleCopy" : "title")}
        className="grid min-w-0 gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (checking) return;
          if (checked.ok) startChecking(() => check(checked.form));
          else setTries(tries + 1);
        }}
      >
        {copy && copy.lost.length > 0 && (
          <Panel aria-label={t("lost")} bodyClassName="pt-4">
            <LostList title={t("lost")} lost={copy.lost} />
          </Panel>
        )}
        {/* What is being checked stays as it is until the review answers. */}
        <div inert={checking} className="grid gap-5">
          {section(
            "ai",
            t("ai.title"),
            null,
            aiReady ? (
              <>
                <Textarea id="form-offer" label={t("ai.offer")} help={t("ai.offerHelp")} rows={3} maxLength={2000} value={offer} onChange={(e) => setOffer(e.target.value)} />
                <Button type="button" variant="secondary" className="w-fit" pending={proposing} disabled={offer.trim().length < 3} onClick={propose}>
                  {t("ai.propose")}
                </Button>
                <TideProgress active={proposing} label={t("ai.writing")} expect={t("ai.writingExpect")} />
                {proposalError && (
                  <p role="alert" className="text-sm text-destructive">
                    {errorText(proposalError)}
                  </p>
                )}
                {proposal && (
                  <div id="form-proposal" role="status" tabIndex={-1} className="grid gap-3 text-sm">
                    <p>{proposal.kept.length ? t("ai.kept", { parts: format.list(proposal.kept.map((part) => t(`ai.parts.${part}`))) }) : t("ai.filled")}</p>
                    {proposal.kept.map((part) => (
                      <div key={part} className="grid gap-1.5">
                        <p className="font-medium">{t("ai.proposed", { part: t(`ai.parts.${part}`) })}</p>
                        <p className="max-w-prose whitespace-pre-line [overflow-wrap:anywhere] text-text-secondary">{quote?.[part]}</p>
                        <Button type="button" variant="secondary" size="sm" className="w-fit" onClick={() => replace(part)}>
                          {t("ai.replace", { part: t(`ai.parts.${part}`) })}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <p className="max-w-prose text-sm text-text-secondary">
                {t.rich("ai.off", {
                  link: (chunks) => (
                    <Link href="/integrations#ai" className="underline underline-offset-4 hover:text-foreground">
                      {chunks}
                    </Link>
                  ),
                })}
              </p>
            ),
            aiReady ? t("ai.description") : undefined,
          )}

          {section(
            "basics",
            t("basics.title"),
            null,
            <>
              <Field id="form-name" label={t("basics.name")} help={t("basics.nameHelp")} autoComplete="off" maxLength={FORM_LIMITS.name} required value={draft.name} error={problem("name") ?? nameTaken} onChange={(e) => set({ name: e.target.value })} />
              <div className="grid items-start gap-5 @xl/main:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="form-page">{t("basics.page")}</Label>
                  <Select id="form-page" value={pageId} onValueChange={setPageId} options={pages.map((p) => ({ value: p.id, label: p.name }))} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="form-locale">{t("basics.locale")}</Label>
                  <Select id="form-locale" value={draft.locale} onValueChange={(value) => chooseLocale(value as FormLocale)} options={FORM_LOCALES.map((value) => ({ value, label: languageName(names, value) }))} />
                </div>
              </div>
              <fieldset className="grid gap-3">
                <legend className="mb-3 text-sm font-medium">{t("type.legend")}</legend>
                {choice("type", !draft.higherIntent, () => set({ higherIntent: false }), t("type.volume"), t("type.volumeHelp"))}
                {choice("type", draft.higherIntent, () => set({ higherIntent: true }), t("type.intent"), t("type.intentHelp"))}
              </fieldset>
            </>,
          )}

          {section(
            "intro",
            t("intro.title"),
            "intro",
            <>
              <Field id="form-intro-headline" label={t("headline")} help={t("upTo", { max: FORM_LIMITS.headline })} autoComplete="off" value={intro.headline} error={problem("intro.headline")} onChange={(e) => setIntro({ headline: e.target.value })} />
              <Textarea id="form-intro-text" label={t("text")} rows={3} value={intro.text} error={problem("intro.text")} onChange={(e) => setIntro({ text: e.target.value })} />
            </>,
            t("intro.description"),
          )}

          {section(
            "contact",
            t("contact.title"),
            "questions",
            <fieldset aria-describedby={contactProblem ? "form-contact-error" : undefined} className="grid gap-3">
              <legend className="sr-only">{t("contact.title")}</legend>
              <div className="grid gap-x-8 gap-y-3 @md/main:grid-cols-2">
                {CONTACT_FIELDS.map((field: ContactField) => (
                  <label key={field} className="flex w-fit cursor-pointer items-center gap-3 text-sm">
                    <Checkbox
                      checked={draft.contact.includes(field)}
                      aria-invalid={contactProblem ? true : undefined}
                      onChange={(e) => set({ contact: CONTACT_FIELDS.filter((f) => (f === field ? e.target.checked : draft.contact.includes(f))) })}
                    />
                    {contactName(field)}
                  </label>
                ))}
              </div>
              {note("contact", "form-contact-error")}
              {!contactProblem && unreachable && <p className="text-xs text-warning">{t("contact.unreachable")}</p>}
            </fieldset>,
            t("contact.description"),
          )}

          {section(
            "questions",
            t("questions.title"),
            "questions",
            <>
              {questions.length > 0 && (
                <ol className="grid gap-5">
                  {questions.map((q, i) => {
                    const at = { number: i + 1 };
                    const optionsProblem = q.kind === "choice" ? problem(`questions.${i}.options`) : undefined;
                    return (
                      <li key={q.id} className={i > 0 ? "grid gap-3 border-t pt-5" : "grid gap-3"}>
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-sm font-medium">{t("questions.number", at)}</p>
                          <div className="flex gap-1">
                            {iconButton(t("questions.up", at), <ArrowUp aria-hidden />, () => moveQuestion(i, -1), { id: `form-question-${q.id}-up`, disabled: i === 0 })}
                            {iconButton(t("questions.down", at), <ArrowDown aria-hidden />, () => moveQuestion(i, 1), { id: `form-question-${q.id}-down`, disabled: i === questions.length - 1 })}
                            {iconButton(t("questions.remove", at), <X aria-hidden />, () => {
                              set({ questions: questions.filter((other) => other !== q) });
                              setFocus({ id: "form-question-add" });
                            })}
                          </div>
                        </div>
                        <Field id={`form-question-${q.id}`} label={t("questions.text")} autoComplete="off" value={q.text} error={problem(`questions.${i}.text`)} onChange={(e) => setQuestion(q.id, { text: e.target.value })} />
                        <SegmentedControl
                          label={t("questions.kind", at)}
                          value={q.kind}
                          onValueChange={(kind) => setQuestion(q.id, { kind: kind as Question["kind"] })}
                          items={(["choice", "open"] as const).map((value) => ({ value, label: t(`questions.kinds.${value}`) }))}
                        />
                        {q.kind === "choice" && (
                          <Textarea id={`form-options-${q.id}`} label={t("questions.options")} help={t("questions.optionsHelp")} rows={3} value={q.options} error={optionsProblem} onChange={(e) => setQuestion(q.id, { options: e.target.value })} />
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
              {note("questions")}
              <Button id="form-question-add" type="button" variant="secondary" className="w-fit" disabled={questions.length >= FORM_LIMITS.questions} onClick={addQuestion}>
                {t("questions.add")}
              </Button>
            </>,
            t("questions.description", { max: FORM_LIMITS.questions }),
          )}

          {section(
            "privacy",
            t("privacy.title"),
            "privacy",
            <>
              <Field id="form-privacy-url" label={t("privacy.url")} help={t("privacy.urlHelp")} type="url" inputMode="url" autoComplete="off" placeholder="https://" value={privacy.url} error={problem("privacy.url")} onChange={(e) => setPrivacy({ url: e.target.value })} />
              <Field id="form-privacy-text" label={t("privacy.text")} help={t("upTo", { max: FORM_LIMITS.linkText })} autoComplete="off" value={privacy.text} error={problem("privacy.text")} onChange={(e) => setPrivacy({ text: e.target.value })} />
            </>,
          )}

          {section(
            "consents",
            t("consents.title"),
            "privacy",
            <>
              {consents.boxes.length > 0 && (
                <>
                  <Field id="form-consents-title" label={t("headline")} help={t("upTo", { max: FORM_LIMITS.headline })} autoComplete="off" value={consents.title} error={problem("consents.title")} onChange={(e) => setConsents({ title: e.target.value })} />
                  <Textarea id="form-consents-text" label={t("consents.text")} rows={2} value={consents.text} error={problem("consents.text")} onChange={(e) => setConsents({ text: e.target.value })} />
                  <ol className="grid gap-5">
                    {consents.boxes.map((box, i) => {
                      const at = { number: i + 1 };
                      return (
                        <li key={box.id} className="grid gap-3 border-t pt-5">
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-sm font-medium">{t("consents.number", at)}</p>
                            {iconButton(t("consents.remove", at), <X aria-hidden />, () => {
                              setConsents({ boxes: consents.boxes.filter((other) => other !== box) });
                              setFocus({ id: "form-consent-add" });
                            })}
                          </div>
                          <Textarea id={`form-consent-${box.id}`} label={t("consents.box")} help={t("consents.boxHelp")} rows={3} value={box.text} error={problem(`consents.boxes.${i}.text`)} onChange={(e) => setBox(box.id, { text: e.target.value })} />
                          <label className="flex w-fit cursor-pointer items-start gap-3 text-sm">
                            <Checkbox className="mt-0.5" checked={box.required} onChange={(e) => setBox(box.id, { required: e.target.checked })} />
                            <span className="grid gap-0.5">
                              {t("consents.required")}
                              <span className="text-xs text-muted-foreground">{t("consents.requiredHelp")}</span>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ol>
                </>
              )}
              {note("consents.boxes")}
              <Button id="form-consent-add" type="button" variant="secondary" className="w-fit" disabled={consents.boxes.length >= FORM_LIMITS.consents} onClick={addConsent}>
                {t("consents.add")}
              </Button>
            </>,
            t("consents.description"),
          )}

          {section(
            "end",
            t("end.title"),
            "end",
            <>
              <Field id="form-end-headline" label={t("headline")} help={t("upTo", { max: FORM_LIMITS.headline })} autoComplete="off" value={thankYou.headline} error={problem("thankYou.headline")} onChange={(e) => setEnd({ headline: e.target.value })} />
              <Textarea id="form-end-text" label={t("text")} rows={3} value={thankYou.text} error={problem("thankYou.text")} onChange={(e) => setEnd({ text: e.target.value })} />
              <fieldset className="grid gap-3">
                <legend className="mb-3 text-sm font-medium">{t("end.button")}</legend>
                {(["website", "call", "none"] as const).map((button) => choice("button", thankYou.button === button, () => setEnd({ button }), t(`end.buttons.${button}`)))}
              </fieldset>
              {thankYou.button !== "none" && (
                <Field id="form-end-button" label={t("end.buttonText")} help={t("upTo", { max: FORM_LIMITS.button })} autoComplete="off" value={thankYou.buttonText} error={problem("thankYou.buttonText")} onChange={(e) => setEnd({ buttonText: e.target.value })} />
              )}
              {thankYou.button === "website" && (
                <Field id="form-end-website" label={t("end.website")} type="url" inputMode="url" autoComplete="off" placeholder="https://" value={thankYou.website} error={problem("thankYou.website")} onChange={(e) => setEnd({ website: e.target.value })} />
              )}
              {thankYou.button === "call" && (
                <Field id="form-end-phone" label={t("end.phone")} help={t("end.phoneHelp")} type="tel" autoComplete="off" value={thankYou.phone} error={problem("thankYou.phone")} onChange={(e) => setEnd({ phone: e.target.value })} className="max-w-64" />
              )}
            </>,
          )}
        </div>

        <div className="grid gap-3">
          <TideProgress active={checking} label={t("checking")} />
          {Object.keys(problems).length > 0 && (
            <p role="alert" className="text-sm text-destructive">
              {t("fix", { count: Object.keys(problems).length })}
            </p>
          )}
          {!open && <Refusal refused={refused} />}
          <div className="flex flex-wrap gap-2">
            <Button ref={submit} type="submit" pending={checking}>
              {t("check")}
            </Button>
            <Link href={back ?? "/campaigns/forms"} className={buttonVariants({ variant: "ghost" })}>
              {common("cancel")}
            </Link>
          </div>
        </div>
      </form>

      <Panel variant="plain" aria-labelledby="form-preview-title" title={<span id="form-preview-title">{tf("preview.title")}</span>} className="@3xl/main:sticky @3xl/main:top-6">
        <FormPreview form={form} page={pages.find((p) => p.id === pageId)?.name ?? ""} screen={screen} onScreen={setScreen} />
      </Panel>

      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (next || saving) return;
          setOpen(false);
          setRefused(null);
        }}
      >
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto data-[size=default]:sm:max-w-2xl"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            submit.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("review.title", { name: review?.form.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("review.description")}</AlertDialogDescription>
          </AlertDialogHeader>
          {/* Focusable so that a long form scrolls from the keyboard. */}
          <div role="group" aria-label={t("review.list")} tabIndex={0} className="max-h-[max(12rem,100dvh-22rem)] overflow-y-auto">
            {review && <ReviewFacts form={review.form} page={review.page} language={languageName(names, review.form.locale)} />}
          </div>
          <TideProgress active={saving} label={t("review.creating")} />
          <Refusal refused={refused} />
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={saving}>
              {t("review.keepEditing")}
            </AlertDialogCancel>
            <Button type="button" pending={saving} onClick={create}>
              {t("review.create")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {guard}
    </div>
  );
}

/** Everything the form will hold, in words. */
function ReviewFacts({ form, page, language }: { form: LeadForm; page: string; language: string }) {
  const t = useTranslations("forms.builder");
  const preview = useTranslations("forms.preview");
  const contactName = useTranslations("generator.prefill");
  const format = useFormatter();
  const { intro, contact, questions, privacy, consents, thankYou } = form;
  const text = (...lines: string[]) => <span className="whitespace-pre-line">{lines.filter(Boolean).join("\n")}</span>;
  const list = (items: string[]) => (
    <ol className="grid list-decimal gap-1 pl-5">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ol>
  );
  const button = thankYou.button === "none" ? t("end.buttons.none") : `${thankYou.buttonText}: ${thankYou.button === "website" ? thankYou.website : thankYou.phone}`;
  return (
    <Facts
      items={[
        { key: "page", label: t("basics.page"), value: page },
        { key: "locale", label: t("basics.locale"), value: language },
        { key: "type", label: t("type.legend"), value: t(form.higherIntent ? "type.intent" : "type.volume") },
        { key: "contact", label: t("contact.title"), value: contact.length ? format.list(contact.map((field) => contactName(field))) : t("review.none") },
        { key: "intro", label: t("intro.title"), value: intro.headline ? text(intro.headline, intro.text) : t("review.none"), wide: true },
        { key: "questions", label: t("questions.title"), value: questions.length ? list(questions.map((q) => (q.kind === "choice" ? `${q.text} (${q.options.join(" / ")})` : q.text))) : t("review.none"), wide: true },
        { key: "privacy", label: t("privacy.title"), value: text(privacy.text, privacy.url), wide: true },
        {
          key: "consents",
          label: t("consents.title"),
          wide: true,
          value: consents.boxes.length ? (
            <div className="grid gap-1">
              {text(consents.title, consents.text)}
              {list(consents.boxes.map((b) => `${b.text} ${preview(b.required ? "required" : "optional")}`))}
            </div>
          ) : (
            t("review.none")
          ),
        },
        { key: "end", label: t("end.title"), value: text(thankYou.headline, thankYou.text, button), wide: true },
      ]}
    />
  );
}

"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Facts } from "@/components/facts";
import { DateField } from "@/components/date-field";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useLeaveGuard } from "@/components/leave-guard";
import { Control } from "@/components/picture-choice";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
// Types only from the server module: it stays out of the browser bundle.
import type { FormWords, PlaceStart } from "@/lib/ad-generator/flow";
import { addressesOf, freeName, siteAfter } from "@/lib/ad-generator/steps";
import { builtForm, CHAT_APPS, CHAT_LIMITS, type ChatApp, MAX_CUSTOM_QUESTIONS, newFormOf, type Pixel, type Place, SALE_EVENTS } from "@/lib/ad-publish-plan";
import { useErrorText } from "@/lib/error-text";
import { FORM_LIMITS, isHttpsUrl } from "@/lib/lead-form";
import { majorToMetaAmount } from "@/lib/meta-currency";
import { runLeaving, runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { savePlaceAction } from "./actions";
import { useAdsetFacts } from "./adset-facts";
import { FormLook } from "./form-look";
import { type Saved, unanswered, useAutosave } from "./live";
import { CopiedNote, Elsewhere, Fold, Line, SaveNote, StepBar, useGo } from "./parts";

const codesOf = (typed: string) => [...new Set(typed.split(/[\s,;]+/).filter(Boolean).map((c) => c.toUpperCase()))];

// What the server drew before this tab saved something else: browser Back brings that page out of the router's memory.
const outdated = new WeakSet<PlaceStart>();

/** The fourth step, opened anew when the member takes what somebody else kept there. */
export function PlaceStep({ id, start, copied, openForm }: { id: string; start: PlaceStart; /** Words of the new form that are those of the ad its idea comes from. */ copied: string[]; /** The member comes to correct the form. */ openForm: boolean }) {
  const router = useRouter();
  const [round, setRound] = useState(0);
  const [reloading, startReload] = useTransition();
  const reload = () =>
    startReload(() => {
      router.refresh();
      setRound((n) => n + 1);
    });
  return <PlaceForm key={round} id={id} start={start} copied={copied} openForm={openForm} reloading={reloading} onReload={reload} />;
}

/** Step 4: the Page, the campaign, the daily budget and the site an ad sends people to; the audience and the form, the pixel or the chat are chosen already and stand as one line each. */
function PlaceForm({ id, start, copied: before, openForm, reloading, onReload }: { id: string; start: PlaceStart; copied: string[]; openForm: boolean; reloading: boolean; onReload: () => void }) {
  const { goal, account, campaigns, pixels, draft, suggestion, language, proposal } = start;
  const leads = goal === "leads";
  const opensSite = goal === "traffic" || goal === "sales";
  const suggested = suggestion ? String(suggestion.amount) : "";
  const t = useTranslations("newAd.place");
  const tg = useTranslations("generator.prefill");
  const errorText = useErrorText("newAd");
  const format = useFormatter();
  const locale = useLocale();
  const [adsetId, setAdsetId] = useState((draft.campaign.kind === "existing" && draft.campaign.adsetId) || "");
  const [joined, setJoined] = useState(start.joined);
  const [refused, setRefused] = useState(start.refused);
  const asked = useRef(adsetId);
  const adsetFacts = useAdsetFacts(account.currency);
  // The ads of one ad set run on one Page.
  const pages = joined?.pageId ? start.pages.filter((p) => p.id === joined.pageId) : start.pages;
  const [pageId, setPageId] = useState(joined?.pageId && pages.length ? joined.pageId : draft.pageId);
  const [instagram, setInstagram] = useState(draft.instagramId !== null);
  const [website, setWebsite] = useState(draft.websiteUrl);
  const [siteTyped, setSiteTyped] = useState(false);
  const [campaignId, setCampaignId] = useState(draft.campaign.kind === "existing" ? draft.campaign.id : "");
  const [campaignName, setCampaignName] = useState(draft.campaign.kind === "new" ? draft.campaign.name : "");
  const [budget, setBudget] = useState(draft.dailyBudget);
  const [startDate, setStartDate] = useState(draft.startDate);
  const [countries, setCountries] = useState(draft.countries.join(", "));
  const [ages, setAges] = useState({ min: String(draft.ageMin), max: String(draft.ageMax) });
  const [formId, setFormId] = useState(draft.form?.kind === "existing" ? draft.form.id : "");
  const [formName, setFormName] = useState(draft.form?.kind === "new" ? draft.form.name : "");
  const [privacy, setPrivacy] = useState(draft.form?.kind === "new" ? draft.form.privacyUrl : (pages.find((p) => p.id === draft.pageId)?.privacyUrl ?? ""));
  const [questions, setQuestions] = useState(draft.form?.kind === "new" ? draft.form.questions : proposal.questions.map((_, i) => i).slice(0, MAX_CUSTOM_QUESTIONS));
  const [words, setWords] = useState(start.words);
  // Asked for in the open only while nobody knows it; it stays there once typed.
  const [privacyAsked, setPrivacyAsked] = useState(draft.form?.kind === "new" && !draft.form.privacyUrl);
  const [pixel, setPixel] = useState<Pixel>(draft.pixel ?? { id: "", event: SALE_EVENTS[0] });
  const [app, setApp] = useState<ChatApp>(draft.chat?.app ?? "messenger");
  const [greeting, setGreeting] = useState(draft.chat?.greeting ?? "");
  const [asks, setAsks] = useState(Array.from({ length: CHAT_LIMITS.questions }, (_, i) => draft.chat?.questions[i] ?? ""));
  const [opened, setOpened] = useState<"audience" | "form" | "pixel" | "chat" | null>(openForm && leads ? "form" : null);
  const [copied, setCopied] = useState(before);
  const toForm = useRef(openForm && leads);
  useEffect(() => {
    if (toForm.current) document.getElementById("ad-form")?.focus();
    toForm.current = false;
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [reading, startReading] = useLongTask();
  const [saving, startSaving] = useLongTask();
  const [going, go] = useGo();
  const router = useRouter();
  const [old] = useState(() => (outdated.has(start) ? start : null));
  /** The step as it was: asked for again, and nothing is typed over it meanwhile. */
  const stale = old === start || reloading;
  useEffect(() => {
    if (old === start) router.refresh();
  }, [old, start, router]);
  const toggle = (what: NonNullable<typeof opened>) => setOpened(opened === what ? null : what);

  const page = pages.find((p) => p.id === pageId);
  const apps = (Object.keys(CHAT_APPS) as ChatApp[]).filter((a) => (!joined?.app || joined.app === a) && (a === "messenger" || (a === "instagram" ? page?.instagram : page?.whatsapp)));
  const into = campaigns.find((c) => c.id === campaignId);
  const counted = pixels.find((p) => p.id === pixel.id);
  const ready = asks.map((q) => q.trim()).filter(Boolean);
  const money = (value: number) => format.number(value, { style: "currency", currency: account.currency, trailingZeroDisplay: "stripIfInteger" });
  const codes = codesOf(countries);
  const names = new Intl.DisplayNames(locale, { type: "region", fallback: "code" });
  const countriesOk = codes.length > 0 && codes.length <= 25 && codes.every((c) => /^[A-Z]{2}$/.test(c));
  const [ageMin, ageMax] = [Number(ages.min), Number(ages.max)];
  const agesOk = Number.isInteger(ageMin) && Number.isInteger(ageMax) && ageMin >= 18 && ageMax <= 65 && ageMin <= ageMax;
  const units = majorToMetaAmount(budget, account.currency);
  const newForm = formId ? null : newFormOf({ ...proposal, intro: { headline: words.introHeadline, text: words.introText }, thankYou: { headline: words.thanksHeadline, text: words.thanksText, cta: words.thanksButton } }, language, { name: formName, privacyUrl: privacy, questions });
  const existing = page?.forms.find((f) => f.id === formId) ?? null;
  const formTexts = leads && !formId ? [...Object.values(words), ...proposal.questions.filter((_, i) => questions.includes(i)).flatMap((q) => [q.text, ...q.options])] : [];
  /** What the last save found, as far as it still stands in the form on the screen. */
  const copiedNow = copied.filter((passage) => formTexts.some((text) => text.includes(passage)));

  const choosePage = (next: string) => {
    const chosen = start.pages.find((p) => p.id === next);
    if (!chosen) return;
    setPageId(next);
    if ((app === "instagram" && !chosen.instagram) || (app === "whatsapp" && !chosen.whatsapp)) setApp("messenger");
    if (opensSite) {
      startReading(async () => {
        const newest = siteTyped || chosen.websiteUrl ? null : await runLong("formDefaults", next);
        setWebsite(siteAfter(siteTyped ? website : null, chosen, newest?.ok ? newest : null));
      });
    }
    if (!leads) return;
    setFormId("");
    setFormName((name) => freeName(name || `${t("form.nameDefault")} · ${account.today}`, chosen.forms.map((f) => f.name)));
    startReading(async () => {
      const newest = chosen.privacyUrl ? null : await runLong("formDefaults", next);
      const { websiteUrl, privacyUrl } = addressesOf(chosen, newest?.ok ? newest : null);
      setWebsite(websiteUrl);
      setPrivacy(privacyUrl);
      setPrivacyAsked(!privacyUrl);
    });
  };

  const chooseAdset = (campaign: string, next: string) => {
    asked.current = next;
    setAdsetId(next);
    setJoined(null);
    setRefused(null);
    setError(null);
    if (!next) return;
    startReading(async () => {
      const result = await runLong("readJoin", { accountId: account.id, campaignId: campaign, adsetId: next, goal });
      if (asked.current !== next) return;
      if (!result.ok) return setRefused(result.error);
      const { pageId: runsOn, app: opens } = result.adset;
      if (runsOn && !start.pages.some((p) => p.id === runsOn)) return setRefused("adset_other_page");
      setJoined(result.adset);
      if (runsOn && runsOn !== pageId) choosePage(runsOn);
      if (opens) setApp(opens);
    });
  };

  const wordsOk = Boolean(words.introHeadline.trim()) === Boolean(words.introText.trim()) && Boolean(words.thanksHeadline.trim()) && Boolean(words.thanksButton.trim());
  const missing = [
    !page && t("page"),
    !campaignId && !campaignName.trim() && t("more.campaignName"),
    campaignId && !adsetId && !into?.newAdset && t("adset"),
    // An existing ad set has these already.
    !adsetId && units === null && t("budget", { currency: account.currency }),
    !adsetId && !countriesOk && t("audience.countries"),
    !adsetId && !agesOk && t("audience.ages"),
    leads && !formId && !isHttpsUrl(privacy.trim()) && t("form.privacy"),
    leads && !formId && !formName.trim() && t("form.name"),
    leads && !formId && !wordsOk && t("form.words"),
    !adsetId && startDate < account.today && t("more.start"),
    leads && !isHttpsUrl(website.trim()) && t("more.website"),
    opensSite && !isHttpsUrl(website.trim()) && t("site.label"),
    goal === "sales" && !adsetId && !counted && t("pixel.which"),
    goal === "messages" && Boolean(greeting.trim()) !== ready.length > 0 && t("chat.both"),
    // Written for an account connected the other way, which takes longer ones.
    goal === "messages" && ready.some((q) => q.length > CHAT_LIMITS.question[account.kind]) && t("chat.tooLong", { max: CHAT_LIMITS.question[account.kind] }),
  ].filter((m): m is string => Boolean(m));

  const chosen = (): Place | null => {
    if (missing.length || !page || (adsetId && !joined)) return null;
    return {
      pageId: page.id,
      pageName: page.name,
      instagramId: (instagram || (goal === "messages" && app === "instagram")) && page.instagram ? page.instagram.id : null,
      websiteUrl: goal === "messages" ? CHAT_APPS.messenger.link(page.id) : website.trim(),
      campaign: campaignId ? { kind: "existing", id: campaignId, ...(adsetId && { adsetId }) } : { kind: "new", name: campaignName.trim() },
      // Of no use in an existing ad set: what the step started with is kept as it was.
      ...(adsetId
        ? { dailyBudget: "", startDate: draft.startDate, countries: draft.countries, ageMin: draft.ageMin, ageMax: draft.ageMax }
        : { dailyBudget: budget.trim(), startDate, countries: codes, ageMin, ageMax }),
      ...(leads && { form: formId ? { kind: "existing", id: formId } : { kind: "new", name: formName.trim(), privacyUrl: privacy.trim(), questions } }),
      ...(goal === "sales" && !adsetId && { pixel }),
      ...(goal === "messages" && { chat: { app, greeting: greeting.trim(), questions: ready } }),
    };
  };
  const choiceOf = (place: Place) => ({ accountId: account.id, place, words: leads && !formId ? words : null });

  // ---- Keeping what is chosen

  // Everything the member can change here, and what the page reads for them after it.
  const typed = JSON.stringify([pageId, instagram, website, campaignId, adsetId, campaignName, budget, startDate, countries, ages, formId, formName, privacy, questions, words, pixel, app, greeting, asks, joined?.id, refused, reading]);
  // What the step was when this page read or saved it last; without it, whatever is there gives way.
  const known = useRef<string | undefined>(start.mark);
  const onTheWay = useRef<ReturnType<typeof choiceOf>>(undefined);
  const [conflict, setConflict] = useState(false);
  const keep = async (place: Place, auto: boolean): Promise<Saved> => {
    const before = onTheWay.current;
    const choice = choiceOf(place);
    onTheWay.current = choice;
    const sent = { ...choice, auto, known: known.current, sent: before };
    const result = auto ? await runLeaving("savePlace", id, sent) : await savePlaceAction(id, sent);
    if (onTheWay.current === choice && !unanswered(result)) onTheWay.current = undefined;
    const elsewhere = !result.ok && result.error === "changed_elsewhere";
    setConflict(elsewhere);
    if (!result.ok) {
      setError(elsewhere ? null : errorText(result.error));
      return elsewhere ? "conflict" : "failed";
    }
    known.current = result.mark;
    setCopied(result.copied);
    outdated.add(start);
    setError(null);
    return "saved";
  };
  // A campaign that is gone is given up only by the member: with another one, or with "Next".
  const unfit = reading || refused !== null || chosen() === null;
  const save = async (): Promise<Saved> => {
    const place = chosen();
    return unfit || !place ? "short" : keep(place, true);
  };
  const { state, later, flush, drop } = useAutosave(save);
  const seen = useRef(typed);
  useEffect(() => {
    if (seen.current === typed) return;
    seen.current = typed;
    later();
  }, [typed, later]);
  const guard = useLeaveGuard((conflict || state === "short" || state === "failed" || (state === "saving" && unfit)) && !going);
  const theirs = () => {
    drop();
    onReload();
  };
  const mine = () => {
    known.current = undefined;
    setConflict(false);
    later();
    void flush();
  };

  const next = () => {
    // Why it cannot go there stands above the fields already.
    if (adsetId && !joined) return document.getElementById("ad-adset")?.focus();
    startSaving(async () => {
      const place = chosen();
      if (!place) return setError(t("missing", { fields: missing.join(", ") }));
      setError(null);
      if ((await flush()) === "conflict") return;
      if ((await keep(place, false)) === "saved") go(`/generator/${id}?step=check`);
    });
  };

  const cost = suggestion && "cpl" in suggestion ? money(suggestion.cpl) : "";
  const reason = suggestion
    ? [
        suggestion.why === "goal" ? t(suggestion.covered ? "why.covered" : suggestion.running ? "why.beside" : "why.goal", { leads: suggestion.leads, cost, running: money(suggestion.running) }) : suggestion.why === "one" ? t("why.one", { cost }) : t(suggestion.why === "other" ? "why.other" : leads ? "why.last" : "why.same"),
        suggestion.capped && t("why.capped"),
      ]
        .filter(Boolean)
        .join(" ")
    : t(leads ? "why.none" : "why.noneYet");
  // The suggestion is for a whole campaign; an ad set that joins one adds to what is there.
  const budgetHelp = into ? [t("why.joins"), into.daily && t("why.joinsHas", { amount: money(into.daily) })].filter(Boolean).join(" ") : suggestion ? t("why.suggested", { amount: money(suggestion.amount), reason }) : reason;
  const word = (key: keyof FormWords) => ({ value: words[key], onChange: (e: { target: { value: string } }) => setWords((w) => ({ ...w, [key]: e.target.value })) });
  const privacyField = <Field id="ad-privacy" type="url" label={t("form.privacy")} help={t("form.privacyHelp")} autoComplete="url" maxLength={2000} placeholder="https://" value={privacy} onChange={(e) => setPrivacy(e.target.value)} />;

  return (
    <form
      noValidate
      aria-label={t("label")}
      className="grid grid-cols-1 grid-rows-[minmax(0,1fr)_auto] gap-8"
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving && !going && !reading) next();
      }}
    >
      <div inert={saving || stale} className="grid content-start gap-8">
        <p className="-mb-3 text-sm text-text-secondary">{t("account", { name: account.name })}</p>
        <div className="grid items-start gap-5 @xl/main:grid-cols-2">
          {pages.length === 0 && <p className="text-sm text-warning">{t("noPages")}</p>}
          {pages.length > 0 && (
            <Control id="ad-page" label={t("page")}>
              <Select id="ad-page" name="ad-page" value={pageId} onValueChange={choosePage} options={pages.map((p) => ({ value: p.id, label: p.name }))} />
            </Control>
          )}
          <Control id="ad-campaign" label={t("campaign")}>
            <Select
              id="ad-campaign"
              name="ad-campaign"
              value={campaignId}
              onValueChange={(value) => {
                setCampaignId(value);
                chooseAdset(value, "");
                // Only an amount nobody typed comes and goes with the campaign.
                if (value && budget === suggested) setBudget("");
                if (!value && !budget) setBudget(suggested);
                if (!value && !campaignName) setCampaignName(`ADTsunami · ${account.today}`);
              }}
              groups={[{ options: [{ value: "", label: t("newCampaign") }] }, ...(campaigns.length ? [{ label: t("campaigns"), options: campaigns.map((c) => ({ value: c.id, label: c.name })) }] : [])]}
            />
          </Control>
          {into && (into.adsets.length > 0 || !into.newAdset) && (
            <Control id="ad-adset" label={t("adset")} help={into.newAdset ? undefined : t("adsetShared")}>
              <Select
                id="ad-adset"
                name="ad-adset"
                value={adsetId}
                onValueChange={(value) => chooseAdset(campaignId, value)}
                groups={[...(into.newAdset ? [{ options: [{ value: "", label: t("newAdset") }] }] : []), { label: t("adsets"), options: into.adsets.map((s) => ({ value: s.id, label: s.name })) }]}
              />
            </Control>
          )}
          {!adsetId && (!into || into.newAdset) && (
            <Field
              id="ad-budget"
              label={t("budget", { currency: account.currency })}
              help={budgetHelp}
              inputMode="decimal"
              autoComplete="off"
              maxLength={20}
              required
              value={budget}
              error={budget && units === null ? errorText("budget_invalid") : undefined}
              onChange={(e) => setBudget(e.target.value)}
            />
          )}
          {leads && privacyAsked && !formId && privacyField}
          {opensSite && (
            <Field
              id="ad-website"
              type="url"
              label={t("site.label")}
              help={t("site.help")}
              required
              autoComplete="url"
              maxLength={2000}
              placeholder="https://"
              value={website}
              onChange={(e) => {
                setWebsite(e.target.value);
                setSiteTyped(true);
              }}
            />
          )}
        </div>

        {start.pageGone && !pageId && (
          <p role="status" className="max-w-prose text-sm text-warning">
            {t("pageGone", { name: start.pageGone })}
          </p>
        )}
        {refused && (
          <p role="alert" className="max-w-prose text-sm text-warning">
            {errorText(refused)}
          </p>
        )}
        {adsetId && joined && (
          <section aria-labelledby="ad-adset-has" className="grid gap-3">
            <div className="grid gap-1">
              <h2 id="ad-adset-has" className="text-sm font-medium">
                {t("adsetHas")}
              </h2>
              <p className="max-w-prose text-sm text-text-secondary">{t("adsetHasHelp")}</p>
            </div>
            <Facts items={adsetFacts(joined)} />
          </section>
        )}

        {!adsetId && (
          <Line
            label={t("audience.title")}
            value={countriesOk && agesOk ? t("audience.value", { countries: format.list(codes.map((c) => names.of(c) ?? c)), min: ageMin, max: ageMax }) : t("audience.unclear")}
            open={opened === "audience"}
            onToggle={() => toggle("audience")}
          >
            <Field id="ad-countries" label={t("audience.countries")} help={t("audience.countriesHelp")} autoComplete="off" maxLength={100} value={countries} onChange={(e) => setCountries(e.target.value)} />
            <div className="grid max-w-60 grid-cols-2 gap-5">
              <Field id="ad-age-min" type="number" inputMode="numeric" min={18} max={65} label={t("audience.from")} value={ages.min} onChange={(e) => setAges({ ...ages, min: e.target.value })} />
              <Field id="ad-age-max" type="number" inputMode="numeric" min={18} max={65} label={t("audience.to")} value={ages.max} onChange={(e) => setAges({ ...ages, max: e.target.value })} />
            </div>
          </Line>
        )}

        {/* Here and not above the step: it changes with every save, and only a page drawn anew would change there. */}
        <div role="status" className="grid max-w-prose gap-4 empty:hidden">
          {copiedNow.map((passage) => <CopiedNote key={passage} where="form" passage={passage} />)}
        </div>
        {leads && (
          <Line
            label={t("form.title")}
            value={
              existing
                ? existing.name
                : t("form.value", { fields: format.list([...new Set(proposal.prefill)].map((f) => tg(f).toLocaleLowerCase(locale))), count: questions.length })
            }
            open={opened === "form"}
            onToggle={() => toggle("form")}
            actions={page && <FormLook key={`${pageId}:${formId}`} page={page} existing={existing} form={newForm && builtForm({ form: newForm, websiteUrl: website })} />}
          >
            <Control id="ad-form" label={t("form.which")}>
              <Select
                id="ad-form"
                value={formId}
                onValueChange={(value) => {
                  setFormId(value);
                  if (!value && !formName) setFormName(freeName(`${t("form.nameDefault")} · ${account.today}`, page?.forms.map((f) => f.name) ?? []));
                }}
                groups={[{ options: [{ value: "", label: t("form.new") }] }, ...(page?.forms.length ? [{ label: t("form.existing"), options: page.forms.map((f) => ({ value: f.id, label: f.name })) }] : [])]}
              />
            </Control>
            {!formId && (
              <>
                <Field id="ad-intro-headline" label={t("form.introHeadline")} maxLength={FORM_LIMITS.headline} {...word("introHeadline")} />
                <Textarea id="ad-intro-text" label={t("form.introText")} rows={2} className="min-h-14" maxLength={600} {...word("introText")} />
                {proposal.questions.length > 0 && (
                  <fieldset className="grid gap-3">
                    <legend className="mb-2 text-sm font-medium">{t("form.questions", { max: MAX_CUSTOM_QUESTIONS })}</legend>
                    {proposal.questions.map((q, i) => {
                      const checked = questions.includes(i);
                      return (
                        <label key={i} className="flex w-fit cursor-pointer items-start gap-3 text-sm has-[:disabled]:cursor-not-allowed has-[:disabled]:text-disabled">
                          <Checkbox className="mt-0.5" checked={checked} disabled={!checked && questions.length >= MAX_CUSTOM_QUESTIONS} onChange={(e) => setQuestions(e.target.checked ? [...questions, i] : questions.filter((x) => x !== i))} />
                          <span className="grid gap-0.5">
                            {q.text}
                            {q.options.length > 0 && <span className="text-xs text-muted-foreground">{format.list(q.options, { type: "disjunction" })}</span>}
                          </span>
                        </label>
                      );
                    })}
                  </fieldset>
                )}
                <Field id="ad-thanks-headline" label={t("form.thanksHeadline")} maxLength={FORM_LIMITS.headline} {...word("thanksHeadline")} />
                <Textarea id="ad-thanks-text" label={t("form.thanksText")} rows={2} className="min-h-14" maxLength={600} {...word("thanksText")} />
                <Field id="ad-thanks-button" label={t("form.thanksButton")} help={t("form.thanksButtonHelp")} maxLength={FORM_LIMITS.button} {...word("thanksButton")} />
                <Field id="ad-form-name" label={t("form.name")} help={t("form.nameHelp")} maxLength={200} autoComplete="off" value={formName} onChange={(e) => setFormName(e.target.value)} />
                {!privacyAsked && privacyField}
              </>
            )}
          </Line>
        )}

        {goal === "sales" && !adsetId && pixels.length === 0 && (
          <section aria-labelledby="ad-no-pixel" className="grid max-w-prose justify-items-start gap-2 text-sm">
            <h2 id="ad-no-pixel" className="font-medium text-warning">
              {t("pixel.noneTitle")}
            </h2>
            <p className="text-text-secondary">{t("pixel.none")}</p>
            <p className="flex flex-wrap gap-x-5 gap-y-2">
              <a href="https://business.facebook.com/events_manager" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
                {t("pixel.make")} <span className="sr-only">{t("pixel.newTab")}</span>
              </a>
              <Link href={`/generator/${id}?step=offer`} className="underline underline-offset-4">
                {t("pixel.otherGoal")}
              </Link>
            </p>
          </section>
        )}
        {goal === "sales" && !adsetId && pixels.length > 0 && (
          <div className="grid gap-2">
            <Line label={t("pixel.title")} value={counted ? t("pixel.value", { name: counted.name, event: t(`pixel.events.${pixel.event}`) }) : t("pixel.unclear")} open={opened === "pixel"} onToggle={() => toggle("pixel")}>
              <p className="max-w-prose text-sm text-text-secondary">{t("pixel.intro")}</p>
              <Control id="ad-pixel" label={t("pixel.which")}>
                <Select id="ad-pixel" value={pixel.id} onValueChange={(value) => setPixel({ ...pixel, id: value })} options={pixels.map((p) => ({ value: p.id, label: p.name }))} />
              </Control>
              <Control id="ad-event" label={t("pixel.event")} help={t("pixel.eventHelp")}>
                <Select id="ad-event" value={pixel.event} onValueChange={(value) => setPixel({ ...pixel, event: value as Pixel["event"] })} options={SALE_EVENTS.map((e) => ({ value: e, label: t(`pixel.events.${e}`) }))} />
              </Control>
            </Line>
            {counted && counted.lastFiredAt === null && <p className="max-w-prose text-sm text-warning">{t("pixel.silent")}</p>}
          </div>
        )}

        {goal === "messages" && (
          <Line label={t("chat.title")} value={greeting.trim() ? t("chat.value", { app: t(`chat.apps.${app}`), greeting: greeting.trim() }) : t(`chat.apps.${app}`)} open={opened === "chat"} onToggle={() => toggle("chat")}>
            <Control id="ad-chat" label={t("chat.app")} help={apps.length < 3 && t(account.kind === "zernio" ? "chat.appHelpZernio" : "chat.appHelp")}>
              <Select id="ad-chat" value={app} onValueChange={(value) => setApp(value as ChatApp)} options={apps.map((a) => ({ value: a, label: t(`chat.apps.${a}`) }))} />
            </Control>
            <Textarea id="ad-greeting" label={t("chat.greeting")} help={t("chat.greetingHelp")} rows={2} className="min-h-14" maxLength={CHAT_LIMITS.greeting} value={greeting} onChange={(e) => setGreeting(e.target.value)} />
            <fieldset className="grid gap-3">
              <legend className="mb-2 text-sm font-medium">{t("chat.questions")}</legend>
              <p className="text-xs text-muted-foreground">{t("chat.questionsHelp", { max: CHAT_LIMITS.question[account.kind] })}</p>
              {asks.map((q, i) => (
                <Field key={i} id={`ad-question-${i}`} label={t("chat.question", { n: i + 1 })} autoComplete="off" maxLength={CHAT_LIMITS.question[account.kind]} value={q} onChange={(e) => setAsks(asks.map((x, n) => (n === i ? e.target.value : x)))} />
              ))}
            </fieldset>
          </Line>
        )}

        <Fold title={t("more.title")}>
          {!campaignId && <Field id="ad-campaign-name" label={t("more.campaignName")} maxLength={255} autoComplete="off" value={campaignName} onChange={(e) => setCampaignName(e.target.value)} />}
          {!adsetId && <DateField id="ad-start" name="ad-start" label={t("more.start")} help={t("more.startHelp")} value={startDate} onValueChange={setStartDate} min={account.today} />}
          {leads && <Field id="ad-website" type="url" label={t("more.website")} help={t("more.websiteHelp")} autoComplete="url" maxLength={2000} value={website} onChange={(e) => setWebsite(e.target.value)} />}
          {page?.instagram && !(goal === "messages" && app === "instagram") && (
            <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={instagram} onChange={(e) => setInstagram(e.target.checked)} />
              {t("more.instagram", { username: page.instagram.username })}
            </label>
          )}
        </Fold>
        {conflict && (
          <Elsewhere onTheirs={theirs} onMine={mine}>
            {t("changedElsewhere")}
          </Elsewhere>
        )}
        <FormMessage error={error} />
      </div>
      <StepBar back={`/generator/${id}?step=image`}>
        <span className="flex items-center gap-4">
          <SaveNote state={state} />
          <Button type="submit" size="lg" pending={saving || going || reading || stale}>
            {t("next")}
          </Button>
        </span>
      </StepBar>
      {guard}
    </form>
  );
}

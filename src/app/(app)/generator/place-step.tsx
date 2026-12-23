"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { DateField } from "@/components/date-field";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Control } from "@/components/picture-choice";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
// Types only from the server module: it stays out of the browser bundle.
import type { FormWords, PlaceStart } from "@/lib/ad-generator/flow";
import { addressesOf, freeName } from "@/lib/ad-generator/steps";
import { builtForm, MAX_CUSTOM_QUESTIONS, newFormOf, type Place } from "@/lib/ad-publish-plan";
import { useErrorText } from "@/lib/error-text";
import { FORM_LIMITS, isHttpsUrl } from "@/lib/lead-form";
import { majorToMetaAmount } from "@/lib/meta-currency";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { savePlaceAction } from "./actions";
import { FormLook } from "./form-look";
import { Fold, Line, StepBar, useGo } from "./parts";

const codesOf = (typed: string) => [...new Set(typed.split(/[\s,;]+/).filter(Boolean).map((c) => c.toUpperCase()))];

/** Step 4: the Page, the campaign and the daily budget; the audience and the form are chosen already and stand as one line each. */
export function PlaceStep({ id, start }: { id: string; start: PlaceStart }) {
  const { account, pages, campaigns, draft, suggestion, language, proposal } = start;
  const suggested = suggestion ? String(suggestion.amount) : "";
  const t = useTranslations("newAd.place");
  const tg = useTranslations("generator.prefill");
  const errorText = useErrorText("newAd");
  const format = useFormatter();
  const locale = useLocale();
  const [pageId, setPageId] = useState(draft.pageId);
  const [instagram, setInstagram] = useState(draft.instagramId !== null);
  const [website, setWebsite] = useState(draft.websiteUrl);
  const [campaignId, setCampaignId] = useState(draft.campaign.kind === "existing" ? draft.campaign.id : "");
  const [campaignName, setCampaignName] = useState(draft.campaign.kind === "new" ? draft.campaign.name : "");
  const [budget, setBudget] = useState(draft.dailyBudget);
  const [startDate, setStartDate] = useState(draft.startDate);
  const [countries, setCountries] = useState(draft.countries.join(", "));
  const [ages, setAges] = useState({ min: String(draft.ageMin), max: String(draft.ageMax) });
  const [formId, setFormId] = useState(draft.form.kind === "existing" ? draft.form.id : "");
  const [formName, setFormName] = useState(draft.form.kind === "new" ? draft.form.name : "");
  const [privacy, setPrivacy] = useState(draft.form.kind === "new" ? draft.form.privacyUrl : (pages.find((p) => p.id === draft.pageId)?.privacyUrl ?? ""));
  const [questions, setQuestions] = useState(draft.form.kind === "new" ? draft.form.questions : proposal.questions.map((_, i) => i).slice(0, MAX_CUSTOM_QUESTIONS));
  const [words, setWords] = useState(start.words);
  // Asked for in the open only while nobody knows it; it stays there once typed.
  const [privacyAsked, setPrivacyAsked] = useState(draft.form.kind === "new" && !draft.form.privacyUrl);
  const [opened, setOpened] = useState<"audience" | "form" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, startReading] = useLongTask();
  const [saving, startSaving] = useLongTask();
  const [going, go] = useGo();
  const toggle = (what: "audience" | "form") => setOpened(opened === what ? null : what);

  const page = pages.find((p) => p.id === pageId);
  const money = (value: number) => format.number(value, { style: "currency", currency: account.currency, trailingZeroDisplay: "stripIfInteger" });
  const codes = codesOf(countries);
  const names = new Intl.DisplayNames(locale, { type: "region", fallback: "code" });
  const countriesOk = codes.length > 0 && codes.length <= 25 && codes.every((c) => /^[A-Z]{2}$/.test(c));
  const [ageMin, ageMax] = [Number(ages.min), Number(ages.max)];
  const agesOk = Number.isInteger(ageMin) && Number.isInteger(ageMax) && ageMin >= 18 && ageMax <= 65 && ageMin <= ageMax;
  const units = majorToMetaAmount(budget, account.currency);
  const newForm = formId ? null : newFormOf({ ...proposal, intro: { headline: words.introHeadline, text: words.introText }, thankYou: { headline: words.thanksHeadline, text: words.thanksText, cta: words.thanksButton } }, language, { name: formName, privacyUrl: privacy, questions });
  const existing = page?.forms.find((f) => f.id === formId) ?? null;

  const choosePage = (next: string) => {
    const chosen = pages.find((p) => p.id === next);
    if (!chosen) return;
    setPageId(next);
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

  const wordsOk = Boolean(words.introHeadline.trim()) === Boolean(words.introText.trim()) && Boolean(words.thanksHeadline.trim()) && Boolean(words.thanksButton.trim());
  const missing = [
    !page && t("page"),
    !campaignId && !campaignName.trim() && t("more.campaignName"),
    units === null && t("budget", { currency: account.currency }),
    !countriesOk && t("audience.countries"),
    !agesOk && t("audience.ages"),
    !formId && !isHttpsUrl(privacy.trim()) && t("form.privacy"),
    !formId && !formName.trim() && t("form.name"),
    !formId && !wordsOk && t("form.words"),
    startDate < account.today && t("more.start"),
    !isHttpsUrl(website.trim()) && t("more.website"),
  ].filter((m): m is string => Boolean(m));

  const next = () =>
    startSaving(async () => {
      if (missing.length || !page) return setError(t("missing", { fields: missing.join(", ") }));
      setError(null);
      const place: Place = {
        pageId: page.id,
        pageName: page.name,
        instagramId: instagram && page.instagram ? page.instagram.id : null,
        websiteUrl: website.trim(),
        campaign: campaignId ? { kind: "existing", id: campaignId } : { kind: "new", name: campaignName.trim() },
        dailyBudget: budget.trim(),
        startDate,
        countries: codes,
        ageMin,
        ageMax,
        form: formId ? { kind: "existing", id: formId } : { kind: "new", name: formName.trim(), privacyUrl: privacy.trim(), questions },
      };
      const result = await savePlaceAction(id, { accountId: account.id, place, words: formId ? null : words });
      if (!result.ok) return setError(errorText(result.error));
      go(`/generator/${id}?step=check`);
    });

  const cost = suggestion && "cpl" in suggestion ? money(suggestion.cpl) : "";
  const reason = suggestion
    ? [
        suggestion.why === "goal" ? t(suggestion.covered ? "why.covered" : suggestion.running ? "why.beside" : "why.goal", { leads: suggestion.leads, cost, running: money(suggestion.running) }) : suggestion.why === "one" ? t("why.one", { cost }) : t("why.last"),
        suggestion.capped && t("why.capped"),
      ]
        .filter(Boolean)
        .join(" ")
    : t("why.none");
  // The suggestion is for a whole campaign; an ad set that joins one adds to what is there.
  const joined = campaigns.find((c) => c.id === campaignId);
  const budgetHelp = joined ? [t("why.joins"), joined.daily && t("why.joinsHas", { amount: money(joined.daily) })].filter(Boolean).join(" ") : suggestion ? t("why.suggested", { amount: money(suggestion.amount), reason }) : reason;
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
      <div inert={saving} className="grid content-start gap-8">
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
                // Only an amount nobody typed comes and goes with the campaign.
                if (value && budget === suggested) setBudget("");
                if (!value && !budget) setBudget(suggested);
                if (!value && !campaignName) setCampaignName(`ADTsunami · ${account.today}`);
              }}
              groups={[{ options: [{ value: "", label: t("newCampaign") }] }, ...(campaigns.length ? [{ label: t("campaigns"), options: campaigns.map((c) => ({ value: c.id, label: c.name })) }] : [])]}
            />
          </Control>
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
          {privacyAsked && !formId && privacyField}
        </div>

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

        <Fold title={t("more.title")}>
          {!campaignId && <Field id="ad-campaign-name" label={t("more.campaignName")} maxLength={255} autoComplete="off" value={campaignName} onChange={(e) => setCampaignName(e.target.value)} />}
          <DateField id="ad-start" name="ad-start" label={t("more.start")} help={t("more.startHelp")} value={startDate} onValueChange={setStartDate} min={account.today} />
          <Field id="ad-website" type="url" label={t("more.website")} help={t("more.websiteHelp")} autoComplete="url" maxLength={2000} value={website} onChange={(e) => setWebsite(e.target.value)} />
          {page?.instagram && (
            <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={instagram} onChange={(e) => setInstagram(e.target.checked)} />
              {t("more.instagram", { username: page.instagram.username })}
            </label>
          )}
        </Fold>
        <FormMessage error={error} />
      </div>
      <StepBar back={`/generator/${id}?step=image`}>
        <Button type="submit" size="lg" pending={saving || going || reading}>
          {t("next")}
        </Button>
      </StepBar>
    </form>
  );
}

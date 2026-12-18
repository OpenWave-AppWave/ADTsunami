"use client";

import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useErrorText } from "@/lib/error-text";
import { cut } from "@/lib/ad-generator/enforce";
import type { CopyPackage } from "@/lib/ad-generator/schema";
// Types only from server modules: they stay out of the browser bundle.
import type { PageTarget } from "@/lib/ad-publish";
import { isHttpsUrl, LEAD_CTAS, type LeadCta, MAX_CUSTOM_QUESTIONS, missingAcknowledgements } from "@/lib/ad-publish-plan";
import type { BuildDetail, BuildPublishInput } from "@/lib/manager/builder";
import { adsetBudget, builderBudget, daysInMonth } from "@/lib/manager/offer-rules";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { ImagesPanel } from "../generator/[id]/copy-view";
import { saveBuildCopyAction } from "./actions";

const CHECKBOX = "size-4 shrink-0 accent-[var(--brand-ink)]";
const SEVERITY = { info: "info", warning: "warning", block: "danger" } as const;

export type BuilderAccount = {
  id: string;
  name: string;
  currency: string;
  goal: { monthlyLeads: number | null; targetCpl: number | null; dailyCap: number | null };
  offers: { id: string; label: string }[];
};

/** The budget line under the inputs: the formula with the member's numbers, and the cap when it applies. */
function BudgetFormula({ monthlyLeads, targetCpl, days, dailyCap, currency, concepts }: { monthlyLeads: number; targetCpl: number; days: number; dailyCap: number | null; currency: string; concepts?: number }) {
  const t = useTranslations("manager.builder.budget");
  const format = useFormatter();
  const money = (v: number) => format.number(v, { style: "currency", currency });
  const b = builderBudget({ monthlyLeads, targetCpl, days, dailyCap });
  return (
    <div role="status" className="grid gap-1 rounded-md border border-border p-4 text-sm">
      <p className="font-semibold tabular-nums">{t("daily", { amount: money(b.daily) })}</p>
      <p className="text-text-secondary tabular-nums">{t("formula", { leads: monthlyLeads, cpl: money(targetCpl), days, amount: money(b.uncapped) })}</p>
      {b.capped && <p className="text-warning tabular-nums">{t("capped", { cap: money(dailyCap as number) })}</p>}
      {concepts !== undefined && <p className="text-text-secondary tabular-nums">{t("perAdset", { count: concepts, amount: money(adsetBudget(b.daily, concepts)) })}</p>}
    </div>
  );
}

/** "Nowa kampania": account, offer, the goal (prefilled from the account's goals), audience → concepts from the AI. */
export function NewBuildForm({ accounts, preselect }: { accounts: BuilderAccount[]; preselect: string | null }) {
  const t = useTranslations("manager.builder");
  const tp = useTranslations("publish.fields");
  const errorText = useErrorText("manager.builder");
  const router = useRouter();
  const first = accounts.find((a) => a.id === preselect) ?? accounts[0];
  const [accountId, setAccountId] = useState(first.id);
  const account = accounts.find((a) => a.id === accountId) ?? first;
  const [offerId, setOfferId] = useState(first.offers[0]?.id ?? "");
  const [leads, setLeads] = useState(String(first.goal.monthlyLeads ?? ""));
  const [cpl, setCpl] = useState(String(first.goal.targetCpl ?? ""));
  const [countries, setCountries] = useState("PL");
  const [ageMin, setAgeMin] = useState("18");
  const [ageMax, setAgeMax] = useState("65");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useLongTask();
  const now = new Date();
  const days = daysInMonth(now.getFullYear(), now.getMonth() + 1);
  const monthlyLeads = Number(leads);
  const targetCpl = Number(cpl.replace(",", "."));
  const numbersOk = Number.isInteger(monthlyLeads) && monthlyLeads > 0 && targetCpl > 0;
  const countryList = [...new Set(countries.split(/[\s,;]+/).filter(Boolean).map((c) => c.toUpperCase()))];

  const choose = (id: string) => {
    const next = accounts.find((a) => a.id === id) ?? first;
    setAccountId(next.id);
    setOfferId(next.offers[0]?.id ?? "");
    setLeads(String(next.goal.monthlyLeads ?? ""));
    setCpl(String(next.goal.targetCpl ?? ""));
  };

  return (
    <form
      aria-label={t("new.title")}
      className="@container grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(null);
          const result = await runLong("createBuild", { accountId, offerId, monthlyLeads, targetCpl, countries: countryList, ageMin: Number(ageMin), ageMax: Number(ageMax) });
          if (!result.ok) return setError(errorText(result.error));
          router.push(`/manager?tab=builder&build=${result.id}`);
        });
      }}
    >
      <div className="grid items-start gap-4 @xl:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="build-account">{tp("account")}</Label>
          <NativeSelect id="build-account" value={accountId} onChange={(e) => choose(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.currency})
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="build-offer">{t("new.offer")}</Label>
          <NativeSelect id="build-offer" value={offerId} onChange={(e) => setOfferId(e.target.value)} aria-describedby={account.offers.length ? undefined : "build-no-offer"}>
            {account.offers.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
          {account.offers.length === 0 && (
            <p id="build-no-offer" className="text-sm text-warning">
              {t("new.noOffer")}{" "}
              <Link href={`/manager?tab=offer&scope=${account.id}`} className="font-medium underline underline-offset-2">
                {t("new.writeOffer")}
              </Link>
            </p>
          )}
        </div>
        <Field id="build-leads" type="number" inputMode="numeric" min={1} label={t("new.leads")} help={t("new.fromGoals")} required value={leads} onChange={(e) => setLeads(e.target.value)} />
        <Field id="build-cpl" inputMode="decimal" label={t("new.cpl", { currency: account.currency })} help={t("new.fromGoals")} required maxLength={20} value={cpl} onChange={(e) => setCpl(e.target.value)} />
        <Field id="build-countries" label={tp("countries")} help={tp("countriesHelp")} autoComplete="off" maxLength={100} value={countries} onChange={(e) => setCountries(e.target.value)} />
        <div className="grid grid-cols-2 items-start gap-4">
          <Field id="build-age-min" type="number" inputMode="numeric" min={18} max={65} label={tp("ageMin")} value={ageMin} onChange={(e) => setAgeMin(e.target.value)} />
          <Field id="build-age-max" type="number" inputMode="numeric" min={18} max={65} label={tp("ageMax")} value={ageMax} onChange={(e) => setAgeMax(e.target.value)} />
        </div>
      </div>
      {numbersOk && <BudgetFormula monthlyLeads={monthlyLeads} targetCpl={targetCpl} days={days} dailyCap={account.goal.dailyCap} currency={account.currency} />}
      <p className="text-sm text-text-secondary">{t("new.formLater")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" pending={pending} disabled={!offerId || !numbersOk}>
          {t("new.submit")}
        </Button>
        {pending && (
          <p role="status" className="text-sm text-text-secondary">
            {t("new.running")}
          </p>
        )}
        {error && <FormMessage error={error} />}
      </div>
    </form>
  );
}

type Loaded = { ok: true; pages: PageTarget[]; campaigns: { id: string; name: string }[] } | { ok: false; error: string };
type Texts = { primaryText: string; headline: string; description: string };

/**
 * A draft: the budget, the concepts (edit, images from the generator, compliance ticks) and the publish through 015:
 * one new campaign, one ad set and one ad per concept, all paused, after a server-checked summary and a confirmation.
 */
export function BuildView({ build, blocked, defaultName }: { build: BuildDetail; blocked: string | null; defaultName: string }) {
  const t = useTranslations("manager.builder");
  const tp = useTranslations("publish");
  const tg = useTranslations("generator");
  const tcta = useTranslations("ads.preview.cta");
  const common = useTranslations("common");
  const errorText = useErrorText("manager.builder");
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const { account, inputs, pkg } = build;
  const published = build.publishes.length > 0;
  const money = (v: number) => format.number(v, { style: "currency", currency: account.currency });
  const [texts, setTexts] = useState<Texts[]>(pkg.ads.map((a) => ({ primaryText: a.primaryText, headline: a.headline, description: a.description })));
  const dirty = texts.some((x, i) => x.primaryText !== pkg.ads[i].primaryText || x.headline !== pkg.ads[i].headline || x.description !== pkg.ads[i].description);
  const done = build.images.filter((i) => i.status === "done");
  // The member's pick per concept; until then (or when it is gone) the concept's newest finished image.
  const [picked, setPicked] = useState<string[]>(pkg.ads.map(() => ""));
  const images = picked.map((id, i) => (id && done.some((img) => img.id === id) ? id : (done.find((img) => img.adIndex === i)?.id ?? "")));
  const [acknowledged, setAcknowledged] = useState<number[][]>(pkg.ads.map(() => []));
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, startSave] = useLongTask();

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [pageId, setPageId] = useState("");
  const [instagram, setInstagram] = useState(true);
  const [campaignName, setCampaignName] = useState(defaultName);
  const [startDate, setStartDate] = useState(account.tomorrow);
  const [cta, setCta] = useState<LeadCta>(LEAD_CTAS[0]);
  const [website, setWebsite] = useState("");
  const [formId, setFormId] = useState(inputs.form?.kind === "existing" ? inputs.form.id : "");
  const [formName, setFormName] = useState(inputs.form?.kind === "new" ? inputs.form.name : defaultName.slice(0, 200));
  const [privacy, setPrivacy] = useState(inputs.form?.kind === "new" ? inputs.form.privacyUrl : "");
  const [questions, setQuestions] = useState(pkg.form.questions.slice(0, MAX_CUSTOM_QUESTIONS).map((_, i) => i));
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checking, startCheck] = useLongTask();
  const [pending, startPublish] = useLongTask();

  useEffect(() => {
    if (published) return;
    let stale = false;
    void runLong("publishTargets", account.id).then((result) => {
      if (stale) return;
      setLoaded(result);
      const firstPage = result.ok ? result.pages[0] : undefined;
      setPageId(firstPage?.id ?? "");
      setWebsite((current) => current || firstPage?.websiteUrl || "");
      setPrivacy((current) => current || firstPage?.privacyUrl || "");
    });
    return () => {
      stale = true;
    };
  }, [account.id, published]);

  const page = loaded?.ok ? loaded.pages.find((p) => p.id === pageId) : undefined;
  const missing = [
    !page && tp("fields.page"),
    !campaignName.trim() && tp("fields.campaignName"),
    !(startDate >= account.today) && tp("fields.start"),
    images.some((id) => !id) && tp("fields.image"),
    !isHttpsUrl(website.trim()) && tp("fields.website"),
    !formId && !formName.trim() && tp("fields.formName"),
    !formId && !isHttpsUrl(privacy.trim()) && tp("fields.privacy"),
  ].filter((m): m is string => Boolean(m));
  const input: BuildPublishInput | null = page
    ? {
        buildId: build.id,
        key,
        pageId: page.id,
        instagramId: instagram && page.instagram ? page.instagram.id : null,
        websiteUrl: website.trim(),
        cta,
        campaignName: campaignName.trim(),
        startDate,
        form: formId ? { kind: "existing", id: formId } : { kind: "new", name: formName.trim(), privacyUrl: privacy.trim(), questions },
        images,
        acknowledged,
      }
    : null;

  const save = () =>
    startSave(async () => {
      setSaveError(null);
      const edited: CopyPackage = { ...pkg, ads: pkg.ads.map((a, i) => ({ ...a, ...texts[i] })) };
      const result = await saveBuildCopyAction(build.id, edited);
      if (!result.ok) return setSaveError(errorText(result.error));
      toast({ title: t("concepts.saved") });
      router.refresh();
    });

  const check = () =>
    startCheck(async () => {
      setError(null);
      if (dirty) return setProblem(t("publish.saveFirst"));
      if (missing.length || !input) return setProblem(tp("missing", { fields: missing.join(", ") }));
      if (pkg.ads.some((a, i) => missingAcknowledgements(a.compliance, acknowledged[i]).length)) return setProblem(tp("ticks"));
      const summary = await runLong("previewBuildPublish", input);
      if (!summary.ok) return setProblem(errorText(summary.error));
      setProblem(null);
      setConfirming(true);
    });

  const confirm = () =>
    startPublish(async () => {
      if (!input) return;
      const result = await runLong("publishBuild", input);
      if (result.ok) {
        setConfirming(false);
        toast({ title: t("publish.done", { count: result.publishIds.length }) });
        return router.refresh();
      }
      if (result.error === "preview_expired") {
        // The summary expired while the dialog was open: recorded again under a new key, confirmed once more.
        const next = crypto.randomUUID();
        setKey(next);
        await runLong("previewBuildPublish", { ...input, key: next });
      }
      setError(errorText(result.error));
      router.refresh();
    });

  const chosenForm = page?.forms.find((f) => f.id === formId);

  return (
    <div className="grid gap-6">
      <section aria-labelledby="build-budget" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="build-budget" className="text-base font-semibold break-words">
          {t("draft.title", { account: account.name })}
        </h2>
        <p className="text-sm text-text-secondary">
          {t("draft.inputs", { countries: inputs.countries.join(", "), min: inputs.ageMin, max: inputs.ageMax })}
        </p>
        <BudgetFormula monthlyLeads={inputs.monthlyLeads} targetCpl={inputs.targetCpl} days={inputs.budget.days} dailyCap={inputs.budget.dailyCap} currency={account.currency} concepts={pkg.ads.length} />
      </section>

      <section aria-labelledby="build-concepts" className="grid gap-4">
        <div className="grid gap-1">
          <h2 id="build-concepts" className="text-base font-semibold">
            {t("concepts.title", { count: pkg.ads.length })}
          </h2>
          <p className="text-sm text-text-secondary">{t("concepts.intro")}</p>
        </div>
        {pkg.ads.map((ad, i) => {
          const concept = build.concepts[i];
          const id = (name: string) => `concept-${i}-${name}`;
          const own = build.images.filter((img) => img.adIndex === i);
          const ownDone = own.filter((img) => img.status === "done");
          return (
            <article key={i} aria-labelledby={id("title")} className="glass-dense grid gap-4 rounded-lg p-5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 id={id("title")} className="text-sm font-semibold break-words">
                  {t("concepts.n", { n: i + 1, headline: cut(texts[i].headline, 60) })}
                </h3>
                {concept && <Badge variant="outline">{t("concepts.callout", { type: tg(`hookTypes.${concept.callout}`) })}</Badge>}
              </div>
              {concept && <p className="text-sm break-words text-text-secondary">{t("concepts.angle", { angle: concept.angle })}</p>}
              <div className="grid items-start gap-4 @2xl/main:grid-cols-2">
                <Field id={id("headline")} label={tp("fields.headline")} maxLength={255} disabled={published} value={texts[i].headline} onChange={(e) => setTexts(texts.map((x, n) => (n === i ? { ...x, headline: e.target.value } : x)))} />
                <Field id={id("description")} label={tp("fields.description")} maxLength={255} disabled={published} value={texts[i].description} onChange={(e) => setTexts(texts.map((x, n) => (n === i ? { ...x, description: e.target.value } : x)))} />
              </div>
              <Textarea id={id("primary")} label={tp("fields.primaryText")} rows={5} maxLength={3000} disabled={published} value={texts[i].primaryText} onChange={(e) => setTexts(texts.map((x, n) => (n === i ? { ...x, primaryText: e.target.value } : x)))} />
              {ad.compliance.length > 0 && (
                <fieldset className="grid gap-2">
                  <legend className="mb-1 text-sm font-medium">{tp("sections.compliance")}</legend>
                  {ad.compliance.map((note, n) => (
                    <label key={n} className="flex cursor-pointer items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className={`${CHECKBOX} mt-0.5`}
                        disabled={published}
                        checked={acknowledged[i].includes(n)}
                        onChange={(e) => setAcknowledged(acknowledged.map((list, c) => (c !== i ? list : e.target.checked ? [...list, n] : list.filter((x) => x !== n))))}
                      />
                      <span className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1">
                        <Badge variant={SEVERITY[note.severity]}>{tg(`severity.${note.severity}`)}</Badge>
                        <span className="break-words">{note.issue}</span>
                        {note.fix && <span className="col-start-2 text-xs break-words text-text-secondary">{tp("compliance.fix", { fix: note.fix })}</span>}
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              {!published && <ImagesPanel versionId={inputs.versionId} adIndex={i} ad={ad} images={own} blocked={dirty ? t("concepts.saveBeforeImages") : blocked} />}
              {ownDone.length > 0 && !published && (
                <fieldset className="grid gap-2">
                  <legend className="mb-2 text-sm font-medium">{t("concepts.pickImage")}</legend>
                  <div className="flex flex-wrap gap-3">
                    {ownDone.map((img, n) => (
                      <label key={img.id} className="grid cursor-pointer justify-items-center gap-1.5 rounded-md border border-border p-2 text-xs has-[:checked]:border-brand-ink has-[:checked]:bg-accent">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={`/api/generator/images/${img.id}`} alt="" className="size-20 rounded-sm bg-muted object-cover" />
                        <span className="inline-flex items-center gap-1.5">
                          <input type="radio" name={id("image")} className={CHECKBOX} checked={images[i] === img.id} onChange={() => setPicked(images.map((x, c) => (c === i ? img.id : x)))} />
                          {tp("fields.imageOption", { n: n + 1 })}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            </article>
          );
        })}
        {!published && (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="secondary" pending={saving} disabled={!dirty} onClick={save}>
              {t("concepts.save")}
            </Button>
            <span className="text-sm text-text-secondary">{t("concepts.saveHint")}</span>
            {saveError && <FormMessage error={saveError} />}
          </div>
        )}
      </section>

      {published ? (
        <section aria-labelledby="build-published" className="glass-dense grid gap-3 rounded-lg p-5">
          <h2 id="build-published" className="text-base font-semibold">
            {t("published.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("published.intro")}</p>
          <ul className="grid gap-2">
            {build.publishes.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant={p.state === "created" ? "success" : p.state === "failed" ? "danger" : "outline"}>{t(`published.states.${p.state}`)}</Badge>
                <Link href={`/generator/publish/${p.id}`} className="font-medium break-words underline underline-offset-2">
                  {p.headline}
                </Link>
                {p.errorCode && <span className="text-warning">{errorText(p.errorCode)}</span>}
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <section aria-labelledby="build-publish" className="glass-dense @container grid gap-4 rounded-lg p-5">
          <div className="grid gap-1">
            <h2 id="build-publish" className="text-base font-semibold">
              {t("publish.title")}
            </h2>
            <p className="text-sm text-text-secondary">{t("publish.intro", { count: pkg.ads.length, amount: money(build.perAdset) })}</p>
          </div>
          {!loaded && (
            <p role="status" className="text-sm text-text-secondary">
              {tp("loading")}
            </p>
          )}
          {loaded && !loaded.ok && <FormMessage error={errorText(loaded.error)} />}
          {loaded?.ok && loaded.pages.length === 0 && <p className="text-sm text-warning">{tp("noPages")}</p>}
          <div className="grid items-start gap-4 @xl:grid-cols-2">
            {loaded?.ok && loaded.pages.length > 0 && (
              <div className="grid gap-1.5">
                <Label htmlFor="build-page">{tp("fields.page")}</Label>
                <NativeSelect
                  id="build-page"
                  value={pageId}
                  onChange={(e) => {
                    setPageId(e.target.value);
                    setFormId("");
                  }}
                >
                  {loaded.pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            )}
            <Field id="build-campaign-name" label={tp("fields.campaignName")} maxLength={255} value={campaignName} onChange={(e) => setCampaignName(e.target.value)} />
            <Field id="build-start" type="date" label={tp("fields.start")} help={tp("fields.startHelp")} min={account.today} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            <div className="grid gap-1.5">
              <Label htmlFor="build-cta">{tp("fields.cta")}</Label>
              <NativeSelect id="build-cta" value={cta} onChange={(e) => setCta(e.target.value as LeadCta)}>
                {LEAD_CTAS.map((c) => (
                  <option key={c} value={c}>
                    {tcta(c)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <Field id="build-website" type="url" label={tp("fields.website")} help={tp("fields.websiteHelp")} autoComplete="url" maxLength={2000} value={website} onChange={(e) => setWebsite(e.target.value)} />
            <div className="grid gap-1.5">
              <Label htmlFor="build-form">{tp("fields.form")}</Label>
              <NativeSelect id="build-form" value={formId} onChange={(e) => setFormId(e.target.value)}>
                <option value="">{tp("fields.newForm")}</option>
                {page?.forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {tp("fields.existingForm")}: {f.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            {!formId && (
              <>
                <Field id="build-form-name" label={tp("fields.formName")} maxLength={200} value={formName} onChange={(e) => setFormName(e.target.value)} />
                <Field id="build-privacy" type="url" label={tp("fields.privacy")} help={tp("fields.privacyHelp")} autoComplete="url" maxLength={2000} value={privacy} onChange={(e) => setPrivacy(e.target.value)} />
              </>
            )}
          </div>
          {page?.instagram && (
            <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" className={CHECKBOX} checked={instagram} onChange={(e) => setInstagram(e.target.checked)} />
              {tp("fields.instagram", { username: page.instagram.username })}
            </label>
          )}
          {!formId && pkg.form.questions.length > 0 && (
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-sm font-medium">{tp("fields.questions", { max: MAX_CUSTOM_QUESTIONS })}</legend>
              {pkg.form.questions.map((q, i) => {
                const checked = questions.includes(i);
                return (
                  <label key={i} className="flex w-fit cursor-pointer items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className={`${CHECKBOX} mt-0.5`}
                      checked={checked}
                      disabled={!checked && questions.length >= MAX_CUSTOM_QUESTIONS}
                      onChange={(e) => setQuestions(e.target.checked ? [...questions, i] : questions.filter((x) => x !== i))}
                    />
                    <span className="break-words">{q.text}</span>
                  </label>
                );
              })}
            </fieldset>
          )}
          <p className="text-sm text-text-secondary">{tp("fields.placements")}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" onClick={check} disabled={!loaded?.ok} pending={checking}>
              {t("publish.create")}
            </Button>
            {problem && <FormMessage error={problem} />}
          </div>
        </section>
      )}

      <AlertDialog
        open={confirming}
        onOpenChange={(next) => {
          if (!next && !pending) setConfirming(false);
        }}
      >
        <AlertDialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              confirm();
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{t("confirm.title", { account: account.name, count: pkg.ads.length })}</AlertDialogTitle>
              <AlertDialogDescription>{tp("confirm.intro")}</AlertDialogDescription>
            </AlertDialogHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">{tp("confirm.campaign")}</dt>
              <dd className="min-w-0 break-words">{tp("confirm.newCampaign", { name: campaignName.trim() })}</dd>
              <dt className="text-muted-foreground">{t("confirm.adsets")}</dt>
              <dd className="min-w-0 break-words tabular-nums">
                {t("confirm.adsetsValue", { count: pkg.ads.length, budget: money(build.perAdset), date: startDate, countries: inputs.countries.join(", "), min: inputs.ageMin, max: inputs.ageMax })}
              </dd>
              <dt className="text-muted-foreground">{t("confirm.ads")}</dt>
              <dd className="min-w-0 break-words">
                <ol className="grid list-decimal gap-0.5 pl-4">
                  {texts.map((x, i) => (
                    <li key={i}>{x.headline}</li>
                  ))}
                </ol>
              </dd>
              <dt className="text-muted-foreground">{tp("confirm.form")}</dt>
              <dd className="min-w-0 break-words">{chosenForm ? chosenForm.name : tp("confirm.newForm", { name: formName.trim() })}</dd>
            </dl>
            {error && <FormMessage error={error} />}
            <AlertDialogFooter>
              <AlertDialogCancel type="button" disabled={pending}>
                {common("cancel")}
              </AlertDialogCancel>
              <Button type="submit" pending={pending}>
                {tp("confirm.submit")}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

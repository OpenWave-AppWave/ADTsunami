"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { useErrorText } from "@/lib/error-text";
import { AdPreview } from "@/components/ad-preview";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { MetaPreview } from "@/components/meta-preview";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
// Types only from the server module: it stays out of the browser bundle.
import type { CopyPackage } from "@/lib/ad-generator/schema";
import type { PageTarget, PublishAccount } from "@/lib/ad-publish";
import { isHttpsUrl, LEAD_CTAS, type LeadCta, MAX_CUSTOM_QUESTIONS, missingAcknowledgements, type PreviewInput, type PublishInput } from "@/lib/ad-publish-plan";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";

type Props = { briefName: string; versionId: string; pkg: CopyPackage; images: { id: string; adIndex: number }[]; accounts: PublishAccount[] };
type Loaded = { accountId: string } & ({ ok: true; pages: PageTarget[]; campaigns: { id: string; name: string }[] } | { ok: false; error: string });

const CHECKBOX = "size-4 shrink-0 accent-[var(--brand-ink)]";
const SEVERITY = { info: "info", warning: "warning", block: "danger" } as const;
const textsOf = (ad: CopyPackage["ads"][number]) => ({ primaryText: ad.primaryText, headline: ad.headline, description: ad.description });

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="glass-dense grid content-start gap-4 rounded-lg p-5">
      <h2 id={`${id}-title`} className="text-base font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * The publish wizard (feature 015): account and Page (read live), campaign, ad set, ad, Instant Form, the compliance
 * checklist and both previews. "Create (paused)" asks once more with a summary; only then is anything created.
 */
export function PublishWizard({ briefName, versionId, pkg, images, accounts }: Props) {
  const t = useTranslations("publish");
  const tg = useTranslations("generator");
  const tcta = useTranslations("ads.preview.cta");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const format = useFormatter();
  const router = useRouter();
  const [key] = useState(() => crypto.randomUUID());
  const [accountId, setAccountId] = useState(accounts[0].id);
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [pageId, setPageId] = useState("");
  const [instagram, setInstagram] = useState(true);
  const [campaignId, setCampaignId] = useState("");
  const [campaignName, setCampaignName] = useState(`ADTsunami · ${briefName} · ${accounts[0].today}`);
  const [budget, setBudget] = useState("");
  const [startDate, setStartDate] = useState(accounts[0].tomorrow);
  const [countries, setCountries] = useState("PL");
  const [ageMin, setAgeMin] = useState("18");
  const [ageMax, setAgeMax] = useState("65");
  const [adIndex, setAdIndex] = useState(0);
  const [texts, setTexts] = useState(textsOf(pkg.ads[0]));
  const [imageId, setImageId] = useState(images.find((i) => i.adIndex === 0)?.id ?? "");
  const [cta, setCta] = useState<LeadCta>(LEAD_CTAS[0]);
  const [website, setWebsite] = useState("");
  const [formId, setFormId] = useState("");
  const [formName, setFormName] = useState(`${briefName} · ${accounts[0].today}`);
  const [privacy, setPrivacy] = useState("");
  const [questions, setQuestions] = useState(pkg.form.questions.slice(0, MAX_CUSTOM_QUESTIONS).map((_, i) => i));
  const [acknowledged, setAcknowledged] = useState<number[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useLongTask();
  const [summarizing, startSummary] = useLongTask();

  // The Pages, forms and lead campaigns of the chosen account, read live; the first Page and its addresses preselected.
  useEffect(() => {
    let stale = false;
    void runLong("publishTargets", accountId).then((result) => {
      if (stale) return;
      setLoaded({ accountId, ...result });
      const first = result.ok ? result.pages[0] : undefined;
      setPageId(first?.id ?? "");
      setWebsite((current) => current || first?.websiteUrl || "");
      setPrivacy((current) => current || first?.privacyUrl || "");
    });
    return () => {
      stale = true;
    };
  }, [accountId]);

  const current = loaded?.accountId === accountId ? loaded : null;
  const targets = current?.ok ? current : null;
  const page = targets?.pages.find((p) => p.id === pageId);
  const ad = pkg.ads[adIndex];
  const adImages = images.filter((i) => i.adIndex === adIndex);
  const countryList = countries
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map((c) => c.toUpperCase());
  const units = majorToMetaAmount(budget, account.currency);
  const formFor = formId ? { kind: "existing" as const, id: formId } : { kind: "new" as const, name: formName.trim(), privacyUrl: privacy.trim(), questions };

  const choosePage = (id: string) => {
    const next = targets?.pages.find((p) => p.id === id);
    setPageId(id);
    setFormId("");
    if (next?.websiteUrl) setWebsite(next.websiteUrl);
    if (next?.privacyUrl) setPrivacy(next.privacyUrl);
  };
  const chooseAd = (index: number) => {
    setAdIndex(index);
    setTexts(textsOf(pkg.ads[index]));
    setImageId(images.find((i) => i.adIndex === index)?.id ?? "");
    setAcknowledged([]);
  };

  const preview: PreviewInput | null =
    page && isHttpsUrl(website.trim()) && texts.primaryText.trim() && texts.headline.trim()
      ? {
          adAccountId: accountId,
          pageId: page.id,
          instagramId: instagram && page.instagram ? page.instagram.id : null,
          primaryText: texts.primaryText.trim(),
          headline: texts.headline.trim(),
          description: texts.description.trim(),
          cta,
          websiteUrl: website.trim(),
        }
      : null;

  const missing = [
    !page && t("fields.page"),
    !campaignId && !campaignName.trim() && t("fields.campaignName"),
    units === null && t("fields.budget", { currency: account.currency }),
    !(startDate >= account.today) && t("fields.start"),
    !(countryList.length > 0 && countryList.length <= 25 && countryList.every((c) => /^[A-Z]{2}$/.test(c))) && t("fields.countries"),
    !(/^\d{2}$/.test(ageMin) && /^\d{2}$/.test(ageMax) && Number(ageMin) >= 18 && Number(ageMax) <= 65 && Number(ageMin) <= Number(ageMax)) && t("fields.ageMin"),
    !texts.primaryText.trim() && t("fields.primaryText"),
    !texts.headline.trim() && t("fields.headline"),
    !imageId && t("fields.image"),
    !isHttpsUrl(website.trim()) && t("fields.website"),
    !formId && !formName.trim() && t("fields.formName"),
    !formId && !isHttpsUrl(privacy.trim()) && t("fields.privacy"),
  ].filter((m): m is string => Boolean(m));

  const input: PublishInput | null = preview && {
    ...preview,
    key,
    versionId,
    adIndex,
    imageId,
    campaign: campaignId ? { kind: "existing", id: campaignId } : { kind: "new", name: campaignName.trim() },
    dailyBudget: budget,
    startDate,
    countries: [...new Set(countryList)],
    ageMin: Number(ageMin),
    ageMax: Number(ageMax),
    form: formFor,
    acknowledged,
  };

  // The server checks and records the summary the dialog shows; only that summary can be published.
  const create = () =>
    startSummary(async () => {
      setError(null);
      if (missing.length || !input) return setProblem(t("missing", { fields: missing.join(", ") }));
      if (missingAcknowledgements(ad.compliance, acknowledged).length) return setProblem(t("ticks"));
      const summary = await runLong("publishSummary", input);
      if (!summary.ok) return setProblem(errorText(summary.error));
      setProblem(null);
      setConfirming(true);
    });

  const confirm = () =>
    startTransition(async () => {
      if (!input) return;
      const result = await runLong("publish", input);
      if (result.ok) return router.push(`/generator/publish/${result.id}`);
      // The summary expired while the dialog was open: it is recorded again, the member confirms once more.
      if (result.error === "preview_expired") await runLong("publishSummary", input);
      setError(errorText(result.error));
    });

  const money = units === null ? budget : format.number(Number(metaAmountToMajor(units, account.currency)), { style: "currency", currency: account.currency });
  const chosenCampaign = targets?.campaigns.find((c) => c.id === campaignId);
  const chosenForm = page?.forms.find((f) => f.id === formId);

  return (
    <div className="grid items-start gap-6 @2xl/main:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @5xl/main:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <div className="@container grid min-w-0 gap-6">
        <Section id="publish-account" title={t("sections.account")}>
          <div className="grid items-start gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="publish-account-id">{t("fields.account")}</Label>
              <NativeSelect
                id="publish-account-id"
                value={accountId}
                onChange={(e) => {
                  const next = accounts.find((a) => a.id === e.target.value) ?? accounts[0];
                  setAccountId(next.id);
                  setCampaignId("");
                  setFormId("");
                  if (startDate < next.today) setStartDate(next.tomorrow);
                }}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency})
                  </option>
                ))}
              </NativeSelect>
            </div>
            {targets && targets.pages.length > 0 && (
              <div className="grid gap-1.5">
                <Label htmlFor="publish-page">{t("fields.page")}</Label>
                <NativeSelect id="publish-page" value={pageId} onChange={(e) => choosePage(e.target.value)}>
                  {targets.pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            )}
          </div>
          {!current && (
            <p role="status" className="text-sm text-text-secondary">
              {t("loading")}
            </p>
          )}
          {current && !current.ok && <FormMessage error={errorText(current.error)} />}
          {targets && targets.pages.length === 0 && <p className="text-sm text-warning">{t("noPages")}</p>}
          {page?.instagram && (
            <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" className={CHECKBOX} checked={instagram} onChange={(e) => setInstagram(e.target.checked)} />
              {t("fields.instagram", { username: page.instagram.username })}
            </label>
          )}
        </Section>

        <Section id="publish-campaign" title={t("sections.campaign")}>
          <div className="grid items-start gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="publish-campaign-id">{t("fields.campaign")}</Label>
              <NativeSelect id="publish-campaign-id" value={campaignId} onChange={(e) => setCampaignId(e.target.value)} aria-describedby={targets?.campaigns.length ? undefined : "publish-no-campaigns"}>
                <option value="">{t("fields.newCampaign")}</option>
                {targets?.campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {t("fields.existingCampaign")}: {c.name}
                  </option>
                ))}
              </NativeSelect>
              {targets && targets.campaigns.length === 0 && (
                <p id="publish-no-campaigns" className="text-xs text-muted-foreground">
                  {t("noCampaigns")}
                </p>
              )}
            </div>
            {!campaignId && <Field id="publish-campaign-name" label={t("fields.campaignName")} maxLength={255} value={campaignName} onChange={(e) => setCampaignName(e.target.value)} />}
          </div>
        </Section>

        <Section id="publish-adset" title={t("sections.adset")}>
          <div className="grid items-start gap-4 @xl:grid-cols-2">
            <Field
              id="publish-budget"
              label={t("fields.budget", { currency: account.currency })}
              help={t("fields.budgetHelp")}
              inputMode="decimal"
              autoComplete="off"
              maxLength={20}
              value={budget}
              error={budget && units === null ? errorText("budget_invalid") : undefined}
              onChange={(e) => setBudget(e.target.value)}
            />
            <Field id="publish-start" type="date" label={t("fields.start")} help={t("fields.startHelp")} min={account.today} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            <Field id="publish-countries" label={t("fields.countries")} help={t("fields.countriesHelp")} autoComplete="off" maxLength={100} value={countries} onChange={(e) => setCountries(e.target.value)} />
            <div className="grid grid-cols-2 items-start gap-4">
              <Field id="publish-age-min" type="number" inputMode="numeric" min={18} max={65} label={t("fields.ageMin")} value={ageMin} onChange={(e) => setAgeMin(e.target.value)} />
              <Field id="publish-age-max" type="number" inputMode="numeric" min={18} max={65} label={t("fields.ageMax")} value={ageMax} onChange={(e) => setAgeMax(e.target.value)} />
            </div>
          </div>
          <p className="text-sm text-text-secondary">{t("fields.placements")}</p>
        </Section>

        <Section id="publish-ad" title={t("sections.ad")}>
          <div className="grid gap-1.5">
            <Label htmlFor="publish-variant">{t("fields.variant")}</Label>
            <NativeSelect id="publish-variant" value={adIndex} onChange={(e) => chooseAd(Number(e.target.value))}>
              {pkg.ads.map((a, i) => (
                <option key={i} value={i}>
                  {t("fields.variantOption", { n: i + 1, headline: a.headline })}
                </option>
              ))}
            </NativeSelect>
          </div>
          <Textarea id="publish-primary" label={t("fields.primaryText")} rows={6} maxLength={3000} value={texts.primaryText} onChange={(e) => setTexts({ ...texts, primaryText: e.target.value })} />
          <div className="grid items-start gap-4 @xl:grid-cols-2">
            <Field id="publish-headline" label={t("fields.headline")} maxLength={255} value={texts.headline} onChange={(e) => setTexts({ ...texts, headline: e.target.value })} />
            <Field id="publish-description" label={t("fields.description")} maxLength={255} value={texts.description} onChange={(e) => setTexts({ ...texts, description: e.target.value })} />
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">{t("fields.image")}</legend>
            {adImages.length === 0 ? (
              <p className="text-sm text-warning">{t("fields.noImages")}</p>
            ) : (
              <div className="flex flex-wrap gap-3">
                {adImages.map((img, n) => (
                  <label key={img.id} className="grid cursor-pointer justify-items-center gap-1.5 rounded-md border border-border p-2 text-xs has-[:checked]:border-brand-ink has-[:checked]:bg-accent">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/generator/images/${img.id}`} alt="" className="size-20 rounded-sm bg-muted object-cover" />
                    <span className="inline-flex items-center gap-1.5">
                      <input type="radio" name="publish-image" className={CHECKBOX} checked={imageId === img.id} onChange={() => setImageId(img.id)} />
                      {t("fields.imageOption", { n: n + 1 })}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <div className="grid items-start gap-4 @xl:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="publish-cta">{t("fields.cta")}</Label>
              <NativeSelect id="publish-cta" value={cta} onChange={(e) => setCta(e.target.value as LeadCta)}>
                {LEAD_CTAS.map((c) => (
                  <option key={c} value={c}>
                    {tcta(c)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <Field id="publish-website" type="url" label={t("fields.website")} help={t("fields.websiteHelp")} autoComplete="url" maxLength={2000} value={website} onChange={(e) => setWebsite(e.target.value)} />
          </div>
        </Section>

        <Section id="publish-form" title={t("sections.form")}>
          <div className="grid gap-1.5">
            <Label htmlFor="publish-form-id">{t("fields.form")}</Label>
            <NativeSelect id="publish-form-id" value={formId} onChange={(e) => setFormId(e.target.value)} aria-describedby={page?.forms.length ? undefined : "publish-no-forms"}>
              <option value="">{t("fields.newForm")}</option>
              {page?.forms.map((f) => (
                <option key={f.id} value={f.id}>
                  {t("fields.existingForm")}: {f.name}
                </option>
              ))}
            </NativeSelect>
            {page && page.forms.length === 0 && (
              <p id="publish-no-forms" className="text-xs text-muted-foreground">
                {t("noForms")}
              </p>
            )}
          </div>
          {!formId && (
            <>
              <div className="grid items-start gap-4 @xl:grid-cols-2">
                <Field id="publish-form-name" label={t("fields.formName")} maxLength={200} value={formName} onChange={(e) => setFormName(e.target.value)} />
                <Field id="publish-privacy" type="url" label={t("fields.privacy")} help={t("fields.privacyHelp")} autoComplete="url" maxLength={2000} value={privacy} onChange={(e) => setPrivacy(e.target.value)} />
              </div>
              <ul className="grid gap-1 text-sm text-text-secondary">
                <li>{t("fields.intro", { headline: pkg.form.intro.headline })}</li>
                <li>{t("fields.prefill", { fields: pkg.form.prefill.map((f) => tg(`prefill.${f}`)).join(", ") })}</li>
                <li>{t("fields.thankYou", { headline: pkg.form.thankYou.headline })}</li>
              </ul>
              {pkg.form.questions.length > 0 && (
                <fieldset className="grid gap-2">
                  <legend className="mb-2 text-sm font-medium">{t("fields.questions", { max: MAX_CUSTOM_QUESTIONS })}</legend>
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
                        <span>
                          {q.text}
                          {q.options.length > 0 && <span className="block text-xs text-muted-foreground">{q.options.join(" · ")}</span>}
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              )}
            </>
          )}
        </Section>
      </div>

      <div className="grid min-w-0 gap-6 @2xl/main:sticky @2xl/main:top-20 @2xl/main:max-h-[calc(100dvh-6rem)] @2xl/main:overflow-y-auto @2xl/main:overscroll-contain">
        <Section id="publish-preview" title={t("sections.preview")}>
          <div className="grid gap-2">
            <h3 className="text-sm font-medium">{t("ownPreview")}</h3>
            <AdPreview
              adId={versionId}
              name={texts.headline}
              advertiser={page?.name ?? account.name}
              creative={{
                format: "image",
                title: texts.headline || null,
                body: texts.primaryText || null,
                description: texts.description || null,
                cta,
                linkUrl: isHttpsUrl(website.trim()) ? website.trim() : null,
                pageId: null,
                leadFormId: null,
                cards: [],
                videoId: null,
                bodies: [],
                titles: [],
              }}
              media={[]}
              hasThumbnail={false}
              imageSrc={imageId ? `/api/generator/images/${imageId}` : undefined}
            />
          </div>
          {preview ? <MetaPreview key={JSON.stringify(preview)} load={(f) => runLong("publishPreview", preview, f)} /> : <p className="text-sm text-text-secondary">{t("metaPreviewNeeds")}</p>}
        </Section>

        <Section id="publish-compliance" title={t("sections.compliance")}>
          {ad.compliance.length === 0 ? (
            <p className="text-sm text-text-secondary">{t("compliance.none")}</p>
          ) : (
            <fieldset className="grid gap-3">
              <legend className="mb-1 text-sm text-text-secondary">{t("compliance.intro")}</legend>
              {ad.compliance.map((note, i) => (
                <label key={i} className="flex cursor-pointer items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className={`${CHECKBOX} mt-0.5`}
                    checked={acknowledged.includes(i)}
                    onChange={(e) => {
                      setAcknowledged(e.target.checked ? [...acknowledged, i] : acknowledged.filter((x) => x !== i));
                      setProblem(null);
                    }}
                  />
                  <span className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1">
                    <Badge variant={SEVERITY[note.severity]}>{tg(`severity.${note.severity}`)}</Badge>
                    <span>{note.issue}</span>
                    {note.fix && <span className="col-start-2 text-xs text-text-secondary">{t("compliance.fix", { fix: note.fix })}</span>}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <Button type="button" onClick={create} disabled={!targets} pending={summarizing}>
            {t("create")}
          </Button>
          {problem && <FormMessage error={problem} />}
        </Section>
      </div>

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
              <AlertDialogTitle>{t("confirm.title", { account: account.name })}</AlertDialogTitle>
              <AlertDialogDescription>{t("confirm.intro")}</AlertDialogDescription>
            </AlertDialogHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">{t("confirm.campaign")}</dt>
              <dd className="min-w-0 break-words">{chosenCampaign ? chosenCampaign.name : t("confirm.newCampaign", { name: campaignName.trim() })}</dd>
              <dt className="text-muted-foreground">{t("confirm.adset")}</dt>
              <dd className="min-w-0 break-words tabular-nums">
                {t("confirm.adsetValue", { budget: money, date: startDate, countries: countryList.join(", "), min: ageMin, max: ageMax })}
              </dd>
              <dt className="text-muted-foreground">{t("confirm.ad")}</dt>
              <dd className="min-w-0 break-words">{texts.headline}</dd>
              <dt className="text-muted-foreground">{t("confirm.form")}</dt>
              <dd className="min-w-0 break-words">{chosenForm ? chosenForm.name : t("confirm.newForm", { name: formName.trim() })}</dd>
            </dl>
            {error && <FormMessage error={error} />}
            <AlertDialogFooter>
              <AlertDialogCancel type="button" disabled={pending}>
                {common("cancel")}
              </AlertDialogCancel>
              <Button type="submit" pending={pending}>
                {t("confirm.submit")}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

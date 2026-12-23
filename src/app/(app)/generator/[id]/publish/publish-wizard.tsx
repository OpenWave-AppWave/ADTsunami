"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { useErrorText } from "@/lib/error-text";
import { AdPreview } from "@/components/ad-preview";
import { DateField } from "@/components/date-field";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { MetaPreview } from "@/components/meta-preview";
import { Panel } from "@/components/panel";
import { PhotoUpload } from "@/components/photo-upload";
import { Textarea } from "@/components/textarea";
import { ProgressWave } from "@/components/wave-mark";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Radio } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
// Types only from the server module: it stays out of the browser bundle.
import type { CopyPackage } from "@/lib/ad-generator/schema";
import type { PageTarget, PublishAccount } from "@/lib/ad-publish";
import { LEAD_CTAS, type LeadCta, MAX_CUSTOM_QUESTIONS, missingAcknowledgements, type PreviewInput, publishSteps, type PublishInput } from "@/lib/ad-publish-plan";
import { TideProgress } from "@/components/tide-progress";
import { isHttpsUrl } from "@/lib/lead-form";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";

type Props = { briefName: string; versionId: string; pkg: CopyPackage; images: { id: string; adIndex: number }[]; accounts: PublishAccount[] };
type Loaded = { accountId: string } & ({ ok: true; pages: PageTarget[]; campaigns: { id: string; name: string }[] } | { ok: false; error: string });

const SEVERITY = { info: "info", warning: "warning", block: "danger" } as const;
const textsOf = (ad: CopyPackage["ads"][number]) => ({ primaryText: ad.primaryText, headline: ad.headline, description: ad.description });

/** A labelled control in a row of fields (Select, DateField with a help line). */
export function Control({ id, label, help, children }: { id: string; label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {help && (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  );
}

/** "Read live from Meta": the progress wave and the sentence, announced once. */
export function Reading({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-text-secondary">
      <ProgressWave />
      {children}
    </p>
  );
}

/**
 * The images to choose from, as a grid of cells: the chosen cell is printed in reverse (ink plate, paper type), the
 * system's mark for a choice in a grid. Real radios underneath, so the choice is announced and reachable by arrows.
 */
export function ImageChoice({ name, legend, images, value, onChange, optionLabel, disabled }: { name: string; legend: string; images: { id: string }[]; value: string; onChange: (id: string) => void; optionLabel: (n: number) => string; disabled?: boolean }) {
  return (
    <fieldset className="grid gap-2" disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {images.map((img, n) => (
          <label
            key={img.id}
            className="grid w-24 cursor-pointer gap-1.5 rounded-xs p-1 text-xs transition-colors duration-150 has-[:checked]:bg-foreground has-[:checked]:text-background [&:not(:has(:checked))]:hover:bg-accent"
          >
            {/* The image route needs the member's session cookie and serves fixed image bytes; next/image adds nothing. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/generator/images/${img.id}`} alt="" loading="lazy" className="aspect-square w-full rounded-xs bg-muted object-cover outline -outline-offset-1 outline-border" />
            <span className="flex items-center gap-1.5 px-0.5 pb-0.5">
              <Radio name={name} checked={value === img.id} onChange={() => onChange(img.id)} />
              {optionLabel(n + 1)}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A compliance note to tick: its severity, the issue and what to do. */
export function ComplianceTick({ note, checked, onChange, disabled }: { note: CopyPackage["ads"][number]["compliance"][number]; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  const t = useTranslations("publish");
  const tg = useTranslations("generator");
  return (
    <label className="flex cursor-pointer items-start gap-3 text-sm has-[:disabled]:cursor-not-allowed">
      <Checkbox className="mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="grid min-w-0 justify-items-start gap-1">
        <Badge variant={SEVERITY[note.severity]}>{tg(`severity.${note.severity}`)}</Badge>
        <span className="break-words">{note.issue}</span>
        {note.fix && <span className="text-xs break-words text-text-secondary">{t("compliance.fix", { fix: note.fix })}</span>}
      </span>
    </label>
  );
}

/**
 * The publish wizard (feature 015): account and Page (read live), campaign, ad set, ad, Instant Form, the compliance
 * checklist and both previews. "Create (paused)" asks once more with a summary; only then is anything created.
 */
export function PublishWizard({ briefName, versionId, pkg, images: saved, accounts }: Props) {
  const t = useTranslations("publish");
  const tg = useTranslations("generator");
  const tcta = useTranslations("ads.preview.cta");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const format = useFormatter();
  const router = useRouter();
  const [key] = useState(() => crypto.randomUUID());
  const [uploaded, setUploaded] = useState<Props["images"]>([]);
  const images = [...uploaded, ...saved];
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

  const chooseAccount = (id: string) => {
    const next = accounts.find((a) => a.id === id) ?? accounts[0];
    setAccountId(next.id);
    setCampaignId("");
    setFormId("");
    if (startDate < next.today) setStartDate(next.tomorrow);
  };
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
  const day = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const chosenCampaign = targets?.campaigns.find((c) => c.id === campaignId);
  const chosenForm = page?.forms.find((f) => f.id === formId);
  const section = (id: string, title: string, children: ReactNode, bodyClassName = "grid gap-5") => (
    <Panel variant="plain" aria-labelledby={`${id}-title`} title={<span id={`${id}-title`}>{title}</span>} bodyClassName={bodyClassName}>
      {children}
    </Panel>
  );

  return (
    <div className="grid items-start gap-x-10 gap-y-10 @2xl/main:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @5xl/main:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <div className="@container grid min-w-0 gap-10">
        {section(
          "publish-account",
          t("sections.account"),
          <>
            <div className="grid items-start gap-5 @xl:grid-cols-2">
              <Control id="publish-account-id" label={t("fields.account")}>
                <Select id="publish-account-id" value={accountId} onValueChange={chooseAccount} options={accounts.map((a) => ({ value: a.id, label: a.name, hint: a.currency, text: `${a.name} (${a.currency})` }))} />
              </Control>
              {targets && targets.pages.length > 0 && (
                <Control id="publish-page" label={t("fields.page")}>
                  <Select id="publish-page" name="publish-page" value={pageId} onValueChange={choosePage} options={targets.pages.map((p) => ({ value: p.id, label: p.name }))} />
                </Control>
              )}
            </div>
            {!current && <Reading>{t("loading")}</Reading>}
            {current && !current.ok && <FormMessage error={errorText(current.error)} />}
            {targets && targets.pages.length === 0 && <p className="text-sm text-warning">{t("noPages")}</p>}
            {page?.instagram && (
              <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm">
                <Checkbox checked={instagram} onChange={(e) => setInstagram(e.target.checked)} />
                {t("fields.instagram", { username: page.instagram.username })}
              </label>
            )}
          </>,
        )}

        {section(
          "publish-campaign",
          t("sections.campaign"),
          <div className="grid items-start gap-5 @xl:grid-cols-2">
            <Control id="publish-campaign-id" label={t("fields.campaign")} help={targets && targets.campaigns.length === 0 ? t("noCampaigns") : undefined}>
              <Select
                id="publish-campaign-id"
                value={campaignId}
                onValueChange={setCampaignId}
                aria-describedby={targets && targets.campaigns.length === 0 ? "publish-campaign-id-help" : undefined}
                groups={[
                  { options: [{ value: "", label: t("fields.newCampaign") }] },
                  ...(targets?.campaigns.length ? [{ label: t("fields.existingCampaigns"), options: targets.campaigns.map((c) => ({ value: c.id, label: c.name })) }] : []),
                ]}
              />
            </Control>
            {!campaignId && <Field id="publish-campaign-name" label={t("fields.campaignName")} maxLength={255} value={campaignName} onChange={(e) => setCampaignName(e.target.value)} />}
          </div>,
        )}

        {section(
          "publish-adset",
          t("sections.adset"),
          <>
            <div className="grid items-start gap-5 @xl:grid-cols-2">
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
              <div className="grid min-w-0 content-start gap-1.5">
                <DateField id="publish-start" name="publish-start" label={t("fields.start")} value={startDate} onValueChange={setStartDate} min={account.today} describedBy="publish-start-help" />
                <p id="publish-start-help" className="text-xs text-muted-foreground">
                  {t("fields.startHelp")}
                </p>
              </div>
              <Field id="publish-countries" label={t("fields.countries")} help={t("fields.countriesHelp")} autoComplete="off" maxLength={100} value={countries} onChange={(e) => setCountries(e.target.value)} />
              <div className="grid grid-cols-2 items-start gap-5">
                <Field id="publish-age-min" type="number" inputMode="numeric" min={18} max={65} label={t("fields.ageMin")} value={ageMin} onChange={(e) => setAgeMin(e.target.value)} />
                <Field id="publish-age-max" type="number" inputMode="numeric" min={18} max={65} label={t("fields.ageMax")} value={ageMax} onChange={(e) => setAgeMax(e.target.value)} />
              </div>
            </div>
            <p className="text-sm text-text-secondary">{t("fields.placements")}</p>
          </>,
        )}

        {section(
          "publish-ad",
          t("sections.ad"),
          <>
            <Control id="publish-variant" label={t("fields.variant")}>
              <Select id="publish-variant" value={String(adIndex)} onValueChange={(v) => chooseAd(Number(v))} options={pkg.ads.map((a, i) => ({ value: String(i), label: t("fields.variantOption", { n: i + 1, headline: a.headline }) }))} />
            </Control>
            <Textarea id="publish-primary" label={t("fields.primaryText")} rows={6} maxLength={3000} value={texts.primaryText} onChange={(e) => setTexts({ ...texts, primaryText: e.target.value })} />
            <div className="grid items-start gap-5 @xl:grid-cols-2">
              <Field id="publish-headline" label={t("fields.headline")} maxLength={255} value={texts.headline} onChange={(e) => setTexts({ ...texts, headline: e.target.value })} />
              <Field id="publish-description" label={t("fields.description")} maxLength={255} value={texts.description} onChange={(e) => setTexts({ ...texts, description: e.target.value })} />
            </div>
            <div className="grid gap-3">
              {adImages.length === 0 ? (
                <div className="grid gap-1.5">
                  <p className="text-sm font-medium">{t("fields.image")}</p>
                  <p className="text-sm text-warning">{t("fields.noImages")}</p>
                </div>
              ) : (
                <ImageChoice name="publish-image" legend={t("fields.image")} images={adImages} value={imageId} onChange={setImageId} optionLabel={(n) => t("fields.imageOption", { n })} />
              )}
              <PhotoUpload
                key={adIndex}
                place={{ versionId, adIndex }}
                onUploaded={(id) => {
                  setUploaded((list) => [{ id, adIndex }, ...list]);
                  setImageId(id);
                }}
              />
            </div>
            <div className="grid items-start gap-5 @xl:grid-cols-2">
              <Control id="publish-cta" label={t("fields.cta")}>
                <Select id="publish-cta" value={cta} onValueChange={(v) => setCta(v as LeadCta)} options={LEAD_CTAS.map((c) => ({ value: c, label: tcta(c) }))} />
              </Control>
              <Field id="publish-website" type="url" label={t("fields.website")} help={t("fields.websiteHelp")} autoComplete="url" maxLength={2000} value={website} onChange={(e) => setWebsite(e.target.value)} />
            </div>
          </>,
        )}

        {section(
          "publish-form",
          t("sections.form"),
          <>
            <Control id="publish-form-id" label={t("fields.form")} help={page && page.forms.length === 0 ? t("noForms") : undefined}>
              <Select
                id="publish-form-id"
                value={formId}
                onValueChange={setFormId}
                aria-describedby={page && page.forms.length === 0 ? "publish-form-id-help" : undefined}
                className="@xl:max-w-[calc(50%-0.625rem)]"
                groups={[
                  { options: [{ value: "", label: t("fields.newForm") }] },
                  ...(page?.forms.length ? [{ label: t("fields.existingForms"), options: page.forms.map((f) => ({ value: f.id, label: f.name })) }] : []),
                ]}
              />
            </Control>
            {!formId && (
              <>
                <div className="grid items-start gap-5 @xl:grid-cols-2">
                  <Field id="publish-form-name" label={t("fields.formName")} maxLength={200} value={formName} onChange={(e) => setFormName(e.target.value)} />
                  <Field id="publish-privacy" type="url" label={t("fields.privacy")} help={t("fields.privacyHelp")} autoComplete="url" maxLength={2000} value={privacy} onChange={(e) => setPrivacy(e.target.value)} />
                </div>
                <ul className="grid gap-1 text-sm text-text-secondary">
                  <li>{t("fields.intro", { headline: pkg.form.intro.headline })}</li>
                  <li>{t("fields.prefill", { fields: pkg.form.prefill.map((f) => tg(`prefill.${f}`)).join(", ") })}</li>
                  <li>{t("fields.thankYou", { headline: pkg.form.thankYou.headline })}</li>
                </ul>
                {pkg.form.questions.length > 0 && (
                  <fieldset className="grid gap-3">
                    <legend className="mb-2 text-sm font-medium">{t("fields.questions", { max: MAX_CUSTOM_QUESTIONS })}</legend>
                    {pkg.form.questions.map((q, i) => {
                      const checked = questions.includes(i);
                      return (
                        <label key={i} className="flex w-fit cursor-pointer items-start gap-3 text-sm has-[:disabled]:cursor-not-allowed has-[:disabled]:text-disabled">
                          <Checkbox
                            className="mt-0.5"
                            checked={checked}
                            disabled={!checked && questions.length >= MAX_CUSTOM_QUESTIONS}
                            onChange={(e) => setQuestions(e.target.checked ? [...questions, i] : questions.filter((x) => x !== i))}
                          />
                          <span className="grid gap-0.5">
                            {q.text}
                            {q.options.length > 0 && (
                              <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                                {q.options.map((o, k) => (
                                  <span key={k}>{o}</span>
                                ))}
                              </span>
                            )}
                          </span>
                        </label>
                      );
                    })}
                  </fieldset>
                )}
              </>
            )}
          </>,
        )}
      </div>

      {/* Beside the form on a wide page the previews and the checklist stay in view; on a phone they come after it. */}
      <div className="grid min-w-0 gap-10 @2xl/main:sticky @2xl/main:top-16 @2xl/main:max-h-[calc(100dvh-5rem)] @2xl/main:overflow-y-auto @2xl/main:overscroll-contain @2xl/main:pr-1 lg:@2xl/main:top-8 lg:@2xl/main:max-h-[calc(100dvh-4rem)]">
        {section(
          "publish-preview",
          t("sections.preview"),
          <>
            <div className="grid gap-2">
              <h3 className="text-xs text-muted-foreground">{t("ownPreview")}</h3>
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
          </>,
        )}

        {section(
          "publish-compliance",
          t("sections.compliance"),
          <>
            {ad.compliance.length === 0 ? (
              <p className="text-sm text-text-secondary">{t("compliance.none")}</p>
            ) : (
              <fieldset className="grid gap-4">
                <legend className="mb-3 text-sm text-text-secondary">{t("compliance.intro")}</legend>
                {ad.compliance.map((note, i) => (
                  <ComplianceTick
                    key={i}
                    note={note}
                    checked={acknowledged.includes(i)}
                    onChange={(on) => {
                      setAcknowledged(on ? [...acknowledged, i] : acknowledged.filter((x) => x !== i));
                      setProblem(null);
                    }}
                  />
                ))}
              </fieldset>
            )}
            <div className="grid justify-items-start gap-2">
              <Button type="button" onClick={create} disabled={!targets} pending={summarizing}>
                {t("create")}
              </Button>
              <FormMessage error={problem} />
            </div>
          </>,
        )}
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
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm">
              <dt className="text-text-secondary">{t("confirm.campaign")}</dt>
              <dd className="min-w-0 break-words">{chosenCampaign ? chosenCampaign.name : t("confirm.newCampaign", { name: campaignName.trim() })}</dd>
              <dt className="text-text-secondary">{t("confirm.adset")}</dt>
              <dd className="min-w-0 break-words tabular-nums">
                {t("confirm.adsetValue", { budget: money, date: day(startDate), countries: countryList.join(", "), min: ageMin, max: ageMax })}
              </dd>
              <dt className="text-text-secondary">{t("confirm.ad")}</dt>
              <dd className="min-w-0 break-words">{texts.headline}</dd>
              <dt className="text-text-secondary">{t("confirm.form")}</dt>
              <dd className="min-w-0 break-words">{chosenForm ? chosenForm.name : t("confirm.newForm", { name: formName.trim() })}</dd>
            </dl>
            {/* The steps Meta will be asked for, in order (one request: which one runs now is not known here). */}
            <TideProgress
                active={pending}
                label={t("progress.label")}
                stages={publishSteps({ source: account.kind, campaign: { kind: campaignId ? "existing" : "new" }, form: { kind: formId ? "existing" : "new" } } as Parameters<typeof publishSteps>[0]).map((s) => ({ key: s, label: t(`result.steps.${s}`) }))}
                expect={t("progress.expectDialog")}
              />
            <FormMessage error={error} />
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

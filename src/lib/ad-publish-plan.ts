import { z } from "zod";
import { cut } from "@/lib/ad-generator/enforce";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import { type ContactField, FORM_LIMITS, isHttpsUrl, type LeadForm, nativeFormBody, zernioFormBody } from "@/lib/lead-form";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";

// Feature 015, pure and client-safe: what a publish of a generated ad creates (the plan a member confirms) and the exact
// request bodies of each step, natively and through Zernio. Everything is created paused.

export const PUBLISH_STEPS = ["image", "form", "campaign", "adset", "creative", "ad"] as const;
export type PublishStep = (typeof PUBLISH_STEPS)[number];
/** One step's progress: its latest `ad_change`, the id Meta gave the object, an image's hash and URL, Zernio's job. */
export type StepProgress = { change?: string; id?: string; hash?: string; url?: string; job?: string };
export type Progress = Partial<Record<PublishStep, StepProgress>>;

/** The buttons Meta runs on an instant form (the first is the default). */
export const LEAD_CTAS = ["SIGN_UP", "APPLY_NOW", "BOOK_TRAVEL", "DOWNLOAD", "GET_OFFER", "GET_QUOTE", "LEARN_MORE", "SEE_DETAILS", "SUBSCRIBE"] as const;
export type LeadCta = (typeof LEAD_CTAS)[number];
/** Custom questions a form takes besides Meta's standard (prefilled) ones. */
export const MAX_CUSTOM_QUESTIONS = 3;

type CustomQuestion = CopyPackage["form"]["questions"][number];
export type NewForm = {
  kind: "new";
  name: string;
  privacyUrl: string;
  privacyLinkText: string;
  locale: "PL_PL" | "EN_US";
  intro: { headline: string; text: string };
  prefill: ContactField[];
  questions: Pick<CustomQuestion, "text" | "kind" | "options">[];
  higherIntent: boolean;
  thankYou: { headline: string; text: string; button: string };
};

/** What a member confirmed: never changed once the publish starts. Budget in Meta's offset units, start in unix seconds. */
export type PublishPlan = {
  source: "native" | "zernio";
  adAccountId: string;
  currency: string;
  pageId: string;
  instagramId: string | null;
  campaign: { kind: "new"; name: string } | { kind: "existing"; id: string; name: string };
  adsetName: string;
  adName: string;
  dailyBudget: string;
  startTime: number;
  countries: string[];
  ageMin: number;
  ageMax: number;
  primaryText: string;
  headline: string;
  description: string;
  cta: LeadCta;
  websiteUrl: string;
  imageId: string;
  form: NewForm | { kind: "existing"; id: string; name: string };
};

const GRAPH_ID = z.string().regex(/^\d{1,32}$/);
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const httpsUrl = z.string().trim().max(2000).refine(isHttpsUrl);

/** Where an ad goes and for how much: the member's choices of one step, kept with the ad (feature 024). */
const placeShape = {
  pageId: GRAPH_ID,
  instagramId: GRAPH_ID.nullable(),
  websiteUrl: httpsUrl,
  campaign: z.discriminatedUnion("kind", [z.object({ kind: z.literal("new"), name: text(1, 255) }), z.object({ kind: z.literal("existing"), id: GRAPH_ID })]),
  dailyBudget: z.string().max(20),
  startDate: z.iso.date(),
  countries: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(25),
  ageMin: z.number().int().min(18).max(65),
  ageMax: z.number().int().min(18).max(65),
  form: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("new"), name: text(1, 200), privacyUrl: httpsUrl, questions: z.array(z.number().int().min(0).max(4)).max(MAX_CUSTOM_QUESTIONS) }),
    z.object({ kind: z.literal("existing"), id: GRAPH_ID }),
  ]),
};
const agesInOrder = (i: { ageMin: number; ageMax: number }) => i.ageMin <= i.ageMax;
export const placeInput = z.strictObject({ ...placeShape, /** Shown in the previews only. */ pageName: text(0, 200) }).refine(agesInOrder);
export type Place = z.infer<typeof placeInput>;

/** Everything one publish is made of, put together on the server from what is kept with the ad; the plan is built from it. */
export const publishInput = z
  .object({
    ...placeShape,
    adAccountId: GRAPH_ID,
    primaryText: text(1, 3000),
    headline: text(1, 255),
    description: text(0, 255),
    cta: z.enum(LEAD_CTAS),
    // The key of the shown summary: a double click or a retried request starts one publish.
    key: z.uuid(),
    versionId: z.uuid(),
    adIndex: z.number().int().min(0).max(4),
    imageId: z.uuid(),
    acknowledged: z.array(z.number().int().min(0).max(20)).max(20),
  })
  .refine(agesInOrder);
export type PublishInput = z.infer<typeof publishInput>;

/** The compliance notes (by index) a member has not ticked yet: publishing waits until there are none. */
export function missingAcknowledgements(notes: readonly unknown[], acknowledged: readonly number[]): number[] {
  return notes.map((_, i) => i).filter((i) => !acknowledged.includes(i));
}

/** The day after `date` (YYYY-MM-DD). */
export const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Midnight at the start of `date` (YYYY-MM-DD) in `timeZone`, as unix seconds. */
export function zonedMidnight(date: string, timeZone: string): number {
  const utc = Date.parse(`${date}T00:00:00Z`);
  const offset = (at: number) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
        .formatToParts(new Date(at))
        .map((p) => [p.type, Number(p.value)]),
    );
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - at;
  };
  // The offset at the guess, then at the result: right across a change of summer time too.
  const guess = utc - offset(utc);
  return Math.round((utc - offset(guess)) / 1000);
}

type PlanContext = {
  source: PublishPlan["source"];
  currency: string;
  timeZone: string;
  /** Today in the account's time zone (YYYY-MM-DD). */
  today: string;
  pkg: CopyPackage;
  language: "pl" | "en";
  existingCampaign: { id: string; name: string } | null;
  existingForm: { id: string; name: string } | null;
};

const PRIVACY_LINK_TEXT = { pl: "Polityka prywatności", en: "Privacy policy" } as const;

/** The new form made of a package's proposal, or null when a picked question is not one of its. */
export function newFormOf(proposal: CopyPackage["form"], language: "pl" | "en", chosen: { name: string; privacyUrl: string; questions: number[] }): NewForm | null {
  const questions = [...new Set(chosen.questions)].sort((a, b) => a - b).map((i) => proposal.questions[i]);
  if (questions.some((q) => !q)) return null;
  const { intro, thankYou } = proposal;
  return {
    kind: "new",
    name: chosen.name,
    privacyUrl: chosen.privacyUrl,
    privacyLinkText: PRIVACY_LINK_TEXT[language],
    locale: language === "pl" ? "PL_PL" : "EN_US",
    // The copy model may write longer headlines than Meta takes.
    intro: { headline: cut(intro.headline, FORM_LIMITS.headline), text: intro.text },
    prefill: [...new Set(proposal.prefill)],
    questions: questions.map((q) => ({ text: q.text, kind: q.kind, options: q.options })),
    higherIntent: proposal.type === "higher_intent",
    thankYou: { headline: cut(thankYou.headline, FORM_LIMITS.headline), text: thankYou.text, button: cut(thankYou.cta, FORM_LIMITS.button) },
  };
}

/**
 * The plan of a publish from its input and the package: amounts in Meta's offset units, the start at midnight
 * of the account's time zone, the form from the package's proposal (standard questions plus up to 3 custom ones).
 * Refuses an unticked compliance note, a budget that is not an amount, a start in the past or a choice that is gone.
 */
export function buildPlan(input: PublishInput, ctx: PlanContext): { ok: true; plan: PublishPlan } | { ok: false; error: string } {
  const ad = ctx.pkg.ads[input.adIndex];
  if (!ad) return { ok: false, error: "invalid" };
  if (missingAcknowledgements(ad.compliance, input.acknowledged).length) return { ok: false, error: "compliance_unconfirmed" };
  const budget = majorToMetaAmount(input.dailyBudget, ctx.currency);
  if (budget === null) return { ok: false, error: "budget_invalid" };
  if (input.startDate < ctx.today) return { ok: false, error: "start_in_past" };
  if (input.campaign.kind === "existing" && ctx.existingCampaign?.id !== input.campaign.id) return { ok: false, error: "not_found" };
  if (input.form.kind === "existing" && ctx.existingForm?.id !== input.form.id) return { ok: false, error: "not_found" };
  const campaign = input.campaign.kind === "new" ? { kind: "new" as const, name: input.campaign.name } : { kind: "existing" as const, ...(ctx.existingCampaign as { id: string; name: string }) };
  const form = input.form.kind === "new" ? newFormOf(ctx.pkg.form, ctx.language, input.form) : { kind: "existing" as const, ...(ctx.existingForm as { id: string; name: string }) };
  if (!form) return { ok: false, error: "invalid" };
  const base = campaign.name;
  return {
    ok: true,
    plan: {
      source: ctx.source,
      adAccountId: input.adAccountId,
      currency: ctx.currency,
      pageId: input.pageId,
      instagramId: input.instagramId,
      campaign,
      adsetName: `${base} · ${input.countries.join(", ")} ${input.ageMin}–${input.ageMax}`.slice(0, 255),
      adName: `${base} · ${input.headline}`.slice(0, 255),
      dailyBudget: budget.toString(),
      startTime: zonedMidnight(input.startDate, ctx.timeZone),
      countries: [...new Set(input.countries)],
      ageMin: input.ageMin,
      ageMax: input.ageMax,
      primaryText: input.primaryText,
      headline: input.headline,
      description: input.description,
      cta: input.cta,
      websiteUrl: input.websiteUrl,
      imageId: input.imageId,
      form,
    },
  };
}

/** The steps of a publish in the order they run: natively one object per step, through Zernio the ad builds the rest. */
export function publishSteps(plan: Pick<PublishPlan, "source" | "campaign" | "form">): PublishStep[] {
  const steps: PublishStep[] = plan.source === "native" ? ["image", "form", "campaign", "adset", "creative", "ad"] : ["image", "form", "ad"];
  return steps.filter((s) => !(s === "form" && plan.form.kind === "existing") && !(s === "campaign" && plan.campaign.kind === "existing"));
}

/** The new form as the form builder has it (`lead-form.ts`), its button opening the ad's website. */
export function builtForm({ form, websiteUrl }: { form: NewForm; websiteUrl: string }): LeadForm {
  const { name, locale, higherIntent, intro, prefill, questions, privacyUrl, privacyLinkText, thankYou } = form;
  return {
    name,
    locale,
    higherIntent,
    intro,
    contact: prefill,
    questions: questions.slice(0, MAX_CUSTOM_QUESTIONS).map((q) => ({ text: q.text, kind: q.kind === "multiple_choice" && q.options.length > 0 ? "choice" : "open", options: q.options })),
    privacy: { url: privacyUrl, text: privacyLinkText },
    consents: { title: "", text: "", boxes: [] },
    thankYou: { headline: thankYou.headline, text: thankYou.text, button: "website", buttonText: thankYou.button, website: websiteUrl, phone: "" },
  };
}

/** The ad's link post: the Page (and Instagram account), the text and the button that opens the form (or the site, in a preview). */
export function storySpec(p: Pick<PublishPlan, "pageId" | "instagramId" | "websiteUrl" | "primaryText" | "headline" | "description" | "cta">, opens: { imageHash: string; formId: string } | null) {
  return {
    page_id: p.pageId,
    ...(p.instagramId && { instagram_user_id: p.instagramId }),
    link_data: {
      ...(opens && { image_hash: opens.imageHash }),
      link: p.websiteUrl,
      message: p.primaryText,
      name: p.headline,
      ...(p.description && { description: p.description }),
      call_to_action: { type: p.cta, value: opens ? { lead_gen_form_id: opens.formId } : { link: p.websiteUrl } },
    },
  };
}

// The form the ad opens: the chosen one or the one this publish created.
export const formId = (plan: PublishPlan, progress: Progress) => (plan.form.kind === "existing" ? plan.form.id : (progress.form?.id ?? ""));

/**
 * The body of one native step, as form fields (nested values as JSON). The image step names the stored image; `adsWrite`
 * sends its bytes. The form step carries its Page (`page_id`), which `adsWrite` takes into the path.
 */
export function nativeBody(step: PublishStep, plan: PublishPlan, progress: Progress): Record<string, string> {
  const json = JSON.stringify;
  switch (step) {
    case "image":
      return { image: plan.imageId };
    case "form":
      return nativeFormBody(builtForm({ form: plan.form as NewForm, websiteUrl: plan.websiteUrl }), plan.pageId);
    case "campaign":
      return { name: plan.campaign.name, objective: "OUTCOME_LEADS", status: "PAUSED", special_ad_categories: "[]", is_adset_budget_sharing_enabled: "false" };
    case "adset":
      return {
        name: plan.adsetName,
        campaign_id: plan.campaign.kind === "existing" ? plan.campaign.id : (progress.campaign?.id ?? ""),
        daily_budget: plan.dailyBudget,
        billing_event: "IMPRESSIONS",
        optimization_goal: "LEAD_GENERATION",
        bid_strategy: "LOWEST_COST_WITHOUT_CAP",
        destination_type: "ON_AD",
        promoted_object: json({ page_id: plan.pageId }),
        targeting: json({ geo_locations: { countries: plan.countries }, age_min: plan.ageMin, age_max: plan.ageMax, targeting_automation: { advantage_audience: 0 } }),
        start_time: String(plan.startTime),
        status: "PAUSED",
      };
    case "creative":
      return { name: plan.adName, object_story_spec: json(storySpec(plan, { imageHash: progress.image?.hash ?? "", formId: formId(plan, progress) })) };
    case "ad":
      return { name: plan.adName, adset_id: progress.adset?.id ?? "", creative: json({ creative_id: progress.creative?.id ?? "" }), status: "PAUSED" };
  }
}

/**
 * The body of one Zernio step (JSON). The image step names the stored image (`adsWrite` sends it as base64); the ad step
 * creates the campaign (or uses the chosen one), the ad set, the creative and the ad in one paused job.
 */
export function zernioBody(step: PublishStep, plan: PublishPlan, progress: Progress): Record<string, unknown> {
  if (step === "image") return { image: plan.imageId, filename: `adtsunami-${plan.imageId.slice(0, 8)}` };
  if (step === "form") return zernioFormBody(builtForm({ form: plan.form as NewForm, websiteUrl: plan.websiteUrl }), plan.pageId);
  if (step !== "ad") throw new Error(`no Zernio step ${step}`);
  return {
    name: plan.adName,
    ...(plan.campaign.kind === "new" ? { campaignName: plan.campaign.name } : { existingCampaignId: plan.campaign.id }),
    adSetName: plan.adsetName,
    goal: "lead_generation",
    status: "PAUSED",
    budgetAmount: Number(metaAmountToMajor(BigInt(plan.dailyBudget), plan.currency)),
    budgetType: "daily",
    countries: plan.countries,
    ageMin: plan.ageMin,
    ageMax: plan.ageMax,
    startDate: new Date(plan.startTime * 1000).toISOString(),
    imageUrl: progress.image?.url ?? "",
    body: plan.primaryText,
    headline: plan.headline,
    ...(plan.description && { description: plan.description }),
    callToAction: plan.cta,
    linkUrl: plan.websiteUrl,
    leadGenFormId: formId(plan, progress),
    pageId: plan.pageId,
    ...(plan.instagramId && { instagramAccountId: plan.instagramId }),
  };
}

/** Ads Manager's page of a created campaign, ad set or ad. */
export function adsManagerUrl(adAccountId: string, type: "campaign" | "adset" | "ad", id: string) {
  const level = { campaign: ["campaigns", "selected_campaign_ids"], adset: ["adsets", "selected_adset_ids"], ad: ["ads", "selected_ad_ids"] }[type];
  return `https://adsmanager.facebook.com/adsmanager/manage/${level[0]}?act=${adAccountId}&${level[1]}=${id}`;
}

import { z } from "zod";
import { LAST_TEXT } from "@/lib/ad-generator/constants";
import { cut } from "@/lib/ad-generator/enforce";
import type { CopyPackage, FormProposal } from "@/lib/ad-generator/schema";
import { type Goal, GOALS, OBJECTIVES } from "@/lib/ad-goals";
import type { JoinedAdset } from "@/lib/ad-join";
import { type ContactField, FORM_LIMITS, formTexts, isHttpsUrl, type LeadForm, nativeFormBody, zernioFormBody } from "@/lib/lead-form";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import { toStorable } from "@/lib/storable";
import { addedTags, tagsText, type UrlTag, urlTags, zernioTags } from "@/lib/url-tags";

// Features 015 and 022 (slice E), pure and client-safe: what a publish of a generated ad creates (the plan a member
// confirms) and the exact request bodies of each step for the ad's goal, natively and through Zernio, by Meta's v27
// table of objectives, destinations and optimisation goals. Everything is created paused.

export const PUBLISH_STEPS = ["image", "video", "form", "campaign", "adset", "creative", "ad"] as const;
export type PublishStep = (typeof PUBLISH_STEPS)[number];
/** One step's progress: its latest `ad_change`, the id Meta gave the object, an image's hash and URL, Zernio's job. `emptied`: how many jobs before it failed and left nothing (`leftNothing`). `gone`: how many times in a row Zernio told the worker that it has no such job. */
export type StepProgress = { change?: string; id?: string; hash?: string; url?: string; job?: string; emptied?: number; gone?: number };
export type Progress = Partial<Record<PublishStep, StepProgress>>;

const failedJob = z.object({ stage: z.string(), createdObjects: z.array(z.object({ type: z.string(), cleanup: z.string() })), unconfirmedWrite: z.null().optional() });
/**
 * Whether Zernio says a failed ad job left nothing behind: it names the step that failed and every object made until
 * then, each deleted again (an uploaded picture stays in the library), and no write it is unsure of. Without that
 * account the same step may not be sent as a new one.
 */
export function leftNothing(details: unknown): boolean {
  const said = failedJob.safeParse(details).data;
  return said !== undefined && said.createdObjects.every((o) => o.cleanup === "deleted" || o.type === "image");
}

/** The buttons Meta runs on an instant form (the first is the default). */
export const LEAD_CTAS = ["SIGN_UP", "APPLY_NOW", "BOOK_TRAVEL", "DOWNLOAD", "GET_OFFER", "GET_QUOTE", "LEARN_MORE", "SEE_DETAILS", "SUBSCRIBE"] as const;
/** Meta's buttons for an ad that opens a link (v27); an ad that opens an instant form takes `LEAD_CTAS`. */
export const LINK_CTAS = ["LEARN_MORE", "SIGN_UP", "APPLY_NOW", "CONTACT_US", "GET_QUOTE", "SUBSCRIBE", "DOWNLOAD", "BOOK_TRAVEL", "SHOP_NOW", "ORDER_NOW", "GET_OFFER"] as const;

/** The apps a chat can open in: Meta's button, its name for the destination (of the ad set and the button) and the link the ad needs. */
export const CHAT_APPS = {
  messenger: { cta: "MESSAGE_PAGE", destination: "MESSENGER", link: (pageId: string) => `https://www.facebook.com/${pageId}` },
  instagram: { cta: "INSTAGRAM_MESSAGE", destination: "INSTAGRAM_DIRECT", link: () => "https://www.instagram.com" },
  whatsapp: { cta: "WHATSAPP_MESSAGE", destination: "WHATSAPP", link: () => "https://api.whatsapp.com/send" },
} as const;
export type ChatApp = keyof typeof CHAT_APPS;
const CHAT_APP_NAMES = Object.keys(CHAT_APPS) as [ChatApp, ...ChatApp[]];
/** The greeting, the ready questions and their longest texts: Meta's own limit, and Zernio's for its quick replies. */
export const CHAT_LIMITS = { greeting: 300, questions: 3, question: { native: 80, zernio: 20 } } as const;

/** Meta's own link of an ad that opens an instant form; a video ad has to name it next to the form. */
export const LEAD_LINK = "http://fb.me/";

const AD_CTAS = [...LEAD_CTAS, ...LINK_CTAS, CHAT_APPS.messenger.cta, CHAT_APPS.instagram.cta, CHAT_APPS.whatsapp.cta] as const;
export type AdCta = (typeof AD_CTAS)[number];

/** Where Meta may refuse an ad set of an account that does not say whom its ads are for and who pays (the DSA). */
export const EU_COUNTRIES = "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK".split(" ");

/** What a sale can be counted by (Meta's events of a website sale that Zernio takes too), the default one first. */
export const SALE_EVENTS = ["PURCHASE", "INITIATED_CHECKOUT", "ADD_TO_CART", "ADD_PAYMENT_INFO", "COMPLETE_REGISTRATION", "SUBSCRIBE", "START_TRIAL", "CONTENT_VIEW"] as const;
/** Custom questions a form takes besides Meta's standard (prefilled) ones. */
export const MAX_CUSTOM_QUESTIONS = 3;

type CustomQuestion = FormProposal["questions"][number];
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
  /** Plans from before the choice have none and are for leads. */
  goal?: Goal;
  source: "native" | "zernio";
  adAccountId: string;
  currency: string;
  pageId: string;
  instagramId: string | null;
  campaign: { kind: "new"; name: string } | { kind: "existing"; id: string; name: string };
  /** The ad set the ad joins. It then has its own budget, dates and audience, and those below are for nothing. */
  adset?: JoinedAdset;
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
  cta: AdCta;
  websiteUrl: string;
  /** Parameters added to `websiteUrl` when somebody taps the ad (feature 035); left out when there are none. */
  urlTags?: UrlTag[];
  /** The picture; with a video its cover. */
  imageId: string;
  video?: { id: string; durationMs: number };
  /** Each goal has a part of its own: leads the form, sales the pixel, messages the chat. */
  form?: NewForm | { kind: "existing"; id: string; name: string };
  pixel?: Pixel & { name: string };
  chat?: Chat;
};

const GRAPH_ID = z.string().regex(/^\d{1,32}$/);
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const httpsUrl = z.string().trim().max(2000).refine(isHttpsUrl);

const pixelShape = z.object({ id: GRAPH_ID, event: z.enum(SALE_EVENTS) });
export type Pixel = z.infer<typeof pixelShape>;
const chatShape = z
  .object({ app: z.enum(CHAT_APP_NAMES), greeting: text(0, CHAT_LIMITS.greeting), questions: z.array(text(1, CHAT_LIMITS.question.native)).max(CHAT_LIMITS.questions) })
  // Zernio takes a greeting only with something to tap or send; without both Meta greets by itself.
  .refine((c) => Boolean(c.greeting) === c.questions.length > 0);
export type Chat = z.infer<typeof chatShape>;

/** Where an ad goes and for how much: the member's choices of one step, kept with the ad (feature 024). */
const placeShape = {
  pageId: GRAPH_ID,
  instagramId: GRAPH_ID.nullable(),
  websiteUrl: httpsUrl,
  campaign: z.discriminatedUnion("kind", [z.object({ kind: z.literal("new"), name: text(1, 255) }), z.object({ kind: z.literal("existing"), id: GRAPH_ID, /** The ad set the ad joins; without one it gets a new one. */ adsetId: GRAPH_ID.optional() })]),
  dailyBudget: z.string().max(20),
  startDate: z.iso.date(),
  countries: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(25),
  ageMin: z.number().int().min(18).max(65),
  ageMax: z.number().int().min(18).max(65),
  form: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("new"), name: text(1, 200), privacyUrl: httpsUrl, questions: z.array(z.number().int().min(0).max(4)).max(MAX_CUSTOM_QUESTIONS) }),
    z.object({ kind: z.literal("existing"), id: GRAPH_ID }),
  ]).optional(),
  pixel: pixelShape.optional(),
  chat: chatShape.optional(),
};
/** The existing ad set a place puts the ad in, if any. */
export const joinedAdsetId = ({ campaign }: Pick<Place, "campaign">) => (campaign.kind === "existing" ? campaign.adsetId : undefined);
/** Whether a place has what its goal needs, and what the goal's app needs with it. An existing ad set counts sales its own way. */
export function completeFor(goal: Goal, { campaign, form, pixel, chat, instagramId }: Pick<Place, "campaign" | "form" | "pixel" | "chat" | "instagramId">): boolean {
  if (goal === "leads") return Boolean(form);
  if (goal === "sales") return Boolean(pixel) || Boolean(joinedAdsetId({ campaign }));
  return goal !== "messages" || (Boolean(chat) && (chat?.app !== "instagram" || instagramId !== null));
}
const agesInOrder = (i: { ageMin: number; ageMax: number }) => i.ageMin <= i.ageMax;
export const placeInput = z.strictObject({ ...placeShape, /** Shown in the previews only. */ pageName: text(0, 200) }).refine(agesInOrder);
export type Place = z.infer<typeof placeInput>;

/** The ticked notes of a summary by their place: at most 10 of the AI, and every passage of another's ad (fewer than 490 even in the longest text and form). */
export const acknowledgedNotes = z.array(z.number().int().min(0).max(999)).max(1000);

/** Everything one publish is made of, put together on the server from what is kept with the ad; the plan is built from it. */
export const publishInput = z
  .object({
    ...placeShape,
    goal: z.enum(GOALS),
    adAccountId: GRAPH_ID,
    primaryText: text(1, 3000),
    headline: text(1, 255),
    description: text(0, 255),
    cta: z.enum(AD_CTAS),
    // The key of the shown summary: a double click or a retried request starts one publish.
    key: z.uuid(),
    versionId: z.uuid(),
    adIndex: z.number().int().min(0).max(LAST_TEXT),
    imageId: z.uuid(),
    /** The ad's own video; `imageId` is then its cover. */
    videoId: z.uuid().nullable(),
    /** Feature 035: the ad's name, else it is made of the campaign and the headline; and the parameters of its address. */
    adName: text(1, 255).optional(),
    urlTags: urlTags.optional(),
    acknowledged: acknowledgedNotes,
  })
  .refine(agesInOrder);
export type PublishInput = z.infer<typeof publishInput>;

/** The notes of a summary (by index) a member has not ticked yet: publishing waits until there are none. */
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
  /** The chosen ad set as Meta has it now, checked to take this ad (`joinRefusal`). */
  adset?: JoinedAdset | null;
  /** The chosen pixel as the ad account has it now. */
  pixel: { id: string; name: string } | null;
  /** The chosen video as it is stored; null without one. */
  video: { id: string; durationMs: number } | null;
};

const PRIVACY_LINK_TEXT = { pl: "Polityka prywatności", en: "Privacy policy" } as const;

/** The form proposed with a text; for one written without a form (by a member, or for another goal) a simple one with the ad's own words. */
export function proposalOf({ form }: Pick<CopyPackage, "form">, ad: { headline: string; primaryText: string }, language: "pl" | "en"): FormProposal {
  if (form) return form;
  const { thankYou } = formTexts(language === "pl" ? "PL_PL" : "EN_US");
  return {
    type: "more_volume",
    reason: "",
    intro: { headline: ad.headline, text: cut(ad.primaryText, 300) },
    prefill: ["full_name", "phone_number", "email"],
    questions: [],
    privacyNote: "",
    thankYou: { headline: thankYou.headline, text: thankYou.text, cta: thankYou.buttonText },
  };
}

/** The new form made of a package's proposal, or null when a picked question is not one of its. */
export function newFormOf(proposal: FormProposal, language: "pl" | "en", chosen: { name: string; privacyUrl: string; questions: number[] }): NewForm | null {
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

/** Whether an ad of a goal may carry a button of Meta's: a form, a link and each chat app take their own. */
const ctaFits = ({ goal, cta, chat }: Pick<PublishInput, "goal" | "cta" | "chat">) =>
  goal === "messages" ? chat !== undefined && CHAT_APPS[chat.app].cta === cta : (goal === "leads" ? LEAD_CTAS : LINK_CTAS).some((c) => c === cta);

/** What only the ad's goal has in its plan: the form, the pixel or the chat; an error code when it is not there (any more). */
function goalPart(input: PublishInput, ctx: PlanContext, ad: CopyPackage["ads"][number]): Pick<PublishPlan, "form" | "pixel" | "chat"> | { error: string } {
  if (!completeFor(input.goal, input) || !ctaFits(input)) return { error: "invalid" };
  if (input.goal === "leads" && input.form) {
    if (input.form.kind === "existing") return ctx.existingForm?.id === input.form.id ? { form: { kind: "existing", ...ctx.existingForm } } : { error: "not_found" };
    const form = newFormOf(proposalOf(ctx.pkg, ad, ctx.language), ctx.language, input.form);
    return form ? { form } : { error: "invalid" };
  }
  if (input.goal === "sales" && input.pixel && !joinedAdsetId(input)) return ctx.pixel?.id === input.pixel.id ? { pixel: { ...input.pixel, name: ctx.pixel.name } } : { error: "not_found" };
  if (input.goal === "messages" && input.chat) return input.chat.questions.some((q) => q.length > CHAT_LIMITS.question[ctx.source]) ? { error: "invalid" } : { chat: input.chat };
  return {};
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
  const joins = joinedAdsetId(input);
  if (joins !== undefined && ctx.adset?.id !== joins) return { ok: false, error: "not_found" };
  const adset = joins === undefined ? null : ctx.adset;
  const budget = adset ? BigInt(0) : majorToMetaAmount(input.dailyBudget, ctx.currency);
  if (budget === null) return { ok: false, error: "budget_invalid" };
  if (!adset && input.startDate < ctx.today) return { ok: false, error: "start_in_past" };
  if (input.campaign.kind === "existing" && ctx.existingCampaign?.id !== input.campaign.id) return { ok: false, error: "not_found" };
  const part = goalPart(input, ctx, ad);
  if ("error" in part) return { ok: false, error: part.error };
  // Only an ad that opens a site has an address of ours to add to.
  if (input.urlTags?.length && input.goal !== "traffic" && input.goal !== "sales") return { ok: false, error: "invalid" };
  const tags = addedTags(input.websiteUrl, input.urlTags ?? []);
  const campaign = input.campaign.kind === "new" ? { kind: "new" as const, name: input.campaign.name } : { kind: "existing" as const, ...(ctx.existingCampaign as { id: string; name: string }) };
  const base = campaign.name;
  return {
    ok: true,
    plan: {
      goal: input.goal,
      source: ctx.source,
      adAccountId: input.adAccountId,
      currency: ctx.currency,
      pageId: input.pageId,
      instagramId: input.instagramId,
      campaign,
      ...(adset && { adset }),
      adsetName: adset ? adset.name : toStorable(`${base} · ${input.countries.join(", ")} ${input.ageMin}–${input.ageMax}`, 255),
      adName: toStorable(input.adName ?? `${base} · ${input.headline}`, 255),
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
      ...(tags.length && { urlTags: tags }),
      imageId: input.imageId,
      ...(ctx.video && { video: { id: ctx.video.id, durationMs: ctx.video.durationMs } }),
      ...part,
    },
  };
}

/**
 * The steps of a publish in the order they run: natively one object per step, through Zernio the ad builds the rest. A
 * video comes before anything that would wait half made until Meta has processed it. Nothing is made that the ad joins.
 */
export function publishSteps(plan: Pick<PublishPlan, "source" | "campaign" | "adset" | "form" | "video">): PublishStep[] {
  const steps: PublishStep[] = plan.source === "native" ? ["image", "video", "form", "campaign", "adset", "creative", "ad"] : ["image", "video", "form", "ad"];
  return steps.filter((s) => !(s === "video" && !plan.video) && !(s === "form" && plan.form?.kind !== "new") && !(s === "campaign" && plan.campaign.kind === "existing") && !(s === "adset" && plan.adset));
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

/** What a chat opens with, as Meta's message editor writes it (Messenger, Instagram and WhatsApp alike); the questions are its "ice breakers". */
const welcomeMessage = ({ greeting, questions }: Chat) =>
  JSON.stringify({
    type: "VISUAL_EDITOR",
    version: 2,
    landing_screen_type: "welcome_message",
    media_type: "text",
    text_format: { customer_action_type: "ice_breakers", message: { text: greeting, ice_breakers: questions.map((title) => ({ title })) } },
  });

/**
 * The ad's post, a link with a picture or a video: the Page (and Instagram account), the text and the button that opens
 * the form, the site or the chat. `opens`: the uploaded picture (a video's cover) and video, and the form; null in a
 * preview, where a lead ad's button opens the site.
 */
export function storySpec(p: Pick<PublishPlan, "goal" | "chat" | "pageId" | "instagramId" | "websiteUrl" | "primaryText" | "headline" | "description" | "cta">, opens: { imageHash: string; videoId?: string; formId: string } | null) {
  const app = p.chat && CHAT_APPS[p.chat.app];
  const leads = (p.goal ?? "leads") === "leads";
  const page = { page_id: p.pageId, ...(p.instagramId && { instagram_user_id: p.instagramId }) };
  if (opens?.videoId) {
    return {
      ...page,
      video_data: {
        video_id: opens.videoId,
        image_hash: opens.imageHash,
        message: p.primaryText,
        title: p.headline,
        ...(p.description && { link_description: p.description }),
        ...(p.chat?.greeting && { page_welcome_message: welcomeMessage(p.chat) }),
        call_to_action: { type: p.cta, value: app ? { app_destination: app.destination } : leads ? { link: LEAD_LINK, lead_gen_form_id: opens.formId } : { link: p.websiteUrl } },
      },
    };
  }
  return {
    ...page,
    link_data: {
      ...(opens && { image_hash: opens.imageHash }),
      link: app ? app.link(p.pageId) : p.websiteUrl,
      message: p.primaryText,
      name: p.headline,
      ...(p.description && { description: p.description }),
      ...(p.chat?.greeting && { page_welcome_message: welcomeMessage(p.chat) }),
      call_to_action: { type: p.cta, value: app ? { app_destination: app.destination } : leads && opens ? { lead_gen_form_id: opens.formId } : { link: p.websiteUrl } },
    },
  };
}

// The form the ad opens: the chosen one or the one this publish created.
export const formId = (plan: PublishPlan, progress: Progress) => (plan.form?.kind === "existing" ? plan.form.id : (progress.form?.id ?? ""));

/** What an ad set is optimised for, where its ads lead and what it promotes, for the plan's goal. A visit needs nothing to promote. */
function delivery({ goal = "leads", pageId, pixel, chat }: PublishPlan): Record<string, string> {
  switch (goal) {
    case "leads":
      return { optimization_goal: "LEAD_GENERATION", destination_type: "ON_AD", promoted_object: JSON.stringify({ page_id: pageId }) };
    case "traffic":
      return { optimization_goal: "LINK_CLICKS", destination_type: "WEBSITE" };
    case "sales":
      return { optimization_goal: "OFFSITE_CONVERSIONS", destination_type: "WEBSITE", promoted_object: JSON.stringify({ pixel_id: pixel?.id, custom_event_type: pixel?.event }) };
    case "messages":
      return { optimization_goal: "CONVERSATIONS", destination_type: chat ? CHAT_APPS[chat.app].destination : "", promoted_object: JSON.stringify({ page_id: pageId }) };
  }
}

/**
 * The body of one native step, as form fields (nested values as JSON). The image step names the stored image; `adsWrite`
 * sends its bytes. The form step carries its Page (`page_id`), which `adsWrite` takes into the path.
 */
export function nativeBody(step: PublishStep, plan: PublishPlan, progress: Progress): Record<string, string> {
  const json = JSON.stringify;
  switch (step) {
    case "image":
      return { image: plan.imageId };
    case "video":
      throw new Error("a video goes to the account's library by itself (ad-video-library.ts)");
    case "form":
      return nativeFormBody(builtForm({ form: plan.form as NewForm, websiteUrl: plan.websiteUrl }), plan.pageId);
    case "campaign":
      return { name: plan.campaign.name, objective: OBJECTIVES[plan.goal ?? "leads"][0], status: "PAUSED", special_ad_categories: "[]", is_adset_budget_sharing_enabled: "false" };
    case "adset":
      return {
        name: plan.adsetName,
        campaign_id: plan.campaign.kind === "existing" ? plan.campaign.id : (progress.campaign?.id ?? ""),
        daily_budget: plan.dailyBudget,
        billing_event: "IMPRESSIONS",
        ...delivery(plan),
        bid_strategy: "LOWEST_COST_WITHOUT_CAP",
        targeting: json({ geo_locations: { countries: plan.countries }, age_min: plan.ageMin, age_max: plan.ageMax, targeting_automation: { advantage_audience: 0 } }),
        start_time: String(plan.startTime),
        status: "PAUSED",
      };
    case "creative":
      return {
        name: plan.adName,
        object_story_spec: json(storySpec(plan, { imageHash: progress.image?.hash ?? "", ...(plan.video && { videoId: progress.video?.id ?? "" }), formId: formId(plan, progress) })),
        ...(plan.urlTags && { url_tags: tagsText(plan.urlTags) }),
      };
    case "ad":
      return { name: plan.adName, adset_id: plan.adset?.id ?? progress.adset?.id ?? "", creative: json({ creative_id: progress.creative?.id ?? "" }), status: "PAUSED" };
  }
}

/** What Zernio's ad call says for the plan's goal; its messaging call (`destinations`) picks the button and the link itself. */
function zernioGoal(plan: PublishPlan, progress: Progress): Record<string, unknown> {
  const { goal = "leads", pixel, chat } = plan;
  if (goal === "messages") {
    return { destinations: [chat?.app], ...(chat?.greeting && { welcomeMessage: { text: chat.greeting, quickReplies: chat.questions.map((title) => ({ title, payload: title })) } }) };
  }
  // Never taken over from the ad set.
  const opens = { callToAction: plan.cta, linkUrl: plan.websiteUrl, ...(plan.urlTags && { tracking: { urlTags: zernioTags(plan.urlTags) } }) };
  // An existing ad set has its goal: Zernio takes it from there. A form is still the ad's own.
  if (plan.adset) return { ...opens, ...(goal === "leads" && { leadGenFormId: formId(plan, progress) }) };
  if (goal === "leads") return { goal: "lead_generation", ...opens, leadGenFormId: formId(plan, progress) };
  return goal === "sales" ? { goal: "conversions", ...opens, promotedObject: { pixelId: pixel?.id, customEventType: pixel?.event } } : { goal: "traffic", ...opens };
}

/**
 * The body of one Zernio step (JSON). The image step names the stored image (`adsWrite` sends it as base64); the ad step
 * creates the campaign (or uses the chosen one), the ad set, the creative and the ad in one paused job. With `adSetId`
 * it adds one ad to that ad set, which keeps its budget, audience and dates, and "PAUSED" is the new ad's alone.
 */
export function zernioBody(step: PublishStep, plan: PublishPlan, progress: Progress): Record<string, unknown> {
  if (step === "image") return { image: plan.imageId, filename: `adtsunami-${plan.imageId.slice(0, 8)}` };
  if (step === "form") return zernioFormBody(builtForm({ form: plan.form as NewForm, websiteUrl: plan.websiteUrl }), plan.pageId);
  if (step !== "ad") throw new Error(`no Zernio step ${step}`);
  return {
    name: plan.adName,
    ...zernioGoal(plan, progress),
    status: "PAUSED",
    ...(plan.adset
      ? { adSetId: plan.adset.id }
      : {
          ...(plan.campaign.kind === "new" ? { campaignName: plan.campaign.name } : { existingCampaignId: plan.campaign.id }),
          adSetName: plan.adsetName,
          budgetAmount: Number(metaAmountToMajor(BigInt(plan.dailyBudget), plan.currency)),
          budgetType: "daily",
          countries: plan.countries,
          ageMin: plan.ageMin,
          ageMax: plan.ageMax,
          startDate: new Date(plan.startTime * 1000).toISOString(),
        }),
    ...(plan.video ? { video: { id: progress.video?.id ?? "", thumbnailUrl: progress.image?.url ?? "" } } : { imageUrl: progress.image?.url ?? "" }),
    body: plan.primaryText,
    headline: plan.headline,
    ...(plan.description && { description: plan.description }),
    pageId: plan.pageId,
    ...(plan.instagramId && { instagramAccountId: plan.instagramId }),
  };
}

/**
 * What goes on with a publish now, by its lease. Whoever makes the ad, or asks Zernio about its job, says `running` from
 * the first moment; on any other state the lease is a deletion's, and nothing is being made: `working`. Null: nothing goes on.
 */
export const publishWork = ({ state, runningUntil }: { state: "running" | "created" | "failed" | "deleted"; runningUntil: Date | null }, now = new Date()): "making" | "working" | null =>
  state === "deleted" || runningUntil === null || runningUntil <= now ? null : state === "running" ? "making" : "working";

// The ad may be there, only partly, or for something that changed: nothing more is sent under this publish.
const ENDED = ["outcome_unknown", "change_unknown", "publish_parts_left", "adset_changed"];
type Publish = { id: string; state: "running" | "created" | "failed" | "deleted"; errorCode: string | null; continueRefused: string | null; objects: { type: string }[]; work: "making" | "working" | null; madeBy: string | null; replacedBy: string | null };
/**
 * What a member can do at a publish, the same on both result pages (its states stand in ad-publish.db.test.ts). While
 * somebody works on it, nothing. `fields`: its draft is free, so a link to it does not lead back here. `next`: it holds the
 * draft, which goes on with "Add another". One of the two is always there for an ad of one screen.
 */
export function publishActs({ id, state, errorCode, continueRefused, objects, work, madeBy, replacedBy }: Publish) {
  const idle = work === null;
  const unfinished = idle && (state === "failed" || state === "running") && !ENDED.includes(errorCode ?? "");
  return {
    /** It could be finished, though maybe not by this member (`continueRefused`). */
    unfinished,
    canContinue: unfinished && continueRefused === null && (madeBy === null || madeBy === id),
    canDelete: idle && state !== "deleted" && objects.length > 0,
    fields: idle && madeBy === null,
    next: idle && madeBy === id,
    /** Another publish that made the ad this one was for, or makes it. */
    finished: idle && madeBy !== id ? (madeBy ?? replacedBy) : null,
    /** Its ad may be there, or still come, though nobody saw it: said beside whatever makes another one. */
    mayExist: idle && !objects.some(({ type }) => type === "ad") && (madeBy === id || (madeBy === null && (errorCode === "outcome_unknown" || errorCode === "publish_parts_left" || (errorCode === "zernio_unavailable" && continueRefused === "publish_too_old")))),
  };
}

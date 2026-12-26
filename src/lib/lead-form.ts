import { z } from "zod";
import type { PREFILL_FIELDS } from "@/lib/ad-generator/schema";
import { toStorable } from "@/lib/storable";

// Feature 022, pure and client-safe: a lead form (Meta's Instant Form) as members edit it, its limits, the exact bodies
// that create it natively and through Zernio, and the way back from a form Meta already has.

export type ContactField = (typeof PREFILL_FIELDS)[number];
/** The contact fields Meta fills in from a person's profile, as its question types; the usual three come first. */
export const CONTACT_TYPES: Record<ContactField, string> = {
  full_name: "FULL_NAME",
  email: "EMAIL",
  phone_number: "PHONE",
  first_name: "FIRST_NAME",
  last_name: "LAST_NAME",
  city: "CITY",
  zip_code: "ZIP",
  company_name: "COMPANY_NAME",
  job_title: "JOB_TITLE",
};
export const CONTACT_FIELDS = Object.keys(CONTACT_TYPES) as ContactField[];

/** The languages Meta shows its own labels of a form in. */
export const FORM_LOCALES = [
  "PL_PL", "EN_US", "EN_GB", "DE_DE", "CS_CZ", "FR_FR", "ES_ES", "ES_LA", "IT_IT", "NL_NL", "PT_PT", "PT_BR", "RO_RO", "HU_HU", "SV_SE", "DA_DK",
  "NB_NO", "FI_FI", "EL_GR", "TR_TR", "RU_RU", "AR_AR", "HE_IL", "HI_IN", "ID_ID", "JA_JP", "KO_KR", "TH_TH", "VI_VN", "ZH_CN", "ZH_HK", "ZH_TW",
] as const;
export type FormLocale = (typeof FORM_LOCALES)[number];

/**
 * Meta names four limits: headlines and buttons of 60 characters, a privacy link text of 70, and 15 questions of one's
 * own. The other numbers are ours: Meta says nothing about them and refuses by itself what it does not take.
 */
export const FORM_LIMITS = { name: 200, headline: 60, text: 1000, linkText: 70, button: 60, questions: 15, question: 300, options: 25, option: 100, consents: 10, consent: 1000, notice: 3000, url: 2000 } as const;

export type FormQuestion = { text: string; kind: "open" | "choice"; options: string[] };
export type LeadForm = {
  name: string;
  locale: FormLocale;
  higherIntent: boolean;
  /** Both empty: the form opens with its questions. */
  intro: { headline: string; text: string };
  contact: ContactField[];
  questions: FormQuestion[];
  privacy: { url: string; text: string };
  /** Meta's custom disclaimer; without boxes there is none. */
  consents: { title: string; text: string; boxes: { text: string; required: boolean }[] };
  thankYou: { headline: string; text: string; button: "website" | "call" | "none"; buttonText: string; website: string; phone: string };
};

/** What a new form starts with, in its own language (English where we have no other). */
export function formTexts(locale: FormLocale) {
  return locale === "PL_PL"
    ? { privacy: "Polityka prywatności", consents: { title: "Zgody", text: "Zaznacz, na co się zgadzasz." }, thankYou: { headline: "Dziękujemy!", text: "Skontaktujemy się z Tobą wkrótce.", buttonText: "Zobacz stronę" } }
    : { privacy: "Privacy policy", consents: { title: "Consents", text: "Tick what you agree to." }, thankYou: { headline: "Thank you!", text: "We will get in touch with you soon.", buttonText: "Visit website" } };
}

export const isHttpsUrl = (value: string) => {
  // `new URL` repairs "https:a.pl" and "https:\\a.pl", but what is sent is the text itself.
  if (!/^https:\/\/[^\s\\/\p{Cc}][^\s\\\p{Cc}]*$/iu.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && url.hostname.includes(".");
  } catch {
    return false;
  }
};

// The country Meta wants next to a phone number, by its calling code (+1 is shared; Meta checks only that they match).
const CALLING_CODES: Record<string, string> = {
  1: "US", 30: "GR", 31: "NL", 32: "BE", 33: "FR", 34: "ES", 36: "HU", 39: "IT", 40: "RO", 41: "CH", 43: "AT", 44: "GB", 45: "DK", 46: "SE", 47: "NO", 48: "PL", 49: "DE",
  61: "AU", 64: "NZ", 90: "TR", 91: "IN", 351: "PT", 352: "LU", 353: "IE", 354: "IS", 355: "AL", 356: "MT", 357: "CY", 358: "FI", 359: "BG", 370: "LT", 371: "LV",
  372: "EE", 373: "MD", 380: "UA", 381: "RS", 382: "ME", 385: "HR", 386: "SI", 387: "BA", 389: "MK", 420: "CZ", 421: "SK", 971: "AE", 972: "IL",
};
/** A typed international number as Meta takes it, with its country; null when it has no calling code we know. */
export function callNumber(typed: string): { phone: string; country: string } | null {
  const phone = typed.replace(/[\s().\-/]/g, "").replace(/^00/, "+");
  if (!/^\+[1-9]\d{6,14}$/.test(phone)) return null;
  const country = [3, 2, 1].map((n) => CALLING_CODES[phone.slice(1, 1 + n)]).find(Boolean);
  return country ? { phone, country } : null;
}

// ---- What a form may hold. The message of an issue is its code (`forms.problems.<code>`).

const line = (max: number) => z.string().trim().max(max, "too_long").refine((v) => !/\p{Cc}/u.test(v), "characters");
const needed = (max: number) => line(max).min(1, "required");
const text = (max: number) => z.string().trim().max(max, "too_long").refine((v) => !/[^\P{Cc}\n\r\t]/u.test(v), "characters");
const https = needed(FORM_LIMITS.url).refine((v) => !v || isHttpsUrl(v), "https");
const fold = (v: string) => v.trim().toLocaleLowerCase();
const repeated = (all: string[], i: number) => all.findIndex((v) => fold(v) === fold(all[i])) < i;
/** A key ends here, whatever its text went on to ask. */
export const KEY_LENGTH = 60;
/**
 * The words of a text as the key Meta stores with it: accents of Latin letters go, other scripts stay as they are. Empty
 * when the text has no letter or digit.
 */
function keyWords(words: string) {
  // The longest text that gets a key, a consent, has 1,000 characters; the time `normalize` takes grows with the square of the length.
  const plain = words.slice(0, FORM_LIMITS.consent).toLowerCase().replace(/ł/g, "l").replace(/[\ufe00-\ufe0f\u20e3]/g, "").normalize("NFD").replace(/(\p{Script=Latin})\p{M}+/gu, "$1").normalize("NFC");
  const key = [...plain.replace(/[^\p{L}\p{M}\p{Nd}]+/gu, "_")].slice(0, KEY_LENGTH).join("").replace(/^_+|_+$/g, "");
  return /[\p{L}\p{Nd}]/u.test(key) ? key : "";
}
/** Why one of the texts that come back with a lead only as their keys could not be told from the others there. */
function unclear(all: string[], i: number) {
  if (!all[i].trim()) return null;
  if (repeated(all, i)) return "repeated";
  const key = keyWords(all[i]);
  return !key ? "no_words" : all.findIndex((v) => keyWords(v) === key) < i ? "alike" : null;
}

export const leadForm = z.strictObject({
  name: needed(FORM_LIMITS.name),
  locale: z.enum(FORM_LOCALES),
  higherIntent: z.boolean(),
  intro: z.strictObject({ headline: line(FORM_LIMITS.headline), text: text(FORM_LIMITS.text) }).superRefine((intro, ctx) => {
    if (Boolean(intro.headline) !== Boolean(intro.text)) ctx.addIssue({ code: "custom", path: [intro.headline ? "text" : "headline"], message: "intro_both" });
  }),
  contact: z.array(z.enum(CONTACT_FIELDS)).max(CONTACT_FIELDS.length),
  questions: z
    .array(
      z.strictObject({ text: needed(FORM_LIMITS.question), kind: z.enum(["open", "choice"]), options: z.array(needed(FORM_LIMITS.option)).max(FORM_LIMITS.options, "too_many") }).superRefine((q, ctx) => {
        if (q.kind === "choice" && q.options.length < 2) ctx.addIssue({ code: "custom", path: ["options"], message: "options_needed" });
        const message = q.kind === "choice" && q.options.map((_, i) => unclear(q.options, i)).find(Boolean);
        if (message) ctx.addIssue({ code: "custom", path: ["options"], message });
      }),
    )
    .max(FORM_LIMITS.questions, "too_many")
    .superRefine((questions, ctx) => {
      const texts = questions.map((q) => q.text);
      texts.forEach((_, i) => {
        const message = unclear(texts, i);
        if (message) ctx.addIssue({ code: "custom", path: [i, "text"], message });
      });
    }),
  privacy: z.strictObject({ url: https, text: needed(FORM_LIMITS.linkText) }),
  consents: z
    .strictObject({ title: line(FORM_LIMITS.headline), text: text(FORM_LIMITS.notice), boxes: z.array(z.strictObject({ text: text(FORM_LIMITS.consent).min(1, "required"), required: z.boolean() })).max(FORM_LIMITS.consents, "too_many") })
    .superRefine((consents, ctx) => {
      if (consents.boxes.length) for (const key of ["title", "text"] as const) if (!consents[key]) ctx.addIssue({ code: "custom", path: [key], message: "required" });
      const texts = consents.boxes.map((b) => b.text);
      texts.forEach((_, i) => {
        const message = unclear(texts, i);
        if (message) ctx.addIssue({ code: "custom", path: ["boxes", i, "text"], message });
      });
    }),
  thankYou: z
    .strictObject({ headline: needed(FORM_LIMITS.headline), text: text(FORM_LIMITS.text), button: z.enum(["website", "call", "none"]), buttonText: line(FORM_LIMITS.button), website: z.string().trim().max(FORM_LIMITS.url, "too_long"), phone: line(40) })
    .superRefine((end, ctx) => {
      const issue = (key: string, message: string) => ctx.addIssue({ code: "custom", path: [key], message });
      if (end.button !== "none" && !end.buttonText) issue("buttonText", "required");
      if (end.button === "website" && !isHttpsUrl(end.website)) issue("website", end.website ? "https" : "required");
      if (end.button === "call" && !callNumber(end.phone)) issue("phone", "phone");
    }),
}).superRefine((form, ctx) => {
  if (!form.contact.length && !form.questions.length) ctx.addIssue({ code: "custom", path: ["contact"], message: "asks_nothing" });
});

/** What is wrong with a form by field ("questions.0.text"): a code of `forms.problems` and the limit it broke. */
export type FormProblems = Record<string, { code: string; max?: number }>;
export function checkForm(form: LeadForm): { ok: true; form: LeadForm } | { ok: false; problems: FormProblems } {
  const parsed = leadForm.safeParse(form);
  if (parsed.success) return { ok: true, form: parsed.data };
  const problems: FormProblems = {};
  for (const issue of parsed.error.issues) {
    // The answers of a question are one field.
    const path = issue.path.join(".").replace(/(\.options)\.\d+$/, "$1");
    problems[path] ??= { code: issue.message, ...(issue.code === "too_big" && { max: Number(issue.maximum) }) };
  }
  return { ok: false, problems };
}

// ---- The bodies that create it

/**
 * The key Meta stores with a question, an answer or a consent. It is what comes back with every lead, so it is made of
 * the words people read, not of a number; unique within the form and never the name of a contact field.
 */
function keyed(taken: Set<string>) {
  const last = new Map<string, number>();
  return (words: string) => {
    const plain = keyWords(words) || "question";
    let key = plain;
    let n = last.get(plain) ?? 1;
    while (taken.has(key)) key = `${plain}_${++n}`;
    last.set(plain, n);
    taken.add(key);
    return key;
  };
}

type SentQuestion = { type: string; key?: string; label?: string; options?: { key: string; value: string }[] };
/** The questions as both services take them: the contact fields, then the form's own with keyed answers. */
export function formQuestions({ contact, questions }: Pick<LeadForm, "contact" | "questions">): SentQuestion[] {
  const key = keyed(new Set(CONTACT_FIELDS));
  return [
    ...contact.map((field) => ({ type: CONTACT_TYPES[field] })),
    ...questions.map((q) => {
      const option = keyed(new Set());
      return { type: "CUSTOM", key: key(q.text), label: q.text, ...(q.kind === "choice" && { options: q.options.map((value) => ({ key: option(value), value })) }) };
    }),
  ];
}

// Never ticked for the person: a consent has to be given.
const boxes = ({ boxes: list }: LeadForm["consents"]) => {
  const key = keyed(new Set());
  return list.map((box) => ({ key: key(box.text), ...box }));
};

/** The body of `POST /{page}/leadgen_forms` as form fields; `page_id` goes into the path. */
export function nativeFormBody(form: LeadForm, pageId: string): Record<string, string> {
  const { intro, consents, thankYou } = form;
  const call = thankYou.button === "call" ? callNumber(thankYou.phone) : null;
  const button =
    thankYou.button === "website"
      ? { button_type: "VIEW_WEBSITE", button_text: thankYou.buttonText, website_url: thankYou.website }
      : call
        ? { button_type: "CALL_BUSINESS", button_text: thankYou.buttonText, business_phone_number: call.phone, country_code: call.country }
        : { button_type: "NONE" };
  return {
    page_id: pageId,
    name: form.name,
    questions: JSON.stringify(formQuestions(form)),
    privacy_policy: JSON.stringify({ url: form.privacy.url, link_text: form.privacy.text }),
    ...(thankYou.button === "website" && { follow_up_action_url: thankYou.website }),
    ...((intro.headline || intro.text) && { context_card: JSON.stringify({ title: intro.headline, style: "PARAGRAPH_STYLE", content: [intro.text] }) }),
    ...(consents.boxes.length > 0 && {
      custom_disclaimer: JSON.stringify({ title: consents.title, body: { text: consents.text }, checkboxes: boxes(consents).map((b) => ({ key: b.key, text: b.text, is_required: b.required, is_checked_by_default: false })) }),
    }),
    thank_you_page: JSON.stringify({ title: thankYou.headline, ...(thankYou.text && { body: thankYou.text }), ...button }),
    locale: form.locale,
    is_optimized_for_quality: String(form.higherIntent),
  };
}

/** The same form as Zernio's `POST /accounts/{id}/lead-forms` takes it. */
export function zernioFormBody(form: LeadForm, pageId: string): Record<string, unknown> {
  const { intro, consents, thankYou } = form;
  const call = thankYou.button === "call" ? callNumber(thankYou.phone) : null;
  const button =
    thankYou.button === "website"
      ? { thankYouButtonType: "VIEW_WEBSITE", thankYouButtonText: thankYou.buttonText, thankYouWebsiteUrl: thankYou.website }
      : call
        ? { thankYouButtonType: "CALL_BUSINESS", thankYouButtonText: thankYou.buttonText, businessPhoneNumber: call.phone, countryCode: call.country }
        : { thankYouButtonType: "NONE" };
  return {
    platform: "meta",
    name: form.name,
    pageId,
    privacyPolicyUrl: form.privacy.url,
    privacyPolicyLinkText: form.privacy.text,
    questions: formQuestions(form),
    locale: form.locale,
    ...((intro.headline || intro.text) && { contextCard: { title: intro.headline, content: [intro.text], style: "PARAGRAPH_STYLE" } }),
    ...(consents.boxes.length > 0 && {
      customDisclaimer: { title: consents.title, body: consents.text, checkboxes: boxes(consents).map((b) => ({ key: b.key, text: b.text, isRequired: b.required, isCheckedByDefault: false })) },
    }),
    thankYouTitle: thankYou.headline,
    ...(thankYou.text && { thankYouBody: thankYou.text }),
    ...button,
    isOptimizedForQuality: form.higherIntent,
  };
}

/** The texts of a created form by the keys its leads carry; a question also with its answers, on one line and as Postgres stores it. */
export type FormWords = { questions: Map<string, { text: string; options: Map<string, string> }>; consents: Map<string, string> };
/** Reads them from the body that created the form, natively or through Zernio (`ad_change.after`). */
export function wordsOf(body: string): FormWords {
  const sent = JSON.parse(body) as { questions: string | SentQuestion[]; custom_disclaimer?: string; customDisclaimer?: { checkboxes: { key: string; text: string }[] } };
  const questions = typeof sent.questions === "string" ? (JSON.parse(sent.questions) as SentQuestion[]) : sent.questions;
  const disclaimer = sent.custom_disclaimer ? (JSON.parse(sent.custom_disclaimer) as typeof sent.customDisclaimer) : sent.customDisclaimer;
  return {
    questions: new Map(questions.flatMap(({ key, label, options }) => (key && label ? [[key, { text: toStorable(label.normalize("NFC").replace(/\s+/g, " "), 500), options: new Map(options?.map((o) => [o.key, o.value])) }] as const] : []))),
    consents: new Map(disclaimer?.checkboxes.map((b) => [b.key, b.text])),
  };
}

// ---- A form Meta has

/** What a live form is read with: every setting that Meta tells, also the ones the form builder does not have. */
export const LIVE_FORM_FIELDS =
  "id,name,status,locale,page_id,created_time,questions{key,label,type,options,inline_context,conditional_questions_group_id,conditional_questions_choices},context_card{title,style,content,button_text,cover_photo},legal_content{privacy_policy,custom_disclaimer},thank_you_page{title,body,button_text,button_type,website_url,enable_messenger,business_phone_number,country_code},follow_up_action_url,is_optimized_for_quality,question_page_custom_headline,block_display_for_non_targeted_viewer,tracking_parameters";

export type FormStatus = "active" | "archived" | "deleted" | "draft" | "unknown";
export const formStatus = (status: unknown): FormStatus => (["active", "archived", "deleted", "draft"] as const).find((s) => s === String(status).toLowerCase()) ?? "unknown";

/** What the form builder has no place for, so that a copy does not have it; `detail` names it. */
export const LOST = [
  "questions", "conditions", "keys", "question_notes", "question_headline", "intro_photo", "intro_list", "intro_button", "notice", "notice_links", "ticked", "thank_you_button", "messenger", "phone_country", "language", "organic", "tracking", "unread",
] as const;
export type Lost = { code: (typeof LOST)[number]; detail?: string };
export type LiveForm = { id: string; name: string; status: FormStatus; pageId: string | null; form: LeadForm; lost: Lost[] };

const outside = z.string().transform((v) => toStorable(v, 5000));
const optional = outside.nullish().catch(null);
const flag = z.boolean().nullish().catch(null);
const id = z.string().regex(/^\d{1,32}$/);
const checkbox = z.object({ key: optional, text: outside, is_required: flag, is_checked_by_default: flag });
const liveForm = z.object({
  id,
  name: optional,
  status: z.string().nullish(),
  locale: z.string().nullish(),
  page_id: id.nullish(),
  questions: z
    .array(z.object({ type: z.string().max(100), key: optional, label: optional, options: z.array(z.object({ value: optional, key: optional })).max(10_000).nullish(), inline_context: optional, conditional_questions_group_id: z.unknown().optional(), conditional_questions_choices: z.unknown().optional() }))
    .max(200)
    .nullish(),
  context_card: z.object({ title: optional, style: optional, content: z.array(outside).nullish(), button_text: optional, cover_photo: z.unknown().optional() }).nullish(),
  legal_content: z
    .object({
      privacy_policy: z.object({ url: optional, link_text: optional }).nullish(),
      custom_disclaimer: z.object({ title: optional, body: z.union([outside.transform((v) => ({ text: v, url_entities: null })), z.object({ text: optional, url_entities: z.unknown().optional() })]).nullish(), checkboxes: z.array(checkbox).max(100).nullish() }).nullish(),
    })
    .nullish(),
  thank_you_page: z.object({ title: optional, body: optional, button_text: optional, button_type: z.string().max(100).nullish(), website_url: optional, enable_messenger: flag, business_phone_number: optional, country_code: optional }).nullish(),
  follow_up_action_url: optional,
  is_optimized_for_quality: flag,
  question_page_custom_headline: optional,
  block_display_for_non_targeted_viewer: flag,
  tracking_parameters: z.unknown().optional(),
});

const holds = (value: unknown) => (Array.isArray(value) ? value.length > 0 : typeof value === "object" && value !== null ? Object.keys(value).length > 0 : Boolean(value));
// Meta has two types for one thing.
const CONTACT_BY_TYPE = new Map<string, ContactField>([...CONTACT_FIELDS.map((field) => [CONTACT_TYPES[field], field] as const), ["POST_CODE", "zip_code"]]);

/** A form as Meta (or Zernio, in Meta's own shape) answers it, back in the builder's terms; null when it cannot be read. */
export function readLiveForm(body: unknown): LiveForm | null {
  const parsed = liveForm.safeParse(body);
  if (!parsed.success) return null;
  const live = parsed.data;
  const lost: Lost[] = [];
  const lose = (code: Lost["code"], when: unknown, detail?: string) => when && lost.push({ code, ...(detail && { detail }) });

  const all = live.questions ?? [];
  const locale = FORM_LOCALES.find((l) => l === live.locale?.toUpperCase());
  const known = (type: string) => type === "CUSTOM" || CONTACT_BY_TYPE.has(type);
  const others = all.filter((q) => !known(q.type));
  lose("questions", others.length, others.map((q) => q.label || q.type).join(", "));
  lose("conditions", all.some((q) => holds(q.conditional_questions_group_id) || holds(q.conditional_questions_choices)));
  lose("question_notes", all.some((q) => known(q.type) && q.inline_context));
  lose("question_headline", live.question_page_custom_headline, live.question_page_custom_headline ?? undefined);

  const card = live.context_card;
  lose("intro_photo", holds(card?.cover_photo));
  lose("intro_list", card?.style === "LIST_STYLE");
  lose("intro_button", card?.button_text, card?.button_text ?? undefined);

  const disclaimer = live.legal_content?.custom_disclaimer;
  const checkboxes = disclaimer?.checkboxes ?? [];
  lose("notice", !checkboxes.length && (disclaimer?.title || disclaimer?.body?.text), disclaimer?.title ?? undefined);
  lose("notice_links", checkboxes.length > 0 && holds(disclaimer?.body?.url_entities));
  lose("ticked", checkboxes.some((b) => b.is_checked_by_default));

  const end = live.thank_you_page;
  const button = end?.button_type === "VIEW_WEBSITE" ? "website" : end?.button_type === "CALL_BUSINESS" ? "call" : "none";
  const phone = end?.business_phone_number ?? "";
  lose("thank_you_button", end?.button_type && button === "none" && end.button_type !== "NONE", end?.button_text ?? undefined);
  lose("messenger", end?.enable_messenger);
  lose("phone_country", button === "call" && end?.country_code && callNumber(phone) && callNumber(phone)?.country !== end.country_code.toUpperCase(), end?.country_code ?? undefined);

  lose("language", !locale, live.locale ?? undefined);
  lose("organic", live.block_display_for_non_targeted_viewer);
  lose("tracking", holds(live.tracking_parameters));
  const contact = [...new Set(all.flatMap((q) => CONTACT_BY_TYPE.get(q.type) ?? []))];
  // Meta takes these two on a create and never tells them afterwards.
  lose("unread", contact.includes("phone_number") || others.some((q) => q.type === "WORK_EMAIL"));

  const own = all.filter((q) => q.type === "CUSTOM");
  const questions = own.map((q): FormQuestion => {
    const options = (q.options ?? []).flatMap((o) => o.value || o.key || []);
    return { text: q.label ?? "", kind: options.length ? "choice" : "open", options };
  });
  // Leads carry the keys, and what reads leads by them (an export, a CRM) will not know the copy's.
  const copied = formQuestions({ contact: [], questions });
  const consentKeys = boxes({ title: "", text: "", boxes: checkboxes.map((b) => ({ text: b.text, required: true })) });
  const renamed = [...own, ...checkboxes].flatMap(({ key }, i) => (key && key !== [...copied, ...consentKeys][i].key ? [key] : []));
  const answers = own.some((q, i) => (q.options ?? []).filter((o) => o.value || o.key).some((o, n) => o.key && o.key !== copied[i].options?.[n].key));
  lose("keys", renamed.length || answers, renamed.join(", "));

  const texts = formTexts(locale ?? "EN_US");
  return {
    id: live.id,
    name: live.name || live.id,
    status: formStatus(live.status),
    pageId: live.page_id ?? null,
    lost,
    form: {
      name: live.name ?? "",
      locale: locale ?? "EN_US",
      higherIntent: live.is_optimized_for_quality === true,
      intro: { headline: card?.title ?? "", text: (card?.content ?? []).join("\n") },
      contact,
      questions,
      privacy: { url: live.legal_content?.privacy_policy?.url ?? "", text: live.legal_content?.privacy_policy?.link_text || texts.privacy },
      consents: checkboxes.length
        ? { title: disclaimer?.title || texts.consents.title, text: disclaimer?.body?.text || texts.consents.text, boxes: checkboxes.map((b) => ({ text: b.text, required: b.is_required !== false })) }
        : { title: "", text: "", boxes: [] },
      thankYou: {
        headline: end?.title || texts.thankYou.headline,
        text: end?.body ?? "",
        button,
        buttonText: end?.button_text || texts.thankYou.buttonText,
        website: end?.website_url || live.follow_up_action_url || "",
        phone,
      },
    },
  };
}

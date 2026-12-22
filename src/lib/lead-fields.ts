import { z } from "zod";
import type { LeadAnswer, LeadConsent } from "@/db/schema";
import { toStorable } from "@/lib/storable";

/** Contact data and answers of one lead, ready to store (personal data: never logged). */
export type LeadContent = { fullName: string | null; email: string | null; phone: string | null; answers: LeadAnswer[] };

const MAX_ANSWER = 2000;
const MAX_ANSWERS = 50;
const MAX_CONTACT = 200;
// Read at all; Meta's forms have far fewer.
const MAX_FIELDS = 200;
const MAX_KEY = 200;
const STANDARD = ["email", "phone_number", "full_name", "first_name", "last_name"];

const scalar = z.union([z.string(), z.number(), z.boolean()]).transform(String);
const answerValues = z
  .unknown()
  .transform((value) => (Array.isArray(value) ? value : [value]).flatMap((v) => (scalar.safeParse(v).success ? [String(v)] : [])).filter((v) => v.trim() !== ""));
const fieldData = z.array(z.unknown()).transform((items) => items.slice(0, MAX_FIELDS).flatMap((item) => {
  const parsed = z.object({ name: z.string(), values: answerValues.optional() }).safeParse(item);
  return parsed.success ? [[parsed.data.name, parsed.data.values ?? []] as const] : [];
}));
const fieldsObject = z.record(z.string(), answerValues).transform((fields) => Object.entries(fields));

/**
 * Meta's `field_data` (`[{ name, values[] }]`, natively and in Zernio's `fieldData`) or Zernio's `fields` object
 * (`{ name: value | values[] }`) as contact data and answers. Standard names (FR-003 edge cases) fill name, email and
 * phone; every other field is an answer, multi-values joined, cut at 2,000 characters and 50 answers.
 */
export function mapLeadFields(input: unknown): LeadContent {
  const pairs = fieldData.safeParse(input).data ?? fieldsObject.safeParse(input).data ?? [];
  const standard = new Map<string, string>();
  const answers: LeadAnswer[] = [];
  for (const [name, list] of pairs) {
    const key = toStorable(name.trim(), MAX_KEY);
    const answer = toStorable(list.join(", ").trim(), MAX_ANSWER);
    if (!key || !answer) continue;
    const lower = key.toLowerCase();
    if (STANDARD.includes(lower) && !standard.has(lower)) standard.set(lower, toStorable(answer, MAX_CONTACT));
    else if (answers.length < MAX_ANSWERS) answers.push({ key, question: key.replace(/_/g, " "), answer });
  }
  const joined = [standard.get("first_name"), standard.get("last_name")].filter(Boolean).join(" ");
  return {
    fullName: standard.get("full_name") ?? (joined ? toStorable(joined, MAX_CONTACT) : null),
    email: standard.get("email") ?? null,
    phone: standard.get("phone_number") ?? null,
    answers,
  };
}

const consent = z.object({ checkbox_key: scalar, is_checked: z.unknown().optional() });

/** Consent checkboxes (Meta `custom_disclaimer_responses`: `[{ checkbox_key, is_checked }]`), or null when none. */
export function mapConsents(input: unknown): LeadConsent[] | null {
  if (!Array.isArray(input)) return null;
  const consents = input.flatMap((item): LeadConsent[] => {
    const parsed = consent.safeParse(item);
    if (!parsed.success) return [];
    const checked = parsed.data.is_checked;
    return [{ key: toStorable(parsed.data.checkbox_key, MAX_KEY), checked: checked === true || checked === 1 || checked === "1" || checked === "true" }];
  });
  return consents.length ? consents.slice(0, MAX_ANSWERS) : null;
}

const CODE = /^[\p{L}\d]+(?:_[\p{L}\d]+)+$/u;

/**
 * A stored answer as people read it: an option code ("zbieranie_dokumentow_od_klientow") becomes words, each part of a
 * multi-value answer on its own. Free text is left as typed. Polish letters come back only once forms store their
 * option labels.
 */
export function humaniseAnswer(answer: string) {
  return answer
    .split(", ")
    .map((part) => (CODE.test(part) ? part.replace(/_/g, " ") : part))
    .join(", ");
}

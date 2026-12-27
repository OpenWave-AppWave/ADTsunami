import { z } from "zod";
import type { Goal } from "@/lib/ad-goals";

/** As Postgres can store it: one text with a NUL or half an emoji in it would keep the whole of it from being saved. */
const storable = (value: string) => value.replace(/\0/g, "").toWellFormed();
export const text = (max: number) => z.string().trim().max(max).overwrite(storable);
/** The same as it is typed, with the spaces at its ends. */
export const typed = (max: number) => z.string().max(max).overwrite(storable);

/** The offer side of a brief (Value Equation and Grand Slam Offer fields); every field optional but `offer`. */
export const briefSchema = z.object({
  offer: text(2000).min(3),
  offerName: text(200).default(""),
  avatar: text(1000).default(""),
  dreamOutcome: text(1000).default(""),
  proof: text(2000).default(""),
  timeToResult: text(300).default(""),
  effortRemoved: text(1000).default(""),
  guarantee: text(1000).default(""),
  scarcityUrgency: text(1000).default(""),
  bonuses: text(1000).default(""),
  leadMagnet: text(1000).default(""),
  ctaGoal: text(300).default(""),
  industryNotes: text(1000).default(""),
  language: z.enum(["pl", "en"]).default("pl"),
});
export type Brief = z.infer<typeof briefSchema>;

export const HOOK_TYPES = ["label", "question", "conditional", "command", "statement", "list", "narrative", "exclamation"] as const;
/** Every button an ad's texts may name; which of them fit a goal: `GOAL_CTAS`. */
export const CTAS = ["apply_now", "book_now", "contact_us", "download", "get_offer", "get_quote", "learn_more", "order_now", "see_details", "send_message", "shop_now", "sign_up", "subscribe"] as const;
export type Cta = (typeof CTAS)[number];
export const PREFILL_FIELDS = ["full_name", "first_name", "last_name", "email", "phone_number", "city", "zip_code", "company_name", "job_title"] as const;

/** One text with the picture that goes with it. */
export const adSchema = z.object({
  angle: text(200),
  hook: text(300),
  primaryText: text(3000).min(20),
  headline: text(120).min(2),
  description: text(120).default(""),
  cta: z.enum(CTAS),
  image: z.object({ concept: text(1200).min(10), onImageText: text(120).default(""), style: text(300).default("") }),
  compliance: z.array(z.object({ issue: text(400), severity: z.enum(["info", "warning", "block"]), fix: text(400) })).max(10).default([]),
});

const leadCopy = z.object({
  analysis: z.object({ callout: text(500), angle: text(500), whyItWorks: text(1500) }).nullable().optional(),
  hooks: z
    .array(z.object({ type: z.enum(HOOK_TYPES), text: text(300).min(3), bucket: z.enum(["proven", "adjacent", "new"]) }))
    .min(6)
    .max(15),
  ads: z.array(adSchema).min(3).max(5),
  form: z.object({
    type: z.enum(["more_volume", "higher_intent"]),
    reason: text(600),
    intro: z.object({ headline: text(120), text: text(600) }),
    prefill: z.array(z.enum(PREFILL_FIELDS)).min(1).max(6),
    questions: z
      .array(z.object({ text: text(300), kind: z.enum(["multiple_choice", "short_answer"]), options: z.array(text(80)).max(8).default([]), qualifying: z.boolean(), condition: text(300).default("") }))
      .max(5),
    privacyNote: text(400).default(""),
    thankYou: z.object({ headline: text(120), text: text(600), cta: text(60) }),
  }),
});
export type FormProposal = z.infer<typeof leadCopy>["form"];
/** A version's texts; `form` is null in one written for an ad that opens no form. `own`: the member wrote this text, not the AI. */
export type CopyPackage = Omit<z.infer<typeof leadCopy>, "form" | "ads"> & { ads: (z.infer<typeof adSchema> & { own?: true })[]; form: FormProposal | null };
/** Which text of a version is the member's own, or -1; one a member wrote alone before 029 does not say so. */
export function ownAt({ pkg, model }: { pkg: Pick<CopyPackage, "ads">; model: string }): number {
  const at = pkg.ads.findIndex((ad) => ad.own);
  return at < 0 && model === "own" ? 0 : at;
}

const otherCopy = leadCopy.omit({ form: true }).transform((copy) => ({ ...copy, form: null }));
/** What the model must return for a goal (validated before anything is stored or shown). */
export const copySchemaFor = (goal: Goal): z.ZodType<CopyPackage> => (goal === "leads" ? leadCopy : otherCopy);

import { z } from "zod";
import { LANES } from "@/lib/ad-verdict";
import { LOCALES } from "@/lib/locale";
import { MAX_COMMENT, MAX_PARAGRAPHS } from "@/lib/report/limits";

/**
 * What a PDF report holds (feature 028): every figure already computed, `null` where it is not known (printed as a dash,
 * never as 0). Each template has its own list of fields, and `shownIn` keeps nothing but them: a field that is not in
 * `clientReport` cannot reach a client's PDF, also when the caller hands over the team's data.
 */

/** Rows a table prints; what is over is counted under it ("and 12 more"). */
export const MAX_ROWS = { campaigns: 100, ads: 6, segments: 12, attention: 25 } as const;
const MAX_NAME = 200;
/** More days than this come summed per week (DESIGN.md, chart grammar); the engine only refuses what it cannot draw. */
const MAX_POINTS = 400;

// Direction marks could turn the text around them, and invisible characters hide in a name; joiners stay (emoji, Arabic).
const HIDDEN = /[\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
/** Text from outside (Meta's names): one line, at most `max` characters. */
const line = (max: number) =>
  z.string().transform((value) => {
    const characters = Array.from(value.toWellFormed().replace(/\p{Cc}+/gu, " ").replace(HIDDEN, "").replace(/\s+/g, " ").trim());
    return characters.length > max ? `${characters.slice(0, max - 1).join("")}…` : characters.join("");
  });

const bytes = z.custom<Uint8Array>((value) => value instanceof Uint8Array).nullable();
const day = z.iso.date();
const amount = z.number().nullable();
const span = z.strictObject({ since: day, until: day });
/** `change` is a fraction (0.12 is 12% more), "new" when there was nothing before, `null` when it cannot be told. */
const change = z.union([z.number(), z.literal("new"), z.null()]);
const figure = z.object({ value: amount, previous: amount, change });

const campaign = z.object({
  name: line(MAX_NAME),
  spend: amount,
  leads: amount,
  cpl: amount,
  qualified: amount,
  won: amount,
  /** Not a campaign for leads of forms: it has no cost per lead. */
  otherGoal: z.boolean(),
});
const ad = z.object({
  name: line(MAX_NAME),
  campaign: line(MAX_NAME).nullable(),
  spend: amount,
  leads: amount,
  cpl: amount,
  /** A PNG or JPEG from our own storage; anything else is drawn as an empty tile. Never an address. */
  picture: bytes,
});
/** Meta's own results: leads of the CRM cannot be split. `key` is the breakdown's ("facebook:feed", "25-34", "female"). */
const segment = z.object({
  key: line(80),
  spend: amount,
  results: amount,
  costPerResult: amount,
  /** Spent and brought enough to be judged; without it no cost is printed. */
  enough: z.boolean(),
});

/** Every field a client's report may hold. Nothing about targets, limits, verdicts, autopilot, notes or people. */
export const clientReport = z.object({
  template: z.literal("client"),
  locale: z.enum(LOCALES),
  account: z.object({ name: line(MAX_NAME), currency: z.string().regex(/^[A-Z]{3}$/) }),
  period: span,
  previous: span,
  /** Whose leads may be missing: this period's ("now"), or only those of the one before. */
  leadsMissing: z.enum(["now", "before"]).nullable(),
  /** The period before is stored whole: there is something to compare with. */
  compared: z.boolean(),
  /** The period runs into today, so the one before is counted up to the same hour, partly by estimate. */
  untilNow: z.boolean(),
  /** It is short as well: leads stand beside those of the same hours before, and nothing is called better or worse. */
  tooEarly: z.boolean(),
  headline: z.object({
    spend: figure,
    leads: figure,
    cpl: figure,
    qualified: figure,
    won: figure,
    revenue: figure,
    roasLeads: figure,
    roasPurchases: figure,
    reach: figure,
    frequency: figure,
    uniqueOutboundCtr: figure,
  }),
  /** Oldest first; `date` is the day or the first day of the week. */
  series: z.object({ unit: z.enum(["day", "week"]), points: z.array(z.object({ date: day, spend: amount, leads: amount })).max(MAX_POINTS) }),
  summary: line(1000),
  comment: z.array(line(MAX_COMMENT)).max(MAX_PARAGRAPHS),
  campaigns: z.array(campaign),
  bestAds: z.array(ad),
  /** `null`: Meta did not say, which the report says too. */
  segments: z.object({ placement: z.array(segment).nullable(), age: z.array(segment).nullable(), gender: z.array(segment).nullable() }),
  /** The splits whose results are of different kinds: none is printed, and the report says why. */
  resultsMixed: z.array(z.enum(["placement", "age", "gender"])),
  /** Spent on something else than leads of forms: no part of the cost per lead, and Meta's results are then of several kinds. */
  otherSpend: z.number(),
  /** The team's look; the logo as stored by `report-brand.ts`. */
  brand: z.object({ logo: bytes, color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable() }),
});

const lane = z.enum(LANES).nullable();
export const FUNNEL_STEPS = ["impressions", "linkClicks", "leads", "meetings", "qualified", "won"] as const;

/** The team's report: the client's and what only the team may read. */
export const teamReport = clientReport.extend({
  template: z.literal("team"),
  campaigns: z.array(campaign.extend({ maxCpl: amount, verdict: lane })),
  bestAds: z.array(ad.extend({ verdict: lane })),
  weakestAds: z.array(ad.extend({ verdict: lane })),
  /** `rate`: the share of `of`; `worst`: the step that got worse the most. */
  funnel: z.array(z.object({ step: z.enum(FUNNEL_STEPS), count: amount, rate: amount, of: z.enum(["impressions", "linkClicks", "leads"]).nullable(), change, worst: z.boolean() })),
  /** What needs attention: the object's name and why, with its number, in the report's language. */
  attention: z.array(z.object({ name: line(MAX_NAME), why: line(400) })),
  /** Ads without a verdict because they were changed within the period; drafts from before it was counted have none. */
  changedAds: z.number().default(0),
});

/** Digits after the point of an amount in this currency: 0 for JPY. */
export const currencyDigits = (currency: string) => new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;

const report = z.discriminatedUnion("template", [clientReport, teamReport]);
export type ReportData = z.input<typeof report>;
/** The fields of one template, cleaned: what the PDF is made from. */
export type ShownReport = z.output<typeof report>;
export type TeamReport = z.output<typeof teamReport>;

export const shownIn = (data: ReportData): ShownReport => report.parse(data);

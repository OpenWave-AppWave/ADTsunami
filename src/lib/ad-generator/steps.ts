import { z } from "zod";
import { type Goal, GOALS } from "@/lib/ad-goals";
import { type AdCta, type Chat, joinedAdsetId, type Place, placeInput, type Progress, type PublishPlan } from "@/lib/ad-publish-plan";
import type { CopiedPlace } from "@/lib/copied-words";
import { majorToMetaAmount } from "@/lib/meta-currency";
import { LAST_TEXT, type OwnVideo } from "./constants";
import { cut, LIMITS } from "./enforce";
import { oneAdFields, ownWords } from "./one-ad-view";
import { type Brief, type CopyPackage, type Cta, CTAS } from "./schema";

// Feature 024, pure and client-safe: the steps of a new ad and what is kept of each one (`ad_brief.flow`).

export const STEPS = ["offer", "text", "image", "place", "check"] as const;
export type Step = (typeof STEPS)[number];

const GRAPH_ID = z.string().regex(/^\d{1,32}$/);
const kept = <T extends z.ZodType>(schema: T) => schema.nullable().default(null).catch(null);

export const joinShape = z.object({ campaignId: GRAPH_ID, adsetId: GRAPH_ID.nullable() });
/** An existing campaign an ad goes into, and one of its ad sets unless it gets a new one. */
export type Join = z.infer<typeof joinShape>;

export const pickShape = z.object({ versionId: z.uuid(), adIndex: z.number().int().min(0).max(LAST_TEXT) });
/** One text of a version: the one an ad goes on with. */
export type Picked = z.infer<typeof pickShape>;
const startShape = z.object({ dailyBudget: z.string(), countries: z.array(z.string()), ageMin: z.number(), ageMax: z.number() });

/** The texts of one ad as they are being typed: maybe still too short to go on with. */
export const typedText = z.strictObject({ primaryText: z.string().max(3000), headline: z.string().max(LIMITS.headline), description: z.string().max(LIMITS.description), cta: z.enum(CTAS) });

/** What a member chose on the way. A part that no longer fits its shape is as good as not chosen. */
export const flowSchema = z.object({
  /** What the ad is for; every ad from before the choice is for leads. */
  goal: z.enum(GOALS).default("leads").catch("leads"),
  accountId: kept(GRAPH_ID),
  /** What the next texts should be like (from an offer's audit, then the member's own words). */
  hint: kept(z.string().max(500)),
  /** The details as the AI wrote them; one that reads otherwise now is a member's, and the AI leaves it alone. */
  filled: kept(z.record(z.string(), z.string())),
  /** The offer they were written from; null: the one there is. */
  filledFor: kept(z.string().max(2000)),
  /** What the newest texts were written from (`sourceOf`); null: nobody changed it since. */
  textsFor: kept(z.string().max(64)),
  /** Stands for the uploaded picture in `sourceOf`. */
  upload: kept(z.uuid()),
  /** Words typed into the texts of a run (`ad_writing`) before there is a version to correct, by number, and the text picked there; null: the member's own. */
  draft: kept(z.object({ run: z.uuid(), adIndex: z.number().int().min(0).max(LAST_TEXT).nullable(), texts: z.record(z.string(), typedText) })),
  /** A text the member wrote alone. It stays a choice beside whatever the AI writes; once it is picked it lives in the version (`ownAt`). */
  own: kept(typedText),
  pick: kept(pickShape),
  /** What was picked when these texts were asked for: another pick since then stays when they are whole. */
  asked: kept(z.object({ run: z.uuid(), pick: pickShape.nullable() })),
  /** The text picked before this one, with its picture: looking at another text does not cost the picture. */
  before: kept(z.object({ pick: pickShape, imageId: z.uuid().nullable(), videoId: z.uuid().nullable() })),
  /** The picture; with a video its cover. */
  imageId: kept(z.uuid()),
  videoId: kept(z.uuid()),
  /** Where the ad was asked for from the campaigns view; the fourth step starts there, and keeps it as chosen there. */
  join: kept(joinShape),
  place: kept(placeInput),
  /** A budget and an audience to start from (a draft of the former campaign builder). */
  start: kept(startShape),
  /** The last goal and account that had a place, with it: trying another goal does not cost the place. */
  former: kept(z.object({ goal: z.enum(GOALS), accountId: GRAPH_ID.nullable(), join: joinShape.nullable(), place: placeInput.nullable(), start: startShape.nullable() })),
  /** An ad into one ad set, filled on one screen (feature 035); its picture is `imageId` and `videoId`, and `pick` and `place` are there only while they are what its fields say (the last preview). */
  single: kept(
    oneAdFields.omit({ media: true }).extend({
      adsetId: GRAPH_ID,
      /** What the AI put into the fields: one that reads otherwise is the member's. */
      ai: oneAdFields.pick({ texts: true, headlines: true, addition: true, cta: true, media: true }).partial(),
      /** The version its own pictures belong to, and the text of the AI's its words come from, with the notes on it. */
      home: z.uuid(),
      origin: pickShape.nullable(),
      /** Put away by the member after an ad was made of it. */
      closed: z.boolean(),
      /** The publishes it has moved on from ("Dodaj następną"): any other one that made an ad, or is making it, keeps it from making a second. */
      passed: z.array(z.uuid()).default([]),
      /** Words of the member's own that a version took the place of, newest first. */
      own: ownWords.default({ texts: [], headlines: [] }),
    }),
  ),
});
export type Flow = z.infer<typeof flowSchema>;
export const NO_FLOW: Flow = flowSchema.parse({});

/** The first step that still waits for a choice. */
export function reachedStep(flow: Pick<Flow, "pick" | "imageId" | "place">): Step {
  if (!flow.pick) return "text";
  if (!flow.imageId) return "image";
  // The next ad of a campaign has its place, but no budget yet.
  return flow.place && (flow.place.dailyBudget || joinedAdsetId(flow.place)) ? "check" : "place";
}

/** The existing campaign, and maybe ad set, an ad goes into as things stand. */
export function joinOf({ place, join }: Pick<Flow, "place" | "join">): Join | null {
  if (!place) return join;
  return place.campaign.kind === "existing" ? { campaignId: place.campaign.id, adsetId: place.campaign.adsetId ?? null } : null;
}

/**
 * The place of the next ad from the same texts after a publish: the campaign (once all of it is created) and the form it
 * made, and no budget, because the next ad set adds its own to the campaign. What a member chose anew meanwhile stays.
 */
export function placeAfter(flow: Pick<Flow, "goal" | "accountId" | "place">, { adAccountId, plan, progress, created }: { adAccountId: string; plan: PublishPlan; progress: Progress; created: boolean }): Place | null {
  const { place } = flow;
  if (!place || flow.goal !== (plan.goal ?? "leads") || flow.accountId !== adAccountId || place.pageId !== plan.pageId) return place;
  const { campaign, form } = place;
  const next = { ...place };
  if (progress.form?.id && form?.kind === "new" && plan.form?.kind === "new" && form.name === plan.form.name) next.form = { kind: "existing", id: progress.form.id };
  // The next ad joins the same ad set again: nothing of its place was made.
  if (plan.adset) return next;
  const campaignId = plan.campaign.kind === "existing" ? plan.campaign.id : progress.campaign?.id;
  const same = campaign.kind === "existing" ? campaign.id === campaignId : plan.campaign.kind === "new" && campaign.name === plan.campaign.name;
  if (created && campaignId && same) {
    next.campaign = { kind: "existing", id: campaignId };
    if (majorToMetaAmount(place.dailyBudget, plan.currency)?.toString() === plan.dailyBudget) next.dailyBudget = "";
  }
  return next;
}

/** What came out of an ad, unless somebody worked on its texts since: then it is a next ad, at the step it has reached. */
export function outcomeOf<T extends { state: string; createdAt: Date }>(last: T | undefined, workedOn: Date): (T & { state: "running" | "created" | "failed" }) | null {
  return last && last.state !== "deleted" && last.createdAt >= workedOn ? (last as T & { state: "running" | "created" | "failed" }) : null;
}

/** The step to show: the asked one when it is done or next, else the one the ad has reached. */
export function openStep(asked: unknown, reached: Step): Step {
  const step = STEPS.find((s) => s === asked);
  return step && STEPS.indexOf(step) <= STEPS.indexOf(reached) ? step : reached;
}

/** The details the AI fills in from the offer. */
export const DETAILS = ["offerName", "avatar", "dreamOutcome", "proof", "timeToResult", "effortRemoved", "guarantee", "scarcityUrgency", "bonuses", "leadMagnet", "ctaGoal", "industryNotes"] as const satisfies (keyof Brief)[];
export type Detail = (typeof DETAILS)[number];

/** Whether a detail still reads as the AI wrote it. */
export const isAiDetail = (value: string, key: Detail, filled: Flow["filled"]) => Boolean(value) && filled?.[key] === value;

/** The brief as texts are written from it: without what the AI wrote for another offer. */
export function briefOf(brief: Brief, { filled, filledFor }: Pick<Flow, "filled" | "filledFor">): Brief {
  if (!filled || filledFor === null || filledFor === brief.offer) return brief;
  return { ...brief, ...Object.fromEntries(DETAILS.filter((key) => isAiDetail(brief[key], key, filled)).map((key) => [key, ""])) };
}

/** The first step as it is typed and kept. */
export type Offer = { name: string; goal: Goal; brief: Brief; accountId: string | null; referenceAdId: string | null; referenceCopy: string; join: Join | null };
type FlatOffer = Omit<Offer, "brief"> & Brief;
export type OfferKey = keyof FlatOffer;
const flat = ({ brief, ...rest }: Offer): FlatOffer => ({ ...rest, ...brief });
/** The brief's fields by name: what else came along (a page from another version, a hand-made request) stays out. */
const BRIEF = ["offer", "language", ...DETAILS] as const satisfies (keyof Brief)[];
const nested = (all: FlatOffer): Offer => {
  const { name, goal, accountId, referenceAdId, referenceCopy, join } = all;
  return { name, goal, brief: Object.fromEntries(BRIEF.map((key) => [key, all[key]])) as Brief, accountId, referenceAdId, referenceCopy, join };
};
/** Spaces at the ends are not kept, so they make no difference. */
export const same = (a: unknown, b: unknown) => (typeof a === "string" && typeof b === "string" ? a.trim() === b.trim() : JSON.stringify(a) === JSON.stringify(b));

/** `mergeOffer` for any fields kept side by side (feature 035 too). */
export function mergeFields<T extends object>(base: T, mine: T, now: T, filled: Partial<Record<keyof T, unknown>> | null, sent?: T): { merged: T; conflicts: (keyof T)[] } {
  const conflicts: (keyof T)[] = [];
  const merged = { ...now };
  for (const key of Object.keys(mine) as (keyof T)[]) {
    if ((same(mine[key], base[key]) && !(sent && !same(sent[key], base[key]))) || same(mine[key], now[key])) continue;
    if (same(now[key], base[key]) || (sent && same(now[key], sent[key])) || (now[key] && filled && same(filled[key], now[key]))) merged[key] = mine[key];
    else conflicts.push(key);
  }
  return { merged, conflicts };
}
/** `adoptOffer` for any fields kept side by side. */
export function adoptFields<T extends object>(typed: T, base: T, now: T, held: keyof T | null, sent?: T): { typed: T; base: T } {
  const [typedNow, baseNow] = [{ ...typed }, { ...base }];
  for (const key of Object.keys(now) as (keyof T)[]) {
    if (same(typed[key], now[key]) || (sent && same(sent[key], now[key]))) baseNow[key] = now[key];
    else if (same(typed[key], base[key]) && key !== held) typedNow[key] = baseNow[key] = now[key];
  }
  return { typed: typedNow, base: baseNow };
}

/**
 * What a member changed since `base` on top of what is kept now. A field somebody else changed meanwhile to other words
 * is a conflict and stays as it is; what the AI wrote gives way to a member's words. `sent`: what the same page sent
 * just before and had no answer for, because that was lost or the page is being closed.
 */
export function mergeOffer(base: Offer, mine: Offer, now: Offer, filled: Flow["filled"], sent?: Offer): { offer: Offer; conflicts: OfferKey[] } {
  const { merged, conflicts } = mergeFields(flat(base), flat(mine), flat(now), filled, sent && flat(sent));
  return { offer: nested(merged), conflicts };
}

/**
 * The step on screen after the server said what is kept (`now`): fields the member did not touch since `base` follow it,
 * except the one they are in (`held`); a touched one keeps the member's words until they are saved. `sent`: what this
 * page has just saved; words typed since then are typed on top of it.
 */
export function adoptOffer(typed: Offer, base: Offer, now: Offer, held: OfferKey | null, sent?: Offer): { typed: Offer; base: Offer } {
  const adopted = adoptFields(flat(typed), flat(base), flat(now), held, sent && flat(sent));
  return { typed: nested(adopted.typed), base: nested(adopted.base) };
}

/**
 * What the step saves by itself. It may open (`start`) with another account or campaign than the kept ones (`first`),
 * because those take no ads just now: that is not the member's choice, so until they make one the kept ones stay.
 */
export function offerToKeep(typed: Offer, start: Offer, first: Offer, base: Offer): Offer {
  const untouched = (key: "accountId" | "join") => same(typed[key], start[key]) && same(base[key], first[key]);
  return { ...typed, ...(untouched("accountId") && { accountId: base.accountId }), ...(untouched("join") && { join: base.join }) };
}

export const sameOffer = (a: Offer, b: Offer): boolean => {
  const [x, y] = [flat(a), flat(b)];
  return (Object.keys(x) as OfferKey[]).every((key) => same(x[key], y[key]));
};

const keptOffer = z.object({ name: z.string(), goal: z.enum(GOALS), brief: z.record(z.string(), z.string()), accountId: z.string().nullable(), referenceAdId: z.string().nullable(), referenceCopy: z.string(), join: joinShape.nullable() });
/** The first step of an ad nobody saved yet, as this tab kept it, over how the page starts now; an account or campaign that takes no ads any more does not come back. */
export function restoredOffer(kept: string, start: Offer, accountIds: string[]): Offer | null {
  let found: unknown = null;
  try {
    found = JSON.parse(kept);
  } catch {
    // Cut short or not ours: the step starts empty.
  }
  const { data } = keptOffer.safeParse(found);
  if (!data) return null;
  const { brief, accountId, join, ...rest } = data;
  return nested({ ...flat(start), ...rest, ...(brief as Partial<Brief>), accountId: accountId && accountIds.includes(accountId) ? accountId : start.accountId, join: join && start.join });
}

/** `now` for the fields in conflict: the member takes the other words (`typed`), or keeps theirs over them (`base`). */
export const settleOffer = (offer: Offer, now: Offer, keys: OfferKey[]): Offer => {
  const [o, n] = [flat(offer), flat(now)];
  return nested({ ...o, ...Object.fromEntries(keys.map((key) => [key, n[key]])) } as FlatOffer);
};

/** The name an ad gets by itself: its offer's name, else the first words of the offer. */
export function autoName({ offer, offerName }: Pick<Brief, "offer" | "offerName">): string {
  return cut(offerName || offer.split("\n")[0].trim(), 40);
}

/** The texts of one ad as a member changes or writes them. */
export const adText = z.strictObject({
  primaryText: z.string().trim().min(1).max(3000),
  headline: z.string().trim().min(1).max(LIMITS.headline),
  description: z.string().trim().max(LIMITS.description),
  cta: z.enum(CTAS),
});
export type AdText = z.infer<typeof adText>;

/** An ad's text with the words typed over it, each part by itself: one that cannot stand (an empty headline) stays as it was. */
export function withWords({ primaryText, headline, description, cta }: AdText, typed: AdText | undefined): AdText {
  const { shape } = adText;
  return {
    primaryText: shape.primaryText.catch(primaryText).parse(typed?.primaryText),
    headline: shape.headline.catch(headline).parse(typed?.headline),
    description: shape.description.catch(description).parse(typed?.description),
    cta: shape.cta.catch(cta).parse(typed?.cta),
  };
}

/** The button of a generated ad as Meta names it; a chat's button is named by its app (`CHAT_APPS`). */
export const CTA_CODES: Record<Exclude<Cta, "send_message">, AdCta> = {
  apply_now: "APPLY_NOW",
  book_now: "BOOK_TRAVEL",
  contact_us: "CONTACT_US",
  download: "DOWNLOAD",
  get_offer: "GET_OFFER",
  get_quote: "GET_QUOTE",
  learn_more: "LEARN_MORE",
  order_now: "ORDER_NOW",
  see_details: "SEE_DETAILS",
  shop_now: "SHOP_NOW",
  sign_up: "SIGN_UP",
  subscribe: "SUBSCRIBE",
};

/** The two addresses an ad and its form need: remembered for the Page, else its newest form's; the site may be the Page itself. */
export function addressesOf(page: { id: string; websiteUrl: string; privacyUrl: string }, newest: { privacy: { url: string } | null; website: string } | null) {
  return { websiteUrl: page.websiteUrl || newest?.website || `https://www.facebook.com/${page.id}`, privacyUrl: page.privacyUrl || newest?.privacy?.url || "" };
}

/** The site an ad that opens one starts with, as `addressesOf` found it: never the Page, which is no place to buy or read. */
export const siteOf = (websiteUrl: string) => (/^https:\/\/www\.facebook\.com\/\d+$/.test(websiteUrl) ? "" : websiteUrl);

/** The address a site field takes when another Page is chosen: that Page's own (it may be none), unless a member typed one. */
export const siteAfter = (typed: string | null, page: Parameters<typeof addressesOf>[0], newest: Parameters<typeof addressesOf>[1]) => typed ?? siteOf(addressesOf(page, newest).websiteUrl);

/** What a chat opens with until a member writes something better; short enough for both ways to Meta. */
export const CHAT_WORDS: Record<Brief["language"], Pick<Chat, "greeting" | "questions">> = {
  pl: { greeting: "Dzień dobry! W czym możemy pomóc?", questions: ["Ile to kosztuje?", "Jak zacząć?"] },
  en: { greeting: "Hello! How can we help?", questions: ["How much is it?", "How do I start?"] },
};

/** `name`, or the first "name 2", "name 3"… that is free: Meta refuses two forms of one name on a Page. */
export function freeName(name: string, taken: string[]): string {
  let free = name;
  for (let n = 2; taken.includes(free); n++) free = `${name} ${n}`;
  return free;
}

type Note = CopyPackage["ads"][number]["compliance"][number];
/** What a summary asks to be ticked: a note of the AI, or a passage that stands the same way in another's ad. */
export type ToTick = Note | CopiedPlace;
/** A note as a tick remembers it: by what it says, so that a tick never passes to another note at the same place. */
export const noteKey = (note: ToTick) => JSON.stringify("where" in note ? [note.where, note.passage] : [note.severity, note.issue, note.fix]);
/** Which of the notes on screen (by index) the member has ticked. */
export const tickedNotes = (notes: ToTick[], ticked: string[]) => notes.flatMap((note, i) => (ticked.includes(noteKey(note)) ? [i] : []));

/** Whether every picture of an order stands on the screen with its result. */
export const orderSettled = (ordered: readonly string[], shown: readonly { id: string; status: string }[]) =>
  ordered.length > 0 && ordered.every((id) => shown.some((img) => img.id === id && img.status !== "pending"));

/** What stays chosen while new pictures are ordered: a film still being checked, which no mark can show yet, else what is marked on the screen. */
export const chosenAtOrder = (chosen: string | null, marked: string | null, videos: readonly Pick<OwnVideo, "id" | "status">[]): string | null =>
  videos.some((v) => v.id === chosen && v.status === "checking") ? chosen : (marked ?? chosen);

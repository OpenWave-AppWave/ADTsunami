import { z } from "zod";
import { GOAL_CTAS, type Goal } from "@/lib/ad-goals";
import { CHAT_LIMITS, type ChatApp, type PublishPlan } from "@/lib/ad-publish-plan";
import type { PageTarget } from "@/lib/ad-publish";
import { isHttpsUrl } from "@/lib/lead-form";
import type { Result } from "@/lib/team";
import { MAX_TAGS, MAX_TAGS_LENGTH, urlTags } from "@/lib/url-tags";
import type { OwnVideo } from "./constants";
import { LIMITS } from "./enforce";
import type { Joinable, Summary } from "./flow";
import type { TextPart } from "./parts";
import { CTAS } from "./schema";
import type { AdText, Picked } from "./steps";

// Feature 035, client-safe: one ad into an ad set on one screen (`/campaigns/new-ad/[adset]`). What the page gets from
// `oneAdStart` (`one-ad.ts`), what it asks for again while the AI works, and what its actions take and answer.
// Beside this the page uses what is there: `aiBlocks()` (generator/ai-blocks.ts) says in words why the AI cannot write or
// draw, `url-tags.ts` has the parameters (`USUAL_TAGS`, `takenTags`, `taggedAddress`), `mergeFields`/`adoptFields`
// (steps.ts) keep words of two tabs apart, and pictures and videos go through `/api/uploads/photos?versionId&adIndex`
// (with `OneAd.place`), `/api/uploads/videos` (with `OneAd.id`) and `takeAdPictureAction`.

// ---- The fields

const GRAPH_ID = z.string().regex(/^\d{1,32}$/);
/** Everything a member can fill, as typed: a draft may be unfinished, `missingOf` says what it lacks. */
export const oneAdFields = z.strictObject({
  /** What the AI writes from. */
  description: z.string().max(2000),
  // Room for versions: Meta will pick among them in the second release; until then the server takes exactly one of each.
  // Which one is in hand (shown in the preview) only the page knows.
  texts: z.array(z.string().max(3000)).length(1),
  headlines: z.array(z.string().max(LIMITS.headline)).length(1),
  addition: z.string().max(LIMITS.description),
  /** Null: nobody chose one yet; the ad then gets the goal's first (`GOAL_CTAS`), and the AI may choose. */
  cta: z.enum(CTAS).nullable(),
  /** One of `OneAd.pictures`, or one of `OneAd.videos` with its cover as the picture. */
  media: z.strictObject({ imageId: z.uuid(), videoId: z.uuid().nullable() }).nullable(),
  pageId: GRAPH_ID.nullable(),
  instagramId: GRAPH_ID.nullable(),
  /** Leads only. */
  formId: GRAPH_ID.nullable(),
  /** Visits and sales; of a lead ad as prefilled (the Page's own), not asked for. */
  websiteUrl: z.string().max(2000),
  /** Messages only; the app is the ad set's (`OneAdStart.chatApp`). Meta wants both or neither. */
  greeting: z.string().max(CHAT_LIMITS.greeting),
  questions: z.array(z.string().max(CHAT_LIMITS.question.native)).max(CHAT_LIMITS.questions),
  /** Visits and sales only, as typed; `urlTags` (url-tags.ts) says whether they can be written. */
  urlTags: z.array(z.strictObject({ key: z.string().max(100), value: z.string().max(MAX_TAGS_LENGTH) })).max(MAX_TAGS),
  /** Empty: named after the campaign and the headline. */
  name: z.string().max(255),
});
export type OneAdFields = z.infer<typeof oneAdFields>;
/** How many texts and headlines of a member's own are kept beside the AI's. */
export const MAX_OWN = 5;
export const ownWords = z.strictObject({ texts: z.array(z.string().max(3000)).max(MAX_OWN), headlines: z.array(z.string().max(LIMITS.headline)).max(MAX_OWN) });
export type OwnWords = z.infer<typeof ownWords>;
export type OneAdField = keyof OneAdFields;

/** What the AI may fill, and what it filled: a field that reads otherwise now is the member's. */
export const AI_FIELDS = ["texts", "headlines", "addition", "cta", "media"] as const satisfies OneAdField[];
export type AiField = (typeof AI_FIELDS)[number];
/** `corrected`: the AI filled it and the member changed or replaced it. A field left out is empty, prefilled or the member's. */
export type OneAdBy = Partial<Record<AiField, "ai" | "corrected">>;

const blank = (value: unknown): boolean => value === null || (typeof value === "string" ? !value.trim() : Array.isArray(value) && value.every(blank));
/** Whether "Przygotuj z AI" fills a field without being told to: it is empty, or still as the AI left it. */
export const aiMayFill = (fields: OneAdFields, by: OneAdBy, field: AiField) => blank(fields[field]) || by[field] === "ai";

/** `required`: empty; `invalid`: cannot stand as it is; `not_ready`: the picture is still being drawn, or was not. */
export type Missing = Partial<Record<OneAdField, "required" | "invalid" | "not_ready">>;
/** What keeps an ad of a goal from being created, by field; the same check runs on the server at the preview. */
export function missingOf(fields: OneAdFields, { goal, chatApp, account, pictures }: Pick<OneAdStart, "goal" | "chatApp"> & { account: Pick<OneAdStart["account"], "source"> } & Pick<OneAd, "pictures">): Missing {
  const missing: Missing = {};
  const site = goal === "traffic" || goal === "sales";
  for (const field of ["texts", "headlines", "media", "pageId"] as const) if (blank(fields[field])) missing[field] = "required";
  if (fields.media && !fields.media.videoId && pictures.find((p) => p.id === fields.media?.imageId)?.status !== "done") missing.media = "not_ready";
  if (goal === "leads" && !fields.formId) missing.formId = "required";
  if (site && !isHttpsUrl(fields.websiteUrl.trim())) missing.websiteUrl = blank(fields.websiteUrl) ? "required" : "invalid";
  if (site && !urlTags.safeParse(fields.urlTags).success) missing.urlTags = "invalid";
  if (goal === "messages" && blank(fields.greeting) !== blank(fields.questions)) missing[blank(fields.greeting) ? "greeting" : "questions"] = "required";
  if (goal === "messages" && fields.questions.some((question) => question.trim().length > CHAT_LIMITS.question[account.source])) missing.questions = "invalid";
  if (goal === "messages" && chatApp === "instagram" && !fields.instagramId) missing.instagramId = "required";
  return missing;
}
/** The button the ad gets. */
export const ctaOf = (goal: Goal, cta: OneAdFields["cta"]) => (cta && GOAL_CTAS[goal].includes(cta) ? cta : GOAL_CTAS[goal][0]);

// ---- What the page opens with

export type OneAdStart = {
  account: { id: string; name: string; currency: string; source: PublishPlan["source"] };
  campaign: { id: string; name: string };
  adset: { id: string; name: string };
  goal: Goal;
  /** Why no ad can go into this ad set, or why nobody knows (a read that failed), as a code of `Refusal`, or `no_pages` (the account may advertise no Page); then `pages` may be empty. */
  refused: string | null;
  /** Its budget, dates and audience as Meta has them now; null when refused. */
  joined: Joinable | null;
  /** The Pages the ad can go on, with their Instagram account and active forms; only the ad set's own one when it names one. `formsError`: the forms could not be read, so a chosen one is not known to be gone. */
  pages: PageTarget[];
  chatApp: ChatApp | null;
  /** The ad the settings come from; null: none was there or could be read, so they are the Page's last ones. */
  from: { id: string; name: string } | null;
  /** How the fields start without a draft; a field of the draft that is the same was not typed by anybody. */
  prefilled: OneAdFields;
  /** The last description in this ad set, to be offered; empty: none. */
  lastDescription: string;
  /** Ads whose picture can be taken (`takeAdPictureAction`). */
  others: { id: string; name: string }[];
  /** USD; null: the AI cannot do it now (`aiBlocks` says why). A press costs the texts, and the picture when `aiMayFill` it. */
  prices: { texts: number | null; picture: number | null };
  /** The unfinished one of this member; null: none yet, the first save makes it. */
  draft: OneAd | null;
};

// ---- The draft, and what goes on with it (`GET /api/generator/briefs/<id>/one-ad`, every second while `busy`, else now and then)

export type OneAd = {
  id: string;
  fields: OneAdFields;
  by: OneAdBy;
  /** Where an uploaded picture belongs. */
  place: Picked;
  /** Something is written or drawn. */
  busy: boolean;
  /** The last press; null: none. */
  run: OneAdRun | null;
  /** Every whole text the AI wrote, the newest set first: free to go through ("Inna wersja"). */
  versions: AdText[];
  /** Words of the member's own that a version took the place of, newest first (`saveOneAd` keeps them). */
  own: OwnWords;
  /** Drawn and own pictures, newest first; `error`: why one was not drawn. */
  pictures: { id: string; status: "pending" | "done" | "refused" | "failed"; error: string | null; own: boolean }[];
  videos: OwnVideo[];
  /**
   * What the last "Utwórz" made (`created`) or is making (`running`): until "Dodaj następną" no other ad can be made of the
   * draft, also when somebody types on. `failed`: it broke off, and nothing was changed since; another preview may follow.
   */
  publish: { id: string; state: "running" | "created" | "failed" } | null;
};
export type OneAdRun = {
  id: string;
  state: "waiting" | "writing" | "done" | "failed" | "cancelled";
  /** Why the texts failed: `writing_interrupted`, `writing_not_started`, `budget_reached`, `access_ended`, or the provider's. */
  error: string | null;
  /** The fields it fills when it is done, unless somebody changes them meanwhile. */
  into: AiField[];
  /** The first text as far as it is written, to be shown in those fields. */
  text: TextPart["text"] | null;
  /** The texts are there and the picture is about to be ordered; then it stands in `pictures` as `pending`. */
  pictureNext: boolean;
};

// ---- The actions (`runLong("<name>", …)`; saving while typing: `runLeaving` when the page is left)

/** Besides these every action may answer `invalid`, `not_found`, `unauthorized` and `rate_limited`. */
export type OneAdActions = {
  /**
   * Keeps the fields. Without `id` it makes the draft, or goes on with the one another tab made. `base`: the fields as
   * this page knew them kept (at first `OneAdStart.prefilled` or the draft's); `sent`: what it sent last and had no answer
   * for. Fields somebody else changed meanwhile stay and come back in `conflicts`. `own`: words of the member's
   * own to keep before a version goes over them; they are only added, the newest `MAX_OWN` of a kind stay. Errors: `target_gone`, `target_goal`, `write_not_allowed`, `reconnect_required`.
   */
  saveOneAd: (ad: { id: string | null; adsetId: string }, fields: OneAdFields, base?: OneAdFields, sent?: OneAdFields, own?: OwnWords) => Promise<Result<{ ad: OneAd; conflicts: OneAdField[] }>>;
  /**
   * One paid order under the key of its press (`useSendingKey`): `all`: "Przygotuj z AI", texts and then a picture; `texts`:
   * "Napisz nowe"; `picture`: "Narysuj nowy". `over`: fields it may write over although they are the member's: corrected
   * ones after the question, or the field "Napisz nowe" stands at. Save first. Errors: `description_required` (under 3
   * characters), `ai_not_configured`, `runware_not_configured`, `budget_reached`, `ai_busy` (another order goes on), `pictures_sending`, `pictures_lost`.
   */
  orderOneAd: (id: string, order: { key: string; what: "all" | "texts" | "picture"; over: AiField[] }) => Promise<Result<{ ad: OneAd }>>;
  /** Stops the texts and the picture; what is written and drawn already stays free to pick. */
  stopOneAd: (id: string) => Promise<Result<{ ad: OneAd }>>;
  /** What will be made and the notes to tick, read live; only this can be created, for 10 minutes. Errors: `incomplete` (with `missing`), `ai_busy`, `changed_elsewhere` (a field was saved while this was read: ask again), `already_made` (with `publish`), those of `Refusal`. */
  previewOneAd: (id: string) => Promise<({ ok: true } & Summary) | { ok: false; error: string; missing?: Missing; publish?: string }>;
  /** Creates it paused; answers the publish. Errors: `preview_expired` (something changed: preview again), `compliance_unconfirmed`, `already_made` (with `publish`). The same action as in the five steps. */
  createAd: (id: string, key: string, acknowledged: number[]) => Promise<{ ok: true; id: string } | { ok: false; error: string; publish?: string }>;
  /** "Zacznij od nowa": the draft goes; the page then opens with `prefilled`. */
  discardOneAd: (id: string) => Promise<Result>;
  /** "Dodaj następną": the created ad's texts, pictures and settings as the next draft of its ad set, without its name. `publish`: the one it was pressed at; a draft that has moved on since comes back as it is. */
  nextOneAd: (id: string, publish: string) => Promise<Result<{ ad: OneAd }>>;
};

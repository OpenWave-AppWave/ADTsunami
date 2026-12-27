import type { Format } from "./constants";
import type { OneAdOrder } from "./parts";
import { AI_FIELDS, type AiField, type OneAdBy, oneAdFields, type OneAdFields, MAX_OWN, type OwnWords } from "./one-ad-view";
import type { CopyPackage } from "./schema";
import { type Flow, type Picked, same } from "./steps";

// Feature 035, pure: what `ad_brief.flow` keeps of an ad filled on one screen, and how the AI's work gets into it.

/** The shape of the picture the AI draws by itself, as the five steps start with. */
export const ONE_AD_FORMAT: Format = "square";

/** The fields as `flow.single` keeps them: the picture is the ad's own (`imageId`, `videoId`). */
export const withoutMedia = oneAdFields.omit({ media: true }).strip();
export const mediaOf = ({ imageId, videoId }: Pick<Flow, "imageId" | "videoId">): OneAdFields["media"] => (imageId ? { imageId, videoId } : null);
export function fieldsOf(flow: Flow & { single: NonNullable<Flow["single"]> }): OneAdFields {
  return { ...withoutMedia.parse(flow.single), media: mediaOf(flow) };
}

/** What the AI filled in, by field: still its own, or changed by a member. */
export function byOf(fields: OneAdFields, ai: NonNullable<Flow["single"]>["ai"]): OneAdBy {
  return Object.fromEntries(AI_FIELDS.flatMap((field) => (ai[field] ? [[field, same(ai[field], fields[field]) ? "ai" : "corrected"]] : [])));
}

/** The draft with other fields: what the last preview made of the former ones holds no more. */
export function withFields(flow: Flow, { media, ...fields }: Partial<OneAdFields>, ai: Partial<Pick<OneAdFields, AiField>> = {}): Flow {
  if (!flow.single) return flow;
  return { ...flow, ...(media !== undefined && { imageId: media?.imageId ?? null, videoId: media?.videoId ?? null }), pick: null, place: null, single: { ...flow.single, ...fields, ai: { ...flow.single.ai, ...ai } } };
}

/** Keeps words of the member's own beside the versions: each once, the newest first. The same flow when it has them all. */
export function withOwn<T extends Flow & { single: NonNullable<Flow["single"]> }>(flow: T, own?: OwnWords): T {
  const { own: kept } = flow.single;
  const added = (have: string[], more: string[] = []) => {
    const all = [...new Set([...more.map((words) => words.trim()).filter((words) => words && !have.includes(words)), ...have])];
    return all.slice(0, MAX_OWN);
  };
  const next = { texts: added(kept.texts, own?.texts), headlines: added(kept.headlines, own?.headlines) };
  return same(next, kept) ? flow : { ...flow, single: { ...flow.single, own: next } };
}

/** The first text of a new set in the fields its press was for, unless somebody changed them since; the others stay free to pick. */
export function withTexts(flow: Flow, { into }: OneAdOrder, { primaryText, headline, description, cta }: CopyPackage["ads"][number], at: Picked): Flow {
  const { single } = flow;
  if (!single) return flow;
  const written = { texts: [primaryText], headlines: [headline], addition: description, cta };
  const filled = Object.fromEntries((Object.keys(written) as (keyof typeof written)[]).filter((field) => field in into && same(into[field], single[field])).map((field) => [field, written[field]]));
  if (!Object.keys(filled).length) return flow;
  const next = withFields(flow, filled, filled);
  // The notes on the text come with it.
  return "texts" in filled && next.single ? { ...next, single: { ...next.single, origin: at } } : next;
}

/** A picture on its way takes its place at once. */
export const withPicture = (flow: Flow, imageId: string): Flow => {
  const media = { imageId, videoId: null };
  return withFields(flow, { media }, { media });
};

import { z } from "zod";

// Feature 035, pure and client-safe: parameters Meta adds to the address an ad opens (`url_tags` of its creative).

/** What Meta fills in itself when somebody taps the ad (its help page 2360940870872492); its ninth, `media_type`, is for catalogue ads only. */
export const TAG_PLACEHOLDERS = ["campaign.id", "campaign.name", "adset.id", "adset.name", "ad.id", "ad.name", "placement", "site_source_name"] as const;
/** The usual set a member starts from. */
export const USUAL_TAGS: UrlTag[] = [
  { key: "utm_source", value: "{{site_source_name}}" },
  { key: "utm_medium", value: "paid_social" },
  { key: "utm_campaign", value: "{{campaign.name}}" },
  { key: "utm_content", value: "{{ad.name}}" },
];
export const MAX_TAGS = 10;
/** Of all of them together, as they stand in the address. */
export const MAX_TAGS_LENGTH = 500;

/** Plain text of a value: `%C5%82` and `+` as what they stand for; null when it is written wrongly. */
function decoded(value: string): string | null {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return null;
  }
}
// All in one pass: taking one out must not make another of what stood around it.
const PLACEHOLDER = new RegExp(`\\{\\{(?:${TAG_PLACEHOLDERS.map((name) => name.replace(".", "\\.")).join("|")})\\}\\}`, "g");
/** No brace but those of Meta's own placeholders, nothing hidden and no other address in it. */
const plain = (text: string | null) => text !== null && !/[{}\p{Cc}]|:\/\//u.test(text.replace(PLACEHOLDER, ""));

const tagKey = z.string().max(100).regex(/^[A-Za-z0-9_.~-]+$/);
const tag = z.strictObject({ key: tagKey, value: z.string().regex(/^[A-Za-z0-9_.{}|~%+-]+$/).refine((value) => plain(decoded(value))) });
export type UrlTag = z.infer<typeof tag>;

/** The parameters as they stand in an address, and as Meta takes them. */
export const tagsText = (tags: UrlTag[]) => tags.map(({ key, value }) => `${key}=${value}`).join("&");
const distinct = (tags: { key: string }[]) => new Set(tags.map(({ key }) => key.toLowerCase())).size === tags.length;
/** What may be written: anything else is refused, never repaired. */
export const urlTags = z.array(tag).max(MAX_TAGS).refine((tags) => tagsText(tags).length <= MAX_TAGS_LENGTH && distinct(tags));

/** Meta's text of parameters as pairs; one we would not write is left out. */
export const tagsOf = (text: string): UrlTag[] =>
  text.split("&").flatMap((part) => {
    const at = part.indexOf("=");
    const parsed = tag.safeParse({ key: part.slice(0, Math.max(at, 0)), value: part.slice(at + 1) });
    return parsed.success ? [parsed.data] : [];
  });
/** The same as Zernio takes them: it encodes the values itself, but for Meta's placeholders. */
export const zernioTags = (tags: UrlTag[]): UrlTag[] => tags.map(({ key, value }) => ({ key, value: decoded(value) ?? "" }));

/** The body checks of a write: Meta's one text, and Zernio's pairs with decoded values. */
export const nativeTagsShape = z.string().min(1).refine((text) => tagsText(tagsOf(text)) === text && urlTags.safeParse(tagsOf(text)).success);
export const zernioTagsShape = z.array(z.strictObject({ key: tagKey, value: z.string().min(1).max(MAX_TAGS_LENGTH).refine(plain) })).min(1).max(MAX_TAGS).refine(distinct);

/** Which parameters the address has already: they are not added a second time, and the member is told. */
export function takenTags(address: string, tags: { key: string }[]): string[] {
  const there = URL.canParse(address) ? [...new URL(address).searchParams.keys()].map((key) => key.toLowerCase()) : [];
  return tags.map(({ key }) => key).filter((key) => there.includes(key.toLowerCase()));
}
/** The parameters that are really added to an address. */
export const addedTags = (address: string, tags: UrlTag[]) => {
  const taken = takenTags(address, tags);
  return tags.filter(({ key }) => !taken.includes(key));
};
/** The whole address somebody who taps the ad opens, with Meta's placeholders as they are. */
export function taggedAddress(address: string, tags: UrlTag[]): string {
  const added = addedTags(address, tags);
  if (!added.length) return address;
  const [page, ...anchor] = address.split("#");
  return `${page}${page.includes("?") ? "&" : "?"}${tagsText(added)}${anchor.length ? `#${anchor.join("#")}` : ""}`;
}

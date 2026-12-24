import { z } from "zod";
import { toStorable } from "@/lib/storable";

/**
 * What an ad looks like (feature 008), the same from both sources: Graph's `/{ad_id}` with `AD_PREVIEW_FIELDS` and
 * Zernio's `/ads/{id}?include=details`. Parsing is lenient: every field is optional and a malformed field is dropped,
 * never the whole ad. Pure (no database, no network) so both parsers are unit-tested with recorded answers.
 */

export const AD_STATUSES = ["active", "paused", "in_review", "rejected", "other"] as const;
export type AdStatus = (typeof AD_STATUSES)[number];
export const CREATIVE_FORMATS = ["image", "video", "carousel", "dynamic", "unknown"] as const;
export type CreativeFormat = (typeof CREATIVE_FORMATS)[number];

export type AdCard = { title: string | null; body: string | null; linkUrl: string | null };
export type AdCreative = {
  format: CreativeFormat;
  title: string | null;
  body: string | null;
  description: string | null;
  /** Meta's call_to_action_type (upper case, e.g. LEARN_MORE). */
  cta: string | null;
  linkUrl: string | null;
  pageId: string | null;
  /** The instant form a lead ad opens; its leads reach the app only through `pageId`. */
  leadFormId: string | null;
  /** Further forms its cards or variants open; left out when there is one or none. */
  otherFormIds?: string[];
  cards: AdCard[];
  videoId: string | null;
  /** Asset feed (dynamic) variants. */
  bodies: string[];
  titles: string[];
};

/** A read creative: the stored part, the image addresses to download (0 main image or poster, 1..10 cards) and Zernio's video address. */
export type CreativeRead = { status: AdStatus; creative: AdCreative; media: (string | null)[]; videoUrl: string | null };

export const MAX_TEXT = 5000;
export const MAX_CARDS = 10;
export const MAX_VARIANTS = 10;

/** The CTA types the UI translates; anything else is shown humanised. */
export const CTA_TYPES = [
  "LEARN_MORE",
  "SIGN_UP",
  "SEE_DETAILS",
  "APPLY_NOW",
  "CONTACT_US",
  "GET_QUOTE",
  "SUBSCRIBE",
  "DOWNLOAD",
  "BOOK_TRAVEL",
  "SHOP_NOW",
  "ORDER_NOW",
  "GET_OFFER",
  "MESSAGE_PAGE",
  "INSTAGRAM_MESSAGE",
  "WHATSAPP_MESSAGE",
  "CALL_NOW",
  "NO_BUTTON",
] as const;

/** An unknown CTA code as words: "BOOK_NOW" → "Book now". */
export const humaniseCta = (code: string) => {
  const words = code.toLowerCase().replace(/_+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Meta preview formats (tabs), the fixed enum of `/{ad_id}/previews?ad_format=`. */
export const PREVIEW_FORMATS = ["MOBILE_FEED_STANDARD", "DESKTOP_FEED_STANDARD", "INSTAGRAM_STANDARD", "INSTAGRAM_STORY", "INSTAGRAM_REELS", "FACEBOOK_STORY_MOBILE", "FACEBOOK_REELS_MOBILE"] as const;
export type PreviewFormat = (typeof PREVIEW_FORMATS)[number];

const STATUS: Record<string, AdStatus> = {
  ACTIVE: "active",
  PAUSED: "paused",
  CAMPAIGN_PAUSED: "paused",
  ADSET_PAUSED: "paused",
  PENDING_REVIEW: "in_review",
  IN_PROCESS: "in_review",
  PREAPPROVED: "in_review",
  PENDING_BILLING_INFO: "other",
  DISAPPROVED: "rejected",
};

/** Meta's effective_status (or Zernio's status, any case) as the app's status. */
export function adStatus(value: unknown): AdStatus {
  if (typeof value !== "string") return "other";
  return STATUS[value.trim().toUpperCase().replace(/[\s-]+/g, "_")] ?? "other";
}

const text = (value: string | null | undefined) => {
  const stored = value ? toStorable(value, MAX_TEXT).trim() : "";
  return stored || null;
};
const texts = (values: (string | null | undefined)[], max = MAX_VARIANTS) => [...new Set(values.map(text).filter((v): v is string => v !== null))].slice(0, max);
/** A link the browser may follow: http(s) only, no credentials. */
export function safeLink(value: string | null | undefined): string | null {
  if (!value || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}
const ID = /^\d{1,32}$/;
const id = (value: string | number | null | undefined) => (value !== null && value !== undefined && ID.test(String(value)) ? String(value) : null);
const cta = (value: string | null | undefined) => (value && /^[A-Za-z_]{1,50}$/.test(value) ? value.toUpperCase() : null);

// Lenient pieces: a wrong type becomes undefined instead of failing the ad.
const s = z.string().max(100_000).nullish().catch(undefined);
const n = z.union([z.string(), z.number()]).nullish().catch(undefined);
const list = <T extends z.ZodType>(item: T) => z.array(z.unknown()).catch([]).transform((items) => items.map((i) => item.safeParse(i)).flatMap((r) => (r.success ? [r.data as z.infer<T>] : [])));
const obj = <T extends z.ZodRawShape>(shape: T) => z.object(shape).nullish().catch(undefined);

const graphCta = obj({ type: s, value: obj({ link: s, lead_gen_form_id: n }) });
const graphChild = z.object({ link: s, name: s, description: s, picture: s, image_url: s, call_to_action: graphCta });
const graphTextItem = z.union([z.object({ text: s }), z.string()]);
const graphSchema = z.object({
  effective_status: s,
  creative: obj({
    title: s,
    body: s,
    call_to_action_type: s,
    image_url: s,
    thumbnail_url: s,
    video_id: n,
    link_url: s,
    object_story_spec: obj({
      page_id: n,
      link_data: obj({ message: s, name: s, description: s, link: s, picture: s, call_to_action: graphCta, child_attachments: list(graphChild) }),
      video_data: obj({ message: s, title: s, link_description: s, image_url: s, video_id: n, call_to_action: graphCta }),
      photo_data: obj({ caption: s, url: s }),
    }),
    asset_feed_spec: obj({
      bodies: list(graphTextItem),
      titles: list(graphTextItem),
      descriptions: list(graphTextItem),
      link_urls: list(z.object({ website_url: s })),
      call_to_action_types: list(z.string()),
      call_to_actions: list(z.object({ value: obj({ lead_gen_form_id: n }) })),
      images: list(z.object({ url: s })),
      videos: list(z.object({ video_id: n, thumbnail_url: s })),
    }),
  }),
});

const itemText = (item: string | { text?: string | null }) => (typeof item === "string" ? item : item.text);

/** Graph's `/{ad_id}?fields=AD_PREVIEW_FIELDS` answer as a creative; null when it is not an object at all. */
export function parseGraphCreative(body: unknown): CreativeRead | null {
  const parsed = graphSchema.safeParse(body);
  if (!parsed.success) return null;
  const c = parsed.data.creative;
  const story = c?.object_story_spec;
  const link = story?.link_data;
  const video = story?.video_data;
  const photo = story?.photo_data;
  const feed = c?.asset_feed_spec;
  const children = (link?.child_attachments ?? []).slice(0, MAX_CARDS);
  const videoId = id(c?.video_id) ?? id(video?.video_id) ?? id(feed?.videos?.[0]?.video_id);
  const bodies = texts((feed?.bodies ?? []).map(itemText));
  const titles = texts((feed?.titles ?? []).map(itemText));
  const format: CreativeFormat = children.length > 1 ? "carousel" : feed && (bodies.length > 1 || titles.length > 1 || (feed.images?.length ?? 0) > 1) ? "dynamic" : videoId ? "video" : c?.image_url || c?.thumbnail_url || link?.picture || photo?.url ? "image" : "unknown";
  // A carousel's cards and an asset feed's buttons open the form themselves.
  const formOf = (button: { value?: { lead_gen_form_id?: string | number | null } | null } | null | undefined) => id(button?.value?.lead_gen_form_id);
  const [leadFormId = null, ...otherFormIds] = new Set([link?.call_to_action, video?.call_to_action, ...(link?.child_attachments ?? []).map((card) => card.call_to_action), ...(feed?.call_to_actions ?? [])].flatMap((button) => formOf(button) ?? []));
  const creative: AdCreative = {
    format,
    title: text(link?.name ?? video?.title ?? c?.title ?? titles[0]),
    body: text(link?.message ?? video?.message ?? photo?.caption ?? c?.body ?? bodies[0]),
    description: text(link?.description ?? video?.link_description ?? itemText(feed?.descriptions?.[0] ?? "")),
    cta: cta(link?.call_to_action?.type ?? video?.call_to_action?.type ?? c?.call_to_action_type ?? feed?.call_to_action_types?.[0]),
    linkUrl: safeLink(link?.link ?? link?.call_to_action?.value?.link ?? video?.call_to_action?.value?.link ?? c?.link_url ?? feed?.link_urls?.[0]?.website_url),
    pageId: id(story?.page_id),
    leadFormId,
    ...(otherFormIds.length && { otherFormIds }),
    cards: format === "carousel" ? children.map((card) => ({ title: text(card.name), body: text(card.description), linkUrl: safeLink(card.link ?? card.call_to_action?.value?.link) })) : [],
    videoId,
    bodies,
    titles,
  };
  const main = format === "video" ? (video?.image_url ?? c?.thumbnail_url ?? c?.image_url) : (c?.image_url ?? link?.picture ?? photo?.url ?? feed?.images?.[0]?.url ?? c?.thumbnail_url);
  const cards = format === "carousel" ? children.map((card) => card.picture ?? card.image_url ?? null) : [];
  return { status: adStatus(parsed.data.effective_status), creative, media: [main ?? null, ...cards], videoUrl: null };
}

const zernioText = z.union([z.string(), z.object({ text: s })]);
const zernioCreative = z.object({
  body: s,
  bodies: list(zernioText),
  headline: s,
  title: s,
  headlines: list(zernioText),
  titles: list(zernioText),
  description: s,
  callToAction: z.union([z.string(), z.object({ type: s })]).nullish().catch(undefined),
  linkUrl: s,
  imageUrl: s,
  thumbnailUrl: s,
  videoId: n,
  videoUrl: s,
  mediaUrls: list(z.string()),
  assetFeed: obj({ images: list(z.object({ url: s })), videos: list(z.object({ videoId: n, video_id: n, url: s, thumbnailUrl: s })) }),
  pageId: n,
  leadGenFormId: n,
  instagramPermalinkUrl: s,
});
const zernioSchema = z.object({
  status: s,
  platformStatus: s,
  effectiveStatus: s,
  creativeType: s,
  thumbnailUrl: s,
  creative: obj(zernioCreative.shape),
  details: obj({ creative: obj(zernioCreative.shape), status: s, effectiveStatus: s }),
});

/** Zernio's `/ads/{id}?include=details` answer as a creative; null when it is not an object at all. */
export function parseZernioCreative(body: unknown): CreativeRead | null {
  const parsed = zernioSchema.safeParse(body);
  if (!parsed.success) return null;
  const top = parsed.data;
  const c = top.details?.creative ?? top.creative;
  const bodies = texts((c?.bodies ?? []).map(itemText));
  const titles = texts([...(c?.headlines ?? []), ...(c?.titles ?? [])].map(itemText));
  const feedImages = (c?.assetFeed?.images ?? []).map((i) => i.url).filter((u): u is string => Boolean(u));
  const mediaUrls = (c?.mediaUrls ?? []).slice(0, MAX_CARDS);
  const firstFeedVideo = c?.assetFeed?.videos?.[0];
  const videoId = id(c?.videoId) ?? id(firstFeedVideo?.videoId ?? firstFeedVideo?.video_id);
  const videoUrl = c?.videoUrl ?? firstFeedVideo?.url ?? null;
  const type = top.creativeType?.toLowerCase();
  const format: CreativeFormat =
    type === "carousel" || mediaUrls.length > 1
      ? "carousel"
      : bodies.length > 1 || titles.length > 1 || feedImages.length > 1
        ? "dynamic"
        : type === "video" || videoId || videoUrl
          ? "video"
          : type === "image" || c?.imageUrl || c?.thumbnailUrl || top.thumbnailUrl
            ? "image"
            : "unknown";
  const ctaValue = typeof c?.callToAction === "string" ? c?.callToAction : c?.callToAction?.type;
  const creative: AdCreative = {
    format,
    title: text(c?.headline ?? c?.title ?? titles[0]),
    body: text(c?.body ?? bodies[0]),
    description: text(c?.description),
    cta: cta(ctaValue),
    linkUrl: safeLink(c?.linkUrl),
    pageId: id(c?.pageId),
    leadFormId: id(c?.leadGenFormId),
    // Zernio sends the cards' images only; their texts stay empty.
    cards: format === "carousel" ? mediaUrls.map(() => ({ title: null, body: null, linkUrl: null })) : [],
    videoId,
    bodies,
    titles,
  };
  const main = format === "video" ? (c?.thumbnailUrl ?? firstFeedVideo?.thumbnailUrl ?? top.thumbnailUrl ?? c?.imageUrl) : (c?.imageUrl ?? feedImages[0] ?? mediaUrls[0] ?? c?.thumbnailUrl ?? top.thumbnailUrl);
  return {
    status: adStatus(top.platformStatus ?? top.details?.effectiveStatus ?? top.effectiveStatus ?? top.details?.status ?? top.status),
    creative,
    media: [main ?? null, ...(format === "carousel" ? mediaUrls : [])],
    videoUrl,
  };
}

const zernioMediaSchema = z.object({
  media: list(z.object({ type: s, url: s, thumbnailUrl: s, videoId: n, index: z.number().int().min(0).max(100).nullish().catch(undefined) })),
});

/** Zernio's `/ads/{id}/media` answer: fresh image addresses (0 main or poster, then carousel cards by `index`) and the video. */
export type ZernioMedia = { main: string | null; cards: string[]; videoUrl: string | null; videoId: string | null };
export function parseZernioMedia(body: unknown): ZernioMedia | null {
  const parsed = zernioMediaSchema.safeParse(body);
  if (!parsed.success) return null;
  const items = parsed.data.media;
  const video = items.find((i) => i.type === "video" && i.url);
  const cards = items
    .filter((i) => typeof i.index === "number")
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((i) => (i.type === "video" ? i.thumbnailUrl : i.url))
    .filter((u): u is string => Boolean(u))
    .slice(0, MAX_CARDS);
  const firstImage = items.find((i) => i.type === "image" && i.url)?.url;
  return { main: (video ? video.thumbnailUrl : (cards[0] ?? firstImage)) ?? null, cards: cards.length > 1 ? cards : [], videoUrl: video?.url ?? null, videoId: id(video?.videoId) };
}

/** A creative read from Zernio's details with the media from `/media` (which decides carousel and video). */
export function withZernioMedia(read: CreativeRead, media: ZernioMedia | null): CreativeRead {
  if (!media) return read;
  const c = read.creative;
  // The media decide carousel and video; a "carousel" without cards, or an unknown format with an image, is an image.
  let format: CreativeFormat = c.format;
  if (media.cards.length > 1) format = "carousel";
  else if (c.format !== "dynamic" && media.videoUrl) format = "video";
  else if (c.format === "carousel" || (c.format === "unknown" && media.main)) format = "image";
  const cards = format === "carousel" ? media.cards.map((_, i) => c.cards[i] ?? { title: null, body: null, linkUrl: null }) : [];
  return {
    status: read.status,
    creative: { ...c, format, cards, videoId: c.videoId ?? media.videoId },
    media: [media.main ?? read.media[0] ?? null, ...(format === "carousel" ? media.cards : [])],
    videoUrl: media.videoUrl ?? read.videoUrl,
  };
}

/** Graph's `/{ad_id}/previews` answer as the iframe snippet. */
export function graphPreviewHtml(body: unknown): string | null {
  const parsed = z.object({ data: z.array(z.object({ body: z.string().max(20_000) })).min(1) }).safeParse(body);
  return parsed.success ? parsed.data.data[0].body : null;
}

/** Zernio's `/ads/{id}/previews` answer as the iframe snippet of `format`. */
export function zernioPreviewHtml(body: unknown, format: PreviewFormat): string | null {
  const parsed = z.object({ previews: z.array(z.object({ format: z.string(), html: z.string().max(20_000).nullish() })) }).safeParse(body);
  if (!parsed.success) return null;
  return (parsed.data.previews.find((p) => p.format === format) ?? parsed.data.previews[0])?.html ?? null;
}

/** The hosts Meta serves ad previews from (Graph answers `www.`, previews read through Zernio come from `business.`). */
export const PREVIEW_HOSTS = ["www.facebook.com", "business.facebook.com"] as const;

/** The `src` of Meta's preview iframe snippet: only Meta's preview address is accepted. */
export function previewSrc(html: string | null): string | null {
  if (!html) return null;
  const match = /\ssrc\s*=\s*"([^"]+)"/i.exec(html);
  if (!match) return null;
  const decoded = match[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#039;|&#39;/g, "'");
  try {
    const url = new URL(decoded);
    if (url.protocol !== "https:" || !(PREVIEW_HOSTS as readonly string[]).includes(url.hostname) || url.pathname !== "/ads/api/preview_iframe.php" || url.username || url.password || url.port) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** The stored creative read back (jsonb), re-validated so old or odd rows never break a page. */
export function storedCreative(value: unknown): AdCreative | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<AdCreative>;
  const str = (x: unknown) => (typeof x === "string" ? x : null);
  const strs = (x: unknown) => (Array.isArray(x) ? x.filter((i): i is string => typeof i === "string") : []);
  return {
    format: (CREATIVE_FORMATS as readonly string[]).includes(v.format as string) ? (v.format as CreativeFormat) : "unknown",
    title: str(v.title),
    body: str(v.body),
    description: str(v.description),
    cta: str(v.cta),
    linkUrl: safeLink(str(v.linkUrl)),
    pageId: str(v.pageId),
    leadFormId: str(v.leadFormId),
    ...(strs(v.otherFormIds).length && { otherFormIds: strs(v.otherFormIds) }),
    cards: Array.isArray(v.cards) ? v.cards.slice(0, MAX_CARDS).map((c) => ({ title: str(c?.title), body: str(c?.body), linkUrl: safeLink(str(c?.linkUrl)) })) : [],
    videoId: str(v.videoId),
    bodies: strs(v.bodies),
    titles: strs(v.titles),
  };
}

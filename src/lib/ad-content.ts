import { type AdContent, type RawCreative, record } from "@/lib/ad-edit-text";
import { LEAD_CTAS, LINK_CTAS } from "@/lib/ad-publish-plan";
import { isHttpsUrl } from "@/lib/lead-form";

// Feature 022, slice D, pure and browser-safe: what of an ad a member may edit, decided from its live creative, and the
// new creative an edit makes. Meta's creatives never change, so an edit builds one like the ad's own with only the
// member's changes in it: the Page, the Instagram account, tracking, enhancements and all else are sent back as read.

/** The longest texts the form takes: as for a new ad. */
export const MAX_CONTENT = { text: 3000, headline: 255, description: 255 } as const;

/** Plain values of a creative besides its story that Meta gives and takes back (reference v27). */
export const KEPT_VALUES = [
  "url_tags",
  "authorization_category",
  "page_welcome_message",
  "existing_post_title",
  "threads_user_id",
  "branded_content_sponsor_page_id",
  "referral_id",
  "place_page_set_id",
  "playable_asset_id",
  "enable_direct_install",
  "enable_launch_instant_app",
  "use_page_actor_override",
] as const;
/** The same for parts with a shape of their own. */
export const KEPT_SPECS = [
  "adlabels",
  "degrees_of_freedom_spec",
  "contextual_multi_ads",
  "ad_disclaimer_spec",
  "branded_content",
  "facebook_branded_content",
  "creative_sourcing_spec",
  "media_sourcing_spec",
  "marketing_message_structured_spec",
  "wamo_whatsapp_identity_spec",
  "format_transformation_spec",
  "interactive_components_spec",
  "platform_customizations",
  "portrait_customizations",
] as const;
const POST_PARTS = ["object_story_id", "source_instagram_media_id", "source_facebook_post_id", "photo_album_source_object_story_id"] as const;
const DYNAMIC_PARTS = ["asset_feed_spec", "template_url", "template_url_spec", "product_set_id", "product_data", "bundle_folder_id", "destination_set_id", "recommender_settings", "collaborative_ads_lsb_image_bank_id"] as const;
/** Settings Meta gives but does not say it takes back: an ad with one of them would lose it. */
const LOST_PARTS = ["generative_asset_spec", "link_destination_display_url", "messenger_sponsored_message", "object_store_url", "product_suggestion_settings"] as const;
/**
 * What a creative is read with. Not read are the fields Meta only answers (from the story, or about the post it made) and
 * four choices of catalogue ads, which always come with a part of `DYNAMIC_PARTS`.
 * shortcut: Meta takes `regional_regulation_disclaimer_spec` (Taiwan, Australia) but documents no way to read it, so an
 * edit cannot tell that an ad has one; read it here once the reference lists it.
 */
export const CREATIVE_PARTS = ["id", "name", "instagram_user_id", "object_story_spec", ...POST_PARTS, ...DYNAMIC_PARTS, ...LOST_PARTS, ...KEPT_VALUES, ...KEPT_SPECS] as const;

// The story of a link and of a video ad (Meta's reference, v27) without the parts of catalogue ads. A story with any other
// key is not one this app knows, so it is not rebuilt.
export const LINK_KEYS = [
  "message", "name", "description", "link", "caption", "picture", "image_hash", "image_crops", "call_to_action", "child_attachments", "ad_context", "app_link_spec", "attachment_style", "automated_product_tags",
  "branded_content_shared_to_sponsor_status", "branded_content_sponsor_page_id", "branded_content_sponsor_relationship", "collection_thumbnails", "event_id", "force_single_link", "format_option", "multi_share_end_card",
  "multi_share_optimized", "offer_id", "page_welcome_message", "post_click_configuration", "retailer_item_ids", "show_multiple_images", "smart_pse_enabled", "sponsorship_info", "static_fallback_spec", "use_flexible_image_aspect_ratio",
] as const;
export const VIDEO_KEYS = [
  "message", "title", "link_description", "video_id", "image_url", "image_hash", "call_to_action", "branded_content_shared_to_sponsor_status", "branded_content_sponsor_page_id", "branded_content_sponsor_relationship",
  "caption_ids", "collection_thumbnails", "offer_id", "page_welcome_message", "post_click_configuration", "retailer_item_ids", "targeting",
] as const;
const STORY_KEYS = ["page_id", "instagram_user_id", "link_data", "video_data"];
/** A button with only these opens a link or a form; one that starts a chat, a call or an app keeps its button. */
const PLAIN_VALUE = ["link", "link_caption", "link_format", "lead_gen_form_id"];

export type ContentValues = { text: string | null; headline: string | null; description: string | null; button: string | null; link: string | null; form: string | null };
export type AdShape = {
  kind: "image" | "video" | "carousel" | null;
  /** Why only the name may change: a post that existed before, a dynamic or catalogue ad, or a shape this app does not know. */
  fixed: "post" | "dynamic" | "unknown" | null;
  pageId: string | null;
  values: ContentValues;
  /** `picture`: of an ad with a video its cover; `video`: another one, or one in place of the picture. */
  can: Record<keyof ContentValues | "picture" | "video", boolean>;
};

const text = (value: unknown) => (typeof value === "string" && value ? value : null);
const metaId = (value: unknown) => (/^\d{1,32}$/.test(String(value)) ? String(value) : null);
const only = (value: unknown, keys: readonly string[]) => Object.keys(record(value)).every((key) => keys.includes(key));
const filled = (value: unknown) => (typeof value === "object" && value !== null ? Object.keys(value).length > 0 : Boolean(value));

/** What of an ad with a picture an ad with a video has a place for, by the name there; besides these only the link, which moves to the button. */
const VIDEO_NAMES = { message: "message", name: "title", description: "link_description", image_hash: "image_hash", call_to_action: "call_to_action" } as const;
/** Goes with the picture. */
const PICTURE_ONLY = ["picture", "image_crops", "attachment_style"];

/**
 * Which kind of ad a live creative is, what the form shows of it and what may change. Zernio changes a video, but takes
 * no cover for it, and a video in place of a picture only when it may make the whole ad anew, without what is not named.
 */
export function adShape(creative: RawCreative | null, source: "native" | "zernio" = "native"): AdShape {
  const story = record(creative?.object_story_spec);
  const pageId = metaId(story.page_id);
  const fixed = (why: AdShape["fixed"]): AdShape => ({
    kind: null,
    fixed: why,
    pageId,
    values: { text: null, headline: null, description: null, button: null, link: null, form: null },
    can: { text: false, headline: false, description: false, button: false, link: false, form: false, picture: false, video: false },
  });
  if (!creative) return fixed("unknown");
  if (DYNAMIC_PARTS.some((part) => filled(creative[part])) || filled(story.template_data) || filled(story.product_data)) return fixed("dynamic");
  if (POST_PARTS.some((part) => filled(creative[part])) || !filled(story)) return fixed("post");
  if (LOST_PARTS.some((part) => filled(creative[part]))) return fixed("unknown");
  const video = filled(story.video_data);
  const data = record(video ? story.video_data : story.link_data);
  const button = record(data.call_to_action);
  if (!pageId || !filled(data) || !only(story, STORY_KEYS) || (video && filled(story.link_data)) || !only(data, video ? VIDEO_KEYS : LINK_KEYS) || !only(button, ["type", "value"])) return fixed("unknown");

  if (!video && filled(data.child_attachments)) {
    const none = fixed(null);
    return { ...none, kind: "carousel", values: { ...none.values, text: text(data.message) }, can: { ...none.can, text: true } };
  }
  const target = record(button.value);
  const plain = only(target, PLAIN_VALUE);
  const form = metaId(target.lead_gen_form_id);
  const link = text(video ? target.link : data.link);
  // Media picked for single placements would stay the old ones.
  const single = !filled(creative.platform_customizations) && !filled(creative.portrait_customizations);
  const native = source === "native";
  const fits = plain && filled(button) && Object.entries(data).every(([key, value]) => !filled(value) || key in VIDEO_NAMES || key === "link" || key === "caption" || PICTURE_ONLY.includes(key));
  return {
    kind: video ? "video" : "image",
    fixed: null,
    pageId,
    values: { text: text(data.message), headline: text(video ? data.title : data.name), description: text(video ? data.link_description : data.description), button: text(button.type), link, form },
    can: {
      text: true,
      // A video shows a title and a description only next to a button that opens something.
      headline: !video || (plain && filled(button)),
      description: !video || (plain && filled(button)),
      button: plain && (!video || filled(button)),
      // A lead ad's link is always Meta's own form address.
      link: plain && !form && link !== null,
      form: form !== null,
      picture: single && (!video || native),
      video: single && (video || (native && fits)),
    },
  };
}

/** The buttons the form offers: Meta's for this kind of ad, and the one it has now. */
export function buttonsFor({ values }: Pick<AdShape, "values">): string[] {
  const all: readonly string[] = values.form ? LEAD_CTAS : LINK_CTAS;
  return values.button && !all.includes(values.button) ? [values.button, ...all] : [...all];
}

/** Members type and Meta answers different line ends; the text is the same. */
export const tidyText = (value: string | null | undefined) => (value ?? "").replace(/\r\n?/g, "\n").trim();

export type AdValues = ContentValues & { name: string; picture: string | null; video: string | null };

/**
 * Both sides of the edit a member asked for, holding only what differs from the live ad, or the code of the first value
 * that cannot be written. `forms`: the instant forms of the ad's Page (read when the form changes). Through Zernio an
 * edit of the five parts it calls the full set would build the ad from nothing, without what this app keeps.
 */
export function planContent(ad: { name: string | null; creative: RawCreative | null }, values: AdValues, forms: { id: string; name: string }[], source: "native" | "zernio") {
  const { values: shown, can } = adShape(ad.creative, source);
  const before: AdContent & { name?: string; creative?: RawCreative } = {};
  const after: AdContent & { name?: string } = {};
  const name = values.name.trim();
  if (name !== (ad.name ?? "").trim()) {
    if (!name || name.length > 255 || /\p{Cc}/u.test(name)) return { error: "name_invalid" };
    before.name = ad.name ?? "";
    after.name = name;
  }
  for (const field of ["text", "headline", "description"] as const) {
    const typed = tidyText(values[field]);
    if (typed === tidyText(shown[field])) continue;
    if (!can[field]) return { error: "invalid" };
    if (!typed && field !== "description") return { error: `${field}_required` };
    if (typed.length > MAX_CONTENT[field]) return { error: "invalid" };
    before[field] = shown[field];
    after[field] = typed || null;
  }
  if (values.button !== shown.button) {
    if (!can.button || !values.button || !buttonsFor({ values: shown }).includes(values.button)) return { error: "invalid" };
    before.button = shown.button;
    after.button = values.button;
  }
  const link = values.link?.trim() || null;
  if (link !== shown.link) {
    if (!can.link) return { error: "invalid" };
    if (!link || link.length > 2000 || !isHttpsUrl(link)) return { error: "link_invalid" };
    before.link = shown.link;
    after.link = link;
  }
  if (values.form !== shown.form) {
    const chosen = forms.find((f) => f.id === values.form);
    if (!can.form || !chosen) return { error: "form_gone" };
    before.form = { id: shown.form as string, name: forms.find((f) => f.id === shown.form)?.name ?? (shown.form as string) };
    after.form = { id: chosen.id, name: chosen.name };
  }
  if (values.picture) {
    if (!can.picture) return { error: "invalid" };
    after.picture = values.picture;
  }
  if (values.video) {
    // Meta wants a cover next to a video; Zernio has no place for one.
    if (!can.video || (source === "native" && !values.picture)) return { error: "invalid" };
    after.video = values.video;
  }
  if (source === "zernio" && after.text && after.headline && after.button && after.link && (after.picture || after.video)) return { error: "edit_in_two" };
  if (Object.keys(after).some((field) => field !== "name")) before.creative = ad.creative as RawCreative;
  return Object.keys(after).length ? { before, after } : { error: "nothing_changed" };
}

const hostOf = (link: unknown) => {
  try {
    return new URL(String(link)).hostname;
  } catch {
    return null;
  }
};
/** Meta answers a picture's hash with a temporary address of it, and takes only one of the two. */
const byHash = (data: Record<string, unknown>, address: string) => (data.image_hash ? Object.fromEntries(Object.entries(data).filter(([key]) => key !== address)) : data);

/** Whether a new creative of the ad loses the bundle of enhancements Meta retired: the member is told. */
export const hasRetiredEnhancements = (creative: RawCreative) => record(record(record(creative.degrees_of_freedom_spec).creative_features_spec).standard_enhancements).enroll_status === "OPT_IN";

/** The enhancements as Meta takes them back: without its retired bundle (it refuses it) and what it only answers. */
function keptEnhancements(value: unknown) {
  const spec = record(value);
  const features = Object.entries(record(spec.creative_features_spec))
    .filter(([feature]) => feature !== "standard_enhancements")
    .map(([feature, details]) => [feature, Object.fromEntries(Object.entries(record(details)).filter(([key]) => key === "enroll_status" || key === "customizations"))]);
  const rest = Object.fromEntries(Object.entries(spec).filter(([key]) => key !== "creative_features_spec"));
  return { ...rest, ...(features.length > 0 && { creative_features_spec: Object.fromEntries(features) }) };
}

/** The post of an ad with a picture as that of one with a video, whose button alone says where it leads. */
function asVideoPost(data: Record<string, unknown>): Record<string, unknown> {
  const button = record(data.call_to_action);
  const target = record(button.value);
  const moved = Object.entries(VIDEO_NAMES).flatMap(([from, to]) => (data[from] === undefined ? [] : [[to, data[from]]]));
  return { ...Object.fromEntries(moved), call_to_action: { ...button, value: { ...target, link: target.link ?? data.link, ...(data.caption ? { link_caption: data.caption } : {}) } } };
}

/**
 * The new creative of an edit: the ad's own as it was read, with the member's changes; `imageHash` is the new picture's
 * (or cover's), `videoId` the new video's in the account's library.
 */
export function rebuiltCreative(creative: RawCreative, changes: AdContent, imageHash?: string, videoId?: string): Record<string, unknown> {
  const story = record(creative.object_story_spec);
  const video = filled(story.video_data);
  let data = byHash({ ...record(video ? story.video_data : story.link_data) }, video ? "image_url" : "picture");
  const put = (key: string, value: string | null | undefined) => {
    if (value === null) delete data[key];
    else if (value !== undefined) data[key] = value;
  };
  put("message", changes.text);
  put(video ? "title" : "name", changes.headline);
  put(video ? "link_description" : "description", changes.description);
  const button = record(data.call_to_action);
  const target: Record<string, unknown> = filled(button) ? { ...record(button.value) } : { link: data.link };
  if (changes.link) {
    // The shown address has to be the link's own.
    if (hostOf(video ? target.link : data.link) !== hostOf(changes.link)) {
      delete data.caption;
      delete target.link_caption;
    }
    if (!video) data.link = changes.link;
  }
  if (changes.button || (filled(button) && (changes.link || changes.form))) {
    data.call_to_action = {
      type: changes.button ?? button.type,
      // Meta wants the button's link to be the ad's.
      value: { ...target, ...(changes.link && (video || target.link !== undefined) && { link: changes.link }), ...(changes.form && { lead_gen_form_id: changes.form.id }) },
    };
  }
  if (Array.isArray(data.child_attachments)) data.child_attachments = data.child_attachments.map((card) => byHash(record(card), "picture"));
  if (imageHash) {
    data.image_hash = imageHash;
    delete data.picture;
    delete data.image_url;
    delete data.image_crops;
  }
  if (videoId) {
    if (!video) data = asVideoPost(data);
    data.video_id = videoId;
    // The captions of the former one.
    delete data.caption_ids;
  }
  const instagram = metaId(story.instagram_user_id) ?? metaId(creative.instagram_user_id);
  const asTaken: Partial<Record<(typeof KEPT_SPECS)[number], (value: unknown) => unknown>> = {
    adlabels: (labels) => Array.isArray(labels) && labels.map((label) => ({ id: record(label).id })),
    degrees_of_freedom_spec: keptEnhancements,
    contextual_multi_ads: (value) => (record(value).enroll_status ? { enroll_status: record(value).enroll_status } : value),
  };
  const kept = [...KEPT_VALUES.map((key): [string, unknown] => [key, creative[key]]), ...KEPT_SPECS.map((key): [string, unknown] => [key, asTaken[key] ? asTaken[key](creative[key]) : creative[key]])];
  return {
    object_story_spec: { page_id: story.page_id, ...(instagram && { instagram_user_id: instagram }), [video || videoId ? "video_data" : "link_data"]: data },
    ...Object.fromEntries(kept.filter(([, value]) => filled(value))),
  };
}

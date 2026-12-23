import { describe, expect, it } from "vitest";
import { adShape, type AdValues, buttonsFor, hasRetiredEnhancements, planContent, rebuiltCreative } from "./ad-content";
import type { RawCreative } from "./ad-edit-text";

const LINK = "https://sklep.example/zima";
const story = (data: object, more: object = {}) => ({ page_id: "5001", instagram_user_id: "178", ...data, ...more });
const image: RawCreative = {
  id: "171",
  name: "Zima 2026-11-01",
  url_tags: "utm_source=meta",
  object_story_spec: story({ link_data: { message: "Tekst", name: "Nagłówek", description: "Opis", link: LINK, caption: "sklep.example", picture: "https://scontent.fbcdn.net/a.jpg?oe=1", image_hash: "a".repeat(32), image_crops: { "100x100": [[0, 0], [9, 9]] }, attachment_style: "link", call_to_action: { type: "SHOP_NOW", value: { link: LINK } } } }),
  degrees_of_freedom_spec: { creative_features_spec: { standard_enhancements: { enroll_status: "OPT_IN" }, image_touchups: { enroll_status: "OPT_OUT", action_metadata: { type: "MANUAL" } } } },
  contextual_multi_ads: { enroll_status: "OPT_OUT", eligibility: ["x"] },
};
const lead: RawCreative = { id: "172", object_story_spec: story({ link_data: { message: "Tekst", name: "Nagłówek", link: "http://fb.me/", image_hash: "b".repeat(32), call_to_action: { type: "SIGN_UP", value: { link: "http://fb.me/", lead_gen_form_id: "6001" } } } }) };
const video: RawCreative = { id: "173", object_story_spec: story({ video_data: { message: "Film", title: "Tytuł", video_id: "900", image_url: "https://scontent.fbcdn.net/p.jpg", image_hash: "c".repeat(32), call_to_action: { type: "LEARN_MORE", value: { link: LINK } } } }) };
const card = (name: string) => ({ name, link: LINK, image_hash: "d".repeat(32), picture: "https://scontent.fbcdn.net/c.jpg" });
const carousel: RawCreative = { id: "174", object_story_spec: story({ link_data: { message: "Karty", link: LINK, child_attachments: [card("A"), card("B")], multi_share_optimized: true, call_to_action: { type: "SHOP_NOW", value: { link: LINK } } } }) };
const editable = (creative: RawCreative | null, source?: "native" | "zernio") => {
  const { kind, fixed, can } = adShape(creative, source);
  return [kind ?? fixed, Object.entries(can).filter(([, may]) => may).map(([part]) => part).join(" ")];
};
const change = (creative: RawCreative, data: object) => {
  const spec = creative.object_story_spec as Record<string, object>;
  const key = "video_data" in spec ? "video_data" : "link_data";
  return { ...creative, object_story_spec: { ...spec, [key]: { ...spec[key], ...data } } };
};

describe("adShape: what of an ad may change", () => {
  it("offers what each kind of ad really shows", () => {
    expect(editable(image)).toEqual(["image", "text headline description button link picture video"]);
    // The button of a lead ad opens its form: Meta takes no other link there.
    expect(editable(lead)).toEqual(["image", "text headline description button form picture video"]);
    expect(editable(video)).toEqual(["video", "text headline description button link picture video"]);
    expect(editable(carousel)).toEqual(["carousel", "text"]);
    expect(adShape(lead).values).toEqual({ text: "Tekst", headline: "Nagłówek", description: null, button: "SIGN_UP", link: "http://fb.me/", form: "6001" });
    expect(adShape(video).values).toMatchObject({ headline: "Tytuł", link: LINK });
  });

  it("offers only the name of an ad it could not rebuild, and says why", () => {
    const only = (creative: RawCreative | null, why: string) => expect(editable(creative)).toEqual([why, ""]);
    only({ id: "1", effective_object_story_id: "5001_9" }, "post");
    only({ ...image, object_story_id: "5001_9" }, "post");
    only({ id: "1", source_instagram_media_id: "17" }, "post");
    only({ ...image, asset_feed_spec: { bodies: [{ text: "A" }, { text: "B" }] } }, "dynamic");
    only({ ...image, product_set_id: "88" }, "dynamic");
    only({ ...image, template_url: "https://sklep.example/{{product.id}}" }, "dynamic");
    // Meta gives these and does not say it takes them back: an edit would lose them.
    only({ ...image, link_destination_display_url: "sklep.example/zima" }, "unknown");
    only({ ...image, generative_asset_spec: { images: [{ hash: "a" }] } }, "unknown");
    only({ id: "1", object_story_spec: story({ template_data: { message: "{{product.name}}" } }) }, "dynamic");
    only({ id: "1", object_story_spec: story({ photo_data: { image_hash: "a" } }) }, "unknown");
    only(change(image, { brand_new_part: 1 }), "unknown");
    only({ ...image, object_story_spec: { ...(image.object_story_spec as object), video_data: { video_id: "1" } } }, "unknown");
    only(null, "unknown");
  });

  it("offers a video in place of a picture only when nothing of the ad would get lost, and through Zernio only another video", () => {
    const may = (creative: RawCreative, source?: "native" | "zernio") => (["picture", "video"] as const).filter((part) => adShape(creative, source).can[part]);
    expect(may(change(image, { page_welcome_message: "Cześć" }))).toEqual(["picture"]);
    expect(may(change(image, { call_to_action: undefined }))).toEqual(["picture"]);
    expect(may({ ...video, platform_customizations: { instagram: { video_id: "1" } } })).toEqual([]);
    expect(may(image, "zernio")).toEqual(["picture"]);
    expect(may(video, "zernio")).toEqual(["video"]);
  });

  it("keeps the button of an ad that starts a chat, and the picture of one with pictures per placement", () => {
    const chat = change(image, { call_to_action: { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } } });
    expect(editable(chat)).toEqual(["image", "text headline description picture"]);
    expect(editable({ ...image, platform_customizations: { instagram: { image_url: "x" } } })[1]).not.toContain("picture");
    // A button Meta takes but the form has no name for can stay.
    expect(buttonsFor(adShape(change(image, { call_to_action: { type: "BOOK_NOW", value: { link: LINK } } })))[0]).toBe("BOOK_NOW");
    expect(buttonsFor(adShape(lead))).not.toContain("SHOP_NOW");
  });
});

describe("rebuiltCreative: the ad's own creative with the member's changes", () => {
  const dataOf = (creative: Record<string, unknown>, key = "link_data") => (creative.object_story_spec as Record<string, Record<string, unknown>>)[key];

  it("changes only what was asked and carries the rest, without what Meta does not take back", () => {
    const built = rebuiltCreative(image, { text: "Nowy" });
    const { picture, ...kept } = dataOf(image);
    expect(picture).toBeDefined();
    expect(built).toEqual({
      object_story_spec: { page_id: "5001", instagram_user_id: "178", link_data: { ...kept, message: "Nowy" } },
      url_tags: "utm_source=meta",
      degrees_of_freedom_spec: { creative_features_spec: { image_touchups: { enroll_status: "OPT_OUT" } } },
      contextual_multi_ads: { enroll_status: "OPT_OUT" },
    });
    // The read creative stays as it was.
    expect(dataOf(image).message).toBe("Tekst");
  });

  it("moves the link and the button's link together and drops the shown address of another site", () => {
    const other = "https://nowy.example/oferta";
    expect(dataOf(rebuiltCreative(image, { link: other, button: "LEARN_MORE", description: null }))).toMatchObject({ link: other, call_to_action: { type: "LEARN_MORE", value: { link: other } } });
    expect(dataOf(rebuiltCreative(image, { link: other, description: null }))).not.toHaveProperty("caption");
    expect(dataOf(rebuiltCreative(image, { link: other, description: null }))).not.toHaveProperty("description");
    expect(dataOf(rebuiltCreative(image, { link: `${LINK}/2` })).caption).toBe("sklep.example");
    const bare = change(image, { call_to_action: undefined });
    expect(dataOf(rebuiltCreative(bare, { button: "SIGN_UP" })).call_to_action).toEqual({ type: "SIGN_UP", value: { link: LINK } });
  });

  it("drops the button's shown address with the old site, also for a video", () => {
    const captioned = (creative: RawCreative) => change(creative, { call_to_action: { type: "LEARN_MORE", value: { link: LINK, link_caption: "sklep.example" } } });
    const buttonOf = (creative: Record<string, unknown>, key?: string) => dataOf(creative, key).call_to_action;
    const other = "https://nowy.example/";
    expect(buttonOf(rebuiltCreative(captioned(video), { link: other }), "video_data")).toEqual({ type: "LEARN_MORE", value: { link: other } });
    expect(buttonOf(rebuiltCreative(captioned(image), { link: other }))).toEqual({ type: "LEARN_MORE", value: { link: other } });
    expect(buttonOf(rebuiltCreative(captioned(video), { link: `${LINK}/2` }), "video_data")).toEqual({ type: "LEARN_MORE", value: { link: `${LINK}/2`, link_caption: "sklep.example" } });
  });

  it("carries the settings the form does not show, labels by their ids, and knows when Meta's retired bundle goes", () => {
    const settings = { threads_user_id: "555", referral_id: "77", page_welcome_message: "Cześć", wamo_whatsapp_identity_spec: { whatsapp_phone_number: "+48600100200" } };
    const built = rebuiltCreative({ ...image, ...settings, enable_direct_install: false, adlabels: [{ id: "31", name: "Zima", account: { id: "act_1" } }] }, { text: "Nowy" });
    expect(built).toMatchObject({ ...settings, adlabels: [{ id: "31" }] });
    expect(built).not.toHaveProperty("enable_direct_install");
    expect(hasRetiredEnhancements(image)).toBe(true);
    expect(hasRetiredEnhancements(lead)).toBe(false);
    expect(hasRetiredEnhancements({ ...image, degrees_of_freedom_spec: { creative_features_spec: { standard_enhancements: { enroll_status: "OPT_OUT" } } } })).toBe(false);
  });

  it("puts in the new picture without the old one's crop, and another form without touching the link", () => {
    const pictured = dataOf(rebuiltCreative(image, { picture: "x" }, "e".repeat(32)));
    expect(pictured.image_hash).toBe("e".repeat(32));
    expect(pictured).not.toHaveProperty("image_crops");
    expect(dataOf(rebuiltCreative(lead, { form: { id: "6002", name: "Nowy" } }))).toMatchObject({ link: "http://fb.me/", call_to_action: { type: "SIGN_UP", value: { link: "http://fb.me/", lead_gen_form_id: "6002" } } });
  });

  it("edits a video's own fields and a carousel's text, cards and all else as they were", () => {
    const film = dataOf(rebuiltCreative(video, { text: "Nowy film", headline: "Nowy", description: "Dodany", link: `${LINK}/2` }), "video_data");
    expect(film).toEqual({ message: "Nowy film", title: "Nowy", link_description: "Dodany", video_id: "900", image_hash: "c".repeat(32), call_to_action: { type: "LEARN_MORE", value: { link: `${LINK}/2` } } });
    const cards = dataOf(rebuiltCreative(carousel, { text: "Nowe" }));
    expect(cards).toMatchObject({ message: "Nowe", multi_share_optimized: true, child_attachments: [{ name: "A", link: LINK, image_hash: "d".repeat(32) }, { name: "B" }] });
    expect(JSON.stringify(cards)).not.toContain("fbcdn");
  });

  it("puts another video and its cover into a video ad, and leaves the captions of the former one out", () => {
    const captioned = change(video, { caption_ids: ["31"], image_url: "https://scontent.fbcdn.net/p.jpg", image_hash: undefined });
    const film = dataOf(rebuiltCreative(captioned, { video: "v", picture: "p" }, "e".repeat(32), "901"), "video_data");
    expect(film).toEqual({ message: "Film", title: "Tytuł", video_id: "901", image_hash: "e".repeat(32), call_to_action: { type: "LEARN_MORE", value: { link: LINK } } });
    expect(dataOf(rebuiltCreative(video, { picture: "p" }, "e".repeat(32)), "video_data")).toMatchObject({ video_id: "900", image_hash: "e".repeat(32) });
  });

  it("makes a video ad of one with a picture: the same words, and the link in the button", () => {
    const built = rebuiltCreative(change(image, { description: "Opis" }), { text: "Nowy", video: "v", picture: "p" }, "e".repeat(32), "901");
    expect(built).toMatchObject({ url_tags: "utm_source=meta", object_story_spec: { page_id: "5001", instagram_user_id: "178" } });
    expect(built.object_story_spec).not.toHaveProperty("link_data");
    expect(dataOf(built, "video_data")).toEqual({ message: "Nowy", title: "Nagłówek", link_description: "Opis", video_id: "901", image_hash: "e".repeat(32), call_to_action: { type: "SHOP_NOW", value: { link: LINK, link_caption: "sklep.example" } } });
    expect(dataOf(rebuiltCreative(lead, { video: "v", picture: "p" }, "e".repeat(32), "901"), "video_data").call_to_action).toEqual({ type: "SIGN_UP", value: { link: "http://fb.me/", lead_gen_form_id: "6001" } });
  });

  it("keeps a picture Meta gave only an address of, and the Instagram account given outside the story", () => {
    const unhashed = change({ ...image, instagram_user_id: "179", object_story_spec: { ...(image.object_story_spec as object), instagram_user_id: undefined } }, { image_hash: undefined });
    const built = rebuiltCreative(unhashed, { text: "Nowy" });
    expect(dataOf(built).picture).toContain("fbcdn");
    expect(built.object_story_spec).toMatchObject({ instagram_user_id: "179" });
  });
});

describe("planContent", () => {
  const forms = [{ id: "6001", name: "Zimowy" }, { id: "6002", name: "Wiosenny" }];
  const plan = (creative: RawCreative, change: Partial<AdValues>, source: "native" | "zernio" = "native") => planContent({ name: "Reklama", creative }, { name: "Reklama", ...adShape(creative).values, picture: null, video: null, ...change }, forms, source);
  const own = "4f1c0b6e-8d4a-4f6e-9a51-2b3c4d5e6f70";

  it("records both sides of what changed, with the creative only when what the ad shows changed", () => {
    expect(plan(image, { name: " Nowa " })).toEqual({ before: { name: "Reklama" }, after: { name: "Nowa" } });
    expect(plan(image, { text: "Nowy\r\ntekst", description: null })).toEqual({ before: { text: "Tekst", description: "Opis", creative: image }, after: { text: "Nowy\ntekst", description: null } });
    expect(plan(lead, { form: "6002" })).toMatchObject({ before: { form: { id: "6001", name: "Zimowy" } }, after: { form: { id: "6002", name: "Wiosenny" } } });
  });

  it.each([
    [image, {}, "nothing_changed"],
    // Line ends and spaces around a text are not a change.
    [change(image, { message: "A\r\nB " }), { text: "A\nB" }, "nothing_changed"],
    [image, { name: " " }, "name_invalid"],
    [image, { text: " " }, "text_required"],
    [image, { headline: null }, "headline_required"],
    [image, { link: "http://sklep.example" }, "link_invalid"],
    [image, { button: "CALL_NOW" }, "invalid"],
    [image, { text: "x".repeat(3001) }, "invalid"],
    [lead, { link: LINK }, "invalid"],
    [lead, { button: "SHOP_NOW" }, "invalid"],
    [lead, { form: "7777" }, "form_gone"],
    // Meta wants a cover next to a video.
    [video, { video: "4f1c0b6e-8d4a-4f6e-9a51-2b3c4d5e6f70" }, "invalid"],
    [carousel, { video: "4f1c0b6e-8d4a-4f6e-9a51-2b3c4d5e6f70", picture: "4f1c0b6e-8d4a-4f6e-9a51-2b3c4d5e6f70" }, "invalid"],
    [carousel, { headline: "Nowy" }, "invalid"],
  ] as [RawCreative, Partial<AdValues>, string][])("refuses what cannot be written (%#)", (creative, change, error) => {
    expect(plan(creative, change)).toEqual({ error });
  });

  it("does not send Zernio the full set that would build the ad from nothing", () => {
    const all = { text: "a", headline: "b", button: "SIGN_UP", link: `${LINK}/2`, picture: own };
    expect(plan(video, { ...all, picture: null, video: own }, "zernio")).toEqual({ error: "edit_in_two" });
    expect(plan(video, { video: own }, "zernio")).toEqual({ before: { creative: video }, after: { video: own } });
    expect(plan(image, { video: own, picture: null }, "zernio")).toEqual({ error: "invalid" });
    expect(plan(image, all, "zernio")).toEqual({ error: "edit_in_two" });
    expect(plan(image, all)).toMatchObject({ after: { text: "a" } });
    expect(plan(image, { ...all, link: LINK }, "zernio")).toMatchObject({ after: { text: "a" } });
  });
});

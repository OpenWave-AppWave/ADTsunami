import { describe, expect, it } from "vitest";
import { adStatus, humaniseCta, MAX_TEXT, parseGraphCreative, parseZernioCreative, parseZernioMedia, previewSrc, storedCreative, withZernioMedia, zernioPreviewHtml } from "./ad-preview";

const CDN = "https://scontent.xx.fbcdn.net/v/t45";

describe("parseGraphCreative", () => {
  it("reads an image ad from object_story_spec.link_data", () => {
    const read = parseGraphCreative({
      id: "1",
      effective_status: "ACTIVE",
      creative: {
        id: "9",
        image_url: `${CDN}/main.jpg`,
        thumbnail_url: `${CDN}/thumb.jpg`,
        object_story_spec: {
          page_id: "5001",
          link_data: { message: "Primary text", name: "Headline", description: "Desc", link: "https://shop.example/a", call_to_action: { type: "LEARN_MORE", value: { link: "https://shop.example/a" } } },
        },
      },
    });
    expect(read).toEqual({
      status: "active",
      creative: { format: "image", title: "Headline", body: "Primary text", description: "Desc", cta: "LEARN_MORE", linkUrl: "https://shop.example/a", pageId: "5001", leadFormId: null, cards: [], videoId: null, bodies: [], titles: [] },
      media: [`${CDN}/main.jpg`],
      videoUrl: null,
    });
  });

  it("finds the forms its cards and its variants open", () => {
    const button = (id: string) => ({ type: "SIGN_UP", value: { lead_gen_form_id: id } });
    const of = (creative: object) => {
      const { leadFormId, otherFormIds } = parseGraphCreative({ effective_status: "ACTIVE", creative: { id: "9", ...creative } })!.creative;
      return [leadFormId, otherFormIds];
    };
    const cards = (...ids: string[]) => ({ object_story_spec: { page_id: "5001", link_data: { message: "x", child_attachments: ids.map((id) => ({ name: id, call_to_action: button(id) })) } } });
    expect(of(cards("3001", "3001"))).toEqual(["3001", undefined]);
    expect(of(cards("3001", "3002"))).toEqual(["3001", ["3002"]]);
    expect(of({ asset_feed_spec: { call_to_actions: [button("3003"), button("3004")] } })).toEqual(["3003", ["3004"]]);
  });

  it("reads a carousel's cards with their images in order", () => {
    const read = parseGraphCreative({
      effective_status: "CAMPAIGN_PAUSED",
      creative: {
        object_story_spec: {
          link_data: {
            message: "Body",
            child_attachments: [
              { name: "Card 1", description: "One", link: "https://shop.example/1", picture: `${CDN}/1.jpg` },
              { name: "Card 2", link: "javascript:alert(1)", picture: `${CDN}/2.jpg` },
            ],
          },
        },
      },
    });
    expect(read?.status).toBe("paused");
    expect(read?.creative.format).toBe("carousel");
    expect(read?.creative.cards).toEqual([
      { title: "Card 1", body: "One", linkUrl: "https://shop.example/1" },
      { title: "Card 2", body: null, linkUrl: null },
    ]);
    expect(read?.media).toEqual([null, `${CDN}/1.jpg`, `${CDN}/2.jpg`]);
  });

  it("reads a video ad with its poster and video id", () => {
    const read = parseGraphCreative({
      effective_status: "PENDING_REVIEW",
      creative: { video_id: "777", thumbnail_url: `${CDN}/t.jpg`, object_story_spec: { video_data: { message: "Watch", title: "Film", image_url: `${CDN}/poster.jpg`, video_id: "777", call_to_action: { type: "sign_up" } } } },
    });
    expect(read?.status).toBe("in_review");
    expect(read?.creative).toMatchObject({ format: "video", body: "Watch", title: "Film", cta: "SIGN_UP", videoId: "777" });
    expect(read?.media).toEqual([`${CDN}/poster.jpg`]);
  });

  it("reads an asset feed (dynamic) ad with its variants, capped and without duplicates", () => {
    const read = parseGraphCreative({
      creative: {
        asset_feed_spec: {
          bodies: [{ text: "A" }, { text: "B" }, { text: "A" }, ...Array.from({ length: 20 }, (_, i) => ({ text: `V${i}` }))],
          titles: [{ text: "T1" }, { text: "T2" }],
          images: [{ url: `${CDN}/a.jpg` }, { url: `${CDN}/b.jpg` }],
          call_to_action_types: ["SHOP_NOW"],
          link_urls: [{ website_url: "https://shop.example" }],
        },
      },
    });
    expect(read?.creative.format).toBe("dynamic");
    expect(read?.creative.bodies).toHaveLength(10);
    expect(read?.creative.bodies.slice(0, 3)).toEqual(["A", "B", "V0"]);
    expect(read?.creative).toMatchObject({ body: "A", title: "T1", cta: "SHOP_NOW", linkUrl: "https://shop.example/" });
    expect(read?.media).toEqual([`${CDN}/a.jpg`]);
  });

  it("drops malformed fields instead of the ad, caps texts and keeps no NUL", () => {
    const read = parseGraphCreative({ effective_status: 42, creative: { body: `x\0${"y".repeat(MAX_TEXT + 10)}`, title: { nested: true }, video_id: "not-an-id", object_story_spec: "oops" } });
    expect(read?.status).toBe("other");
    expect(read?.creative.body).toHaveLength(MAX_TEXT);
    expect(read?.creative.body?.includes("\0")).toBe(false);
    expect(read?.creative).toMatchObject({ title: null, videoId: null, format: "unknown" });
    expect(parseGraphCreative("nope")).toBeNull();
  });
});

// A Meta ad as Zernio answers `GET /v2/ads/{id}?include=details` (live API, December 2026; ids shortened).
const ZERNIO_SAMPLE = {
  id: "6650a1b2c3d4e5f6a7b8c9d0",
  name: "Zima -30% karuzela",
  platform: "facebook",
  status: "active",
  platformStatus: "ACTIVE",
  configuredStatus: "ACTIVE",
  reviewStatus: "approved",
  platformAdId: "120210000000000002",
  platformAdSetId: "120210000000000001",
  adSetName: "Polska 25-45",
  platformCampaignId: "120210000000000000",
  campaignName: "Zimowa wyprzedaż",
  platformAdAccountId: "act_2001",
  accountId: "6650a0f1c2d3e4f5a6b7c8bb",
  creativeType: "carousel",
  platformCreativeType: "SHARE",
  thumbnailUrl: `${CDN}/thumb.jpg`,
  details: {
    creative: {
      body: "Zimowa wyprzedaż: -30% na wszystko.",
      bodies: [],
      headline: "Zima -30%",
      description: "Tylko do niedzieli",
      callToAction: "SHOP_NOW",
      linkUrl: "https://sklep.example/zima",
      imageUrl: `${CDN}/main.jpg`,
      thumbnailUrl: `${CDN}/thumb.jpg`,
      videoId: null,
      videoUrl: null,
      mediaUrls: [`${CDN}/c1.jpg`, `${CDN}/c2.jpg`, `${CDN}/c3.jpg`],
      assetFeed: { images: [], videos: [] },
      pageId: "104000000000001",
      leadGenFormId: "1180652241095191",
      instagramPermalinkUrl: "https://www.instagram.com/p/abc/",
    },
    targeting: { geo_locations: { countries: ["PL"] } },
  },
};

describe("parseZernioCreative", () => {
  it("reads the real Zernio sample", () => {
    expect(parseZernioCreative(ZERNIO_SAMPLE)).toEqual({
      status: "active",
      creative: {
        format: "carousel",
        title: "Zima -30%",
        body: "Zimowa wyprzedaż: -30% na wszystko.",
        description: "Tylko do niedzieli",
        cta: "SHOP_NOW",
        linkUrl: "https://sklep.example/zima",
        pageId: "104000000000001",
        leadFormId: "1180652241095191",
        cards: [
          { title: null, body: null, linkUrl: null },
          { title: null, body: null, linkUrl: null },
          { title: null, body: null, linkUrl: null },
        ],
        videoId: null,
        bodies: [],
        titles: [],
      },
      media: [`${CDN}/main.jpg`, `${CDN}/c1.jpg`, `${CDN}/c2.jpg`, `${CDN}/c3.jpg`],
      videoUrl: null,
    });
  });

  it("reads a video and asset feed variants given as objects or strings", () => {
    const read = parseZernioCreative({
      platformStatus: "DISAPPROVED",
      creativeType: "video",
      details: { creative: { bodies: [{ text: "One" }, "Two"], callToAction: { type: "book_travel" }, videoId: 555, videoUrl: "https://video.fbcdn.net/v.mp4", thumbnailUrl: `${CDN}/poster.jpg` } },
    });
    expect(read?.status).toBe("rejected");
    expect(read?.creative).toMatchObject({ format: "dynamic", body: "One", bodies: ["One", "Two"], cta: "BOOK_TRAVEL", videoId: "555" });
    expect(read?.videoUrl).toBe("https://video.fbcdn.net/v.mp4");
  });

  it("works without details (every field optional)", () => {
    expect(parseZernioCreative({ status: "paused", thumbnailUrl: `${CDN}/t.jpg` })).toMatchObject({ status: "paused", creative: { format: "image", body: null }, media: [`${CDN}/t.jpg`] });
    expect(parseZernioCreative(null)).toBeNull();
  });
});

describe("Zernio media and previews", () => {
  it("orders carousel cards by index and takes the video's poster as the main image", () => {
    expect(
      parseZernioMedia({
        media: [
          { type: "image", url: `${CDN}/c2.jpg`, index: 1 },
          { type: "image", url: `${CDN}/c1.jpg`, index: 0 },
        ],
      }),
    ).toEqual({ main: `${CDN}/c1.jpg`, cards: [`${CDN}/c1.jpg`, `${CDN}/c2.jpg`], videoUrl: null, videoId: null });
    expect(parseZernioMedia({ media: [{ type: "video", url: "https://video.fbcdn.net/v.mp4", thumbnailUrl: `${CDN}/p.jpg`, videoId: "1200000000000001" }] })).toEqual({
      main: `${CDN}/p.jpg`,
      cards: [],
      videoUrl: "https://video.fbcdn.net/v.mp4",
      videoId: "1200000000000001",
    });
  });

  it("lets the live media decide the format and the images", () => {
    const read = parseZernioCreative({ creativeType: "image", details: { creative: { body: "B", imageUrl: `${CDN}/stale.jpg` } } });
    const media = parseZernioMedia({ media: [{ type: "video", url: "https://video.fbcdn.net/v.mp4", thumbnailUrl: `${CDN}/p.jpg`, videoId: "77" }] });
    expect(read && withZernioMedia(read, media)).toMatchObject({ creative: { format: "video", videoId: "77" }, media: [`${CDN}/p.jpg`], videoUrl: "https://video.fbcdn.net/v.mp4" });
  });

  it("finds the iframe of the asked format", () => {
    const body = { previews: [{ format: "INSTAGRAM_STORY", html: '<iframe src="https://business.facebook.com/ads/api/preview_iframe.php?d=AQ&amp;t=1"></iframe>' }] };
    expect(previewSrc(zernioPreviewHtml(body, "INSTAGRAM_STORY"))).toBe("https://business.facebook.com/ads/api/preview_iframe.php?d=AQ&t=1");
  });
});

describe("previewSrc", () => {
  it("accepts only Meta's preview iframe address", () => {
    expect(previewSrc('<iframe src="https://www.facebook.com/ads/api/preview_iframe.php?d=x&amp;t=y" width="540"></iframe>')).toBe("https://www.facebook.com/ads/api/preview_iframe.php?d=x&t=y");
    expect(previewSrc('<iframe src="https://business.facebook.com/ads/api/preview_iframe.php?d=x&amp;t=y"></iframe>')).toBe("https://business.facebook.com/ads/api/preview_iframe.php?d=x&t=y");
    for (const html of [
      '<iframe src="https://evil.example/ads/api/preview_iframe.php?d=x"></iframe>',
      '<iframe src="http://www.facebook.com/ads/api/preview_iframe.php?d=x"></iframe>',
      '<iframe src="https://www.facebook.com/login.php"></iframe>',
      '<iframe src="https://www.facebook.com.evil.example/ads/api/preview_iframe.php"></iframe>',
      '<iframe src="https://evil.facebook.com/ads/api/preview_iframe.php?d=x"></iframe>',
      '<iframe src="https://business.facebook.com/login.php"></iframe>',
      '<iframe src="javascript:alert(1)"></iframe>',
      "no iframe",
    ]) {
      expect(previewSrc(html), html).toBeNull();
    }
    expect(previewSrc(null)).toBeNull();
  });
});

describe("helpers", () => {
  it("maps statuses in any case", () => {
    expect(adStatus("active")).toBe("active");
    expect(adStatus("ADSET_PAUSED")).toBe("paused");
    expect(adStatus("in process")).toBe("in_review");
    expect(adStatus("ARCHIVED")).toBe("other");
    expect(adStatus(undefined)).toBe("other");
  });

  it("humanises unknown CTA codes", () => {
    expect(humaniseCta("BOOK_NOW")).toBe("Book now");
  });

  it("re-validates stored creatives", () => {
    expect(storedCreative(null)).toBeNull();
    expect(storedCreative({ format: "weird", linkUrl: "javascript:x", cards: [{ title: 1 }], bodies: ["a", 2] })).toMatchObject({ format: "unknown", linkUrl: null, cards: [{ title: null, body: null, linkUrl: null }], bodies: ["a"] });
  });
});

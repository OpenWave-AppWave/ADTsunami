import { describe, expect, it } from "vitest";
import { isLongRunning, leftLibrary, libraryQuery, libraryRow, looksLikeLink, orderAds, pageOfLink, runningDays } from "./ad-library-rows";

const row = (more: object = {}) => ({
  id: "1287654321098765",
  page_id: "100000000000001",
  page_name: "Caffe Nord",
  ad_delivery_start_time: "2026-11-18",
  ad_creative_bodies: ["Pull a better shot at home."],
  ad_creative_link_titles: ["Espresso"],
  ad_snapshot_url: "https://www.facebook.com/ads/archive/render_ad/?id=1287654321098765&access_token=EAAsecret",
  media: [{ type: "image", url: "https://scontent.xx.fbcdn.net/a.jpg?oe=6B0808D0" }],
  destination_urls: ["https://www.caffe.example/shop?utm_source=facebook&fbclid=abc", "https://wa.me/48123123123"],
  publisher_platforms: ["FACEBOOK", "instagram"],
  languages: ["en"],
  eu_total_reach: 18400,
  ...more,
});

describe("libraryRow", () => {
  it("keeps the texts, only the hosts of the links, and never Meta's address with a token", () => {
    const read = libraryRow(row());
    expect(read).toEqual({
      id: "1287654321098765",
      pageId: "100000000000001",
      pageName: "Caffe Nord",
      content: { bodies: ["Pull a better shot at home."], titles: ["Espresso"], captions: [], descriptions: [], hosts: ["caffe.example", "wa.me"], platforms: ["facebook", "instagram"], languages: ["en"], kind: "image" },
      startedOn: "2026-11-18",
      stopsOn: null,
      euReach: 18400,
      picture: "https://scontent.xx.fbcdn.net/a.jpg?oe=6B0808D0",
    });
    expect(JSON.stringify(read)).not.toMatch(/token|fbclid/);
  });

  it("tells what the ad shows, and that nobody knows when Meta did not render it", () => {
    const kind = (media: unknown) => libraryRow(row({ media }))?.content.kind;
    expect(kind([{ type: "video", url: "https://video.fbcdn.net/v.mp4", thumbnail_url: "https://scontent.fbcdn.net/t.jpg" }])).toBe("video");
    expect(kind([{ type: "image", url: "https://a.fbcdn.net/1" }, { type: "image", url: "https://a.fbcdn.net/2" }])).toBe("carousel");
    expect(kind([])).toBe("text");
    expect(kind(null)).toBeNull();
    expect(kind(undefined)).toBeNull();
    // A film is never taken for a picture; one without a cover has none.
    expect(libraryRow(row({ media: [{ type: "video", url: "https://video.fbcdn.net/v.mp4" }] }))?.picture).toBeNull();
  });

  it("leaves out a strange part, never the ad", () => {
    const strange = libraryRow(
      row({ page_name: 7, ad_delivery_start_time: "2026-02-31", ad_delivery_stop_time: "2026-12-01T10:00:00+0000", ad_creative_bodies: [null, "  ", "a\0b", { x: 1 }, "a\0b"], ad_creative_link_titles: "one", media: ["x", null], destination_urls: ["javascript:alert(1)", "not an address", 5], publisher_platforms: ["<b>"], eu_total_reach: "many" }),
    );
    expect(strange).toMatchObject({ pageName: "100000000000001", startedOn: null, stopsOn: "2026-12-01", euReach: null, picture: null, content: { bodies: ["ab"], titles: [], hosts: [], platforms: [] } });
    expect(libraryRow({ id: "1", page_id: "2" })).toMatchObject({ id: "1", pageId: "2", startedOn: null });
  });

  it("takes no ad without the ids everything hangs on", () => {
    for (const value of [null, "x", {}, row({ id: "../1" }), row({ page_id: undefined }), row({ id: "1 or 1" })]) expect(libraryRow(value)).toBeNull();
  });

  it("limits what a stranger may fill the database with", () => {
    const long = libraryRow(row({ ad_creative_bodies: Array.from({ length: 500 }, (_, i) => `${i}${"x".repeat(100_000)}`), destination_urls: Array.from({ length: 500 }, (_, i) => `https://h${i}.example`) }));
    expect(long?.content.bodies).toHaveLength(10);
    expect(long?.content.bodies[0]).toHaveLength(5000);
    expect(long?.content.hosts).toHaveLength(10);
  });
});

it("reads the Page of a pasted link of the library and of nothing else", () => {
  expect(pageOfLink("https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=PL&view_all_page_id=123456&search_type=page")).toBe("123456");
  expect(pageOfLink(" facebook.com/ads/library?view_all_page_id=77 ")).toBe("77");
  for (const other of ["https://www.facebook.com/ads/library/?id=5", "https://facebook.com.evil.example/ads/library/?view_all_page_id=1", "https://www.facebook.com/firma", "https://www.facebook.com/ads/library/?view_all_page_id=1%20or%201", "ogród", ""]) expect(pageOfLink(other), other).toBeNull();
  expect(["https://x.example", "facebook.com/firma", "ogród na lato", "sklep.pl promocja"].map(looksLikeLink)).toEqual([true, true, false, false]);
});

it("falls back to the default for whatever the address says wrongly", () => {
  expect(libraryQuery.parse({ q: " kawa ", country: "US", status: "x", media: ["image"], language: "polski", page: "1;2" })).toEqual({ q: "kawa", page: null, country: "PL", status: "active", media: "all", language: "" });
});

it("counts days until today only for an ad that still runs, and does not guess an end", () => {
  const today = "2026-12-26";
  expect(runningDays({ startedOn: "2026-11-26", stoppedOn: null, active: true }, today)).toBe(30);
  expect(runningDays({ startedOn: "2026-11-26", stoppedOn: "2026-12-01", active: false }, today)).toBe(5);
  expect(runningDays({ startedOn: "2026-11-26", stoppedOn: null, active: false }, today)).toBeNull();
  // Scheduled: not running for minus three days.
  expect(runningDays({ startedOn: "2026-12-29", stoppedOn: null, active: true }, today)).toBe(0);
  expect([30, 31].map((days) => isLongRunning({ active: true, days }))).toEqual([false, true]);
});

it("knows when Meta no longer shows an ad: a year after it ran, not after it began", () => {
  const today = "2026-12-26";
  expect(leftLibrary({ active: true, stoppedOn: null, lastSeenOn: "2026-12-20" }, today)).toBe(false);
  expect(leftLibrary({ active: false, stoppedOn: "2025-12-01", lastSeenOn: "2026-06-01" }, today)).toBe(true);
  expect(leftLibrary({ active: true, stoppedOn: null, lastSeenOn: "2025-12-01" }, today)).toBe(true);
});

it("puts what nobody knows last in every order", () => {
  const ads = [
    { id: "a", days: null, euReach: 900, startedOn: null },
    { id: "b", days: 3, euReach: null, startedOn: "2026-12-23" },
    { id: "c", days: 90, euReach: 10, startedOn: "2026-09-27" },
  ];
  const ids = (order: Parameters<typeof orderAds>[1]) => orderAds(ads, order).map((ad) => ad.id).join("");
  expect([ids("longest"), ids("reach"), ids("newest")]).toEqual(["cba", "acb", "bca"]);
});

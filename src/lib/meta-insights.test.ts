import { describe, expect, it } from "vitest";
import { MIXED, addPeriodRows, parseBreakdownRows, parseInsightRows, periodRow } from "./meta-insights";

const base = { campaign_id: "120001", campaign_name: "Black Friday", adset_id: "120002", adset_name: "Women 25-44", ad_id: "120003", ad_name: "Carousel", spend: "12.345678", impressions: "1500", clicks: "40", date_start: "2026-12-01" };

describe("parseInsightRows", () => {
  it("reads spend, counts, the result count and its type, link clicks, landing page views, video plays and ThruPlays", () => {
    const [row] =
      parseInsightRows([
        {
          ...base,
          objective: "OUTCOME_LEADS",
          results: [{ indicator: "actions:lead", values: [{ value: "5", attribution_windows: ["default"] }] }],
          inline_link_clicks: "31",
          actions: [
            { action_type: "link_click", value: "31" },
            { action_type: "landing_page_view", value: "22" },
            { action_type: "video_view", value: 450 },
          ],
          video_thruplay_watched_actions: [{ action_type: "video_view", value: "120" }],
        },
      ]) ?? [];
    expect(row).toEqual({
      adId: "120003",
      adName: "Carousel",
      adsetId: "120002",
      adsetName: "Women 25-44",
      campaignId: "120001",
      campaignName: "Black Friday",
      objective: "OUTCOME_LEADS",
      day: "2026-12-01",
      spend: "12.345678",
      impressions: BigInt(1500),
      clicks: BigInt(40),
      results: "5",
      resultType: "lead",
      linkClicks: BigInt(31),
      landingPageViews: BigInt(22),
      videoPlays: BigInt(450),
      thruplays: BigInt(120),
      outboundClicks: BigInt(0),
      purchases: BigInt(0),
      purchaseValue: "0",
    });
  });

  it("reads outbound clicks, and purchases with their value of one type only, the widest the row has", () => {
    const of = (...types: string[]) => types.map((action_type, i) => ({ action_type, value: String(i + 2) }));
    const worth = (...types: string[]) => types.map((action_type, i) => ({ action_type, value: `${i + 1}00.255` }));
    const PIXEL = "offsite_conversion.fb_pixel_purchase";
    const read = (extra: object) => {
      const { outboundClicks, purchases, purchaseValue } = (parseInsightRows([{ ...base, ...extra }]) ?? [])[0];
      return [outboundClicks, purchases, purchaseValue].map((v) => (v === null ? null : Number(v)));
    };
    expect(read({ outbound_clicks: [{ action_type: "outbound_click", value: "17" }] })).toEqual([17, 0, 0]);
    // The types overlap: the same purchase stands under each of them.
    expect(read({ actions: of(PIXEL, "purchase", "omni_purchase"), action_values: worth(PIXEL, "purchase", "omni_purchase") })).toEqual([0, 4, 300.255]);
    expect(read({ actions: of(PIXEL, "purchase"), action_values: worth(PIXEL, "purchase") })).toEqual([0, 3, 200.255]);
    expect(read({ actions: of(PIXEL), action_values: worth(PIXEL) })).toEqual([0, 2, 100.255]);
    // The value is of the counted type, never of another one.
    expect(read({ actions: of("omni_purchase"), action_values: worth(PIXEL) })).toEqual([0, 2, 0]);
    // A shape we do not know is not a zero, and leaves the rest alone.
    expect(read({ outbound_clicks: "17", actions: of("purchase"), action_values: [{ action_type: "purchase", value: "-5" }] })).toEqual([null, 2, null]);
    expect(read({ outbound_clicks: [{ action_type: "outbound_click", value: "1.5" }], actions: { purchase: 2 }, action_values: worth("purchase") })).toEqual([null, null, null]);
  });

  it("keeps unknown results unknown, not zero", () => {
    const [row] = parseInsightRows([base]) ?? [];
    expect(row.results).toBeNull();
    expect(row.resultType).toBeNull();
  });

  it("counts new figures Meta leaves out as 0 (it omits zero counts), also action types missing from `actions`", () => {
    const [missing, other] = parseInsightRows([base, { ...base, actions: [{ action_type: "post_engagement", value: "3" }] }]) ?? [];
    for (const row of [missing, other]) expect(row).toMatchObject({ linkClicks: BigInt(0), landingPageViews: BigInt(0), videoPlays: BigInt(0), thruplays: BigInt(0) });
  });

  it("stores a new figure in an unknown shape as null and keeps the row and the other figures", () => {
    const rows = parseInsightRows([
      { ...base, inline_link_clicks: "-1", actions: "x", video_thruplay_watched_actions: [{ action_type: "video_view", value: "12" }] },
      { ...base, inline_link_clicks: "7", actions: [{ action_type: "landing_page_view", value: "1.5" }], video_thruplay_watched_actions: {} },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows?.[0]).toMatchObject({ spend: "12.345678", linkClicks: null, landingPageViews: null, videoPlays: null, thruplays: BigInt(12) });
    expect(rows?.[1]).toMatchObject({ linkClicks: BigInt(7), landingPageViews: null, videoPlays: null, thruplays: null });
  });

  it("refuses the whole page when one row is malformed", () => {
    expect(parseInsightRows([base, { ...base, spend: "1e9" }])).toBeNull();
    expect(parseInsightRows([{ ...base, campaign_id: "../1" }])).toBeNull();
    expect(parseInsightRows([{ ...base, impressions: "-1" }])).toBeNull();
  });

  it("stores names as safe text", () => {
    const [row] = parseInsightRows([{ ...base, campaign_name: "a\0b".padEnd(400, "x") }]) ?? [];
    expect(row.campaignName).not.toContain("\0");
    expect(row.campaignName.length).toBe(200);
  });
});

describe("addPeriodRows", () => {
  it("keeps a period's rows by id, the account's one row under its own; what Meta leaves out is 0, an unknown shape unknown", () => {
    const rows = [
      { adset_id: "81", reach: "400", impressions: "1000", spend: "12.50", unique_outbound_clicks: [{ action_type: "outbound_click", value: "8" }] },
      { adset_id: "82", reach: 5, impressions: 6 },
      { adset_id: "83", reach: "1", impressions: "1", spend: "1", unique_outbound_clicks: "x" },
    ].map((r) => periodRow.parse(r));
    const found = {};
    addPeriodRows(found, rows, "adset", "77");
    expect(found).toEqual({
      "81": { reach: 400, impressions: 1000, spend: 12.5, uniqueOutboundClicks: 8 },
      "82": { reach: 5, impressions: 6, spend: 0, uniqueOutboundClicks: 0 },
      "83": { reach: 1, impressions: 1, spend: 1, uniqueOutboundClicks: null },
    });
    const account = {};
    addPeriodRows(account, [periodRow.parse({ reach: "9", impressions: "10", spend: "2" })], "account", "77");
    expect(Object.keys(account)).toEqual(["77"]);
  });
});

describe("parseBreakdownRows", () => {
  const lead = (value: string) => [{ indicator: "actions:lead", values: [{ value }] }];

  it("joins platform and position into one placement segment, sums repeated segments, most spend first", () => {
    const parsed = parseBreakdownRows(
      [
        { publisher_platform: "instagram", platform_position: "instagram_stories", spend: "30.00", impressions: "2500", inline_link_clicks: "40", results: lead("2") },
        { publisher_platform: "facebook", platform_position: "feed", spend: "60.50", impressions: "5000", inline_link_clicks: "90", results: lead("4") },
        { publisher_platform: "instagram", platform_position: "instagram_stories", spend: "5.00", impressions: "500" },
      ],
      "placement",
    );
    expect(parsed).toEqual({
      resultType: "lead",
      segments: [
        { key: "facebook:feed", spend: 60.5, impressions: 5000, linkClicks: 90, results: 4 },
        { key: "instagram:instagram_stories", spend: 35, impressions: 3000, linkClicks: 40, results: 2 },
      ],
    });
  });

  it("counts no results where the rows hold more than one kind, and none of a segment alone whose results have no kind", () => {
    const row = (age: string, indicator: string | undefined, value: string) => ({ age, spend: "500", impressions: "1", results: [{ ...(indicator && { indicator }), values: [{ value }] }] });
    const read = (...rows: object[]) => {
      const parsed = parseBreakdownRows(rows, "age");
      return [parsed?.resultType, parsed?.segments.map((s) => s.results)];
    };
    expect(read(row("25-34", "actions:lead", "20"), row("35-44", "actions:link_click", "400"))).toEqual([MIXED, [null, null]]);
    expect(read(row("25-34", "actions:lead", "20"), row("35-44", undefined, "300"))).toEqual(["lead", [20, null]]);
    expect(parseBreakdownRows([row("25-34", "actions:lead", "20"), row("35-44", "actions:lead", "5"), row("35-44", undefined, "1")], "age")?.segments).toMatchObject([{ key: "35-44", results: null, unnamed: true }, { key: "25-34", results: 20 }]);
    expect(read(row("25-34", undefined, "20"), row("35-44", undefined, "5"))).toEqual([null, [20, 5]]);
    expect(read(row("25-34", "actions:lead", "20"), row("35-44", undefined, "0"))).toEqual(["lead", [20, 0]]);
    // Meta's names of the same thing.
    expect(read(row("25-34", "actions:purchase", "2"), row("35-44", "actions:offsite_conversion.fb_pixel_purchase", "3"))).toEqual(["purchase", [2, 3]]);
  });

  it("keeps segments without results unknown and a link count in an unknown shape null", () => {
    const parsed = parseBreakdownRows([{ age: "65+", spend: "1.00", impressions: "10", inline_link_clicks: "x" }, { age: "Unknown" }], "age");
    expect(parsed?.segments).toEqual([
      { key: "65+", spend: 1, impressions: 10, linkClicks: null, results: null },
      { key: "Unknown", spend: 0, impressions: 0, linkClicks: 0, results: null },
    ]);
    expect(parsed?.resultType).toBeNull();
  });

  it("refuses rows without the dimension (the source did not split) or with values outside Meta's codes", () => {
    expect(parseBreakdownRows([{ spend: "1.00" }], "gender")).toBeNull();
    expect(parseBreakdownRows([{ publisher_platform: "facebook", spend: "1.00" }], "placement")).toBeNull();
    expect(parseBreakdownRows([{ gender: "<script>" }], "gender")).toBeNull();
    expect(parseBreakdownRows([{ gender: "female", spend: "1e9" }], "gender")).toBeNull();
    expect(parseBreakdownRows([], "gender")).toEqual({ segments: [], resultType: null });
  });
});

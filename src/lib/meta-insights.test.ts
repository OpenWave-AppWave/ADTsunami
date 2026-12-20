import { describe, expect, it } from "vitest";
import { parseBreakdownRows, parseInsightRows } from "./meta-insights";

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
    });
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

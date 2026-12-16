import { describe, expect, it } from "vitest";
import { parseInsightRows } from "./meta-insights";

const base = { campaign_id: "120001", campaign_name: "Black Friday", adset_id: "120002", adset_name: "Women 25-44", ad_id: "120003", ad_name: "Carousel", spend: "12.345678", impressions: "1500", clicks: "40", date_start: "2026-12-01" };

describe("parseInsightRows", () => {
  it("reads spend, counts, the result count and its type", () => {
    const [row] = parseInsightRows([{ ...base, objective: "OUTCOME_LEADS", results: [{ indicator: "actions:lead", values: [{ value: "5", attribution_windows: ["default"] }] }] }]) ?? [];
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
    });
  });

  it("keeps unknown results unknown, not zero", () => {
    const [row] = parseInsightRows([base]) ?? [];
    expect(row.results).toBeNull();
    expect(row.resultType).toBeNull();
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

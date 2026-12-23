import { describe, expect, it } from "vitest";
import { parseLiveObject, parseSetup, switchState } from "./ad-object";

describe("parseSetup (feature 016)", () => {
  it("reads an ad set's setup with its targeting summary", () => {
    const setup = parseSetup({
      id: "8102",
      account_id: "1001",
      campaign_id: "9001",
      optimization_goal: "LEAD_GENERATION",
      billing_event: "IMPRESSIONS",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      daily_budget: "0",
      lifetime_budget: "50000",
      start_time: "2026-11-01T00:00:00+0100",
      end_time: "2026-12-31T00:00:00+0100",
      targeting: { geo_locations: { countries: ["PL", "DE"] }, age_min: 18, age_max: 65, genders: [2], publisher_platforms: ["facebook"], custom_audiences: [{ id: "1" }, { id: "2" }] },
    });
    expect(setup).toEqual({
      accountId: "1001",
      objective: null,
      buyingType: null,
      bidStrategy: "LOWEST_COST_WITHOUT_CAP",
      optimizationGoal: "LEAD_GENERATION",
      billingEvent: "IMPRESSIONS",
      dailyBudget: null,
      lifetimeBudget: BigInt(50000),
      start: "2026-11-01T00:00:00+0100",
      end: "2026-12-31T00:00:00+0100",
      targeting: { countries: ["DE", "PL"], ageMin: 18, ageMax: 65, genders: "women", placements: "manual", customAudiences: 2 },
    });
  });

  it("treats no publisher platforms as automatic placements and both genders as everyone; a strange targeting costs only itself", () => {
    expect(parseSetup({ id: "8101", targeting: { genders: [1, 2] } })?.targeting).toEqual({ countries: [], ageMin: null, ageMax: null, genders: "all", placements: "automatic", customAudiences: 0 });
    expect(parseSetup({ id: "8101", objective: "OUTCOME_LEADS", targeting: { age_min: "old" } })).toMatchObject({ objective: "OUTCOME_LEADS", targeting: null });
    expect(parseSetup({ id: "9001", objective: "<script>" })).toBeNull();
    expect(parseSetup({ id: "act_1" })).toBeNull();
  });
});

describe("parseLiveObject (feature 014)", () => {
  it("reads a campaign's switch, delivery and budget with its ad sets; Meta's 0 means no budget here", () => {
    const live = parseLiveObject({
      id: "9001",
      name: "Zimowa wyprzedaż",
      account_id: "1001",
      status: "PAUSED",
      effective_status: "PAUSED",
      daily_budget: "15000",
      lifetime_budget: "0",
      budget_remaining: "0",
      adsets: { data: [{ id: "8101", name: "Polska 25-45", status: "ACTIVE", effective_status: "CAMPAIGN_PAUSED", daily_budget: "0", lifetime_budget: "0" }] },
    });
    expect(live).toMatchObject({ id: "9001", accountId: "1001", status: "paused", delivery: "PAUSED", dailyBudget: BigInt(15000), lifetimeBudget: null, budgetRemaining: null });
    expect(live?.adsets).toEqual([
      { id: "8101", name: "Polska 25-45", accountId: "1001", campaignId: "9001", status: "active", delivery: "CAMPAIGN_PAUSED", dailyBudget: null, lifetimeBudget: null, budgetRemaining: null, end: null, adsets: [] },
    ]);
    // Meta answers the epoch for one without an end.
    const ends = ["2026-11-30T23:59:00+0100", "1970-01-01T01:00:00+0100"].map((end_time) => parseLiveObject({ id: "8101", end_time })?.end);
    expect(ends).toEqual(["2026-11-30T23:59:00+0100", null]);
  });

  it("keeps a lifetime budget's remainder, and refuses other shapes", () => {
    expect(parseLiveObject({ id: "8102", status: "ACTIVE", lifetime_budget: 100000, budget_remaining: "2000" })).toMatchObject({ lifetimeBudget: BigInt(100000), budgetRemaining: BigInt(2000) });
    expect(parseLiveObject({ id: "act_1" })).toBeNull();
    expect(parseLiveObject({ id: "1", daily_budget: "12.5" })).toBeNull();
    expect(parseLiveObject(null)).toBeNull();
  });

  it("treats archived and deleted as neither active nor paused", () => {
    expect(switchState("ARCHIVED")).toBe("other");
    expect(switchState("deleted")).toBe("other");
    expect(switchState("active")).toBe("active");
  });
});

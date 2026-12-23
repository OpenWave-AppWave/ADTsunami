import { describe, expect, it } from "vitest";
import { chatAppOf, joinRefusal, type LiveAdset, parseLiveAdset } from "./ad-join";

const live = (change: Record<string, unknown> = {}): LiveAdset => {
  const parsed = parseLiveAdset({
    id: "8101",
    name: "Polska 25-45",
    account_id: "1001",
    campaign_id: "9001",
    destination_type: "ON_AD",
    optimization_goal: "LEAD_GENERATION",
    promoted_object: { page_id: "5001" },
    is_dynamic_creative: false,
    status: "ACTIVE",
    effective_status: "CAMPAIGN_PAUSED",
    daily_budget: "5000",
    lifetime_budget: "0",
    start_time: "2026-12-01T00:00:00+0100",
    targeting: { geo_locations: { countries: ["PL"], location_types: ["home"] }, age_min: 25, age_max: 45 },
    campaign: { id: "9001", objective: "OUTCOME_LEADS", status: "PAUSED" },
    ...change,
  });
  if (!parsed) throw new Error("shape");
  return parsed;
};
const ad = { accountId: "1001", campaignId: "9001", goal: "leads" as const };
const now = Date.parse("2026-12-23T12:00:00Z");

describe("an ad set read live", () => {
  it("gives its budget, audience and dates; a campaign's budget is none of its own", () => {
    expect(live()).toMatchObject({ budget: { kind: "daily", units: "5000" }, countries: ["PL"], otherPlaces: false, ageMin: 25, ageMax: 45, end: null });
    expect(live({ daily_budget: "0", lifetime_budget: "90000" }).budget).toEqual({ kind: "lifetime", units: "90000" });
    expect(live({ daily_budget: "0" }).budget).toBeNull();
    expect(live({ targeting: { geo_locations: { cities: [{ key: "1" }] } } })).toMatchObject({ countries: [], otherPlaces: true, ageMin: null });
    expect(parseLiveAdset({ id: "8101" })).toBeNull();
  });
});

describe("joining an ad set", () => {
  it("takes an ad for the same goal on the same Page, also while it is paused", () => {
    expect(joinRefusal(live(), { ...ad, pageId: "5001" }, now)).toBeNull();
    expect(joinRefusal(live({ status: "PAUSED" }), ad, now)).toBeNull();
    // Made before Meta named destinations.
    expect(joinRefusal(live({ destination_type: "UNDEFINED" }), ad, now)).toBeNull();
  });

  it.each([
    ["adset_gone", { status: "ARCHIVED" }],
    ["adset_gone", { campaign: { id: "9001", objective: "OUTCOME_LEADS", status: "DELETED" } }],
    ["adset_gone", { account_id: "1002" }],
    ["adset_gone", { campaign_id: "9002" }],
    ["target_goal", { campaign: { id: "9001", objective: "OUTCOME_AWARENESS", status: "ACTIVE" } }],
    ["adset_dynamic", { is_dynamic_creative: true }],
    ["adset_ended", { end_time: "2026-12-20T00:00:00+0100" }],
    ["adset_other_destination", { destination_type: "WEBSITE" }],
    ["adset_other_destination", { destination_type: "MESSENGER" }],
    ["adset_other_page", { promoted_object: { page_id: "5002" } }],
  ])("is refused with %s for %j", (code, change) => {
    expect(joinRefusal(live(change), { ...ad, pageId: "5001" }, now)).toBe(code);
  });

  it("wants a pixel for sales, a site for visits and the same app for messages", () => {
    const of = (objective: string, change: object) => live({ destination_type: "WEBSITE", campaign: { id: "9001", objective, status: "ACTIVE" }, ...change });
    const sales = { ...ad, goal: "sales" as const };
    expect(joinRefusal(of("OUTCOME_SALES", { promoted_object: { pixel_id: "777", custom_event_type: "PURCHASE" } }), sales, now)).toBeNull();
    expect(joinRefusal(of("OUTCOME_SALES", { promoted_object: {} }), sales, now)).toBe("adset_other_destination");
    expect(joinRefusal(of("OUTCOME_SALES", { promoted_object: { pixel_id: "777", product_set_id: "12" } }), sales, now)).toBe("adset_other_destination");
    const visits = { ...ad, goal: "traffic" as const };
    expect(joinRefusal(of("OUTCOME_TRAFFIC", { optimization_goal: "LINK_CLICKS", promoted_object: null }), visits, now)).toBeNull();
    expect(joinRefusal(of("OUTCOME_TRAFFIC", { optimization_goal: "LINK_CLICKS", destination_type: "MESSENGER" }), visits, now)).toBe("adset_other_destination");
    const chat = of("OUTCOME_ENGAGEMENT", { destination_type: "INSTAGRAM_DIRECT", optimization_goal: "CONVERSATIONS" });
    expect(chatAppOf(chat)).toBe("instagram");
    expect(joinRefusal(chat, { ...ad, goal: "messages", app: "instagram" }, now)).toBeNull();
    expect(joinRefusal(chat, { ...ad, goal: "messages", app: "whatsapp" }, now)).toBe("adset_other_destination");
    // Several apps at once, where Meta picks one, are not ours to fill.
    expect(joinRefusal(of("OUTCOME_ENGAGEMENT", { destination_type: "MESSAGING_MESSENGER_WHATSAPP" }), { ...ad, goal: "messages" }, now)).toBe("adset_other_destination");
  });
});

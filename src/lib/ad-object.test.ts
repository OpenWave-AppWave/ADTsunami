import { describe, expect, it } from "vitest";
import { parseLiveObject, switchState } from "./ad-object";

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
      { id: "8101", name: "Polska 25-45", accountId: "1001", campaignId: "9001", status: "active", delivery: "CAMPAIGN_PAUSED", dailyBudget: null, lifetimeBudget: null, budgetRemaining: null, adsets: [] },
    ]);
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

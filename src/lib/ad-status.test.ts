import { describe, expect, it } from "vitest";
import { accountStatus, campaignStatus } from "./ad-status";

describe("campaignStatus", () => {
  it("maps Meta's and Zernio's campaign statuses whatever their case", () => {
    expect(campaignStatus("ACTIVE")).toBe("active");
    expect(campaignStatus("paused")).toBe("paused");
    expect(campaignStatus("WITH_ISSUES")).toBe("with_issues");
    expect(campaignStatus(" Archived ")).toBe("archived");
  });

  it("refuses ad set and ad values and anything else", () => {
    for (const value of ["CAMPAIGN_PAUSED", "ADSET_PAUSED", "DISAPPROVED", "rejected", "", null, 1]) expect(campaignStatus(value)).toBeNull();
  });
});

describe("accountStatus", () => {
  it("keeps Meta's numbers, also as digits", () => {
    expect(accountStatus(2)).toBe(2);
    expect(accountStatus("1")).toBe(1);
    expect(accountStatus("101")).toBe(101);
  });

  it("maps status names", () => {
    expect(accountStatus("ACTIVE")).toBe(1);
    expect(accountStatus("disabled")).toBe(2);
    expect(accountStatus("IN_GRACE_PERIOD")).toBe(9);
    expect(accountStatus("pending risk review")).toBe(7);
  });

  it("returns null for anything it does not know, never 'disabled'", () => {
    for (const value of ["suspended?", "", null, undefined, -1, 1.5, {}]) expect(accountStatus(value)).toBeNull();
  });
});

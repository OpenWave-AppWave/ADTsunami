import { describe, expect, it } from "vitest";
import { backoffMs, syncWindow } from "./ads-sync";

describe("syncWindow", () => {
  it("is the last 30 days ending today in the account's time zone", () => {
    const now = new Date("2026-12-16T23:30:00Z");
    expect(syncWindow("Europe/Warsaw", now)).toEqual({ since: "2026-11-18", until: "2026-12-17" });
    expect(syncWindow("America/Los_Angeles", now)).toEqual({ since: "2026-11-17", until: "2026-12-16" });
  });
});

describe("backoffMs", () => {
  it("doubles from 5 minutes up to 6 hours", () => {
    expect([1, 2, 3, 7, 20].map((n) => backoffMs(n) / 60_000)).toEqual([5, 10, 20, 320, 360]);
  });
});

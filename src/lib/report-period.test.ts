import { describe, expect, it } from "vitest";
import { digestDue, digestPeriod, lastDays, localTime } from "./report-period";

const WARSAW = "Europe/Warsaw";

describe("localTime", () => {
  it("reads the wall clock and ISO weekday of a time zone", () => {
    // 23:30 UTC on Sunday 2026-03-29 is already Monday 01:30 in Warsaw (CEST, UTC+2).
    expect(localTime(new Date("2026-03-29T23:30:00Z"), WARSAW)).toEqual({ date: "2026-03-30", hour: 1, weekday: 1 });
    expect(localTime(new Date("2026-03-29T23:30:00Z"), "America/New_York")).toEqual({ date: "2026-03-29", hour: 19, weekday: 7 });
  });
});

describe("lastDays", () => {
  it("ends today in the account's time zone", () => {
    expect(lastDays(1, new Date("2026-12-15T23:30:00Z"), WARSAW)).toEqual({ since: "2026-12-16", until: "2026-12-16" });
    expect(lastDays(7, new Date("2026-12-15T23:30:00Z"), "UTC")).toEqual({ since: "2026-12-09", until: "2026-12-15" });
  });
});

describe("digestPeriod", () => {
  it("daily: yesterday in the team time zone, against the day before", () => {
    expect(digestPeriod("daily", new Date("2026-12-16T07:00:00Z"), WARSAW)).toEqual({
      key: "daily:2026-12-15",
      period: { since: "2026-12-15", until: "2026-12-15" },
      previous: { since: "2026-12-14", until: "2026-12-14" },
    });
  });

  it("weekly: the Monday–Sunday before the current week, whatever day it is", () => {
    const expected = { key: "weekly:2026-12-07", period: { since: "2026-12-07", until: "2026-12-13" }, previous: { since: "2026-11-30", until: "2026-12-06" } };
    expect(digestPeriod("weekly", new Date("2026-12-14T07:00:00Z"), WARSAW)).toEqual(expected);
    expect(digestPeriod("weekly", new Date("2026-12-20T22:00:00Z"), WARSAW)).toEqual(expected);
  });

  it("a DST week is still seven days, keyed by its Monday", () => {
    // Warsaw moves to summer time on Sunday 2026-03-29: that week has 167 hours.
    expect(digestPeriod("weekly", new Date("2026-03-30T06:00:00Z"), WARSAW)).toEqual({
      key: "weekly:2026-03-23",
      period: { since: "2026-03-23", until: "2026-03-29" },
      previous: { since: "2026-03-16", until: "2026-03-22" },
    });
  });
});

describe("digestDue", () => {
  it("starts at 08:00 in the team time zone on both sides of the DST change", () => {
    // Monday 2026-03-23, CET (UTC+1): 08:00 is 07:00 UTC.
    expect(digestDue("weekly", new Date("2026-03-23T06:59:00Z"), WARSAW)).toBe(false);
    expect(digestDue("weekly", new Date("2026-03-23T07:00:00Z"), WARSAW)).toBe(true);
    // Monday 2026-03-30, CEST (UTC+2): 08:00 is 06:00 UTC.
    expect(digestDue("weekly", new Date("2026-03-30T05:59:00Z"), WARSAW)).toBe(false);
    expect(digestDue("weekly", new Date("2026-03-30T06:00:00Z"), WARSAW)).toBe(true);
    // Back to winter time (Sunday 2026-10-25): Monday 2026-10-26 08:00 is 07:00 UTC again.
    expect(digestDue("daily", new Date("2026-10-26T06:30:00Z"), WARSAW)).toBe(false);
    expect(digestDue("daily", new Date("2026-10-26T07:00:00Z"), WARSAW)).toBe(true);
  });

  it("weekly digests go out on Mondays only, daily ones every day", () => {
    expect(digestDue("weekly", new Date("2026-12-15T09:00:00Z"), WARSAW)).toBe(false);
    expect(digestDue("daily", new Date("2026-12-15T09:00:00Z"), WARSAW)).toBe(true);
  });

  it("follows the team's zone, not the server's", () => {
    // 08:00 in New York on Monday 2026-12-14 is 13:00 UTC.
    expect(digestDue("weekly", new Date("2026-12-14T12:59:00Z"), "America/New_York")).toBe(false);
    expect(digestDue("weekly", new Date("2026-12-14T13:00:00Z"), "America/New_York")).toBe(true);
  });
});

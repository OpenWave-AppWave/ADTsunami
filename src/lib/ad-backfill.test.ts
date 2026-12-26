import { describe, expect, it } from "vitest";
import { backfillChunk, backfillLimit, periodGap } from "./ad-backfill";

describe("backfillLimit (37 calendar months, within Meta's insights limit)", () => {
  it("is the first day of the month 36 months back, across year ends", () => {
    expect(backfillLimit("2026-12-20")).toBe("2023-12-01");
    expect(backfillLimit("2027-01-01")).toBe("2024-01-01");
    expect(backfillLimit("2026-03-31")).toBe("2023-03-01");
  });
});

describe("backfillChunk", () => {
  const limit = "2023-12-01";

  it("reads from the first day of the month of `until`", () => {
    expect(backfillChunk("2026-11-20", limit)).toEqual({ since: "2026-11-01", until: "2026-11-20" });
    expect(backfillChunk("2026-10-31", limit)).toEqual({ since: "2026-10-01", until: "2026-10-31" });
    expect(backfillChunk("2024-02-29", limit)).toEqual({ since: "2024-02-01", until: "2024-02-29" });
  });

  it("stops at the limit", () => {
    expect(backfillChunk("2023-12-31", limit)).toEqual({ since: "2023-12-01", until: "2023-12-31" });
    expect(backfillChunk("2023-11-30", limit)).toBeNull();
    expect(backfillChunk("2023-12-01", limit)).toEqual({ since: "2023-12-01", until: "2023-12-01" });
  });
});

const at = (iso: string) => new Date(iso);
const gap = (since: string, until: string, now: string, synced: string | null, storedSince: string | null = "2026-11-01", timeZone = "Europe/Warsaw") =>
  periodGap({ storedSince, lastSyncedAt: synced ? at(synced) : null, timeZone }, { since, until }, at(now));

it("knows a period read whole from one whose start or end is missing", () => {
  const now = "2026-12-10T12:00:00Z";
  expect(gap("2026-12-01", "2026-12-10", now, "2026-12-10T11:00:00Z")).toBeNull();
  // Stored days begin inside it, or none were ever read back.
  expect(gap("2026-10-31", "2026-12-09", now, "2026-12-10T11:00:00Z")).toBe("start");
  expect(gap("2026-12-01", "2026-12-09", now, "2026-12-10T11:00:00Z", null)).toBe("start");
  // Today may lag by 6 hours, no more.
  expect(gap("2026-12-01", "2026-12-10", now, "2026-12-10T06:01:00Z")).toBeNull();
  expect(gap("2026-12-01", "2026-12-10", now, "2026-12-10T05:59:00Z")).toBe("end");
  expect(gap("2026-12-01", "2026-12-10", now, null)).not.toBeNull();
});

it("a day that is over counts once a sync ran after it, however long ago", () => {
  const now = "2026-12-20T12:00:00Z";
  expect(gap("2026-12-01", "2026-12-09", now, "2026-12-10T05:00:00Z")).toBeNull();
  expect(gap("2026-12-01", "2026-12-10", now, "2026-12-10T21:00:00Z")).toBe("end");
});

it("a day that has just ended is known by a sync of its last hour and a half, until the next one", () => {
  // 00:20 in Warsaw: synced at 23:50, and 95 minutes ago.
  expect(gap("2026-12-01", "2026-12-09", "2026-12-09T23:20:00Z", "2026-12-09T22:50:00Z")).toBeNull();
  expect(gap("2026-12-01", "2026-12-09", "2026-12-09T23:20:00Z", "2026-12-09T21:45:00Z")).toBe("end");
  // 08:00 in Warsaw is midnight in Denver, in winter and in summer: yesterday's digest goes out.
  for (const [day, now] of [["2026-12-09", "2026-12-10T07:00:00Z"], ["2026-07-09", "2026-07-10T06:00:00Z"]]) {
    const ago = (minutes: number) => new Date(Date.parse(now) - minutes * 60_000).toISOString();
    expect(gap(day, day, now, ago(20), "2026-01-01", "America/Denver"), day).toBeNull();
    expect(gap(day, day, now, ago(100), "2026-01-01", "America/Denver"), day).toBe("end");
  }
});

it("the nights the clocks change are no longer and no shorter for it", () => {
  // Saturday to Sunday in Warsaw; the clocks go back at 03:00 on 25 October 2026 and forward at 02:00 on 28 March 2027.
  for (const [saturday, sunday, midnight] of [["2026-10-24", "2026-10-25", "2026-10-24T22:00:00Z"], ["2027-03-27", "2027-03-28", "2027-03-27T23:00:00Z"]]) {
    const at = (minutes: number) => new Date(Date.parse(midnight) + minutes * 60_000).toISOString();
    expect(gap(saturday, saturday, at(20), at(-10), "2026-01-01"), saturday).toBeNull();
    expect(gap(saturday, saturday, at(200), at(-10), "2026-01-01"), saturday).toBe("end");
    // Sunday itself, five and a half hours after a sync, then as long as that and an hour more.
    expect(gap(sunday, sunday, at(400), at(70), "2026-01-01"), sunday).toBeNull();
    expect(gap(sunday, sunday, at(460), at(70), "2026-01-01"), sunday).toBe("end");
  }
});

it("counts days where the account is, and does not miss a day that has only begun", () => {
  // 08:00 in Warsaw, 23:00 the day before in Los Angeles: that day still runs there.
  expect(gap("2026-12-01", "2026-12-09", "2026-12-10T07:00:00Z", "2026-12-10T06:30:00Z", "2026-11-01", "America/Los_Angeles")).toBeNull();
  // Half an hour past midnight, the last sync 40 minutes ago.
  expect(gap("2026-12-01", "2026-12-10", "2026-12-09T23:30:00Z", "2026-12-09T22:50:00Z")).toBeNull();
});

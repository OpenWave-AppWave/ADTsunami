import { expect, it } from "vitest";
import { compareNote, NOTHING_BOUGHT, ratios, runsInto, showRate, tells, todayIn } from "./stats";

const bought = { spend: 600, leads: 20, meetings: 4, qualified: 2, won: 0, revenue: 0 };
const totals = { ...bought, impressions: 0, clicks: 0, wonValued: 0, bought };

it("computes the meeting rate, the cost per meeting and the show rate", () => {
  expect(ratios(totals)).toMatchObject({ meetingRate: 0.2, costPerMeeting: 150 });
  expect(showRate({ meetings: 4, noShows: 1 })).toBe(0.75);
});

it("shows no meeting figures (null) without meetings or leads", () => {
  expect(ratios({ ...totals, meetings: 0, bought: { ...bought, meetings: 0 } })).toMatchObject({ meetingRate: 0, costPerMeeting: null });
  expect(ratios({ ...totals, leads: 0, meetings: 0, bought: NOTHING_BOUGHT })).toMatchObject({ meetingRate: null, costPerMeeting: null });
  expect(showRate({ meetings: 0, noShows: 0 })).toBeNull();
});

it("divides every cost by what was bought, not by all of the spend, and knows none where nothing can be told", () => {
  expect(ratios({ ...totals, spend: 1000, leads: 30, bought: { ...bought, won: 3, revenue: 1200 } })).toMatchObject({ cpl: 30, costPerQualified: 300, cac: 200, roas: 2 });
  expect(ratios({ ...totals, bought: { ...bought, revenue: null } })).toMatchObject({ cpl: 30, roas: null });
  expect(ratios({ ...totals, clicks: 60, bought: NOTHING_BOUGHT })).toMatchObject({ cpl: null, costPerMeeting: null, costPerQualified: null, cac: null, roas: null, cpc: 10 });
});

it("takes the day where all the accounts are, and the team's while they disagree", () => {
  // 08:00 in Warsaw is still yesterday in Los Angeles.
  const now = new Date("2026-12-10T07:00:00Z");
  expect(todayIn(["America/Los_Angeles"], now)).toBe("2026-12-09");
  expect(todayIn(["America/Los_Angeles", "America/Denver"], new Date("2026-12-10T06:30:00Z"))).toBe("2026-12-09");
  expect(todayIn(["America/Los_Angeles", "Europe/Berlin"], now)).toBe("2026-12-10");
  expect(todayIn([], now)).toBe("2026-12-10");
});

it("says why a period is not compared, or up to which hour it is", () => {
  const some = { spend: 1, leads: 0 };
  expect(compareNote(null, "today")).toBe("noBefore");
  expect(compareNote({ spend: 0, leads: 0 }, "today")).toBe("empty");
  expect(compareNote(some, "today")).toBe("sameHour");
  expect(compareNote(some, "short")).toBe("sameHourLeads");
  expect(compareNote(some, "over")).toBeNull();
});

it("tells nothing of spend in a short period that still runs, and nothing of leads while some may be missing", () => {
  const [day, week] = [{ since: "2026-12-10", until: "2026-12-10" }, { since: "2026-12-04", until: "2026-12-10" }];
  expect([runsInto(day, true), runsInto({ ...week, since: "2026-12-05" }, true), runsInto(week, true), runsInto(day, false)]).toEqual(["short", "short", "today", "over"]);
  expect(tells("short", true)).toEqual({ days: false, leads: true, costs: false });
  expect(tells("today", false)).toEqual({ days: true, leads: false, costs: false });
});

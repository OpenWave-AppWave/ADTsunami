import { expect, it } from "vitest";
import { LEAD_STAGES } from "@/db/schema";
import { endOfToday, meetingOutcomeDue, parseLeadFilters } from "./leads";

it("endOfToday is the next midnight in Warsaw, in winter and summer time", () => {
  expect(endOfToday(new Date("2026-12-16T22:30:00Z")).toISOString()).toBe("2026-12-16T23:00:00.000Z");
  expect(endOfToday(new Date("2026-12-16T23:30:00Z")).toISOString()).toBe("2026-12-17T23:00:00.000Z");
  expect(endOfToday(new Date("2026-07-01T10:00:00Z")).toISOString()).toBe("2026-07-01T22:00:00.000Z");
  // The night the clocks go forward: the day ends at 22:00 UTC.
  expect(endOfToday(new Date("2026-03-29T12:00:00Z")).toISOString()).toBe("2026-03-29T22:00:00.000Z");
});

it("puts Meeting booked between Contacted and Qualified, and No-show among the open stages", () => {
  expect(LEAD_STAGES.indexOf("meeting_booked")).toBe(LEAD_STAGES.indexOf("contacted") + 1);
  expect(LEAD_STAGES.indexOf("qualified")).toBe(LEAD_STAGES.indexOf("meeting_booked") + 1);
  expect(LEAD_STAGES).toContain("no_show");
});

it("asks whether a booked meeting took place only 2 hours after it, and only in Meeting booked", () => {
  const meetingAt = new Date("2026-12-17T10:00:00Z");
  expect(meetingOutcomeDue({ stage: "meeting_booked", meetingAt }, new Date("2026-12-17T11:59:59Z"))).toBe(false);
  expect(meetingOutcomeDue({ stage: "meeting_booked", meetingAt }, new Date("2026-12-17T12:00:00Z"))).toBe(true);
  expect(meetingOutcomeDue({ stage: "qualified", meetingAt }, new Date("2026-12-18T12:00:00Z"))).toBe(false);
  expect(meetingOutcomeDue({ stage: "no_show", meetingAt }, new Date("2026-12-18T12:00:00Z"))).toBe(false);
  expect(meetingOutcomeDue({ stage: "meeting_booked", meetingAt: null }, new Date("2026-12-18T12:00:00Z"))).toBe(false);
});

it("reads the Meetings view and its upcoming or past filter, ignoring the filter elsewhere", () => {
  const now = new Date("2026-12-17T10:00:00Z");
  expect(parseLeadFilters({ view: "meetings", when: "past" }, "m1", now)).toMatchObject({ view: "meetings", meetingTime: "past", now });
  expect(parseLeadFilters({ view: "meetings", when: "soon" }, "m1", now).meetingTime).toBeUndefined();
  expect(parseLeadFilters({ view: "today", when: "past" }, "m1", now).meetingTime).toBeUndefined();
});

it("filters by whole days in Warsaw, in winter and summer time, and ignores what is no date", () => {
  const range = (from: string, to: string) => Object.values(parseLeadFilters({ from, to }, "m1")).filter((v) => v instanceof Date).slice(0, 2).map((d) => (d as Date).toISOString());
  expect(range("2026-12-17", "2026-12-17")).toEqual(["2026-12-16T23:00:00.000Z", "2026-12-17T23:00:00.000Z"]);
  expect(range("2026-07-01", "2026-07-31")).toEqual(["2026-06-30T22:00:00.000Z", "2026-07-31T22:00:00.000Z"]);
  // The night the clocks go back: the day has 25 hours.
  expect(range("2026-10-25", "2026-10-25")).toEqual(["2026-10-24T22:00:00.000Z", "2026-10-25T23:00:00.000Z"]);
  expect(parseLeadFilters({ from: "2026-02-30", to: "1999-12-31" }, "m1")).toMatchObject({ from: undefined, to: undefined });
});

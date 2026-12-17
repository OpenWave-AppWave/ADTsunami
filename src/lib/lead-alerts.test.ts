import { expect, it } from "vitest";
import { meetingReminderWindow } from "./lead-alerts";

it("reminds of meetings starting after now and at most the lead time later", () => {
  const now = new Date("2026-12-17T09:00:00Z");
  const { after, until } = meetingReminderWindow(now, 60);
  const due = (at: string) => new Date(at) > after && new Date(at) <= until;
  expect(due("2026-12-17T10:00:00Z")).toBe(true);
  expect(due("2026-12-17T09:00:01Z")).toBe(true);
  expect(due("2026-12-17T10:00:01Z")).toBe(false);
  // A meeting that already started gets no reminder.
  expect(due("2026-12-17T09:00:00Z")).toBe(false);
});

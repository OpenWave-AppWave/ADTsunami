import { expect, it } from "vitest";
import { endOfToday } from "./leads";

it("endOfToday is the next midnight in Warsaw, in winter and summer time", () => {
  expect(endOfToday(new Date("2026-12-16T22:30:00Z")).toISOString()).toBe("2026-12-16T23:00:00.000Z");
  expect(endOfToday(new Date("2026-12-16T23:30:00Z")).toISOString()).toBe("2026-12-17T23:00:00.000Z");
  expect(endOfToday(new Date("2026-07-01T10:00:00Z")).toISOString()).toBe("2026-07-01T22:00:00.000Z");
  // The night the clocks go forward: the day ends at 22:00 UTC.
  expect(endOfToday(new Date("2026-03-29T12:00:00Z")).toISOString()).toBe("2026-03-29T22:00:00.000Z");
});

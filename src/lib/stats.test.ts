import { expect, it } from "vitest";
import { ratios, showRate } from "./stats";

const totals = { whole: true, spend: 600, impressions: 0, clicks: 0, leads: 20, meetings: 4, qualified: 2, won: 0, wonValued: 0, revenue: 0 };

it("computes the meeting rate, the cost per meeting and the show rate", () => {
  expect(ratios(totals)).toMatchObject({ meetingRate: 0.2, costPerMeeting: 150 });
  expect(showRate({ meetings: 4, noShows: 1 })).toBe(0.75);
});

it("shows no meeting figures (null) without meetings or leads", () => {
  expect(ratios({ ...totals, meetings: 0 })).toMatchObject({ meetingRate: 0, costPerMeeting: null });
  expect(ratios({ ...totals, leads: 0, meetings: 0 })).toMatchObject({ meetingRate: null, costPerMeeting: null });
  expect(showRate({ meetings: 0, noShows: 0 })).toBeNull();
});

it("does not know the ROAS while days of the period's spend are missing", () => {
  expect(ratios({ ...totals, revenue: 1200 }).roas).toBe(2);
  expect(ratios({ ...totals, revenue: 1200, whole: false })).toMatchObject({ roas: null, cpl: 30 });
});

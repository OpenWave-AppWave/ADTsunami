import type { BreakdownRow } from "@/lib/stats";

/** A row of a breakdown with its spend and leads, all of them leads of forms. */
export const breakdownRow = (key: string, spend: number, leads: number, over: Partial<BreakdownRow> = {}): BreakdownRow => ({
  key, name: `Ad ${key}`, campaignName: null, adId: key, hasThumbnail: false, ads: 1, spend, impressions: 0, clicks: 0, leads, meetings: 0, qualified: 0, won: 0, wonValued: 0, revenue: 0,
  bought: { spend, leads, meetings: 0, qualified: 0, won: 0, revenue: 0 }, judged: true, ...over,
});

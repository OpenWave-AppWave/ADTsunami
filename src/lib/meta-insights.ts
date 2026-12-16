import { z } from "zod";
import type { CampaignDayRow } from "@/lib/ads-types";
import { toStorable } from "@/lib/storable";

/** The insights fields both sources request (Meta directly, or through Zernio's raw query). */
export const INSIGHTS_FIELDS = ["campaign_id", "campaign_name", "adset_id", "adset_name", "ad_id", "ad_name", "objective", "spend", "impressions", "clicks", "date_start", "results"] as const;

const decimal = z.string().regex(/^\d{1,14}(\.\d{1,8})?$/);
const count = z.string().regex(/^\d{1,18}$/);

// Meta reports results as [{indicator: "actions:lead", values: [{value: "5"}]}] (inner shape not documented in full).
const result = z.object({ indicator: z.string().max(200).optional(), values: z.array(z.object({ value: z.union([decimal, z.number().nonnegative()]) })).optional() });

const row = z.object({
  campaign_id: z.string().regex(/^\d{1,32}$/),
  campaign_name: z.string(),
  adset_id: z.string().regex(/^\d{1,32}$/).optional(),
  adset_name: z.string().optional(),
  ad_id: z.string().regex(/^\d{1,32}$/),
  ad_name: z.string().optional(),
  objective: z.string().max(100).optional(),
  spend: decimal.optional(),
  impressions: count.optional(),
  clicks: count.optional(),
  date_start: z.iso.date(),
  results: z.array(result).optional(),
});

/** Parses Meta insights rows (level=ad, time_increment=1); null when any row does not have the expected shape. */
export function parseInsightRows(rows: unknown[]): CampaignDayRow[] | null {
  const parsed: CampaignDayRow[] = [];
  for (const raw of rows) {
    const r = row.safeParse(raw);
    if (!r.success) return null;
    const first = r.data.results?.[0];
    const value = first?.values?.[0]?.value;
    // "actions:offsite_conversion.fb_pixel_purchase" → "offsite_conversion.fb_pixel_purchase".
    const type = first?.indicator ? toStorable(first.indicator.replace(/^[a-z_]+:/, ""), 100) : null;
    parsed.push({
      adId: r.data.ad_id,
      adName: toStorable(r.data.ad_name ?? r.data.ad_id),
      adsetId: r.data.adset_id ?? null,
      adsetName: r.data.adset_name ? toStorable(r.data.adset_name) : null,
      campaignId: r.data.campaign_id,
      campaignName: toStorable(r.data.campaign_name),
      objective: r.data.objective ? toStorable(r.data.objective, 100) : null,
      day: r.data.date_start,
      spend: r.data.spend ?? "0",
      impressions: BigInt(r.data.impressions ?? "0"),
      clicks: BigInt(r.data.clicks ?? "0"),
      results: value === undefined ? null : String(value),
      resultType: value === undefined ? null : type,
    });
  }
  return parsed;
}

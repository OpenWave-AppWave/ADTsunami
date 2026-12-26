import { z } from "zod";
import type { BreakdownSegment, PeriodLevel } from "@/db/schema";
import type { CampaignDayRow, PeriodById } from "@/lib/ads-types";
import { toStorable } from "@/lib/storable";

/** The insights fields both sources request (Meta directly, or through Zernio's raw query). */
export const INSIGHTS_FIELDS = [
  "campaign_id",
  "campaign_name",
  "adset_id",
  "adset_name",
  "ad_id",
  "ad_name",
  "objective",
  "spend",
  "impressions",
  "clicks",
  "date_start",
  "results",
  // Feature 020: link clicks, landing page views and 3-second plays (in `actions`), ThruPlays.
  "inline_link_clicks",
  "actions",
  "video_thruplay_watched_actions",
  // Feature 026: clicks that lead away from Meta, and the value of purchases (their number is in `actions`).
  "outbound_clicks",
  "action_values",
] as const;

const decimal = z.string().regex(/^\d{1,14}(\.\d{1,8})?$/);
const count = z.string().regex(/^\d{1,18}$/);

// Meta reports results as [{indicator: "actions:lead", values: [{value: "5"}]}] (inner shape not documented in full).
const result = z.object({ indicator: z.string().max(200).optional(), values: z.array(z.object({ value: z.union([decimal, z.number().nonnegative()]) })).optional() });
const actions = z.array(z.object({ action_type: z.string().max(200), value: z.union([count, z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)]) }));
const actionValues = z.array(z.object({ action_type: z.string().max(200), value: z.union([decimal, z.number().nonnegative().max(1e13)]) }));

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

/** The first result's count and its type ("actions:offsite_conversion.fb_pixel_purchase" → "offsite_conversion.fb_pixel_purchase"). */
function firstResult(results: z.infer<typeof result>[] | undefined) {
  const first = results?.[0];
  const value = first?.values?.[0]?.value;
  if (value === undefined) return { value: null, type: null };
  return { value: String(value), type: first?.indicator ? toStorable(first.indicator.replace(/^[a-z_]+:/, ""), 100) : null };
}

// Meta leaves zero counts out of a row, so a missing figure is 0; one in a shape we do not know is null ("—"), and
// never fails the whole page (feature 020, FR-002).
function countOf(raw: unknown): bigint | null {
  if (raw === undefined) return BigInt(0);
  const parsed = count.safeParse(raw);
  return parsed.success ? BigInt(parsed.data) : null;
}

function actionOf(raw: unknown, type: string): bigint | null {
  if (raw === undefined) return BigInt(0);
  const parsed = actions.safeParse(raw);
  if (!parsed.success) return null;
  const found = parsed.data.find((a) => a.action_type === type);
  return found ? BigInt(found.value) : BigInt(0);
}

// The types overlap (each holds the next), so they are never added up: the widest one a row has counts.
const PURCHASES = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];

/** What Meta counted as a result: its names of a purchase are one kind, and results it gave no kind are a kind of their own. */
export const kindOf = (type: string | null) => (type === null ? "" : PURCHASES.includes(type) ? "purchase" : type);
/** In place of `resultType`: the rows count different things, so there is no number of results. */
export const MIXED = "mixed";

/** Purchases of one row and their value, both of the same type; null for what came in a shape we do not know. */
function purchasesOf(rawActions: unknown, rawValues: unknown): Pick<CampaignDayRow, "purchases" | "purchaseValue"> {
  const counted = actions.safeParse(rawActions ?? []);
  if (!counted.success) return { purchases: null, purchaseValue: null };
  const type = PURCHASES.find((p) => counted.data.some((a) => a.action_type === p));
  if (!type) return { purchases: BigInt(0), purchaseValue: "0" };
  const values = actionValues.safeParse(rawValues ?? []);
  return { purchases: actionOf(rawActions, type), purchaseValue: values.success ? String(values.data.find((a) => a.action_type === type)?.value ?? 0) : null };
}

const people = z.union([count, z.number().int().nonnegative()]);
const id = z.string().regex(/^\d{1,32}$/);
/** One row of a whole period (no daily split), the same natively and through Zernio, which passes on Meta's. */
export const periodRow = z.object({ campaign_id: id.optional(), adset_id: id.optional(), ad_id: id.optional(), reach: people.optional(), impressions: people.optional(), spend: decimal.optional(), unique_outbound_clicks: z.unknown().optional() });
export const PERIOD_FIELDS = ["reach", "impressions", "spend", "unique_outbound_clicks"] as const;

/** The people a row says were reached; null without a row, and when there are impressions nobody saw: Meta left the reach out. */
export const reachOf = (p: { reach: number; impressions: number } | undefined) => (!p || (p.reach === 0 && p.impressions > 0) ? null : p.reach);

/** Rows of a period into `found`, by the id of their level; the account's one row under `accountId`. */
export function addPeriodRows(found: PeriodById, rows: z.infer<typeof periodRow>[], level: PeriodLevel, accountId: string) {
  for (const r of rows) {
    const key = level === "account" ? accountId : r[`${level}_id`];
    const unique = actionOf(r.unique_outbound_clicks, "outbound_click");
    if (key) found[key] = { reach: Number(r.reach ?? 0), impressions: Number(r.impressions ?? 0), spend: Number(r.spend ?? 0), uniqueOutboundClicks: unique === null ? null : Number(unique) };
  }
}

/** Parses Meta insights rows (level=ad, time_increment=1); null when any row does not have the expected shape. */
export function parseInsightRows(rows: unknown[]): CampaignDayRow[] | null {
  const parsed: CampaignDayRow[] = [];
  for (const raw of rows) {
    const r = row.safeParse(raw);
    if (!r.success) return null;
    const extra = raw as Record<string, unknown>;
    const { value, type } = firstResult(r.data.results);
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
      results: value,
      resultType: type,
      linkClicks: countOf(extra.inline_link_clicks),
      landingPageViews: actionOf(extra.actions, "landing_page_view"),
      videoPlays: actionOf(extra.actions, "video_view"),
      thruplays: actionOf(extra.video_thruplay_watched_actions, "video_view"),
      outboundClicks: actionOf(extra.outbound_clicks, "outbound_click"),
      ...purchasesOf(extra.actions, extra.action_values),
    });
  }
  return parsed;
}

// ---- Breakdowns (feature 020): one insights call per dimension, Meta's own figures per segment

/** Each dimension as Meta's `breakdowns` value; placement needs both keys (they cannot be split apart). */
export const DIMENSIONS = ["placement", "age", "gender"] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export const BREAKDOWNS = { placement: "publisher_platform,platform_position", age: "age", gender: "gender" } as const satisfies Record<Dimension, string>;
export const BREAKDOWN_FIELDS = ["spend", "impressions", "inline_link_clicks", "results"] as const;

// Segment values are Meta's own short codes ("instagram", "feed", "25-34", "65+", "unknown"), shown as text.
const part = z.string().regex(/^[A-Za-z0-9_+ -]{1,40}$/);
const breakdownRow = z.object({
  spend: decimal.optional(),
  impressions: count.optional(),
  results: z.array(result).optional(),
  publisher_platform: part.optional(),
  platform_position: part.optional(),
  age: part.optional(),
  gender: part.optional(),
});
type PartKey = "publisher_platform" | "platform_position" | "age" | "gender";

/**
 * Breakdown rows as segments (`facebook:feed`, `25-34`, `female`), repeated segments summed, most spend first; null
 * when a row has another shape or lacks the dimension (the source did not split by it). Results of more than one kind do
 * not add up: none has any then, and `resultType` is `MIXED`. Where one kind is named, only segments with unnamed results have none.
 */
export function parseBreakdownRows(rows: unknown[], dimension: Dimension): { segments: BreakdownSegment[]; resultType: string | null } | null {
  const keys = BREAKDOWNS[dimension].split(",") as PartKey[];
  const segments = new Map<string, BreakdownSegment>();
  let resultType: string | null = null;
  const kinds = new Set<string>();
  const unnamed = new Set<string>();
  for (const raw of rows) {
    const r = breakdownRow.safeParse(raw);
    if (!r.success) return null;
    const parts = keys.map((k) => r.data[k]);
    if (parts.some((p) => p === undefined)) return null;
    const key = parts.join(":");
    const links = countOf((raw as Record<string, unknown>).inline_link_clicks);
    const { value, type } = firstResult(r.data.results);
    const sum = segments.get(key) ?? { key, spend: 0, impressions: 0, linkClicks: 0, results: null };
    segments.set(key, {
      key,
      spend: sum.spend + Number(r.data.spend ?? 0),
      impressions: sum.impressions + Number(r.data.impressions ?? 0),
      linkClicks: sum.linkClicks === null || links === null ? null : sum.linkClicks + Number(links),
      results: value === null ? sum.results : (sum.results ?? 0) + Number(value),
    });
    resultType ??= type;
    if (type !== null) kinds.add(kindOf(type));
    else if (Number(value) > 0) unnamed.add(key);
  }
  if (kinds.size > 1) {
    resultType = MIXED;
    for (const s of segments.values()) s.results = null;
  } else if (kinds.size) for (const key of unnamed) Object.assign(segments.get(key) as BreakdownSegment, { results: null, unnamed: true });
  return { segments: [...segments.values()].sort((a, b) => b.spend - a.spend), resultType };
}

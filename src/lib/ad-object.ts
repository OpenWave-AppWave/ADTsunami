import { z } from "zod";
import type { RawCreative } from "@/lib/ad-edit-text";
import { toStorable } from "@/lib/storable";

/**
 * A campaign, ad set or ad as Meta has it now (feature 014), read natively or through Zernio's live read of Meta
 * fields. `status`: its own switch (`active`, `paused`, or `other` for archived and deleted); `delivery`: Meta's
 * effective_status. Budgets in Meta's offset units of the account currency, null when the object holds none.
 */
export type LiveObject = {
  id: string;
  name: string | null;
  accountId: string | null;
  campaignId: string | null;
  status: "active" | "paused" | "other";
  delivery: string | null;
  dailyBudget: bigint | null;
  lifetimeBudget: bigint | null;
  budgetRemaining: bigint | null;
  /** When an ad set stops (Meta's ISO text); null or missing: without an end, or not an ad set. */
  end?: string | null;
  adsets: LiveObject[];
};

const ID = z.string().regex(/^\d{1,32}$/);
const amount = z.union([z.string().regex(/^\d{1,18}$/), z.number().int().nonnegative().max(1e17)]).optional();
const node = z.object({
  id: ID,
  name: z.string().optional(),
  account_id: ID.optional(),
  campaign_id: ID.optional(),
  status: z.string().max(50).optional(),
  effective_status: z.string().max(50).optional(),
  daily_budget: amount,
  lifetime_budget: amount,
  budget_remaining: amount,
  end_time: z.string().max(40).optional(),
});
const object = node.extend({ adsets: z.object({ data: z.array(node).max(500) }).optional() });

// Meta answers the epoch for an ad set without an end.
const endOf = (time: string | undefined) => (time && Date.parse(time) > 0 ? time : null);
/** The same as a date; one nobody can read is no end. */
export function endDate(time: string | null | undefined): Date | null {
  const end = endOf(time ?? undefined);
  return end ? new Date(end) : null;
}

// Meta answers "0" for a budget the object does not hold (it lives one level up or down).
const units = (value: string | number | undefined) => (value === undefined || BigInt(value) === BigInt(0) ? null : BigInt(value));

/** Meta's own switch (`status`, or Zernio's configured status) as active, paused or other. */
export function switchState(value: unknown): LiveObject["status"] {
  const status = typeof value === "string" ? value.trim().toUpperCase() : "";
  return status === "ACTIVE" ? "active" : status === "PAUSED" ? "paused" : "other";
}

function toLive(n: z.infer<typeof node>, adsets: LiveObject[] = []): LiveObject {
  const lifetime = units(n.lifetime_budget);
  return {
    id: n.id,
    name: n.name ? toStorable(n.name) : null,
    accountId: n.account_id ?? null,
    campaignId: n.campaign_id ?? null,
    status: switchState(n.status),
    delivery: n.effective_status ?? null,
    dailyBudget: units(n.daily_budget),
    lifetimeBudget: lifetime,
    budgetRemaining: lifetime === null ? null : (units(n.budget_remaining) ?? BigInt(0)),
    end: endOf(n.end_time),
    adsets,
  };
}

/**
 * How a campaign or an ad set is set up (feature 016), read with CAMPAIGN_SETUP_FIELDS or ADSET_SETUP_FIELDS: Meta's
 * codes as they are (e.g. `LOWEST_COST_WITHOUT_CAP`), budgets in offset units, times as Meta's ISO text. `targeting`
 * only for ad sets: placements are automatic when Meta lists no publisher platforms.
 */
export type ObjectSetup = {
  accountId: string | null;
  objective: string | null;
  buyingType: string | null;
  bidStrategy: string | null;
  optimizationGoal: string | null;
  billingEvent: string | null;
  dailyBudget: bigint | null;
  lifetimeBudget: bigint | null;
  start: string | null;
  end: string | null;
  targeting: { countries: string[]; ageMin: number | null; ageMax: number | null; genders: "all" | "men" | "women"; placements: "automatic" | "manual"; customAudiences: number } | null;
};

const code = z.string().regex(/^[A-Z0-9_]{1,64}$/).optional();
const time = z.string().max(40).optional();
const targeting = z.object({
  geo_locations: z.object({ countries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(300).optional() }).optional(),
  age_min: z.number().int().min(0).max(100).optional(),
  age_max: z.number().int().min(0).max(100).optional(),
  genders: z.array(z.number().int()).max(3).optional(),
  publisher_platforms: z.array(z.string().max(50)).max(20).optional(),
  custom_audiences: z.array(z.unknown()).max(1000).optional(),
});
const setup = z.object({
  id: ID,
  account_id: ID.optional(),
  objective: code,
  buying_type: code,
  bid_strategy: code,
  optimization_goal: code,
  billing_event: code,
  daily_budget: amount,
  lifetime_budget: amount,
  start_time: time,
  stop_time: time,
  end_time: time,
  // An unexpected targeting shape costs only the targeting rows.
  targeting: targeting.optional().catch(undefined),
});

/** A Graph object read with CAMPAIGN_SETUP_FIELDS or ADSET_SETUP_FIELDS, or null when it is not in that shape. */
export function parseSetup(body: unknown): ObjectSetup | null {
  const parsed = setup.safeParse(body);
  if (!parsed.success) return null;
  const s = parsed.data;
  const g = s.targeting?.genders ?? [];
  return {
    accountId: s.account_id ?? null,
    objective: s.objective ?? null,
    buyingType: s.buying_type ?? null,
    bidStrategy: s.bid_strategy ?? null,
    optimizationGoal: s.optimization_goal ?? null,
    billingEvent: s.billing_event ?? null,
    dailyBudget: units(s.daily_budget),
    lifetimeBudget: units(s.lifetime_budget),
    start: s.start_time ?? null,
    end: s.stop_time ?? s.end_time ?? null,
    targeting: s.targeting
      ? {
          countries: [...(s.targeting.geo_locations?.countries ?? [])].sort(),
          ageMin: s.targeting.age_min ?? null,
          ageMax: s.targeting.age_max ?? null,
          // Meta: 1 men, 2 women; none or both = everyone.
          genders: g.length === 1 ? (g[0] === 1 ? "men" : "women") : "all",
          placements: s.targeting.publisher_platforms?.length ? "manual" : "automatic",
          customAudiences: s.targeting.custom_audiences?.length ?? 0,
        }
      : null,
  };
}

/**
 * A campaign or ad set with the settings a member may edit (feature 022), read with CAMPAIGN_EDIT_FIELDS or
 * ADSET_EDIT_FIELDS. `targeting`: Meta's whole spec as it was sent, null when it is missing or could not be sent back
 * unchanged. `parent`: the ad set's campaign.
 */
export type EditableObject = LiveObject & {
  bidStrategy: string | null;
  /** Offset units; null when no limit is set. */
  bidAmount: bigint | null;
  /** Meta's `roas_average_floor` (the multiplier times 10,000). */
  roasFloor: number | null;
  start: string | null;
  end: string | null;
  targeting: Record<string, unknown> | null;
  parent: { id: string; name: string; bidStrategy: string | null; dailyBudget: bigint | null; lifetimeBudget: bigint | null } | null;
};

/** The longest targeting spec that is edited here (characters of JSON). */
export const MAX_TARGETING = 100_000;
/** Whether a spec keeps every value when it is sent back: a number JavaScript cannot hold exactly would come back as another id. */
function sendable(value: unknown): boolean {
  if (typeof value === "number") return !Number.isInteger(value) || Number.isSafeInteger(value);
  return typeof value !== "object" || value === null || Object.values(value).every(sendable);
}

const longName = z.string().transform((name) => toStorable(name, 400));
const editable = node.extend({
  name: longName.optional(),
  bid_strategy: code,
  bid_amount: amount,
  bid_constraints: z.object({ roas_average_floor: z.coerce.number().int().positive().optional() }).optional().catch(undefined),
  start_time: time,
  end_time: time,
  targeting: z.record(z.string(), z.unknown()).optional().catch(undefined),
  campaign: z.object({ id: ID, name: longName.optional(), bid_strategy: code, daily_budget: amount, lifetime_budget: amount }).optional(),
});

/** A Graph object read with CAMPAIGN_EDIT_FIELDS or ADSET_EDIT_FIELDS, or null when it is not in that shape. */
export function parseEditable(body: unknown): EditableObject | null {
  const parsed = editable.safeParse(body);
  if (!parsed.success) return null;
  const o = parsed.data;
  return {
    ...toLive(o),
    name: o.name ?? null,
    bidStrategy: o.bid_strategy ?? null,
    bidAmount: units(o.bid_amount),
    roasFloor: o.bid_constraints?.roas_average_floor ?? null,
    start: o.start_time ?? null,
    end: endOf(o.end_time),
    targeting: o.targeting && sendable(o.targeting) && JSON.stringify(o.targeting).length <= MAX_TARGETING ? o.targeting : null,
    parent: o.campaign ? { id: o.campaign.id, name: o.campaign.name ?? o.campaign.id, bidStrategy: o.campaign.bid_strategy ?? null, dailyBudget: units(o.campaign.daily_budget), lifetimeBudget: units(o.campaign.lifetime_budget) } : null,
  };
}

/** An ad with what a member may edit (feature 022). `creative`: Meta's own as it was sent, null when it is missing or could not be sent back unchanged. */
export type EditableAd = LiveObject & { campaignName: string | null; adsetName: string | null; creative: RawCreative | null };

const parentName = z.object({ name: longName.optional() }).optional().catch(undefined);
const editableAd = node.extend({ name: longName.optional(), campaign: parentName, adset: parentName, creative: z.looseObject({ id: ID }).optional().catch(undefined) });

/** A Graph object read with AD_EDIT_FIELDS, or null when it is not in that shape. */
export function parseEditableAd(body: unknown): EditableAd | null {
  const parsed = editableAd.safeParse(body);
  if (!parsed.success) return null;
  const { name, campaign, adset, creative, ...o } = parsed.data;
  return {
    ...toLive(o),
    name: name ?? null,
    campaignName: campaign?.name ?? null,
    adsetName: adset?.name ?? null,
    creative: creative && sendable(creative) && JSON.stringify(creative).length <= MAX_TARGETING ? creative : null,
  };
}

/** What a campaign or an ad set holds (feature 022: a copy, a removal), without archived and deleted children; `on`: an ad's own switch, `delivery`: its effective_status, `ended`: the end of its ad set has passed. `more`: Meta had further ones. */
export type ObjectTree = Pick<LiveObject, "name" | "accountId" | "status"> & { adsets: string[]; ads: { id: string; name: string | null; adsetId: string; on: boolean; delivery: string | null; ended: boolean }[]; more: boolean };
const children = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item).max(500), paging: z.object({ next: z.string().optional() }).optional() }).optional();
const child = z.object({ id: ID, status: z.string().max(50).optional() });
const tree = node.extend({ name: longName.optional(), adsets: children(child.extend({ end_time: z.string().max(40).optional() })), ads: children(child.extend({ name: longName.optional(), adset_id: ID, effective_status: z.string().max(50).optional() })) });

/** A Graph object read with CAMPAIGN_TREE_FIELDS or ADSET_TREE_FIELDS, or null when it is not in that shape. */
export function parseTree(body: unknown): ObjectTree | null {
  const parsed = tree.safeParse(body);
  if (!parsed.success) return null;
  const { id, name, account_id, status, end_time, adsets, ads } = parsed.data;
  const kept = (adsets?.data ?? []).filter((s) => switchState(s.status) !== "other").map((s) => s.id);
  // Read as an ad set it has no list of ad sets: its ads hang on itself.
  const parents = adsets ? kept : [id];
  const over = new Set([{ id, end_time }, ...(adsets?.data ?? [])].filter((s) => Date.parse(endOf(s.end_time) ?? "") <= Date.now()).map((s) => s.id));
  return {
    name: name ?? null,
    accountId: account_id ?? null,
    status: switchState(status),
    adsets: kept,
    ads: (ads?.data ?? []).filter((a) => switchState(a.status) !== "other" && parents.includes(a.adset_id)).map((a) => ({ id: a.id, name: a.name ?? null, adsetId: a.adset_id, on: switchState(a.status) === "active", delivery: a.effective_status ?? null, ended: over.has(a.adset_id) })),
    more: Boolean(adsets?.paging?.next ?? ads?.paging?.next),
  };
}

/** A Graph object read with CAMPAIGN_FIELDS, ADSET_FIELDS or AD_STATUS_FIELDS, or null when it is not in that shape. */
export function parseLiveObject(body: unknown): LiveObject | null {
  const parsed = object.safeParse(body);
  if (!parsed.success) return null;
  return toLive(parsed.data, (parsed.data.adsets?.data ?? []).map((a) => toLive({ ...a, account_id: a.account_id ?? parsed.data.account_id, campaign_id: parsed.data.id })));
}

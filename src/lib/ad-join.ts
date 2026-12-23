import { z } from "zod";
import { type Goal, OBJECTIVES } from "@/lib/ad-goals";
import { CHAT_APPS, type ChatApp } from "@/lib/ad-publish-plan";
import { toStorable } from "@/lib/storable";

// A new ad in an ad set that exists already, pure: what the ad set is like now (read live with ADSET_JOIN_FIELDS) and
// whether an ad of a goal can work in it. The ad set keeps its budget, audience, dates and what it is optimised for.

/** What an ad set gives every ad in it, as the summary shows it. */
export type JoinedAdset = {
  id: string;
  name: string;
  /** Offset units; null when the campaign holds the budget. */
  budget: { kind: "daily" | "lifetime"; units: string } | null;
  start: string | null;
  end: string | null;
  countries: string[];
  /** It also names regions, cities or other places, which are not listed here. */
  otherPlaces: boolean;
  ageMin: number | null;
  ageMax: number | null;
};
export type LiveAdset = JoinedAdset & {
  accountId: string | null;
  campaignId: string | null;
  /** Neither it nor its campaign is archived or deleted. */
  usable: boolean;
  objective: string | null;
  destination: string | null;
  optimization: string | null;
  dynamic: boolean;
  promotes: { pageId: string | null; pixelId: string | null; /** A catalogue or an app. */ other: boolean };
};

const ID = z.string().regex(/^\d{1,32}$/);
const code = z.string().max(64).nullish();
const amount = z.string().regex(/^\d{1,18}$/).nullish();
const liveAdset = z.object({
  id: ID,
  name: z.string().transform((name) => toStorable(name, 400)),
  account_id: ID.optional(),
  campaign_id: ID.optional(),
  destination_type: code,
  optimization_goal: code,
  is_dynamic_creative: z.boolean().nullish(),
  promoted_object: z.record(z.string(), z.unknown()).nullish(),
  status: code,
  effective_status: code,
  daily_budget: amount,
  lifetime_budget: amount,
  start_time: z.string().max(40).nullish(),
  end_time: z.string().max(40).nullish(),
  targeting: z.object({ geo_locations: z.record(z.string(), z.unknown()).nullish(), age_min: z.number().nullish(), age_max: z.number().nullish() }).nullish(),
  campaign: z.object({ id: ID, objective: code, status: code }).optional(),
});

/** An ad set read with ADSET_JOIN_FIELDS, or null when it is not in that shape. */
export function parseLiveAdset(body: unknown): LiveAdset | null {
  const parsed = liveAdset.safeParse(body);
  if (!parsed.success) return null;
  const s = parsed.data;
  const geo = s.targeting?.geo_locations ?? {};
  const promoted = s.promoted_object ?? {};
  const id = (key: string) => ID.safeParse(promoted[key]).data ?? null;
  const held = (["daily", "lifetime"] as const).map((kind) => ({ kind, units: s[`${kind}_budget`] ?? "0" })).find((b) => BigInt(b.units) > BigInt(0));
  return {
    id: s.id,
    name: s.name,
    budget: held ?? null,
    start: s.start_time ?? null,
    end: s.end_time ?? null,
    countries: z.array(z.string().regex(/^[A-Z]{2}$/)).safeParse(geo.countries).data ?? [],
    otherPlaces: Object.entries(geo).some(([key, v]) => key !== "countries" && key !== "location_types" && Array.isArray(v) && v.length > 0),
    ageMin: s.targeting?.age_min ?? null,
    ageMax: s.targeting?.age_max ?? null,
    accountId: s.account_id ?? null,
    campaignId: s.campaign_id ?? null,
    usable: [s.status, s.effective_status, s.campaign?.status].every((status) => status !== "ARCHIVED" && status !== "DELETED"),
    objective: s.campaign?.objective ?? null,
    destination: s.destination_type && s.destination_type !== "UNDEFINED" ? s.destination_type : null,
    optimization: s.optimization_goal ?? null,
    dynamic: s.is_dynamic_creative === true,
    promotes: { pageId: id("page_id"), pixelId: id("pixel_id"), other: ["product_set_id", "product_catalog_id", "application_id"].some((key) => promoted[key]) },
  };
}

/** The app whose chat an ad set's ads open; null when it has none, or lets Meta pick among several. */
export const chatAppOf = ({ destination }: Pick<LiveAdset, "destination">): ChatApp | null => (Object.keys(CHAT_APPS) as ChatApp[]).find((app) => CHAT_APPS[app].destination === destination) ?? null;

/** Whether the ads of an ad set lead where an ad of the goal does. */
function leadsThere(goal: Goal, live: LiveAdset): boolean {
  const { destination, optimization, promotes } = live;
  if (promotes.other) return false;
  const site = destination === null || destination === "WEBSITE";
  switch (goal) {
    case "leads":
      return destination === "ON_AD" || (destination === null && (optimization === "LEAD_GENERATION" || optimization === "QUALITY_LEAD"));
    case "traffic":
      return site && ["LINK_CLICKS", "LANDING_PAGE_VIEWS", "REACH", "IMPRESSIONS"].includes(optimization ?? "");
    case "sales":
      return site && promotes.pixelId !== null;
    case "messages":
      return chatAppOf(live) !== null;
  }
}

/** Why a new ad cannot go into the ad set (a code members see), or null when it can. `pageId`, `app`: what the ad has chosen, once it has. */
export function joinRefusal(live: LiveAdset, ad: { accountId: string; campaignId: string; goal: Goal; pageId?: string; app?: ChatApp }, now = Date.now()): string | null {
  if (!live.usable || live.accountId !== ad.accountId || live.campaignId !== ad.campaignId) return "adset_gone";
  if (!OBJECTIVES[ad.goal].includes(live.objective ?? "")) return "target_goal";
  // A dynamic ad set holds one ad, which Meta builds from its own parts.
  if (live.dynamic) return "adset_dynamic";
  if (live.end && Date.parse(live.end) <= now) return "adset_ended";
  if (!leadsThere(ad.goal, live) || (ad.app && chatAppOf(live) !== ad.app)) return "adset_other_destination";
  if (ad.pageId && live.promotes.pageId && live.promotes.pageId !== ad.pageId) return "adset_other_page";
  return null;
}

/** What the plan keeps of the ad set: only what a member is shown. */
export const joinedPart = ({ id, name, budget, start, end, countries, otherPlaces, ageMin, ageMax }: JoinedAdset): JoinedAdset => ({ id, name, budget, start, end, countries, otherPlaces, ageMin, ageMax });

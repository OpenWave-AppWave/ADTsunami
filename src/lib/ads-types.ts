import { type BreakdownSegment, type CampaignStatus, OWN_STATUSES, type OwnStatus, type PeriodFigures } from "@/db/schema";

/** What Meta says of a video in an ad account's library: only a `ready` one can be an ad's. */
export type VideoState = "processing" | "ready" | "error";

/** What both ad data sources (native Meta, Zernio) give the rest of the app (contracts/provider.md). */
export type AdAccountInfo = {
  /** Meta account id, digits only (no act_ prefix). */
  id: string;
  name: string;
  /** Meta account_status (1 active, 2 disabled, 3 unsettled, 7, 8, 9, 100, 101); null when the source sent a value the app does not know. */
  status: number | null;
  disableReason: number;
  /** Null when the source does not report it: what is stored stays. */
  currency: string | null;
  timeZone: string | null;
  /** Meta amount_spent in its currency offset units; null when the source does not report it. */
  amountSpentMinor: bigint | null;
  /** Meta spend_cap in the same units (0 = no cap); null when the source does not report it. */
  spendCapMinor: bigint | null;
};

/** One ad (with its campaign and ad set) on one day; the sync derives campaign days from these. */
export type CampaignDayRow = {
  adId: string;
  adName: string;
  adsetId: string | null;
  adsetName: string | null;
  campaignId: string;
  campaignName: string;
  objective: string | null;
  /** YYYY-MM-DD in the ad account's time zone. */
  day: string;
  /** Decimal string, major units of the account currency. */
  spend: string;
  impressions: bigint;
  clicks: bigint;
  /** Null when Meta did not report results. */
  results: string | null;
  resultType: string | null;
  /** Feature 020: null when Meta sent the figure in a shape the app does not know (a missing one counts 0). */
  linkClicks: bigint | null;
  landingPageViews: bigint | null;
  /** 3-second video plays. */
  videoPlays: bigint | null;
  thruplays: bigint | null;
  /** Feature 026: the same; purchases and their value (decimal string, account currency) are of one type of purchase. */
  outboundClicks: bigint | null;
  purchases: bigint | null;
  purchaseValue: string | null;
};

/**
 * A campaign as the source lists it, with its status in the app's terms (null when unknown) and its own budget in major
 * units of the account currency (decimal strings; null when the budget lives on its ad sets or is not reported).
 */
export type CampaignInfo = {
  id: string;
  name: string;
  objective: string | null;
  status: CampaignStatus | null;
  dailyBudget: string | null;
  lifetimeBudget: string | null;
  budgetRemaining: string | null;
};

/** An ad set's or ad's own switch and Meta's effective_status in upper case (feature 022), null when the source sent none. */
type ObjectState = { ownStatus: OwnStatus | null; effectiveStatus: string | null };
/** An ad set as the source lists it; budgets in major units, null when the campaign holds them. */
export type AdsetInfo = ObjectState & { id: string; name: string; campaignId: string; dailyBudget: string | null; lifetimeBudget: string | null; /** When it stops; null without an end. */ endTime: Date | null };
/** An ad as the source lists it; `readAt`: when the source read it from Meta, null for right now. */
export type ListedAd = ObjectState & { id: string; name: string; adsetId: string | null; campaignId: string | null; readAt: Date | null };
/** `complete`: an ad of the account that is not listed no longer exists (Zernio's copy may only not have it yet). */
export type AdList = { ads: ListedAd[]; complete: boolean };

/** Meta's `status` (any case) as the app's own switch; null for anything else. */
export function ownStatus(value: string | null | undefined): OwnStatus | null {
  const status = value?.trim().toLowerCase();
  return OWN_STATUSES.find((s) => s === status) ?? null;
}

/** A breakdown of one object's insights (feature 020): its segments and the type of its results. */
export type Breakdown = { segments: BreakdownSegment[]; resultType: string | null };
export const BREAKDOWN_LEVELS = ["account", "campaign", "adset", "ad"] as const;
export type BreakdownLevel = (typeof BREAKDOWN_LEVELS)[number];

/** Reach and impressions over a whole period by campaign, ad set or ad id (insights `level=campaign|adset|ad`). */
export type ReachById = Record<string, { reach: number; impressions: number }>;
export type ReachLevel = "campaign" | "adset" | "ad";
/** The same read with everything it brings (feature 026); level `account` has one entry, under the ad account's id. */
export type PeriodById = Record<string, PeriodFigures>;
/** `pressure`: Meta's usage headers asked to slow down (Zernio passes none). */
export type PeriodAnswer = { objects: PeriodById; pressure?: Window["pressure"] };

export type ProviderError =
  /** connection: the token or key no longer works (needs reconnect); account: no access to one ad account. Never retried. */
  | { kind: "auth"; scope: "connection" | "account"; code: string }
  /** `local`: this process's own query counter refused before asking (Zernio's hourly quota), not the provider. */
  | { kind: "rate_limited"; until: Date; local?: true }
  /** Outage, timeout, server error: try again later. */
  | { kind: "transient"; code: string }
  /** A refused request or a response that does not parse. */
  | { kind: "invalid"; code: string };

/** A Meta pixel (dataset) of an ad account: when it last heard from its website, null when it never did. */
export type AdPixel = { id: string; name: string; lastFiredAt: string | null };

/** Zernio's own reasons the team can act on (billing, allowance): shown as they are. */
export const ZERNIO_BILLING = new Set(["zernio_payment_required", "zernio_usage_limit_reached", "zernio_ads_addon_required"]);

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: ProviderError };

/** A synced window: its rows, and whether the source signalled usage close to its limits (pause the account or connection). */
export type Window = { rows: CampaignDayRow[]; pressure: "connection" | "account" | null };

/** What the app keeps about an ad behind a lead (both sources). */
export type AdInfo = {
  id: string;
  adAccountId: string;
  name: string | null;
  adsetId: string | null;
  adsetName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  creativeId: string | null;
  thumbnailUrl: string | null;
};

/** Meta or Zernio does not know the object, as opposed to not answering now. Never proof that it was deleted: they answer the same for one this login may no longer see (`lookAtSwitch`). */
export const isNotFound = (error: ProviderError) => error.kind === "invalid" && /^(meta_100_33$|zernio_(resource|ad)_not_found)/.test(error.code);

import { and, eq, sql } from "drizzle-orm";
import { adset, campaign } from "@/db/schema";
import { type Goal, GOALS, OBJECTIVES } from "@/lib/ad-goals";
import { db } from "@/lib/db";
import type { Result } from "@/lib/team";
import type { Join } from "./steps";

// The campaign, and maybe the ad set, a new ad was asked for in ("Dodaj zestaw", "Dodaj reklamę" in the campaigns view).

export type Target = { goal: Goal; join: Join; campaign: string; adset: string | null };

/** The target by our own copy: the account's own objects, not archived or deleted, with an objective of ours. */
export async function targetFor(accountId: string, { campaignId, adsetId }: Join): Promise<Result<Target>> {
  const [found] = await db
    .select({
      name: campaign.name,
      objective: campaign.objective,
      status: campaign.status,
      shared: sql<boolean>`${campaign.dailyBudget} is not null or ${campaign.lifetimeBudget} is not null`,
      holds: sql<number>`(select count(*) from adset s where s.campaign_id = "campaign"."id" and coalesce(s.own_status, '') not in ('archived', 'deleted'))`.mapWith(Number),
    })
    .from(campaign)
    .where(and(eq(campaign.id, campaignId), eq(campaign.adAccountId, accountId)));
  const [set] = adsetId
    ? await db.select({ name: adset.name, status: adset.ownStatus }).from(adset).where(and(eq(adset.id, adsetId), eq(adset.campaignId, campaignId), eq(adset.adAccountId, accountId)))
    : [];
  const gone = (status: string | null | undefined) => status === "archived" || status === "deleted";
  if (!found || gone(found.status) || (adsetId && (!set || gone(set.status)))) return { ok: false, error: "target_gone" };
  const goal = GOALS.find((g) => OBJECTIVES[g].includes(found.objective ?? ""));
  if (!goal) return { ok: false, error: "target_goal" };
  // Its budget is for all its ad sets, so a new one of ours has no place there, and there is none to join.
  if (!adsetId && found.shared && !found.holds) return { ok: false, error: "campaign_budget" };
  return { ok: true, goal, join: { campaignId, adsetId }, campaign: found.name, adset: set?.name ?? null };
}

/** The campaign of an ad set, for an address that names only the ad set. */
export async function campaignOf(accountId: string, adsetId: string): Promise<string | null> {
  const [row] = await db.select({ id: adset.campaignId }).from(adset).where(and(eq(adset.id, adsetId), eq(adset.adAccountId, accountId)));
  return row?.id ?? null;
}

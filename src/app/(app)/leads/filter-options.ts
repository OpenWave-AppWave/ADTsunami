import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { ad, adAccount, campaign, lead } from "@/db/schema";
import { db } from "@/lib/db";

/** The ad accounts and campaigns that have leads, for the list's filter selects (names only, no personal data). */
export async function leadFilterOptions() {
  const [accounts, campaigns] = await Promise.all([
    db
      .select({ id: adAccount.id, name: adAccount.name })
      .from(adAccount)
      .where(sql`exists (select 1 from ${lead} where ${lead.adAccountId} = ${adAccount.id})`)
      .orderBy(asc(adAccount.name)),
    db
      .select({ id: sql<string>`${lead.campaignId}`, name: sql<string | null>`max(coalesce(${campaign.name}, ${ad.campaignName}))` })
      .from(lead)
      .leftJoin(campaign, eq(campaign.id, lead.campaignId))
      .leftJoin(ad, eq(ad.id, lead.adId))
      // Only leads whose ad is resolved to one of our ad accounts (the list shows no others either).
      .where(and(isNotNull(lead.campaignId), sql`(${lead.organic} or ${lead.adAccountId} is not null)`))
      .groupBy(lead.campaignId)
      .orderBy(sql`2`),
  ]);
  return { accounts, campaigns };
}

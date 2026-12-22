import { eq } from "drizzle-orm";
import { adAccount, metaConnection } from "@/db/schema";
import { livePlanCampaign } from "@/lib/ad-changes";
import { providerFor } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import { metaAmountToMajor } from "@/lib/meta-currency";

const WAIT_MS = 60_000;
const MAX_CAMPAIGN_READS = 40;
// As many ad sets as a campaign's live read asks for (`CAMPAIGN_FIELDS`): a full page may have left some out.
const ADSETS_READ = 200;
/** What surely spends nothing; any other status, an unknown one too, may. */
const STILL = new Set(["paused", "archived", "deleted"]);

/**
 * The daily budgets of everything on an account that may spend now, by the campaign or ad set that holds them, read live.
 * Null when one of them could not be read, or when something spends without a daily budget (a lifetime one): then nobody
 * can say what the account may spend in a day, and autopilot raises nothing.
 */
export async function activeDailyBudgets(accountId: string): Promise<Map<string, number> | null> {
  const [row] = await db.select({ currency: adAccount.currency, connection: metaConnection }).from(adAccount).innerJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId)).where(eq(adAccount.id, accountId));
  const provider = row && (await providerFor(row.connection));
  if (!provider) return null;
  const deadline = Date.now() + WAIT_MS;
  const campaigns = await provider.campaigns(accountId, row.currency, deadline);
  if (!campaigns.ok) return null;
  const budgets = new Map<string, number>();
  let reads = 0;
  for (const c of campaigns.value) {
    if (c.status !== null && STILL.has(c.status)) continue;
    if (c.lifetimeBudget !== null) return null;
    if (c.dailyBudget !== null) {
      budgets.set(c.id, Number(c.dailyBudget));
      continue;
    }
    if (++reads > MAX_CAMPAIGN_READS || Date.now() > deadline) return null;
    const live = await livePlanCampaign(c.id);
    if (!live || live.adsets.length >= ADSETS_READ) return null;
    for (const s of live.adsets) {
      if (s.status === "paused") continue;
      if (s.status !== "active" || s.lifetimeBudget !== null || s.dailyBudget === null) return null;
      budgets.set(s.id, Number(metaAmountToMajor(s.dailyBudget, row.currency)));
    }
  }
  return budgets;
}

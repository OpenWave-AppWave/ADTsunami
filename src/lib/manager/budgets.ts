import { and, eq, gte, sql } from "drizzle-orm";
import { adAccount, adDay, metaConnection } from "@/db/schema";
import { livePlanCampaign } from "@/lib/ad-changes";
import { providerFor, syncWindow } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import { planDay } from "@/lib/manager/settings";
import { metaAmountToMajor } from "@/lib/meta-currency";
import { addDays } from "@/lib/report-period";
import type { Tx } from "@/lib/team";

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

/**
 * What an account spent since Monday, today's part of it, and the whole days left after today until the next Monday.
 * `today` is null until the results were synced on this day: before that nobody knows what yesterday came to.
 */
export async function weekSoFar(tx: Tx | typeof db, accountId: string, now: Date): Promise<{ week: number; today: number | null; daysLeft: number }> {
  const [account] = await tx.select({ timeZone: adAccount.timeZone, syncedAt: adAccount.lastSyncedAt }).from(adAccount).where(eq(adAccount.id, accountId));
  const day = (at: Date) => syncWindow(account?.timeZone ?? "UTC", at).until;
  const today = day(now);
  const { monday } = planDay(now);
  const [spent] = await tx
    .select({ week: sql<string>`coalesce(sum(${adDay.spend}), 0)`, today: sql<string>`coalesce(sum(${adDay.spend}) filter (where ${adDay.day} = ${today}), 0)` })
    .from(adDay)
    .where(and(eq(adDay.adAccountId, accountId), gte(adDay.day, monday)));
  return {
    week: Number(spent.week),
    today: account?.syncedAt && day(account.syncedAt) === today ? Number(spent.today) : null,
    daysLeft: Math.max(0, Math.round((Date.parse(addDays(monday, 6)) - Date.parse(today)) / 86_400_000)),
  };
}

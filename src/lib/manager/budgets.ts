import { and, eq, gte, type SQL, sql } from "drizzle-orm";
import { adAccount, adAccountGoal, adChange, adDay, campaign, metaConnection } from "@/db/schema";
import { livePlanCampaign, STALE } from "@/lib/ad-changes";
import { providerFor, syncWindow } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import { weekRoom } from "@/lib/manager/engine";
import { planDay } from "@/lib/manager/settings";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import { addDays } from "@/lib/report-period";
import type { Tx } from "@/lib/team";

const WAIT_MS = 60_000;
const MAX_CAMPAIGN_READS = 40;
// As many ad sets as a campaign's live read asks for (`CAMPAIGN_FIELDS`): a full page may have left some out.
const ADSETS_READ = 200;
/** A pause nobody knows the outcome of: made twice it changes nothing, so it holds back no other pause. */
export const UNSURE_PAUSE = sql`(${adChange.state} = 'failed' and ${adChange.field} = 'status' and ${adChange.after} = 'paused')`;
/** What surely spends nothing; any other status, an unknown one too, may. */
const STILL = new Set(["paused", "archived", "deleted"]);

/** A campaign whose switched-on ad sets have all ended, by our copy: Meta still calls it active, but it spends nothing. */
export const allEnded = (campaignId: SQL) => sql`(exists (select 1 from adset e where e.campaign_id = ${campaignId} and e.own_status = 'active' and e.end_time <= now())
  and not exists (select 1 from adset e where e.campaign_id = ${campaignId} and coalesce(e.own_status, 'active') = 'active' and coalesce(e.end_time > now(), true)))`;

/**
 * The daily budgets of everything on an account that may spend now, by the campaign or ad set that holds them, read live.
 * Null when one of them could not be read, or when something spends without a daily budget (a lifetime one): then nobody
 * can say what the account may spend in a day, and autopilot raises nothing. What has ended spends nothing.
 */
export async function activeDailyBudgets(accountId: string): Promise<Map<string, number> | null> {
  const [row] = await db.select({ currency: adAccount.currency, connection: metaConnection }).from(adAccount).innerJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId)).where(eq(adAccount.id, accountId));
  const provider = row && (await providerFor(row.connection));
  if (!provider) return null;
  const deadline = Date.now() + WAIT_MS;
  const campaigns = await provider.campaigns(accountId, row.currency, deadline);
  if (!campaigns.ok) return null;
  const budgets = new Map<string, number>();
  // Looked at live before they are left out: an end may have been moved since the sync.
  const over = new Set((await db.select({ id: campaign.id }).from(campaign).where(and(eq(campaign.adAccountId, accountId), allEnded(sql`${campaign.id}`)))).map((c) => c.id));
  let reads = 0;
  for (const c of campaigns.value) {
    if (c.status !== null && STILL.has(c.status)) continue;
    const own = c.dailyBudget !== null || c.lifetimeBudget !== null;
    if (own && !over.has(c.id)) {
      if (c.dailyBudget === null) return null;
      budgets.set(c.id, Number(c.dailyBudget));
      continue;
    }
    if (++reads > MAX_CAMPAIGN_READS || Date.now() > deadline) return null;
    const live = await livePlanCampaign(c.id);
    if (!live || live.adsets.length >= ADSETS_READ) return null;
    const going = live.adsets.filter((s) => s.status !== "paused" && !(s.end && Date.parse(s.end) <= Date.now()));
    if (own) {
      if (going.length && c.dailyBudget === null) return null;
      if (going.length) budgets.set(c.id, Number(c.dailyBudget));
      continue;
    }
    for (const s of going) {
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

/** What all daily budgets of the account may come to within its weekly cap; null when the results were not synced today. */
export async function roomThisWeek(tx: Tx | typeof db, accountId: string, cap: number, now: Date): Promise<number | null> {
  const { week, today, daysLeft } = await weekSoFar(tx, accountId, now);
  return today === null ? null : weekRoom(cap, week, today, daysLeft);
}

/**
 * Whether anything else on the account may spend more than `since` read: a budget changed, or an object switched on, by
 * anyone since then, on its way now, or a moment ago without an answer or without Meta showing it yet: the read may still
 * have had the old amount. What the read did not see must not make room for an increase.
 */
export async function movedSince(tx: Tx | typeof db, accountId: string, objectId: string, since: Date) {
  const { rows } = await tx.execute(sql`
    select 1 from ad_change c
    where c.ad_account_id = ${accountId} and c.object_id <> ${objectId}
      and (c.field in ('daily_budget', 'lifetime_budget') or (c.field = 'status' and c.after = 'active'))
      and ((c.state = 'pending' and c.requested_at > now() - ${STALE}::interval) or c.requested_at >= ${since.toISOString()}::timestamptz at time zone 'UTC' or c.applied_at >= ${since.toISOString()}::timestamptz at time zone 'UTC'
        or (c.error_code = 'change_unknown' and c.requested_at > now() - ${STALE}::interval)
        or (c.state = 'applied' and c.read_back is distinct from c.after and c.applied_at > now() - ${STALE}::interval))
    limit 1`);
  return rows.length > 0;
}

/**
 * Whether a member's raise of a daily budget to `after` fits the account's caps, as autopilot's must: every active budget
 * is read live now, and the answer (null, or the refusal; for a cap with the most that fits it) is asked in the transaction that records the change, under
 * the account's lock, so two raises accepted together cannot pass a cap that each of them alone would keep.
 */
export async function raiseWithinCaps(accountId: string, objectId: string, after: number, currency: string, now = new Date()): Promise<(tx: Tx) => Promise<{ error: string; most?: number | null } | null>> {
  const capsOf = async (tx: Tx | typeof db) => {
    const [goal] = await tx.select({ daily: adAccountGoal.dailySpendCap, weekly: adAccountGoal.weeklySpendCap }).from(adAccountGoal).where(eq(adAccountGoal.adAccountId, accountId));
    return { daily: goal?.daily ? Number(goal.daily) : null, weekly: goal?.weekly ? Number(goal.weekly) : null };
  };
  const readAt = new Date();
  const before = await capsOf(db);
  const budgets = before.daily === null && before.weekly === null ? null : await activeDailyBudgets(accountId);
  return async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`manager_autopilot:${accountId}`}))`);
    const { daily, weekly } = await capsOf(tx);
    if (daily === null && weekly === null) return null;
    if (!budgets?.has(objectId)) return { error: "budgets_unknown" };
    if (await movedSince(tx, accountId, objectId, readAt)) return { error: "change_in_progress" };
    const room = weekly === null ? Infinity : await roomThisWeek(tx, accountId, weekly, now);
    if (room === null) return { error: "spend_unknown" };
    const others = [...budgets].reduce((sum, [id, amount]) => (id === objectId ? sum : sum + amount), 0);
    const limit = Math.min(daily ?? Infinity, room);
    if (others + after <= limit + 1e-9) return null;
    // Down to the smallest amount a member can type.
    const parts = majorToMetaAmount("0.01", currency) === null ? 1 : 100;
    const most = Math.floor((limit - others) * parts + 1e-6) / parts;
    return { error: room < (daily ?? Infinity) ? "weekly_cap" : "daily_cap", most: most > (budgets.get(objectId) as number) ? most : null };
  };
}

import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";
import { accountEvent, adAccount, adAccountReach, adDay, campaign, campaignDay, managerAutopilot, metaConnection, removedAdAccount, user } from "@/db/schema";
import type { AdAccountInfo } from "@/lib/ads-types";
import { db } from "@/lib/db";
import { rewindLeadCursors } from "@/lib/lead-cursors";
import { queueNotification } from "@/lib/notifications";
import { allow } from "@/lib/rate-limit";
import type { Result, Tx } from "@/lib/team";

export const REFRESH_GAP_MS = 5 * 60_000;
const REFRESHES_PER_HOUR = 20;

const INT4 = 2 ** 31;
const int8 = (n: bigint | null) => (n === null || BigInt.asIntN(64, n) === n ? n : null);
/** One entry per account, unknown for a number the columns cannot hold: the listing is stored whole or not at all. */
const storable = (listing: AdAccountInfo[]) => [
  ...new Map(
    listing.map((a) => [
      a.id,
      { ...a, status: a.status !== null && Math.abs(a.status) < INT4 ? a.status : null, disableReason: Math.abs(a.disableReason) < INT4 ? a.disableReason : 0, amountSpentMinor: int8(a.amountSpentMinor), spendCapMinor: int8(a.spendCapMinor) },
    ]),
  ).values(),
];

/**
 * Stores what a complete listing of one connection returned: account details, which accounts it reaches, and
 * "no access" for accounts it supplied that are no longer there. Runs inside the caller's transaction. A tracked account
 * that goes from a known status to disabled (2) queues one email; a status the source did not know (null) changes nothing.
 */
export async function applyListing(tx: Tx, connectionId: string, listing: AdAccountInfo[], now = new Date()) {
  // An empty list where there were accounts is more likely an answer that failed than all of them gone: it marks nothing.
  if (!listing.length && (await tx.select({ id: adAccountReach.adAccountId }).from(adAccountReach).where(eq(adAccountReach.connectionId, connectionId)).limit(1)).length) {
    await tx.update(metaConnection).set({ accountsListedAt: now }).where(eq(metaConnection.id, connectionId));
    return;
  }
  // Accounts a member removed stay out until restored.
  const removed = listing.length ? new Set((await tx.select({ id: removedAdAccount.id }).from(removedAdAccount).where(inArray(removedAdAccount.id, listing.map((a) => a.id)))).map((r) => r.id)) : new Set<string>();
  const accounts = storable(listing).filter((a) => !removed.has(a.id));
  const listedIds = accounts.map((a) => a.id);
  // Locked in id order (no deadlock with another listing), so two listings cannot both see the same transition.
  const before = listedIds.length
    ? await tx.select({ id: adAccount.id, status: adAccount.status, tracked: adAccount.tracked, currency: adAccount.currency, timeZone: adAccount.timeZone }).from(adAccount).where(inArray(adAccount.id, listedIds)).orderBy(adAccount.id).for("update")
    : [];
  const previous = new Map(before.map((b) => [b.id, b]));
  if (accounts.length) {
    await tx
      .insert(adAccount)
      // 0 = unknown: a new account whose status the source did not know. A currency or time zone it did not report (Zernio
      // may not) stays as stored: a guess would change how budgets are read and which day a lead belongs to.
      .values(accounts.map((a) => ({ ...a, status: a.status ?? 0, currency: a.currency ?? previous.get(a.id)?.currency ?? "USD", timeZone: a.timeZone ?? previous.get(a.id)?.timeZone ?? "UTC", connectionId, createdAt: now, updatedAt: now })))
      .onConflictDoUpdate({
        target: adAccount.id,
        set: {
          name: sql`excluded.name`,
          status: sql`case when excluded.status = 0 then ${adAccount.status} else excluded.status end`,
          disableReason: sql`excluded.disable_reason`,
          currency: sql`excluded.currency`,
          timeZone: sql`excluded.time_zone`,
          // Zernio does not report it: keep what a native listing stored.
          amountSpentMinor: sql`coalesce(excluded.amount_spent_minor, ${adAccount.amountSpentMinor})`,
          spendCapMinor: sql`coalesce(excluded.spend_cap_minor, ${adAccount.spendCapMinor})`,
          // Accounts without a source (their connection was removed) get this one, still "disconnected" until tracked.
          connectionId: sql`coalesce(${adAccount.connectionId}, excluded.connection_id)`,
          // Back to ok: no access regained through its source, or a tracked account whose connection was removed is reached again.
          access: sql`case when (${adAccount.access} = 'no_access' and ${adAccount.connectionId} = excluded.connection_id) or (${adAccount.access} = 'disconnected' and ${adAccount.connectionId} is null and ${adAccount.tracked}) then 'ok' else ${adAccount.access} end`,
          updatedAt: now,
        },
      });
  }
  // Leads of an ad account we did not have were dropped as not ours: read the last 90 days again.
  if (accounts.some((a) => !previous.has(a.id))) await rewindLeadCursors(tx, now);
  for (const a of accounts) {
    const old = previous.get(a.id);
    if (a.status !== 2 || !old?.tracked || old.status === 2 || old.status === 0) continue;
    await queueNotification(tx, "ad_account_disabled", a.id, String(a.disableReason));
    await tx.insert(accountEvent).values({ type: "ad_account_disabled", detail: `${a.name} · act_${a.id} · ${a.disableReason}` });
  }
  await tx.delete(adAccountReach).where(eq(adAccountReach.connectionId, connectionId));
  if (accounts.length) await tx.insert(adAccountReach).values(accounts.map((a) => ({ adAccountId: a.id, connectionId })));
  const listed = accounts.map((a) => a.id);
  await tx
    .update(adAccount)
    .set({ access: "no_access", updatedAt: now })
    .where(and(eq(adAccount.connectionId, connectionId), eq(adAccount.access, "ok"), listed.length ? notInArray(adAccount.id, listed) : undefined));
  await tx.update(metaConnection).set({ accountsListedAt: now }).where(eq(metaConnection.id, connectionId));
}

/**
 * Asks the worker to sync an account soon: at most once per account per 5 minutes and 20 times per member per hour.
 * Tracking, switching the source and the Refresh button all go through here, so none of them can bypass the limits.
 */
export async function requestSync(adAccountId: string, memberId: string, now = new Date()): Promise<Result> {
  const [account] = await db.select({ tracked: adAccount.tracked, requested: adAccount.syncRequestedAt }).from(adAccount).where(eq(adAccount.id, adAccountId));
  if (!account) return { ok: false, error: "not_found" };
  if (!account.tracked) return { ok: false, error: "not_tracked" };
  if (account.requested && now.getTime() - account.requested.getTime() < REFRESH_GAP_MS) return { ok: false, error: "refresh_too_soon" };
  if (!allow(`refresh:${memberId}`, REFRESHES_PER_HOUR, 60 * 60_000, now.getTime())) return { ok: false, error: "rate_limited" };
  const [requested] = await db
    .update(adAccount)
    .set({ syncRequestedAt: now })
    .where(and(eq(adAccount.id, adAccountId), eq(adAccount.tracked, true), or(isNull(adAccount.syncRequestedAt), lt(adAccount.syncRequestedAt, new Date(now.getTime() - REFRESH_GAP_MS)))))
    .returning({ id: adAccount.id });
  return requested ? { ok: true } : { ok: false, error: "refresh_too_soon" };
}

/** Tracks an account through a connection that reaches it (its current source when possible) and asks for a first sync. */
export async function setTracked(adAccountId: string, tracked: boolean, memberId: string): Promise<Result> {
  const [account] = await db.select({ connectionId: adAccount.connectionId, access: adAccount.access }).from(adAccount).where(eq(adAccount.id, adAccountId));
  if (!account) return { ok: false, error: "not_found" };
  if (!tracked) {
    await db.transaction(async (tx) => {
      // Under the lock its changes are recorded under: tracked again later, the account waits for a new confirmation.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`manager_autopilot:${adAccountId}`}))`);
      await tx.update(adAccount).set({ tracked: false, updatedAt: new Date() }).where(eq(adAccount.id, adAccountId));
      const off = await tx.update(managerAutopilot).set({ enabled: false, updatedAt: new Date() }).where(and(eq(managerAutopilot.adAccountId, adAccountId), eq(managerAutopilot.enabled, true))).returning({ id: managerAutopilot.adAccountId });
      if (off.length) await tx.insert(accountEvent).values({ type: "autopilot_off", actorId: memberId, detail: `act_${adAccountId} · not tracked` });
    });
    return { ok: true };
  }
  if (account.access === "no_access") return { ok: false, error: "no_access" };
  const reach = await db.select({ connectionId: adAccountReach.connectionId }).from(adAccountReach).where(eq(adAccountReach.adAccountId, adAccountId));
  const source = reach.find((r) => r.connectionId === account.connectionId)?.connectionId ?? reach[0]?.connectionId;
  if (!source) return { ok: false, error: "no_access" };
  await db.update(adAccount).set({ tracked: true, access: "ok", connectionId: source, updatedAt: new Date() }).where(eq(adAccount.id, adAccountId));
  // The first sync also comes with the hourly round, so a refused request (limits) does not undo tracking.
  await requestSync(adAccountId, memberId);
  return { ok: true };
}

/** Switches which connection supplies an account's data (it must reach the account); history stays. */
export async function setSource(adAccountId: string, connectionId: string, memberId: string): Promise<Result> {
  const [account] = await db.select({ connectionId: adAccount.connectionId }).from(adAccount).where(eq(adAccount.id, adAccountId));
  if (!account) return { ok: false, error: "not_found" };
  // Choosing the current source changes nothing: it must not clear a rate-limit wait or a no-access mark.
  if (account.connectionId === connectionId) return { ok: true };
  const [reach] = await db
    .select({ id: adAccountReach.adAccountId })
    .from(adAccountReach)
    .where(and(eq(adAccountReach.adAccountId, adAccountId), eq(adAccountReach.connectionId, connectionId)));
  if (!reach) return { ok: false, error: "not_found" };
  // A sync still running through the old source loses its lease: how it ends says nothing about the new one.
  await db.update(adAccount).set({ connectionId, access: "ok", failures: 0, waitUntil: null, syncLease: null, syncLockedUntil: null, updatedAt: new Date() }).where(eq(adAccount.id, adAccountId));
  await requestSync(adAccountId, memberId);
  return { ok: true };
}

/** Every known ad account with its source and the connections that reach it (the accounts page). */
export async function listAccounts() {
  const [accounts, reach] = await Promise.all([
    db
      .select({
        id: adAccount.id,
        name: adAccount.name,
        status: adAccount.status,
        disableReason: adAccount.disableReason,
        currency: adAccount.currency,
        timeZone: adAccount.timeZone,
        amountSpentMinor: adAccount.amountSpentMinor,
        tracked: adAccount.tracked,
        access: adAccount.access,
        connectionId: adAccount.connectionId,
        connectionStatus: metaConnection.status,
        zernioSyncProblem: adAccount.zernioSyncProblem,
        lastSyncedAt: adAccount.lastSyncedAt,
        spend30: sql<string | null>`(select sum(${campaignDay.spend})::text from ${campaignDay} where "campaign_day"."ad_account_id" = "ad_account"."id" and "campaign_day"."day" >= current_date - 29)`,
      })
      .from(adAccount)
      .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
      .orderBy(desc(adAccount.tracked), asc(adAccount.name)),
    db
      .select({ adAccountId: adAccountReach.adAccountId, connectionId: metaConnection.id, label: metaConnection.label, kind: metaConnection.kind })
      .from(adAccountReach)
      .innerJoin(metaConnection, eq(metaConnection.id, adAccountReach.connectionId)),
  ]);
  return accounts.map((a) => ({ ...a, reach: reach.filter((r) => r.adAccountId === a.id) }));
}

/** One account with its source connection, or null. */
export async function accountDetail(id: string) {
  const [account] = await db
    .select({
      id: adAccount.id,
      name: adAccount.name,
      status: adAccount.status,
      disableReason: adAccount.disableReason,
      currency: adAccount.currency,
      timeZone: adAccount.timeZone,
      tracked: adAccount.tracked,
      access: adAccount.access,
      lastSyncedAt: adAccount.lastSyncedAt,
      storedSince: adAccount.storedSince,
      lastSyncError: adAccount.lastSyncError,
      syncRequestedAt: adAccount.syncRequestedAt,
      waitUntil: adAccount.waitUntil,
      connectionLabel: metaConnection.label,
      connectionStatus: metaConnection.status,
      connectionWaitUntil: metaConnection.waitUntil,
      zernioSyncProblem: adAccount.zernioSyncProblem,
    })
    .from(adAccount)
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adAccount.id, id));
  return account ?? null;
}

export type SyncOf = Pick<typeof adAccount.$inferSelect, "syncRequestedAt" | "lastSyncedAt" | "waitUntil" | "lastSyncError" | "tracked" | "access"> & {
  connectionStatus: (typeof metaConnection.$inferSelect)["status"] | null;
  connectionWaitUntil: Date | null;
};

/**
 * What a page that waits for a sync shows of it, as one text to compare: another one when it is done, failed, has to
 * wait or need not wait any more, and when the account is no longer synced.
 */
export function syncState(a: SyncOf, now = new Date()) {
  const waits = [a.waitUntil, a.connectionWaitUntil];
  return [...[a.syncRequestedAt, a.lastSyncedAt, ...waits].map((at) => at?.getTime()), waits.some((until) => until && until > now), a.lastSyncError, a.tracked, a.access, a.connectionStatus].join();
}

/** Per-campaign sums for an inclusive day range (account currency), most spend first. `mixed`: its results are of more than one kind and do not add up. */
export async function campaignResults(adAccountId: string, since: string, until: string) {
  const mixed = sql<boolean>`coalesce(min(${adDay.resultType}) <> max(${adDay.resultType}), false)`;
  return db
    .select({
      id: campaign.id,
      name: campaign.name,
      status: campaign.status,
      dailyBudget: campaign.dailyBudget,
      lifetimeBudget: campaign.lifetimeBudget,
      spend: sql<string>`sum(${adDay.spend})::text`,
      impressions: sql<string>`sum(${adDay.impressions})::text`,
      clicks: sql<string>`sum(${adDay.clicks})::text`,
      results: sql<string | null>`case when not ${mixed} then sum(${adDay.results})::text end`,
      resultType: sql<string | null>`case when not ${mixed} then max(${adDay.resultType}) end`,
      mixed,
    })
    .from(adDay)
    .innerJoin(campaign, eq(campaign.id, adDay.campaignId))
    .where(and(eq(adDay.adAccountId, adAccountId), gte(adDay.day, since), lte(adDay.day, until)))
    .groupBy(campaign.id, campaign.name, campaign.status, campaign.dailyBudget, campaign.lifetimeBudget)
    .orderBy(desc(sql`sum(${adDay.spend})`));
}

/**
 * Removes an ad account from ADTsunami: its synced results, ad sets, scores and alert rules scoped to it go (cascade),
 * leads and the change history stay, and listings skip it until it is restored.
 */
export async function removeAdAccount(adAccountId: string, memberId: string): Promise<Result> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ name: adAccount.name }).from(adAccount).where(eq(adAccount.id, adAccountId)).for("update");
    if (!row) return { ok: false, error: "not_found" };
    await tx.insert(removedAdAccount).values({ id: adAccountId, name: row.name, removedById: memberId }).onConflictDoNothing();
    await tx.delete(adAccount).where(eq(adAccount.id, adAccountId));
    await tx.insert(accountEvent).values({ type: "ad_account_removed", actorId: memberId, detail: `${row.name} · act_${adAccountId}` });
    return { ok: true };
  });
}

/** Brings a removed ad account back: every connection lists its accounts again at the next worker tick. */
export async function restoreAdAccount(adAccountId: string, memberId: string): Promise<Result> {
  return db.transaction(async (tx) => {
    const [row] = await tx.delete(removedAdAccount).where(eq(removedAdAccount.id, adAccountId)).returning({ name: removedAdAccount.name });
    if (!row) return { ok: false, error: "not_found" };
    await tx.update(metaConnection).set({ accountsListedAt: null });
    await tx.insert(accountEvent).values({ type: "ad_account_restored", actorId: memberId, detail: `${row.name} · act_${adAccountId}` });
    return { ok: true };
  });
}

export async function listRemovedAccounts() {
  return db
    .select({ id: removedAdAccount.id, name: removedAdAccount.name, removedAt: removedAdAccount.removedAt, removedBy: user.name })
    .from(removedAdAccount)
    .leftJoin(user, eq(user.id, removedAdAccount.removedById))
    .orderBy(desc(removedAdAccount.removedAt));
}

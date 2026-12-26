import { and, eq, inArray, isNull, lte, type SQL, sql } from "drizzle-orm";
import { adAccount, adBackfill, adDay, metaConnection } from "@/db/schema";
import type { ProviderError } from "@/lib/ads-types";
import { backoffMs, type Connection, later, outOfTime, PRESSURE_PAUSE_MS, type Provider, providerFor, rewriteDays, storeObjects, syncWindow } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { allow } from "@/lib/rate-limit";
import { addDays } from "@/lib/report-period";
import type { Period } from "@/lib/stats";
import { queriesMade } from "@/lib/zernio";

/**
 * "Fetch older data" (feature 020): a member asks, the worker reads calendar months older than the sync window, newest
 * first, with the sync's own insights call, and rewrites only those months' days. It goes on to the limit, past months
 * without spend (an account may have paused), and keeps Meta's and Zernio's limits like the sync.
 */

// Meta keeps insights for 37 months: the current month and the 36 before it.
const LIMIT_MONTHS = 37;
const CHUNKS_PER_CLAIM = 3;
const ACCOUNTS_PER_TICK = 2;
const LEASE_MS = 10 * 60_000;
const DEADLINE_MS = 4 * 60_000;
const MAX_FAILURES = 5;
/** Of the worker's 100 queries an hour of one ad account through Zernio: the rest is left to the hourly sync, which would wait up to an hour. */
const ZERNIO_QUERIES = 60;
export const BACKFILLS_PER_HOUR = 3;

type Result = { ok: true } | { ok: false; error: string };
type Claim = { id: string; lease: string };

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;

/** The oldest day a backfill reads: the first day of the month 36 months before `today`'s. */
export function backfillLimit(today: string): string {
  const months = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 - (LIMIT_MONTHS - 1);
  return `${Math.floor(months / 12)}-${String((months % 12) + 1).padStart(2, "0")}-01`;
}

/** The month to read that ends on `until`, cut at `limit`. Null past the limit. */
export function backfillChunk(until: string, limit: string): { since: string; until: string } | null {
  if (until < limit) return null;
  return { since: monthStart(until) < limit ? limit : monthStart(until), until };
}

/**
 * A member's "Fetch older data", one at a time per account: goes on from where the last one stopped, or from the newest
 * day stored without the figures of feature 026, and once everything is there reads it all again from the sync window.
 */
export async function requestBackfill(adAccountId: string, memberId: string, now = new Date()): Promise<Result> {
  const [account] = await db.select({ tracked: adAccount.tracked, timeZone: adAccount.timeZone, storedSince: adAccount.storedSince }).from(adAccount).where(eq(adAccount.id, adAccountId));
  if (!account) return { ok: false, error: "not_found" };
  if (!account.tracked) return { ok: false, error: "not_tracked" };
  const [current] = await db.select({ status: adBackfill.status }).from(adBackfill).where(eq(adBackfill.adAccountId, adAccountId));
  if (current?.status === "running") return { ok: true };
  if (!allow(`backfill:${memberId}`, BACKFILLS_PER_HOUR, 60 * 60_000, now.getTime())) return { ok: false, error: "rate_limited" };
  const window = syncWindow(account.timeZone, now);
  const newest = addDays(window.since, -1);
  const [old] = await db
    .select({ day: sql<string | null>`max(${adDay.day})::text` })
    .from(adDay)
    .where(and(eq(adDay.adAccountId, adAccountId), lte(adDay.day, newest), isNull(adDay.outboundClicks)));
  const read = account.storedSince ?? window.since;
  const stopped = read > backfillLimit(window.until) ? addDays(read, -1) : null;
  const from = [stopped, old.day].filter((day) => day !== null).sort().at(-1) ?? newest;
  const nextUntil = from < newest ? from : newest;
  const start = { status: "running" as const, nextUntil, error: null, failures: 0, waitUntil: null, requestedAt: now, finishedAt: null, updatedAt: now };
  // A run that started meanwhile is left alone (the request is answered as done either way).
  await db
    .insert(adBackfill)
    .values({ adAccountId, ...start })
    .onConflictDoUpdate({ target: adBackfill.adAccountId, set: start, setWhere: sql`${adBackfill.status} <> 'running'` });
  return { ok: true };
}

/** What the account page shows; null before the first request. */
export async function backfillState(adAccountId: string) {
  const [row] = await db
    .select({ status: adBackfill.status, fetchedSince: adBackfill.fetchedSince, error: adBackfill.error, waitUntil: adBackfill.waitUntil, finishedAt: adBackfill.finishedAt })
    .from(adBackfill)
    .where(eq(adBackfill.adAccountId, adAccountId));
  return row ?? null;
}

/** Whether the account's data go back to `since`. Rows alone do not say it: a day without spend has none, nor has a day nobody read. It says nothing of where they end: what divides or compares spend asks `periodGap`. */
export async function storedWhole(adAccountId: string, since: string): Promise<boolean> {
  const [row] = await db.select({ storedSince: adAccount.storedSince }).from(adAccount).where(eq(adAccount.id, adAccountId));
  return row !== undefined && row.storedSince !== null && row.storedSince <= since;
}

// The sync runs hourly and waits up to 6 hours after failures: longer without one, and leads have come whose spend has not.
const FRESH_MS = 6 * 60 * 60_000;
// A day that has just ended waits for the next hourly sync: until then the one before midnight stands for it.
const JUST_ENDED_MS = 90 * 60_000;
/** What of a period is missing: days before the data begin (older data can be fetched), or those after a sync that stopped. */
export type Gap = "start" | "end";

/**
 * The one rule of whether a period is known (null): the data go back to its first day, and a sync ran after its last day
 * had ended, or on it within the last 90 minutes, or within 6 hours while that day is today. Leads come by themselves, so without it they would stand
 * against part of what they cost: no cost, ROAS, verdict, score, change or alert by cost then.
 */
export function periodGap(account: Pick<typeof adAccount.$inferSelect, "storedSince" | "lastSyncedAt" | "timeZone">, { since, until }: Period, now = new Date()): Gap | null {
  const { storedSince, lastSyncedAt, timeZone } = account;
  if (storedSince === null || lastSyncedAt === null || storedSince > since) return "start";
  const today = syncWindow(timeZone, now).until;
  // The team's day may have begun before the account's.
  const last = until < today ? until : today;
  const [read, age] = [syncWindow(timeZone, lastSyncedAt).until, now.getTime() - lastSyncedAt.getTime()];
  return read > last || (last === today ? age <= FRESH_MS : read === last && age <= JUST_ENDED_MS) ? null : "end";
}

/** An account with days of a period missing; `storedSince` and `syncedAt`: when its data begin and end. */
export type MissingDays = { id: string; name: string; gap: Gap; storedSince: string | null; syncedAt: Date | null };
export const gapsIn = (accounts: (Pick<typeof adAccount.$inferSelect, "storedSince" | "lastSyncedAt" | "timeZone"> & { id: string; name: string })[], period: Period, now: Date): MissingDays[] =>
  accounts.flatMap((a) => {
    const gap = periodGap(a, period, now);
    return gap ? [{ id: a.id, name: a.name, gap, storedSince: a.storedSince, syncedAt: a.lastSyncedAt }] : [];
  });

/** Those of the accounts whose figures of the period are not all there (`periodGap`). */
export async function missingDays(adAccountIds: string[], period: Period, now = new Date()): Promise<MissingDays[]> {
  const rows = await db
    .select({ id: adAccount.id, name: adAccount.name, storedSince: adAccount.storedSince, lastSyncedAt: adAccount.lastSyncedAt, timeZone: adAccount.timeZone })
    .from(adAccount)
    .where(inArray(adAccount.id, adAccountIds))
    .orderBy(adAccount.name);
  return gapsIn(rows, period, now);
}

/** `periodGap` of one account. */
export const gapOf = async (adAccountId: string, period: Period, now?: Date): Promise<Gap | null> => (await missingDays([adAccountId], period, now))[0]?.gap ?? null;

/** Whether a day was read for the ad account `a`. */
export const dayRead = (day: SQL) => sql`(a.stored_since <= ${day} and (a.last_synced_at at time zone 'UTC' at time zone a.time_zone)::date >= ${day})`;

/** Claims running backfills of tracked accounts whose source is not waiting, each under a fenced lease. */
export async function claimBackfills(limit = ACCOUNTS_PER_TICK, now = new Date()): Promise<Claim[]> {
  const result = await db.execute<{ ad_account_id: string; lease: string }>(sql`
    update ad_backfill set locked_until = ${new Date(now.getTime() + LEASE_MS)}, lease = gen_random_uuid()
    where ad_account_id in (
      select b.ad_account_id from ad_backfill b join ad_account a on a.id = b.ad_account_id join meta_connection c on c.id = a.connection_id
      where b.status = 'running' and a.tracked and a.access = 'ok' and c.status = 'ok'
        and (b.locked_until is null or b.locked_until < ${now})
        and (b.wait_until is null or b.wait_until < ${now})
        and (a.wait_until is null or a.wait_until < ${now})
        and (c.wait_until is null or c.wait_until < ${now})
      order by b.updated_at
      limit ${limit}
      for update of b skip locked
    )
    returning ad_account_id, lease`);
  return result.rows.map((r) => ({ id: r.ad_account_id, lease: r.lease }));
}

/** Reads up to 3 months of one claimed backfill; each month lands in one transaction, only while the lease is ours. */
export async function runBackfill(claim: Claim, deps: { provider?: (c: Connection) => Promise<Provider | null>; now?: Date } = {}): Promise<"running" | "done" | "failed"> {
  const ours = and(eq(adBackfill.adAccountId, claim.id), eq(adBackfill.lease, claim.lease));
  const release = (values: Partial<typeof adBackfill.$inferInsert> = {}) => db.update(adBackfill).set({ ...values, lockedUntil: null, lease: null, updatedAt: new Date() }).where(ours);
  const [row] = await db
    .select({ backfill: adBackfill, account: adAccount, connection: metaConnection })
    .from(adBackfill)
    .innerJoin(adAccount, eq(adAccount.id, adBackfill.adAccountId))
    .innerJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adBackfill.adAccountId, claim.id));
  if (!row) return "failed";
  const { account, connection } = row;
  const provider = await (deps.provider ?? ((c: Connection) => providerFor(c)))(connection);
  if (!provider) {
    await release({ status: "failed", error: "zernio_key_removed", finishedAt: new Date() });
    return "failed";
  }
  const fail = async (error: ProviderError) => {
    if (error.kind === "auth") return release({ status: "failed", error: error.code, finishedAt: new Date() });
    if (error.kind === "rate_limited") {
      // Meta's or Zernio's own wait holds the account's sync too, as the sync does; this process's counter does not.
      if (!error.local) await db.update(adAccount).set({ waitUntil: later(adAccount.waitUntil, error.until) }).where(eq(adAccount.id, account.id));
      return release({ waitUntil: error.until });
    }
    const failures = row.backfill.failures + 1;
    if (failures >= MAX_FAILURES) return release({ status: "failed", error: error.code, failures, finishedAt: new Date() });
    return release({ error: error.code, failures, waitUntil: new Date(Date.now() + backoffMs(failures)) });
  };

  const window = syncWindow(account.timeZone, deps.now ?? new Date());
  const limit = backfillLimit(window.until);
  const newest = addDays(window.since, -1);
  const deadline = Date.now() + DEADLINE_MS;
  let nextUntil = row.backfill.nextUntil;
  for (let n = 0; n < CHUNKS_PER_CLAIM && nextUntil && Date.now() < deadline; n++) {
    // The window moves forward every day: a month never reaches into it.
    const chunk = backfillChunk(nextUntil < newest ? nextUntil : newest, limit);
    if (!chunk) {
      await release({ status: "done", nextUntil: null, finishedAt: new Date() });
      return "done";
    }
    if (connection.kind === "zernio") {
      const { count, until } = queriesMade(account.id);
      if (count >= ZERNIO_QUERIES) {
        await release({ waitUntil: until });
        return "running";
      }
    }
    const result = await provider.days(account.id, chunk.since, chunk.until, deadline);
    if (!result.ok) {
      if (result.error.kind === "transient" && result.error.code === "deadline") await outOfTime(account.id, connection.kind, "older data");
      await fail(result.error);
      break;
    }
    const { rows, pressure } = result.value;
    const stop = chunk.since === limit;
    const written = await db.transaction(async (tx) => {
      const now = new Date();
      // The account first, as the sync does: a refresh may be writing the same campaigns and ads.
      await tx.execute(sql`select 1 from ad_account where id = ${claim.id} for no key update`);
      const [still] = await tx
        .update(adBackfill)
        .set({
          status: stop ? "done" : "running",
          nextUntil: stop ? null : addDays(chunk.since, -1),
          // "Fetched back to" is the oldest month with data: an empty month never moves it.
          ...(rows.length > 0 && { fetchedSince: sql`least(${adBackfill.fetchedSince}, ${chunk.since}::date)` }),
          finishedAt: stop ? now : null,
          failures: 0,
          error: null,
          waitUntil: pressure ? new Date(Date.now() + PRESSURE_PAUSE_MS) : null,
          updatedAt: now,
        })
        .where(ours)
        .returning({ id: adBackfill.adAccountId });
      // The lease expired and another worker took over.
      if (!still) return false;
      await storeObjects(tx, account.id, rows, [], now, now);
      await rewriteDays(tx, account.id, chunk.since, chunk.until, rows, now);
      // Only what reaches the days already read: past a hole it is no part of them.
      await tx.update(adAccount).set({ storedSince: chunk.since }).where(and(eq(adAccount.id, account.id), sql`${adAccount.storedSince} between ${chunk.since}::date and ${chunk.until}::date + 1`));
      return true;
    }).catch(async (error) => {
      await fail({ kind: "invalid", code: "invalid_response" });
      throw error;
    });
    if (!written) return "failed";
    if (pressure === "connection") await db.update(metaConnection).set({ waitUntil: new Date(Date.now() + PRESSURE_PAUSE_MS) }).where(eq(metaConnection.id, connection.id));
    if (pressure === "account") await db.update(adAccount).set({ waitUntil: later(adAccount.waitUntil, new Date(Date.now() + PRESSURE_PAUSE_MS)) }).where(eq(adAccount.id, account.id));
    if (stop) break;
    nextUntil = addDays(chunk.since, -1);
    if (pressure) break;
  }
  await release();
  const [state] = await db.select({ status: adBackfill.status }).from(adBackfill).where(eq(adBackfill.adAccountId, claim.id));
  return state?.status ?? "failed";
}

/** One worker tick: up to 2 claimed backfills, each up to 3 months; returns how many accounts it worked on. */
export async function runBackfills(now = new Date(), signal?: AbortSignal): Promise<number> {
  const claims = await claimBackfills(ACCOUNTS_PER_TICK, now);
  await eachAlone("ads-sync: older data of an account", claims, (claim) => runBackfill(claim), signal);
  return claims.length;
}

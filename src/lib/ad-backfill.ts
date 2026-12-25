import { and, eq, sql } from "drizzle-orm";
import { adAccount, adBackfill, metaConnection } from "@/db/schema";
import type { ProviderError } from "@/lib/ads-types";
import { backoffMs, type Connection, later, PRESSURE_PAUSE_MS, type Provider, providerFor, rewriteDays, storeObjects, syncWindow } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { allow } from "@/lib/rate-limit";
import { addDays } from "@/lib/report-period";

/**
 * "Fetch older data" (feature 020): a member asks, the worker reads calendar months older than the sync window, newest
 * first, with the sync's own insights call, and rewrites only those months' days. It stops at the first whole month
 * without rows or at the limit, and keeps Meta's and Zernio's limits like the sync.
 */

// Meta keeps insights for 37 months: the current month and the 36 before it.
const LIMIT_MONTHS = 37;
const CHUNKS_PER_CLAIM = 3;
const ACCOUNTS_PER_TICK = 2;
const LEASE_MS = 10 * 60_000;
const DEADLINE_MS = 4 * 60_000;
const MAX_FAILURES = 5;
export const BACKFILLS_PER_HOUR = 3;

type Result = { ok: true } | { ok: false; error: string };
type Claim = { id: string; lease: string };

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;

/** The oldest day a backfill reads: the first day of the month 36 months before `today`'s. */
export function backfillLimit(today: string): string {
  const months = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 - (LIMIT_MONTHS - 1);
  return `${Math.floor(months / 12)}-${String((months % 12) + 1).padStart(2, "0")}-01`;
}

/** The month to read that ends on `until`, cut at `limit`; `whole` when it is a whole calendar month. Null past the limit. */
export function backfillChunk(until: string, limit: string): { since: string; until: string; whole: boolean } | null {
  if (until < limit) return null;
  const since = monthStart(until) < limit ? limit : monthStart(until);
  return { since, until, whole: since === monthStart(until) && addDays(until, 1).endsWith("-01") };
}

/** A member's "Fetch older data": starts a backfill from the day before the sync window; one at a time per account. */
export async function requestBackfill(adAccountId: string, memberId: string, now = new Date()): Promise<Result> {
  const [account] = await db.select({ tracked: adAccount.tracked, timeZone: adAccount.timeZone }).from(adAccount).where(eq(adAccount.id, adAccountId));
  if (!account) return { ok: false, error: "not_found" };
  if (!account.tracked) return { ok: false, error: "not_tracked" };
  const [current] = await db.select({ status: adBackfill.status }).from(adBackfill).where(eq(adBackfill.adAccountId, adAccountId));
  if (current?.status === "running") return { ok: true };
  if (!allow(`backfill:${memberId}`, BACKFILLS_PER_HOUR, 60 * 60_000, now.getTime())) return { ok: false, error: "rate_limited" };
  const nextUntil = addDays(syncWindow(account.timeZone, now).since, -1);
  const start = { status: "running" as const, nextUntil, error: null, failures: 0, waitUntil: null, requestedById: memberId, requestedAt: now, finishedAt: null, updatedAt: now };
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

/**
 * Whether every day of the account from `since` on was read: the sync's window, what older rows and "Fetch older data"
 * reach back to, or all there is once that is done. A first row after `since` alone says nothing: the account may have
 * spent nothing before, or nobody asked.
 */
export async function storedWhole(adAccountId: string, since: string): Promise<boolean> {
  const [row] = await db
    .select({
      syncedAt: adAccount.lastSyncedAt,
      timeZone: adAccount.timeZone,
      status: adBackfill.status,
      nextUntil: adBackfill.nextUntil,
      fetchedSince: adBackfill.fetchedSince,
      first: sql<string | null>`(select min(d.day)::text from ad_day d where d.ad_account_id = ${adAccount.id})`,
    })
    .from(adAccount)
    .leftJoin(adBackfill, eq(adBackfill.adAccountId, adAccount.id))
    .where(eq(adAccount.id, adAccountId));
  if (!row) return false;
  if (row.status === "done") return true;
  return [row.first, row.fetchedSince, row.nextUntil && addDays(row.nextUntil, 1), row.syncedAt && syncWindow(row.timeZone, row.syncedAt).since].some((day) => day && day <= since);
}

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
    const result = await provider.days(account.id, chunk.since, chunk.until, deadline);
    if (!result.ok) {
      await fail(result.error);
      break;
    }
    const { rows, pressure } = result.value;
    const stop = (rows.length === 0 && chunk.whole) || chunk.since === limit;
    const written = await db.transaction(async (tx) => {
      const now = new Date();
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

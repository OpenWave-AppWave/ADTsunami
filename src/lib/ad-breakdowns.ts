import { and, eq, lt } from "drizzle-orm";
import { ad, adAccount, adset, breakdownCache, campaign, metaConnection } from "@/db/schema";
import { MEMBER_TIMEOUT_MS } from "@/lib/ads-http";
import type { Breakdown, BreakdownLevel } from "@/lib/ads-types";
import { backfillLimit } from "@/lib/ad-backfill";
import { type Connection, later, PRESSURE_PAUSE_MS, type Provider, providerFor, syncWindow } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import type { Dimension } from "@/lib/meta-insights";
import { allow } from "@/lib/rate-limit";

/**
 * Breakdowns on demand (feature 020): Meta's figures of one object (or the whole ad account) over a period split by
 * placement, age or gender, read live through the account's own connection and kept 6 hours.
 */

const TTL_MS = 6 * 60 * 60_000;
export const BREAKDOWNS_PER_MINUTE = 10;

export type BreakdownRequest = { adAccountId: string; level: BreakdownLevel; objectId: string | null; dimension: Dimension; since: string; until: string };
export type BreakdownResult = { ok: true; breakdown: Breakdown; fetchedAt: Date } | { ok: false; error: "not_found" | "invalid" | "rate_limited" | "not_available" | "meta_unavailable" };

const OBJECTS = { campaign, adset, ad } as const;

/** Whether `id` is a campaign, ad set or ad of the ad account (account level: no object). */
async function belongs(level: BreakdownLevel, id: string | null, adAccountId: string) {
  if (level === "account") return id === null;
  if (!id) return false;
  const table = OBJECTS[level];
  const [found] = await db.select({ id: table.id }).from(table).where(and(eq(table.id, id), eq(table.adAccountId, adAccountId)));
  return Boolean(found);
}

/**
 * One breakdown for a member: refused for ad accounts the team does not track and objects of other accounts; a cached
 * answer younger than 6 hours costs no call; live reads are limited per member and wait while the account or its
 * connection waits. A source that refuses the breakdown gives `not_available`.
 */
export async function breakdownFor(memberId: string, request: BreakdownRequest, deps: { provider?: (c: Connection) => Promise<Provider | null>; now?: Date } = {}): Promise<BreakdownResult> {
  const now = deps.now ?? new Date();
  const { adAccountId, level, objectId, dimension, since, until } = request;
  const [row] = await db
    .select({ tracked: adAccount.tracked, timeZone: adAccount.timeZone, waitUntil: adAccount.waitUntil, connection: metaConnection })
    .from(adAccount)
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adAccount.id, adAccountId));
  if (!row?.tracked || !(await belongs(level, objectId, adAccountId))) return { ok: false, error: "not_found" };
  // Meta answers nothing before its 37-month limit or after the account's today.
  const today = syncWindow(row.timeZone, now).until;
  if (since > until || since < backfillLimit(today) || until > today) return { ok: false, error: "invalid" };
  const key = `${adAccountId}|${level}:${objectId ?? "-"}|${dimension}|${since}|${until}`;
  const [cached] = await db.select().from(breakdownCache).where(eq(breakdownCache.key, key));
  if (cached && now.getTime() - cached.fetchedAt.getTime() < TTL_MS) return { ok: true, breakdown: { segments: cached.segments, resultType: cached.resultType }, fetchedAt: cached.fetchedAt };
  if (!row.connection || row.connection.status !== "ok") return { ok: false, error: "meta_unavailable" };
  if ([row.waitUntil, row.connection.waitUntil].some((d) => d && d > now)) return { ok: false, error: "rate_limited" };
  if (!allow(`breakdown:${memberId}`, BREAKDOWNS_PER_MINUTE, 60_000, now.getTime())) return { ok: false, error: "rate_limited" };
  const provider = await (deps.provider ?? ((c: Connection) => providerFor(c, MEMBER_TIMEOUT_MS)))(row.connection);
  if (!provider) return { ok: false, error: "meta_unavailable" };
  const result = await provider.breakdown(adAccountId, level, objectId, dimension, since, until);
  if (!result.ok) {
    const { error } = result;
    if (error.kind === "rate_limited") {
      // The insights throttle is the sync's too: the whole account waits when Meta or Zernio asked, never for a counter
      // of this process (it says nothing about the provider and would hold the worker's sync for an hour).
      if (!error.local) await db.update(adAccount).set({ waitUntil: later(adAccount.waitUntil, error.until) }).where(eq(adAccount.id, adAccountId));
      return { ok: false, error: "rate_limited" };
    }
    return { ok: false, error: error.kind === "invalid" ? "not_available" : "meta_unavailable" };
  }
  // Usage close to Meta's limits pauses the account (or the whole connection) as the sync does.
  const pause = new Date(now.getTime() + PRESSURE_PAUSE_MS);
  if (result.value.pressure === "account") await db.update(adAccount).set({ waitUntil: later(adAccount.waitUntil, pause) }).where(eq(adAccount.id, adAccountId));
  if (result.value.pressure === "connection") await db.update(metaConnection).set({ waitUntil: later(metaConnection.waitUntil, pause) }).where(eq(metaConnection.id, row.connection.id));
  const values = { segments: result.value.segments, resultType: result.value.resultType, fetchedAt: now };
  await db.transaction(async (tx) => {
    await tx.delete(breakdownCache).where(and(eq(breakdownCache.adAccountId, adAccountId), lt(breakdownCache.fetchedAt, new Date(now.getTime() - TTL_MS))));
    await tx.insert(breakdownCache).values({ key, adAccountId, ...values }).onConflictDoUpdate({ target: breakdownCache.key, set: values });
  });
  return { ok: true, breakdown: { segments: values.segments, resultType: values.resultType }, fetchedAt: now };
}

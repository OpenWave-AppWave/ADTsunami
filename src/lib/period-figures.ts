import { and, eq, inArray, lt } from "drizzle-orm";
import { adAccount, metaConnection, periodCache, type PeriodFigures, type PeriodLevel } from "@/db/schema";
import type { Sums } from "@/lib/ad-analysis";
import { MEMBER_TIMEOUT_MS } from "@/lib/ads-http";
import type { PeriodById } from "@/lib/ads-types";
import { later, pauseFor, type ProviderDeps, providerFor } from "@/lib/ads-sync";
import type { TreeFilters } from "@/lib/ads-tree";
import { db, withoutQueryValues } from "@/lib/db";
import { reachOf } from "@/lib/meta-insights";
import { allow, used } from "@/lib/rate-limit";
import type { Period } from "@/lib/stats";

/**
 * Figures of a whole period that add up neither over days nor over objects (feature 026): reach and unique outbound
 * clicks, with Meta's own impressions and spend of the same read. One call per ad account, level and period, for every
 * object of the level, kept 6 hours for the whole team. A read that failed is never kept as a value.
 */

const TTL_MS = 6 * 60 * 60_000;
/** A failed read is not asked again by every refresh of the page. */
const RETRY_MS = 60_000;
const READS_PER_HOUR = 60;
/**
 * Queries an hour these reads may take of one ad account through Zernio, which allows 120: the worker counts up to 100 of
 * its own, so these alone never take the sync's. Breakdowns count apart from both. A
 * native connection has Meta's usage headers instead (`pauseFor`).
 */
const ZERNIO_QUERIES = 20;
/** Rows of one answer: a longer list takes a query for each part. */
const PAGE_ROWS = 500;
/** The longest anybody waits; the read goes on and is there the next time. */
const PATIENCE_MS = 20_000;

/** What was read, by level: a level that is missing is not known. */
export type PeriodReads = Partial<Record<PeriodLevel, PeriodById>>;
export type PeriodError = "rate_limited" | "slow" | "unavailable";

/**
 * The levels a view of the campaigns needs: its rows', and with `total` the one its sum comes from (the account, or the
 * open campaign or ad set), because Meta alone can count people once. A searched or filtered list has no such row.
 */
export function periodLevels(f: Pick<TreeFilters, "level" | "campaign" | "adset" | "q" | "state">, total = true): PeriodLevel[] {
  // The campaign of an open ad set shows the figures of that ad set alone.
  const rows = f.adset && f.level === "campaign" ? "adset" : f.level;
  const whole = f.adset ? "adset" : f.campaign ? "campaign" : "account";
  return total && !f.q && !f.state && whole !== rows ? [rows, whole] : [rows];
}

/** Meta's row as the figures of the view. */
export const periodSums = (p: PeriodFigures | undefined): Pick<Sums, "reach" | "reachImpressions" | "uniqueOutboundClicks" | "uniqueOutboundSpend"> => ({
  reach: reachOf(p),
  reachImpressions: p?.impressions ?? null,
  uniqueOutboundClicks: p?.uniqueOutboundClicks ?? null,
  uniqueOutboundSpend: p?.spend ?? null,
});

/** What of `levels` was read within 6 hours; asks nobody. */
export async function knownPeriod(adAccountId: string, { since, until }: Period, levels: PeriodLevel[], now = new Date()): Promise<PeriodReads> {
  const rows = await db
    .select({ level: periodCache.level, objects: periodCache.objects, fetchedAt: periodCache.fetchedAt })
    .from(periodCache)
    .where(and(eq(periodCache.adAccountId, adAccountId), inArray(periodCache.level, levels), eq(periodCache.since, since), eq(periodCache.until, until)));
  return Object.fromEntries(rows.filter((r) => now.getTime() - r.fetchedAt.getTime() < TTL_MS).map((r) => [r.level, r.objects]));
}

const spend = (adAccountId: string) => allow(budgetOf(adAccountId), ZERNIO_QUERIES, 3_600_000);
const budgetOf = (adAccountId: string) => `period-account:${adAccountId}`;

type Read = { error: PeriodError | null };
// shortcut: per process like the rate limits, for the one web container; move to Postgres if web scales out.
const reads = new Map<string, { answer: Promise<Read>; failed: boolean }>();

async function read(adAccountId: string, { since, until }: Period, level: PeriodLevel, deps: ProviderDeps): Promise<Read> {
  const now = new Date();
  const [row] = await db.select({ waitUntil: adAccount.waitUntil, connection: metaConnection }).from(adAccount).innerJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId)).where(and(eq(adAccount.id, adAccountId), eq(metaConnection.status, "ok")));
  if (!row) return { error: "unavailable" };
  if ([row.waitUntil, row.connection.waitUntil].some((until) => until && until > now)) return { error: "rate_limited" };
  const zernio = row.connection.kind === "zernio";
  if (zernio && used(budgetOf(adAccountId)) >= ZERNIO_QUERIES) return { error: "rate_limited" };
  if (zernio) spend(adAccountId);
  const provider = await (deps.provider ?? ((c) => providerFor(c, MEMBER_TIMEOUT_MS)))(row.connection);
  const result = await provider?.reach(level, adAccountId, since, until);
  if (!result?.ok) {
    if (result?.error.kind !== "rate_limited") return { error: "unavailable" };
    // Meta's or Zernio's own wait is the sync's too; this process's counter says nothing about them.
    if (!result.error.local) await db.update(adAccount).set({ waitUntil: later(adAccount.waitUntil, result.error.until) }).where(eq(adAccount.id, adAccountId));
    return { error: "rate_limited" };
  }
  const { objects, pressure } = result.value;
  // The first part was counted when the read began.
  for (let rows = PAGE_ROWS; zernio && rows < Object.keys(objects).length; rows += PAGE_ROWS) spend(adAccountId);
  await pauseFor(pressure, adAccountId, row.connection.id);
  const values = { objects, fetchedAt: new Date() };
  await db.transaction(async (tx) => {
    await tx.delete(periodCache).where(and(eq(periodCache.adAccountId, adAccountId), lt(periodCache.fetchedAt, new Date(now.getTime() - TTL_MS))));
    await tx.insert(periodCache).values({ adAccountId, level, since, until, ...values }).onConflictDoUpdate({ target: [periodCache.adAccountId, periodCache.level, periodCache.since, periodCache.until], set: values });
  });
  return { error: null };
}

/**
 * Reads the `levels` that are not known yet for a member, one after another, and says what went wrong, if anything did:
 * never an exception, and never longer than `patienceMs`. The same read asked for twice goes out once. `again`: a member
 * pressed "Try again", so a failure still remembered is asked once more, within the same limits.
 */
export async function readPeriod(memberId: string, adAccountId: string, period: Period, levels: PeriodLevel[], deps: ProviderDeps & { patienceMs?: number; again?: boolean } = {}): Promise<PeriodError | null> {
  const all = async (): Promise<PeriodError | null> => {
    const known = await knownPeriod(adAccountId, period, levels);
    for (const level of levels) {
      if (known[level]) continue;
      const key = `${adAccountId}|${level}|${period.since}|${period.until}`;
      let running = reads.get(key);
      if (!running || (running.failed && deps.again)) {
        if (!allow(`period:${memberId}`, READS_PER_HOUR, 3_600_000)) return "rate_limited";
        const started = { answer: withoutQueryValues(read(adAccountId, period, level, deps)).catch((): Read => ({ error: "unavailable" })), failed: false };
        running = started;
        reads.set(key, started);
        // Another read may have taken its place by then.
        const forget = () => void (reads.get(key) === started && reads.delete(key));
        void started.answer.then(({ error }) => {
          if (!error) return forget();
          started.failed = true;
          setTimeout(forget, RETRY_MS).unref();
        });
      }
      const { error } = await running.answer;
      if (error) return error;
    }
    return null;
  };
  let timer: NodeJS.Timeout | undefined;
  const slow = new Promise<PeriodError>((resolve) => (timer = setTimeout(resolve, deps.patienceMs ?? PATIENCE_MS, "slow")));
  return Promise.race([all().catch((): PeriodError => "unavailable"), slow]).finally(() => clearTimeout(timer));
}

/** Meta's row of one object, or of the account itself, over a period, read when nobody did within 6 hours; null with why when it is not known. */
export async function readObject(memberId: string, adAccountId: string, period: Period, level: PeriodLevel, id: string, deps?: ProviderDeps): Promise<{ figures: PeriodFigures | null; error: PeriodError | null }> {
  const error = await readPeriod(memberId, adAccountId, period, [level], deps);
  const figures = (await knownPeriod(adAccountId, period, [level]))[level]?.[id];
  return { figures: figures && reachOf(figures) !== null ? figures : null, error };
}

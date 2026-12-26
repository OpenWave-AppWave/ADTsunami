import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ad, adAccount, breakdownCache, campaign, metaConnection } from "@/db/schema";
import { BREAKDOWNS_PER_MINUTE, breakdownFor, type BreakdownRequest } from "@/lib/ad-breakdowns";
import type { Breakdown, Outcome } from "@/lib/ads-types";
import type { Provider } from "@/lib/ads-sync";
import { db } from "@/lib/db";

// Feature 020, breakdowns on demand. These tests own the ads tables (like ads.db.test.ts). In Europe/Warsaw on
// 2026-12-20 the account's today is 2026-12-20 and Meta's 37 months start on 2023-12-01.
const NOW = new Date("2026-12-20T12:00:00Z");
const connectionId = randomUUID();
const PLACEMENT: Breakdown = { segments: [{ key: "facebook:feed", spend: 60, impressions: 5000, linkClicks: 90, results: 4 }], resultType: "lead" };
const request = (extra: Partial<BreakdownRequest> = {}): BreakdownRequest => ({ adAccountId: "971", level: "ad", objectId: "7971", dimension: "placement", since: "2026-11-21", until: "2026-12-20", ...extra });

/** A source answering `outcome` to every breakdown read, counting the reads. */
function source(outcome: Outcome<Breakdown> = { ok: true, value: PLACEMENT }) {
  const calls: unknown[][] = [];
  const provider = async () =>
    ({
      breakdown: async (...args: unknown[]) => {
        calls.push(args);
        return outcome;
      },
    }) as unknown as Provider;
  return { calls, provider };
}

async function clean() {
  await db.execute(
    sql`delete from ad_backfill; delete from breakdown_cache; delete from lead_event; delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`,
  );
}

beforeAll(async () => {
  await clean();
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Native", accountsListedAt: new Date() });
  await db.insert(adAccount).values([
    { id: "971", name: "Sklep 971", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId },
    { id: "972", name: "Old 972", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: false, connectionId },
  ]);
  await db.insert(campaign).values([
    { id: "9971", adAccountId: "971", name: "Zima" },
    { id: "9972", adAccountId: "972", name: "Obca" },
  ]);
  await db.insert(ad).values([
    { id: "7971", adAccountId: "971", campaignId: "9971", name: "Karuzela" },
    { id: "7972", adAccountId: "972", campaignId: "9972", name: "Obca reklama" },
  ]);
});

beforeEach(async () => {
  await db.delete(breakdownCache);
  await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, "971"));
  await db.update(metaConnection).set({ waitUntil: null }).where(eq(metaConnection.id, connectionId));
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

describe("breakdownFor", () => {
  it("refuses untracked accounts, objects of another account and broken periods without reading Meta", async () => {
    const { calls, provider } = source();
    const member = randomUUID();
    for (const [extra, error] of [
      [{ adAccountId: "972", objectId: "7972" }, "not_found"],
      [{ adAccountId: "972", level: "account", objectId: null }, "not_found"],
      [{ adAccountId: "979", level: "account", objectId: null }, "not_found"],
      [{ objectId: "7972" }, "not_found"],
      [{ level: "campaign", objectId: "9972" }, "not_found"],
      [{ level: "account", objectId: "7971" }, "not_found"],
      [{ level: "adset", objectId: null }, "not_found"],
      [{ until: "2026-12-21" }, "invalid"],
      [{ since: "2023-11-30" }, "invalid"],
      [{ since: "2026-12-10", until: "2026-12-01" }, "invalid"],
    ] as [Partial<BreakdownRequest>, string][]) {
      expect(await breakdownFor(member, request(extra), { provider, now: NOW }), JSON.stringify(extra)).toEqual({ ok: false, error });
    }
    expect(calls).toEqual([]);
  });

  it("reads Meta once and answers from the cache for 6 hours", async () => {
    const { calls, provider } = source();
    const member = randomUUID();
    expect(await breakdownFor(member, request(), { provider, now: NOW })).toEqual({ ok: true, breakdown: PLACEMENT, fetchedAt: NOW });
    expect(calls).toEqual([["971", "ad", "7971", "placement", "2026-11-21", "2026-12-20"]]);
    const later = new Date(NOW.getTime() + 6 * 60 * 60_000 - 1000);
    expect(await breakdownFor(member, request(), { provider, now: later })).toEqual({ ok: true, breakdown: PLACEMENT, fetchedAt: NOW });
    expect(calls).toHaveLength(1);
    // Another dimension or period is another read.
    await breakdownFor(member, request({ dimension: "age" }), { provider, now: NOW });
    await breakdownFor(member, request({ level: "account", objectId: null }), { provider, now: NOW });
    expect(calls).toHaveLength(3);
    const stale = new Date(NOW.getTime() + 6 * 60 * 60_000 + 1000);
    expect(await breakdownFor(member, request(), { provider, now: stale })).toMatchObject({ ok: true, fetchedAt: stale });
    expect(calls).toHaveLength(4);
    // Expired readings of the account are dropped when a new one is stored.
    expect((await db.select({ key: breakdownCache.key }).from(breakdownCache)).map((r) => r.key)).toEqual(["v2|971|ad:7971|placement|2026-11-21|2026-12-20"]);
  });

  it("reads anew what was kept while results of every kind were added up", async () => {
    const { calls, provider } = source();
    await db.insert(breakdownCache).values({ key: "971|ad:7971|placement|2026-11-21|2026-12-20", adAccountId: "971", segments: [], resultType: "lead", fetchedAt: NOW });
    expect(await breakdownFor(randomUUID(), request(), { provider, now: NOW })).toMatchObject({ ok: true, breakdown: PLACEMENT });
    expect(calls).toHaveLength(1);
  });

  it("limits live reads per member, but not cached answers", async () => {
    const { calls, provider } = source();
    const member = randomUUID();
    const days = Array.from({ length: BREAKDOWNS_PER_MINUTE + 1 }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);
    for (const since of days.slice(0, BREAKDOWNS_PER_MINUTE)) expect(await breakdownFor(member, request({ since }), { provider, now: NOW })).toMatchObject({ ok: true });
    expect(await breakdownFor(member, request({ since: days.at(-1) }), { provider, now: NOW })).toEqual({ ok: false, error: "rate_limited" });
    expect(await breakdownFor(member, request({ since: days[0] }), { provider, now: NOW })).toMatchObject({ ok: true });
    expect(await breakdownFor(randomUUID(), request({ since: days.at(-1) }), { provider, now: NOW })).toMatchObject({ ok: true });
    expect(calls).toHaveLength(BREAKDOWNS_PER_MINUTE + 1);
  });

  it("waits while the account or its connection waits, and a rate limit from Meta makes the account wait", async () => {
    const { calls, provider } = source();
    const until = new Date(NOW.getTime() + 15 * 60_000);
    await db.update(adAccount).set({ waitUntil: until }).where(eq(adAccount.id, "971"));
    expect(await breakdownFor(randomUUID(), request(), { provider, now: NOW })).toEqual({ ok: false, error: "rate_limited" });
    await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, "971"));
    await db.update(metaConnection).set({ waitUntil: until }).where(eq(metaConnection.id, connectionId));
    expect(await breakdownFor(randomUUID(), request(), { provider, now: NOW })).toEqual({ ok: false, error: "rate_limited" });
    expect(calls).toEqual([]);
    await db.update(metaConnection).set({ waitUntil: null }).where(eq(metaConnection.id, connectionId));

    const waitOf = async () => (await db.select({ waitUntil: adAccount.waitUntil }).from(adAccount).where(eq(adAccount.id, "971")))[0].waitUntil;
    // This process's own query counter is not Meta or Zernio asking: the account keeps syncing.
    const counted = source({ ok: false, error: { kind: "rate_limited", until, local: true } });
    expect(await breakdownFor(randomUUID(), request(), { provider: counted.provider, now: NOW })).toEqual({ ok: false, error: "rate_limited" });
    expect(await waitOf()).toBeNull();
    const limited = source({ ok: false, error: { kind: "rate_limited", until } });
    expect(await breakdownFor(randomUUID(), request(), { provider: limited.provider, now: NOW })).toEqual({ ok: false, error: "rate_limited" });
    expect(await waitOf()).toEqual(until);
    await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, "971"));

    // Meta's usage headers close to the limit: the answer is kept and the account (or connection) pauses 15 minutes.
    const busy = source({ ok: true, value: { ...PLACEMENT, pressure: "account" } } as Outcome<Breakdown>);
    expect(await breakdownFor(randomUUID(), request({ dimension: "age" }), { provider: busy.provider, now: NOW })).toMatchObject({ ok: true, breakdown: PLACEMENT });
    expect(await waitOf()).toEqual(until);
    await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, "971"));
    const crowded = source({ ok: true, value: { ...PLACEMENT, pressure: "connection" } } as Outcome<Breakdown>);
    await breakdownFor(randomUUID(), request({ dimension: "gender" }), { provider: crowded.provider, now: NOW });
    expect((await db.select({ waitUntil: metaConnection.waitUntil }).from(metaConnection).where(eq(metaConnection.id, connectionId)))[0].waitUntil).toEqual(until);
    expect(await waitOf()).toBeNull();
    await db.update(metaConnection).set({ waitUntil: null }).where(eq(metaConnection.id, connectionId));
  });

  it("a refused breakdown is not available, a failed read is unavailable, and neither replaces the cache", async () => {
    const member = randomUUID();
    await breakdownFor(member, request(), { provider: source().provider, now: NOW });
    const stale = new Date(NOW.getTime() + 7 * 60 * 60_000);
    const refused = source({ ok: false, error: { kind: "invalid", code: "zernio_invalid_field_value" } });
    expect(await breakdownFor(member, request(), { provider: refused.provider, now: stale })).toEqual({ ok: false, error: "not_available" });
    const down = source({ ok: false, error: { kind: "transient", code: "timeout" } });
    expect(await breakdownFor(member, request(), { provider: down.provider, now: stale })).toEqual({ ok: false, error: "meta_unavailable" });
    expect(await db.select({ fetchedAt: breakdownCache.fetchedAt }).from(breakdownCache)).toEqual([{ fetchedAt: NOW }]);
  });

  it("cached breakdowns go with their ad account", async () => {
    await breakdownFor(randomUUID(), request(), { provider: source().provider, now: NOW });
    expect(await db.select().from(breakdownCache)).toHaveLength(1);
    await db.delete(adAccount).where(eq(adAccount.id, "971"));
    expect(await db.select().from(breakdownCache)).toEqual([]);
  });
});

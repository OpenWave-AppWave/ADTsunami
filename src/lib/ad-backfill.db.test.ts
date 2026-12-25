import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adAccount, adBackfill, adDay, campaign, campaignDay, metaConnection } from "@/db/schema";
import { claimBackfills, requestBackfill, runBackfill } from "@/lib/ad-backfill";
import type { CampaignDayRow, Outcome, ProviderError, Window } from "@/lib/ads-types";
import { PRESSURE_PAUSE_MS, type Provider } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import { createMember } from "@/lib/team";

// Feature 020, "Fetch older data". These tests own the ads tables (like ads.db.test.ts). The clock is fixed: in
// Europe/Warsaw on 2026-12-20 the sync window is 2026-11-21..2026-12-20, so the backfill starts with 2026-11-01..20.
const NOW = new Date("2026-12-20T12:00:00Z");
const ACCOUNT = "961";
const connectionId = randomUUID();
let memberId: string;
let otherMemberId: string;

const row = (day: string, adId = "79611"): CampaignDayRow => ({
  adId,
  adName: `Ad ${adId}`,
  adsetId: "89611",
  adsetName: "Polska",
  campaignId: "99611",
  campaignName: "Zima",
  objective: "OUTCOME_LEADS",
  day,
  spend: "10.00",
  impressions: BigInt(1000),
  clicks: BigInt(20),
  results: "2",
  resultType: "lead",
  linkClicks: BigInt(12),
  landingPageViews: BigInt(8),
  videoPlays: null,
  thruplays: null,
  outboundClicks: BigInt(9),
  purchases: BigInt(3),
  purchaseValue: "120.50",
});

/** A source with data in the given months (one row on each month's first day of the range); every call is recorded. */
function source(months: string[], answer?: (since: string) => Outcome<Window> | undefined) {
  const calls: [string, string][] = [];
  const provider = async () =>
    ({
      days: async (_id: string, since: string, until: string) => {
        calls.push([since, until]);
        const forced = answer?.(since);
        if (forced) return forced;
        return { ok: true, value: { rows: months.includes(since.slice(0, 7)) ? [row(since)] : [], pressure: null } };
      },
    }) as unknown as Provider;
  return { calls, provider };
}

const state = async () => (await db.select().from(adBackfill).where(eq(adBackfill.adAccountId, ACCOUNT)))[0];
const days = async () => (await db.select({ day: adDay.day, fetchedAt: adDay.fetchedAt, linkClicks: adDay.linkClicks, outboundClicks: adDay.outboundClicks, purchases: adDay.purchases, purchaseValue: adDay.purchaseValue }).from(adDay).where(eq(adDay.adAccountId, ACCOUNT)).orderBy(adDay.day));
/** A running backfill (as a request leaves it, without counting against the member's limit), claimed at the fixed clock. */
async function startAndClaim(nextUntil = "2026-11-20") {
  const start = { status: "running" as const, nextUntil, failures: 0, error: null, waitUntil: null, finishedAt: null, requestedAt: NOW, requestedById: memberId };
  await db.insert(adBackfill).values({ adAccountId: ACCOUNT, ...start }).onConflictDoUpdate({ target: adBackfill.adAccountId, set: start });
  const [claim] = await claimBackfills(2, NOW);
  expect(claim?.id).toBe(ACCOUNT);
  return claim;
}

async function clean() {
  await db.execute(
    sql`delete from ad_backfill; delete from breakdown_cache; delete from lead_event; delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`,
  );
}

beforeAll(async () => {
  await clean();
  const tag = randomBytes(4).toString("hex");
  const a = await createMember(`backfill.${tag}@db-test.example`, "Backfill Tester", "db-test-password-1234");
  const b = await createMember(`backfill2.${tag}@db-test.example`, "Other Tester", "db-test-password-1234");
  if (!a.ok || !b.ok) throw new Error("member");
  memberId = a.userId;
  otherMemberId = b.userId;
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Native", accountsListedAt: new Date() });
  await db.insert(adAccount).values([
    { id: ACCOUNT, name: "Sklep 961", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId },
    { id: "962", name: "Old 962", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: false, connectionId },
  ]);
});

beforeEach(async () => {
  await db.execute(sql`delete from ad_backfill; delete from ad_day; delete from campaign_day`);
  await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, ACCOUNT));
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

describe("asking for older data", () => {
  it("is refused for untracked and unknown accounts, starts the day before the window, and is idempotent while it runs", async () => {
    expect(await requestBackfill("962", memberId, NOW)).toEqual({ ok: false, error: "not_tracked" });
    expect(await requestBackfill("969", memberId, NOW)).toEqual({ ok: false, error: "not_found" });
    expect(await requestBackfill(ACCOUNT, memberId, NOW)).toEqual({ ok: true });
    expect(await state()).toMatchObject({ status: "running", nextUntil: "2026-11-20", fetchedSince: null, requestedById: memberId });
    await db.update(adBackfill).set({ nextUntil: "2026-09-30", fetchedSince: "2026-10-01" }).where(eq(adBackfill.adAccountId, ACCOUNT));
    expect(await requestBackfill(ACCOUNT, otherMemberId, NOW)).toEqual({ ok: true });
    expect(await state()).toMatchObject({ status: "running", nextUntil: "2026-09-30", requestedById: memberId });
  });

  it("allows 3 new runs per member per hour; a finished run starts again from the window and keeps how far it got", async () => {
    for (let i = 0; i < 3; i++) {
      expect(await requestBackfill(ACCOUNT, otherMemberId, NOW)).toEqual({ ok: true });
      await db.update(adBackfill).set({ status: "done", nextUntil: null, fetchedSince: "2025-01-01" }).where(eq(adBackfill.adAccountId, ACCOUNT));
    }
    expect(await requestBackfill(ACCOUNT, otherMemberId, NOW)).toEqual({ ok: false, error: "rate_limited" });
    expect(await requestBackfill(ACCOUNT, memberId, NOW)).toEqual({ ok: true });
    expect(await state()).toMatchObject({ status: "running", nextUntil: "2026-11-20", fetchedSince: "2025-01-01", error: null, finishedAt: null });
  });
});

describe("the worker's backfill", () => {
  it("writes only months older than the window, newest first, and stops at the first empty whole month", async () => {
    const old = new Date("2026-12-19T00:00:00Z");
    await db.insert(campaign).values({ id: "99611", adAccountId: ACCOUNT, name: "Zima" }).onConflictDoNothing();
    await db.insert(adDay).values([
      { adId: "79611", day: "2026-11-21", adAccountId: ACCOUNT, campaignId: "99611", spend: "5.00", impressions: BigInt(1), clicks: BigInt(1), fetchedAt: old },
      // An earlier reading of a backfilled month: replaced.
      { adId: "79612", day: "2026-10-15", adAccountId: ACCOUNT, campaignId: "99611", spend: "1.00", impressions: BigInt(1), clicks: BigInt(1), fetchedAt: old },
    ]);
    const claim = await startAndClaim();
    const { calls, provider } = source(["2026-11", "2026-10"]);
    expect(await runBackfill(claim, { provider, now: NOW })).toBe("done");
    expect(calls).toEqual([
      ["2026-11-01", "2026-11-20"],
      ["2026-10-01", "2026-10-31"],
      ["2026-09-01", "2026-09-30"],
    ]);
    expect(await state()).toMatchObject({ status: "done", nextUntil: null, fetchedSince: "2026-10-01", lease: null, lockedUntil: null });
    expect(await days()).toEqual([
      { day: "2026-10-01", fetchedAt: expect.any(Date), linkClicks: BigInt(12), outboundClicks: BigInt(9), purchases: BigInt(3), purchaseValue: "120.500000" },
      { day: "2026-11-01", fetchedAt: expect.any(Date), linkClicks: BigInt(12), outboundClicks: BigInt(9), purchases: BigInt(3), purchaseValue: "120.500000" },
      // The window's day is left as the sync wrote it.
      { day: "2026-11-21", fetchedAt: old, linkClicks: null, outboundClicks: null, purchases: null, purchaseValue: null },
    ]);
    const [sum] = await db.select().from(campaignDay).where(and(eq(campaignDay.adAccountId, ACCOUNT), eq(campaignDay.day, "2026-10-01")));
    expect(sum).toMatchObject({ campaignId: "99611", spend: "10.000000", results: "2.0000" });
    expect(await db.select().from(campaignDay).where(eq(campaignDay.day, "2026-10-15"))).toEqual([]);
  });

  it("goes past an empty part of a month before the window; a run again replaces rows and keeps the oldest day reached", async () => {
    // No older data at all: done after the first whole month, nothing to show as fetched back to.
    const empty = source([]);
    expect(await runBackfill(await startAndClaim(), { provider: empty.provider, now: NOW })).toBe("done");
    expect(empty.calls).toHaveLength(2);
    expect(await state()).toMatchObject({ status: "done", fetchedSince: null });
    await runBackfill(await startAndClaim(), { provider: source(["2026-11", "2026-10"]).provider, now: NOW });
    expect(await state()).toMatchObject({ status: "done", fetchedSince: "2026-10-01" });
    const claim = await startAndClaim();
    const { calls, provider } = source(["2026-10"]);
    expect(await runBackfill(claim, { provider, now: NOW })).toBe("done");
    expect(calls).toHaveLength(3);
    expect(await state()).toMatchObject({ status: "done", fetchedSince: "2026-10-01" });
    expect((await days()).map((d) => d.day)).toEqual(["2026-10-01"]);
  });

  it("reads at most 3 months per claim and continues at the next claim", async () => {
    let claim = await startAndClaim();
    const all = ["2026-11", "2026-10", "2026-09", "2026-08", "2026-07"];
    const { calls, provider } = source(all);
    expect(await runBackfill(claim, { provider, now: NOW })).toBe("running");
    expect(await state()).toMatchObject({ status: "running", nextUntil: "2026-08-31", fetchedSince: "2026-09-01", lease: null });
    [claim] = await claimBackfills(2, NOW);
    expect(await runBackfill(claim, { provider, now: NOW })).toBe("done");
    expect(calls.map(([since]) => since)).toEqual(["2026-11-01", "2026-10-01", "2026-09-01", "2026-08-01", "2026-07-01", "2026-06-01"]);
    expect(await state()).toMatchObject({ fetchedSince: "2026-07-01" });
  });

  it("stops at the limit, 37 calendar months back", async () => {
    const claim = await startAndClaim("2024-01-31");
    const { calls, provider } = source(["2024-01", "2023-12", "2023-11"]);
    expect(await runBackfill(claim, { provider, now: NOW })).toBe("done");
    expect(calls).toEqual([
      ["2024-01-01", "2024-01-31"],
      ["2023-12-01", "2023-12-31"],
    ]);
    expect(await state()).toMatchObject({ status: "done", fetchedSince: "2023-12-01" });
  });

  it("usage close to the account's limit pauses the backfill and the account's sync 15 minutes, keeping the month read", async () => {
    const claim = await startAndClaim();
    const busy = source([], (since) => ({ ok: true, value: { rows: [row(since)], pressure: "account" } }));
    const before = Date.now();
    expect(await runBackfill(claim, { provider: busy.provider, now: NOW })).toBe("running");
    expect(busy.calls).toHaveLength(1);
    const [account] = await db.select({ waitUntil: adAccount.waitUntil }).from(adAccount).where(eq(adAccount.id, ACCOUNT));
    expect(account.waitUntil?.getTime()).toBeGreaterThanOrEqual(before + PRESSURE_PAUSE_MS - 1000);
    expect((await state()).waitUntil?.getTime()).toBeGreaterThanOrEqual(before + PRESSURE_PAUSE_MS - 1000);
    expect(await days()).toHaveLength(1);
  });

  it("waits as long as Meta asks, backs off on failures and stops after 5 in a row, stops at once on auth errors", async () => {
    const until = new Date(NOW.getTime() + 30 * 60_000);
    const failWith = (error: ProviderError) => source([], () => ({ ok: false, error })).provider;
    let claim = await startAndClaim();
    expect(await runBackfill(claim, { provider: failWith({ kind: "rate_limited", until }), now: NOW })).toBe("running");
    expect(await state()).toMatchObject({ status: "running", waitUntil: until, lease: null, nextUntil: "2026-11-20" });
    expect(await claimBackfills(2, NOW)).toEqual([]);
    // Meta's wait holds the account's sync too.
    expect((await db.select({ waitUntil: adAccount.waitUntil }).from(adAccount).where(eq(adAccount.id, ACCOUNT)))[0].waitUntil).toEqual(until);
    await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, ACCOUNT));

    // The account's own wait (the sync's back-off) is kept too.
    await db.update(adBackfill).set({ waitUntil: null }).where(eq(adBackfill.adAccountId, ACCOUNT));
    await db.update(adAccount).set({ waitUntil: until }).where(eq(adAccount.id, ACCOUNT));
    expect(await claimBackfills(2, NOW)).toEqual([]);
    await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, ACCOUNT));

    [claim] = await claimBackfills(2, NOW);
    expect(await runBackfill(claim, { provider: failWith({ kind: "transient", code: "timeout" }), now: NOW })).toBe("running");
    const backedOff = await state();
    expect(backedOff).toMatchObject({ status: "running", failures: 1, error: "timeout" });
    expect(backedOff.waitUntil!.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);

    await db.update(adBackfill).set({ failures: 4, waitUntil: null }).where(eq(adBackfill.adAccountId, ACCOUNT));
    [claim] = await claimBackfills(2, NOW);
    expect(await runBackfill(claim, { provider: failWith({ kind: "invalid", code: "meta_100" }), now: NOW })).toBe("failed");
    expect(await state()).toMatchObject({ status: "failed", failures: 5, error: "meta_100" });

    claim = await startAndClaim();
    expect(await runBackfill(claim, { provider: failWith({ kind: "auth", scope: "connection", code: "meta_190" }), now: NOW })).toBe("failed");
    expect(await state()).toMatchObject({ status: "failed", error: "meta_190", failures: 0 });
    expect(await days()).toEqual([]);
  });

  it("writes nothing once its lease was taken over", async () => {
    const stale = await startAndClaim();
    const [fresh] = await claimBackfills(2, new Date(NOW.getTime() + 11 * 60_000));
    expect(fresh.lease).not.toBe(stale.lease);
    expect(await runBackfill(stale, { provider: source(["2026-11"]).provider, now: NOW })).toBe("failed");
    expect(await days()).toEqual([]);
    expect(await state()).toMatchObject({ nextUntil: "2026-11-20", lease: fresh.lease });
  });

  it("is not claimed for an untracked account", async () => {
    await startAndClaim();
    await db.update(adBackfill).set({ lockedUntil: null, lease: null }).where(eq(adBackfill.adAccountId, ACCOUNT));
    await db.update(adAccount).set({ tracked: false }).where(eq(adAccount.id, ACCOUNT));
    expect(await claimBackfills(2, NOW)).toEqual([]);
    await db.update(adAccount).set({ tracked: true }).where(eq(adAccount.id, ACCOUNT));
  });
});

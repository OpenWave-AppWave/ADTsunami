import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ad, adAccount, adBackfill, adDay, adset, campaign, metaConnection } from "@/db/schema";
import { claimBackfills, runBackfill } from "@/lib/ad-backfill";
import { claimDue, type Provider, providerFor, relistNow, runAdsSync, storeObjects, syncAccount, syncWindow } from "@/lib/ads-sync";
import { accountDetail, type SyncOf, syncState } from "@/lib/ad-accounts";
import type { AdList, AdsetInfo, CampaignDayRow, ListedAd, Outcome, Window } from "@/lib/ads-types";
import { saveNativeConnection } from "@/lib/connections";
import { db } from "@/lib/db";
import { addDays } from "@/lib/report-period";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

let id: string;
let listings = 0;
let works = false;
beforeAll(async () => {
  await db.delete(metaConnection);
  const email = `listing-${randomBytes(4).toString("hex")}@example.com`;
  const member = await createMember(email, "Listing", randomBytes(12).toString("hex"));
  if (!member.ok) throw new Error(member.error);
  const saved = await saveNativeConnection({ appId: "1234567890", appSecret: randomBytes(16).toString("hex"), token: `EAAB${randomBytes(16).toString("hex")}` }, await signedIn(member.userId), {
    debug: async () => ({ ok: true, value: { appId: "1234567890", valid: true, scopes: ["ads_read", "ads_management"], expiresAt: null } }),
    list: async () => ({ ok: true, value: [] }),
  });
  if (!saved.ok) throw new Error(saved.error);
  [{ id }] = await db.select({ id: metaConnection.id }).from(metaConnection);
  vi.stubGlobal("fetch", async () => (listings++, new Response(JSON.stringify(works ? { data: [] } : { error: { code: 2, message: "x" } }), { status: works ? 200 : 500, headers: { "Content-Type": "application/json" } })));
});
afterEach(() => void (listings = 0));
afterAll(() => void vi.unstubAllGlobals());

const row = async () => (await db.select().from(metaConnection).where(eq(metaConnection.id, id)))[0];

it("a listing that failed is tried again later and later, not every minute; a member's own is not held back", async () => {
  await db.update(metaConnection).set({ accountsListedAt: null }).where(eq(metaConnection.id, id));
  const now = new Date();
  await runAdsSync(now);
  const asked = listings;
  expect(asked).toBeGreaterThan(0);
  const first = await row();
  expect(first).toMatchObject({ listFailures: 1, listLockedUntil: null, status: "ok" });
  await runAdsSync(new Date(now.getTime() + 60_000));
  expect(listings).toBe(asked);
  await runAdsSync(new Date(first.listRetryAt!.getTime() + 1000));
  const second = await row();
  expect(second.listFailures).toBe(2);
  expect(second.listRetryAt!.getTime() - Date.now()).toBeGreaterThan(first.listRetryAt!.getTime() - now.getTime());
  works = true;
  expect(await relistNow(id)).toBeNull();
  expect(await row()).toMatchObject({ listFailures: 0, listRetryAt: null });
});

describe("ad sets and ads of the account (feature 022)", () => {
  const ACCOUNT = "2211";
  const refused = { ok: false as const, error: { kind: "transient" as const, code: "timeout" } };
  const adsetInfo = (id: string, extra: Partial<AdsetInfo> = {}): AdsetInfo => ({ id, name: `Set ${id}`, campaignId: "61", ownStatus: "active", effectiveStatus: "ACTIVE", dailyBudget: "50.00", lifetimeBudget: null, endTime: null, ...extra });
  const listed = (id: string, extra: Partial<ListedAd> = {}): ListedAd => ({ id, name: `Ad ${id}`, adsetId: "71", campaignId: "61", ownStatus: "active", effectiveStatus: "ACTIVE", readAt: null, ...extra });
  const day = (adId: string): CampaignDayRow => ({ adId, adName: `Ad ${adId}`, adsetId: "71", adsetName: "Set 71", campaignId: "61", campaignName: "Campaign 61", objective: null, day: syncWindow("Europe/Warsaw").until, spend: "5", impressions: BigInt(10), clicks: BigInt(1), results: null, resultType: null, linkClicks: null, landingPageViews: null, videoPlays: null, thruplays: null, outboundClicks: null, purchases: null, purchaseValue: null });

  async function sync(adsets: Outcome<AdsetInfo[]>, ads: Outcome<AdList>, rows: CampaignDayRow[] = [], during = async () => {}) {
    await db.update(adAccount).set({ lastSyncedAt: null }).where(eq(adAccount.id, ACCOUNT));
    const [claim] = (await claimDue()).filter((c) => c.id === ACCOUNT);
    const provider: Provider = {
      list: async () => ({ ok: true, value: [] }),
      days: async () => ({ ok: true, value: { rows, pressure: null } }),
      campaigns: async () => ({ ok: true, value: [{ id: "61", name: "Campaign 61", objective: null, status: "active", dailyBudget: null, lifetimeBudget: null, budgetRemaining: null }] }),
      adsets: async () => (await during(), adsets),
      ads: async () => ads,
      reach: async () => ({ ok: true, value: { objects: {} } }),
      breakdown: async () => ({ ok: true, value: { segments: [], resultType: null } }),
    };
    expect(await syncAccount(claim, { provider: async () => provider })).toBe("synced");
    return claim.claimedAt;
  }
  const oneAd = async (adId: string) => (await db.select().from(ad).where(eq(ad.id, adId)))[0];
  const oneSet = async (adsetId: string) => (await db.select().from(adset).where(eq(adset.id, adsetId)))[0];
  const full = (...ads: ListedAd[]) => ({ ok: true as const, value: { ads, complete: true } });

  it("keeps the first day of unbroken coverage, and starts it anew after a break longer than the window", async () => {
    const { since } = syncWindow("Europe/Warsaw");
    const back = (days: number) => new Date(Date.now() - days * 86_400_000);
    const after = async (lastSyncedAt: Date | null, storedSince: string | null) => {
      await db.update(adAccount).set({ lastSyncedAt, storedSince, syncRequestedAt: new Date(Date.now() - 1000) }).where(eq(adAccount.id, ACCOUNT));
      const [claim] = (await claimDue()).filter((c) => c.id === ACCOUNT);
      const provider = { days: async () => ({ ok: true, value: { rows: [], pressure: null } }), campaigns: async () => refused, adsets: async () => refused, ads: async () => refused } as unknown as Provider;
      expect(await syncAccount(claim, { provider: async () => provider })).toBe("synced");
      return (await db.select({ day: adAccount.storedSince }).from(adAccount).where(eq(adAccount.id, ACCOUNT)))[0].day;
    };
    expect(await after(null, null)).toBe(since);
    expect(await after(back(1), "2024-05-01")).toBe("2024-05-01");
    expect(await after(back(28), "2024-05-01")).toBe("2024-05-01");
    // Untracked, or its connection broken: the days between are in no window.
    expect(await after(back(32), "2024-05-01")).toBe(since);
  });

  beforeEach(async () => {
    await db.execute(sql`delete from ad_day; delete from campaign_day; delete from ad; delete from adset; delete from campaign; delete from ad_account`);
    await db.insert(adAccount).values({ id: ACCOUNT, name: "Konto 2211", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId: id });
  });

  it("reads the days in parts once they are known to be many, and after a read ran out of time until the account is much smaller", async () => {
    works = true;
    const [connection] = await db.select().from(metaConnection).where(eq(metaConnection.id, id));
    const { since, until } = syncWindow("Europe/Warsaw");
    const reads = async () => {
      const before = listings;
      expect(await ((await providerFor(connection)) as Provider).days(ACCOUNT, since, until, Date.now() + 60_000)).toMatchObject({ ok: true });
      return listings - before;
    };
    expect(await reads()).toBe(1);
    const syncs = async (answer: Outcome<Window>) => {
      await db.update(adAccount).set({ lastSyncedAt: null, waitUntil: null }).where(eq(adAccount.id, ACCOUNT));
      const [claim] = (await claimDue()).filter((c) => c.id === ACCOUNT);
      const provider = { days: async () => answer, campaigns: async () => refused, adsets: async () => refused, ads: async () => refused } as unknown as Provider;
      expect(await syncAccount(claim, { provider: async () => provider })).toBe(answer.ok ? "synced" : "failed");
      return reads();
    };
    const brings = (n: number) => syncs({ ok: true, value: { rows: Array.from({ length: n }, (_, i) => day(`8${i}`)), pressure: null } });
    const logged = vi.spyOn(console, "warn").mockImplementation(() => {});
    const late = () => logged.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("ran out of time"));
    const fails = (code: string) => syncs({ ok: false, error: { kind: "transient", code } });
    expect(await fails("timeout")).toBe(1);
    expect(late()).toEqual([]);
    expect(await fails("deadline")).toBe(3);
    expect(late()).toEqual(["ads-sync: a read of days ran out of time (native, sync)"]);
    // Another failure in between changes nothing, and neither does a read in parts that worked.
    expect([await fails("timeout"), await brings(10), await brings(12), await brings(5)]).toEqual([3, 3, 3, 3]);
    // Less than half of what it had when it was read again after the failure.
    expect([await brings(4), await brings(10)]).toEqual([1, 1]);
    // The same after a month of "Fetch older data".
    await db.insert(adBackfill).values({ adAccountId: ACCOUNT, status: "running", nextUntil: addDays(since, -1), requestedAt: new Date() });
    const [older] = await claimBackfills();
    await runBackfill(older, { provider: async () => ({ days: async () => ({ ok: false, error: { kind: "transient", code: "deadline" } }) }) as unknown as Provider });
    expect(late().slice(1)).toEqual(["ads-sync: a read of days ran out of time (native, older data)"]);
    logged.mockRestore();
    expect([await reads(), await brings(10), await brings(4)]).toEqual([3, 3, 1]);
    await db.execute(sql`delete from ad_backfill; delete from ad_day`);
    const store = (from: number, to: number) => db.execute(sql`insert into ad_day (ad_id, day, ad_account_id, campaign_id, spend, impressions, clicks) select 'm' || n, ${until}, ${ACCOUNT}, '61', 1, 1, 1 from generate_series(${from}::int, ${to}::int) n`);
    await store(1, 45_000);
    expect(await reads()).toBe(1);
    await store(45_001, 45_001);
    expect(await reads()).toBe(3);
  });

  it("a page that waits for a sync sees every end of it, also the same failure again", async () => {
    const state = async () => syncState((await accountDetail(ACCOUNT)) as SyncOf);
    const ends: Outcome<never>[] = [
      { ok: false, error: { kind: "transient", code: "timeout" } },
      { ok: false, error: { kind: "transient", code: "timeout" } },
      { ok: false, error: { kind: "rate_limited", until: new Date(Date.now() + 3_600_000) } },
      { ok: false, error: { kind: "auth", scope: "account", code: "meta_10" } },
    ];
    for (const end of ends) {
      await db.update(adAccount).set({ syncRequestedAt: new Date(Date.now() - 1000), waitUntil: null }).where(eq(adAccount.id, ACCOUNT));
      const [claim] = (await claimDue()).filter((c) => c.id === ACCOUNT);
      const running = await state();
      const provider = { days: async () => end, campaigns: async () => refused, adsets: async () => refused, ads: async () => refused } as unknown as Provider;
      expect(await syncAccount(claim, { provider: async () => provider })).toBe("failed");
      expect(await state()).not.toBe(running);
    }
    // A wait that is over changes nothing in the row, but the page says it waits.
    const waiting = { ...((await accountDetail(ACCOUNT)) as SyncOf), waitUntil: new Date("2026-12-16T12:00:00Z") };
    expect(syncState(waiting, new Date("2026-12-16T11:59:00Z"))).not.toBe(syncState(waiting, new Date("2026-12-16T12:01:00Z")));
  });

  it("stores every listed object, also one without results, with its switch and budget", async () => {
    await sync({ ok: true, value: [adsetInfo("71"), adsetInfo("72", { ownStatus: "paused", effectiveStatus: "PAUSED", dailyBudget: null })] }, full(listed("81"), listed("82", { adsetId: "72", effectiveStatus: "ADSET_PAUSED" })), [day("81")]);
    expect(await oneSet("72")).toMatchObject({ name: "Set 72", campaignId: "61", ownStatus: "paused", effectiveStatus: "PAUSED", dailyBudget: null });
    expect(await oneSet("71")).toMatchObject({ dailyBudget: "50.00" });
    expect(await oneAd("82")).toMatchObject({ adAccountId: ACCOUNT, name: "Ad 82", adsetName: "Set 72", campaignName: "Campaign 61", ownStatus: "active", effectiveStatus: "ADSET_PAUSED" });
    expect((await oneAd("81")).ownStatus).toBe("active");
  });

  it("keeps the end of an ad set, and when somebody else turned a switch or moved a budget", async () => {
    const end = new Date("2027-01-31T22:59:00Z");
    const listing = (over: Partial<AdsetInfo>, one: Partial<ListedAd> = {}) => sync({ ok: true, value: [adsetInfo("71", { endTime: end, ...over })] }, full(listed("81", one)));
    await listing({});
    expect(await oneSet("71")).toMatchObject({ endTime: end, changedAt: null });
    // Meta's delivery alone says nothing of a change.
    await listing({ effectiveStatus: "CAMPAIGN_PAUSED" }, { effectiveStatus: "PENDING_REVIEW" });
    expect([(await oneSet("71")).changedAt, (await oneAd("81")).changedAt]).toEqual([null, null]);
    const budget = await listing({ dailyBudget: "75.00", endTime: null });
    expect(await oneSet("71")).toMatchObject({ endTime: null, changedAt: budget });
    const off = await listing({ dailyBudget: "75.00" }, { ownStatus: "paused" });
    expect([(await oneSet("71")).changedAt, (await oneAd("81")).changedAt]).toEqual([budget, off]);
    // To a budget for the whole run, then up to the campaign.
    const total = await listing({ dailyBudget: null, lifetimeBudget: "500.00" }, { ownStatus: "paused" });
    expect((await oneSet("71")).changedAt).toEqual(total);
    const up = await listing({ dailyBudget: null }, { ownStatus: "paused" });
    expect((await oneSet("71")).changedAt).toEqual(up);
    await listing({ dailyBudget: "75.00" }, { ownStatus: "paused" });
    // A change of ours is in the row before the sync reads it.
    await db.update(adset).set({ dailyBudget: "90", statusAt: new Date() }).where(eq(adset.id, "71"));
    await listing({ dailyBudget: "90.00" }, { ownStatus: "paused" });
    expect((await oneSet("71")).changedAt).toEqual(up);
  });

  it("a campaign's budget moved elsewhere is noticed, and an older list never brings the former one back", async () => {
    const list = (status: "active" | "paused", daily: string | null, readAt: Date) =>
      db.transaction((tx) => storeObjects(tx, ACCOUNT, [], [{ id: "61", name: "Campaign 61", objective: null, status, dailyBudget: daily, lifetimeBudget: null, budgetRemaining: null }], readAt, readAt));
    const one = async () => (await db.select().from(campaign).where(eq(campaign.id, "61")))[0];
    const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 12, minutes));
    await list("active", "100.00", at(0));
    expect(await one()).toMatchObject({ dailyBudget: "100.00", changedAt: null });
    await list("active", "150.00", at(1));
    expect(await one()).toMatchObject({ dailyBudget: "150.00", changedAt: at(1) });
    await list("active", "100.00", at(0));
    expect(await one()).toMatchObject({ dailyBudget: "150.00", changedAt: at(1) });
    await list("paused", "150.00", at(2));
    expect(await one()).toMatchObject({ status: "paused", changedAt: at(2) });
    // Down to its ad sets.
    await list("paused", null, at(3));
    expect(await one()).toMatchObject({ dailyBudget: null, changedAt: at(3) });
    await list("paused", null, at(4));
    expect((await one()).changedAt).toEqual(at(3));
  });

  it("a failed side read keeps the stored states and the results still land", async () => {
    await sync({ ok: true, value: [adsetInfo("71")] }, full(listed("81"), listed("82")));
    await sync(refused, refused, [day("81"), day("83")]);
    expect(await oneSet("71")).toMatchObject({ ownStatus: "active", dailyBudget: "50.00" });
    expect([(await oneAd("81")).ownStatus, (await oneAd("82")).ownStatus, (await oneAd("83")).ownStatus]).toEqual(["active", "active", null]);
    expect(await db.$count(adDay, eq(adDay.adAccountId, ACCOUNT))).toBe(2);
  });

  it("marks what a complete list no longer names as deleted, never on an incomplete one", async () => {
    await sync({ ok: true, value: [adsetInfo("71"), adsetInfo("72")] }, full(listed("81"), listed("82")));
    await sync({ ok: true, value: [adsetInfo("71")] }, { ok: true, value: { ads: [listed("81")], complete: false } }, [day("83")]);
    expect((await oneSet("72")).ownStatus).toBe("deleted");
    expect([(await oneAd("82")).ownStatus, (await oneAd("83")).ownStatus]).toEqual(["active", null]);
    // 82 has no results, 83 has: both are gone from the complete list.
    await sync({ ok: true, value: [adsetInfo("71")] }, full(listed("81")), [day("83")]);
    expect([(await oneAd("81")).ownStatus, (await oneAd("82")).ownStatus, (await oneAd("83")).ownStatus]).toEqual(["active", "deleted", "deleted"]);
  });

  it("an empty list deletes nothing, not even what has results", async () => {
    await sync({ ok: true, value: [adsetInfo("71")] }, full(listed("81")));
    await sync({ ok: true, value: [] }, full(), [day("81"), day("83")]);
    expect((await oneSet("71")).ownStatus).toBe("active");
    expect([(await oneAd("81")).ownStatus, (await oneAd("83")).ownStatus]).toEqual(["active", null]);
  });

  it("a list that leaves out the parent of a living object does not delete it", async () => {
    await db.insert(campaign).values({ id: "62", adAccountId: ACCOUNT, name: "Left out", status: "active", updatedAt: new Date(Date.now() - 3_600_000) });
    const [set72, set73] = [adsetInfo("72", { campaignId: "62" }), adsetInfo("73")];
    await sync({ ok: true, value: [adsetInfo("71"), set72, set73] }, full(listed("81"), listed("82", { adsetId: "73" })));
    // 73 is not among the ad sets, but its ad is there; 72 names the campaign that is not among the campaigns.
    await sync({ ok: true, value: [adsetInfo("71"), set72] }, full(listed("81"), listed("82", { adsetId: "73" })), [{ ...day("82"), adsetId: "73" }]);
    expect((await oneSet("73")).ownStatus).toBe("active");
    expect((await db.select().from(campaign).where(eq(campaign.id, "62")))[0].status).toBe("active");
  });

  it("marks a campaign the list no longer names as deleted, with or without results, but not one made meanwhile", async () => {
    const [before, later] = [new Date(Date.now() - 3_600_000), new Date(Date.now() + 60_000)];
    await db.insert(campaign).values([
      { id: "62", adAccountId: ACCOUNT, name: "Gone", status: "active", statusAt: before, updatedAt: before },
      { id: "63", adAccountId: ACCOUNT, name: "Gone with results", status: "active", statusAt: before, updatedAt: before },
      { id: "64", adAccountId: ACCOUNT, name: "New", status: "paused", statusAt: later, updatedAt: later },
    ]);
    await sync(refused, refused, [{ ...day("81"), campaignId: "63", campaignName: "Gone with results" }]);
    const states = await db.select({ id: campaign.id, status: campaign.status }).from(campaign).where(eq(campaign.adAccountId, ACCOUNT)).orderBy(campaign.id);
    expect(states.map((c) => [c.id, c.status])).toEqual([["61", "active"], ["62", "deleted"], ["63", "deleted"], ["64", "paused"]]);
  });

  it("an older read never wins over a change confirmed meanwhile, and what was published meanwhile is not deleted", async () => {
    await sync({ ok: true, value: [adsetInfo("71")] }, full(listed("81"), listed("84")));
    await sync({ ok: true, value: [adsetInfo("71")] }, full(listed("81"), listed("84", { ownStatus: "paused", readAt: new Date("2026-12-01T00:00:00Z") })), [], async () => {
      const later = new Date(Date.now() + 1000);
      await db.update(adset).set({ ownStatus: "paused", effectiveStatus: "PAUSED", dailyBudget: "70", statusAt: later, updatedAt: later }).where(eq(adset.id, "71"));
      await db.update(ad).set({ ownStatus: "paused", statusAt: later, updatedAt: later }).where(eq(ad.id, "81"));
      await db.insert(ad).values({ id: "85", adAccountId: ACCOUNT, campaignId: "61", adsetId: "71", name: "Published", ownStatus: "paused", statusAt: later, updatedAt: later });
    });
    expect(await oneSet("71")).toMatchObject({ ownStatus: "paused", effectiveStatus: "PAUSED", dailyBudget: "70.00" });
    expect([(await oneAd("81")).ownStatus, (await oneAd("84")).ownStatus, (await oneAd("85")).ownStatus]).toEqual(["paused", "active", "paused"]);
  });
});

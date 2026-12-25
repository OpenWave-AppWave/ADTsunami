import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signedIn } from "@/test/signed-in";
import { accountEvent, ad, adAccount, adAccountReach, adDay, appSetting, campaignDay, lead, metaConnection, removedAdAccount, zernioConnect } from "@/db/schema";
import { applyListing, listRemovedAccounts, removeAdAccount, requestSync, restoreAdAccount, setSource, setTracked } from "@/lib/ad-accounts";
import type { AdAccountInfo, CampaignDayRow, CampaignInfo, Outcome, Window } from "@/lib/ads-types";
import { claimDue, refreshAccount, syncAccount, syncWindow } from "@/lib/ads-sync";
import {
  completeZernioConnect,
  nativeCredentials,
  reconcileZernioConnects,
  removeConnection,
  saveNativeConnection,
  saveZernioKey,
  sealState,
  startZernioConnect,
} from "@/lib/connections";
import { db } from "@/lib/db";
import { createMember, deactivateMember, reactivateMember, stillSignedIn } from "@/lib/team";

// These tests own the Meta tables of the local database (one native connection per deployment): they start clean.
let memberId: string;
let otherMemberId: string;
const digits = () => String(Math.floor(Math.random() * 1e12));
const appId = "1234567890";
const appSecret = "0123456789abcdef0123456789abcdef";
const token = `EAAB${randomBytes(16).toString("hex")}`;

const account = (id: string, extra: Partial<AdAccountInfo> = {}): AdAccountInfo => ({
  id,
  name: `Account ${id}`,
  status: 1,
  disableReason: 0,
  currency: "PLN",
  timeZone: "Europe/Warsaw",
  amountSpentMinor: BigInt(12345),
  spendCapMinor: null,
  ...extra,
});
const debugOk = (scopes = ["ads_read", "ads_management"], app = appId) => async () => ({ ok: true as const, value: { appId: app, valid: true, scopes, expiresAt: new Date(Date.now() + 50 * 86_400_000) } });
const listOk = (accounts: AdAccountInfo[]) => async (): Promise<Outcome<AdAccountInfo[]>> => ({ ok: true, value: accounts });
const dayRow = (campaignId: string, day: string, spend: string, adId = `${campaignId}1`): CampaignDayRow => ({
  adId,
  adName: `Ad ${adId}`,
  adsetId: `${campaignId}2`,
  adsetName: `Ad set ${campaignId}`,
  campaignId,
  campaignName: `Campaign ${campaignId}`,
  objective: "OUTCOME_LEADS",
  day,
  spend,
  impressions: BigInt(1000),
  clicks: BigInt(20),
  results: "3",
  resultType: "lead",
  linkClicks: BigInt(15),
  landingPageViews: BigInt(9),
  videoPlays: BigInt(0),
  thruplays: BigInt(0),
  outboundClicks: BigInt(11),
  purchases: BigInt(2),
  purchaseValue: "199.90",
});
const noCampaigns = async () => ({ ok: true as const, value: [] });
const notRead = async () => ({ ok: false as const, error: { kind: "transient" as const, code: "timeout" } });
const noReach = async () => ({ ok: true as const, value: { objects: {} } });
const noBreakdown = async () => ({ ok: true as const, value: { segments: [], resultType: null } });
const provider = (days: Outcome<Window>, campaigns: () => Promise<Outcome<CampaignInfo[]>> = noCampaigns) => async () => ({
  list: listOk([]),
  days: async () => days,
  campaigns,
  adsets: notRead,
  ads: notRead,
  reach: noReach,
  breakdown: noBreakdown,
});

async function clean() {
  await db.execute(sql`delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect`);
  await db.delete(appSetting).where(eq(appSetting.name, "zernio"));
}

beforeAll(async () => {
  await clean();
  const tag = randomBytes(4).toString("hex");
  const a = await createMember(`ads.${tag}@db-test.example`, "Ads Tester", "db-test-password-1234");
  const b = await createMember(`ads2.${tag}@db-test.example`, "Other Tester", "db-test-password-1234");
  if (!a.ok || !b.ok) throw new Error("member");
  memberId = a.userId;
  otherMemberId = b.userId;
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

describe("native connection", () => {
  it("is refused for the wrong app, missing permissions or an invalid token, and nothing is saved", async () => {
    const input = { appId, appSecret, token };
    expect(await saveNativeConnection(input, await signedIn(memberId), { debug: debugOk(undefined, "999999"), list: listOk([]) })).toEqual({ ok: false, error: "token_wrong_app" });
    expect(await saveNativeConnection(input, await signedIn(memberId), { debug: debugOk(["business_management"]), list: listOk([]) })).toEqual({ ok: false, error: "permission_missing" });
    const invalid = async () => ({ ok: true as const, value: { appId, valid: false, scopes: [], expiresAt: null } });
    expect(await saveNativeConnection(input, await signedIn(memberId), { debug: invalid, list: listOk([]) })).toEqual({ ok: false, error: "token_invalid" });
    const refused = async () => ({ ok: false as const, error: { kind: "auth" as const, scope: "connection" as const, code: "meta_190" } });
    expect(await saveNativeConnection(input, await signedIn(memberId), { debug: refused, list: listOk([]) })).toEqual({ ok: false, error: "meta_app_refused" });
    expect(await db.select().from(metaConnection)).toHaveLength(0);
  });

  it("saves encrypted credentials and its ad accounts; a replace keeps the stored secret only for the same app", async () => {
    const id1 = digits();
    expect(await saveNativeConnection({ appId, appSecret, token }, await signedIn(memberId), { debug: debugOk(), list: listOk([account(id1)]) })).toEqual({ ok: true, accounts: 1 });
    const [row] = await db.select().from(metaConnection);
    expect(row.secret).not.toContain(token);
    expect(row.secret).not.toContain(appSecret);
    expect(row.secretLast4).toBe(token.slice(-4));
    expect(row.canWrite).toBe(true);

    // Without ads_management the connection still reads, but may change nothing (feature 014).
    expect(await saveNativeConnection({ appId, appSecret: "", token: "" }, await signedIn(memberId), { debug: debugOk(["ads_read"]), list: listOk([account(id1)]) })).toEqual({ ok: true, accounts: 1 });
    expect((await db.select({ canWrite: metaConnection.canWrite }).from(metaConnection))[0].canWrite).toBe(false);

    const newToken = `EAAB${randomBytes(16).toString("hex")}`;
    expect(await saveNativeConnection({ appId, appSecret: "", token: newToken }, await signedIn(memberId), { debug: debugOk(), list: listOk([account(id1)]) })).toEqual({ ok: true, accounts: 1 });
    const [replaced] = await db.select().from(metaConnection);
    expect(replaced.canWrite).toBe(true);
    expect(replaced.id).toBe(row.id);
    expect(replaced.secretVersion).toBe(row.secretVersion + 2);
    // Sealed under the same row id it is read back with.
    expect(nativeCredentials(replaced)).toEqual({ appId, appSecret, token: newToken });
    // The stored credentials changed or were removed while Meta answered: the old ones do not come back.
    const meanwhile = (act: () => Promise<unknown>) => ({ debug: debugOk(), list: async () => (await act(), { ok: true as const, value: [account(id1)] }) });
    const by = await signedIn(memberId);
    expect(await saveNativeConnection({ appId, appSecret: "", token: "" }, by, meanwhile(async () => saveNativeConnection({ appId, appSecret, token: newToken }, by, { debug: debugOk(), list: listOk([account(id1)]) })))).toEqual({ ok: false, error: "conflict" });
    expect(await saveNativeConnection({ appId: "55555555", appSecret: "", token: "" }, await signedIn(memberId), { debug: debugOk(), list: listOk([]) })).toEqual({ ok: false, error: "meta_secret_required" });

    const events = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, memberId));
    expect(events.filter((e) => e.type === "meta_connection_saved")).toHaveLength(4);
    expect(JSON.stringify(events)).not.toContain(newToken);
  });
});

describe("one bad account", () => {
  it("is stored once and within what the columns hold, and does not hold up the others", async () => {
    const [bad, good] = [digits(), digits()];
    const huge = account(bad, { status: 3_000_000_000, disableReason: -3_000_000_000, amountSpentMinor: BigInt("99999999999999999999"), spendCapMinor: BigInt("99999999999999999999") });
    const [{ id }] = await db.select({ id: metaConnection.id }).from(metaConnection);
    await db.transaction((tx) => applyListing(tx, id, [account(bad), huge, account(good)]));
    const rows = await db.select().from(adAccount).where(inArray(adAccount.id, [bad, good]));
    expect(rows.map((r) => [r.id, r.disableReason, r.amountSpentMinor]).sort()).toEqual([[bad, 0, null], [good, 0, BigInt(12345)]].sort());
  });

  it("an empty list of a connection that had accounts takes none of them for lost; one without the account does", async () => {
    const [id, other] = ["770001", "770002"];
    const access = async () => (await db.select({ access: adAccount.access }).from(adAccount).where(eq(adAccount.id, id)))[0].access;
    const connectionId = randomUUID();
    await db.insert(metaConnection).values({ id: connectionId, kind: "zernio", label: "Empty list", zernioAccountId: "zacc_empty" });
    await db.transaction((tx) => applyListing(tx, connectionId, [account(id)]));
    await db.transaction((tx) => applyListing(tx, connectionId, []));
    expect(await access()).toBe("ok");
    await db.transaction((tx) => applyListing(tx, connectionId, [account(other)]));
    expect(await access()).toBe("no_access");
    await db.delete(adAccount).where(inArray(adAccount.id, [id, other]));
    await db.delete(metaConnection).where(eq(metaConnection.id, connectionId));
  });

  it("keeps the currency and the time zone another connection reported when this one reports none", async () => {
    const id = digits();
    const [{ id: connectionId }] = await db.select({ id: metaConnection.id }).from(metaConnection);
    await db.transaction((tx) => applyListing(tx, connectionId, [account(id, { currency: "JPY", timeZone: "Asia/Tokyo" })]));
    await db.transaction((tx) => applyListing(tx, connectionId, [account(id, { currency: null, timeZone: null })]));
    expect((await db.select().from(adAccount).where(eq(adAccount.id, id)))[0]).toMatchObject({ currency: "JPY", timeZone: "Asia/Tokyo" });
  });

  it("whose figures cannot be stored waits by itself with the reason", async () => {
    const id = digits();
    const [{ id: connectionId }] = await db.select({ id: metaConnection.id }).from(metaConnection);
    await db.transaction((tx) => applyListing(tx, connectionId, [account(id)]));
    await setTracked(id, true, memberId);
    const [claim] = await claimDue(1);
    expect(claim.id).toBe(id);
    const { until } = syncWindow("Europe/Warsaw");
    const twice = { rows: [dayRow("88", until, "1"), dayRow("88", until, "1")], pressure: null };
    await expect(syncAccount(claim, { provider: provider({ ok: true, value: twice }) })).rejects.toThrow();
    const [after] = await db.select().from(adAccount).where(eq(adAccount.id, id));
    expect(after).toMatchObject({ lastSyncError: "invalid_response", failures: 1, syncLockedUntil: null });
    expect(after.waitUntil?.getTime()).toBeGreaterThan(Date.now());
    await setTracked(id, false, memberId);
  });
});

describe("tracking and sync", () => {
  let accountId: string;
  let connectionId: string;

  beforeAll(async () => {
    accountId = digits();
    expect((await saveNativeConnection({ appId, appSecret: "", token: "" }, await signedIn(memberId), { debug: debugOk(), list: listOk([account(accountId)]) })).ok).toBe(true);
    [{ id: connectionId }] = await db.select({ id: metaConnection.id }).from(metaConnection);
  });

  it("tracking requests a first sync; refreshes are limited to one per account per 5 minutes", async () => {
    expect(await setTracked(accountId, true, memberId)).toEqual({ ok: true });
    const [tracked] = await db.select().from(adAccount).where(eq(adAccount.id, accountId));
    expect(tracked.tracked).toBe(true);
    expect(tracked.syncRequestedAt).not.toBeNull();
    expect(await requestSync(accountId, memberId)).toEqual({ ok: false, error: "refresh_too_soon" });
    // Untrack and track again: still no new request inside the 5 minutes.
    await setTracked(accountId, false, memberId);
    await setTracked(accountId, true, memberId);
    const [again] = await db.select().from(adAccount).where(eq(adAccount.id, accountId));
    expect(again.syncRequestedAt?.getTime()).toBe(tracked.syncRequestedAt?.getTime());
  });

  const rows = [dayRow("700", "2026-12-01", "10.50"), dayRow("700", "2026-12-02", "4.25"), dayRow("700", "2026-12-02", "0.75", "7009"), dayRow("701", "2026-12-02", "1")];
  it("claims an account once, rewrites its window and keeps older days", async () => {
    const claims = await claimDue();
    expect(claims.map((c) => c.id)).toContain(accountId);
    expect((await claimDue()).map((c) => c.id)).not.toContain(accountId);
    const claim = claims.find((c) => c.id === accountId)!;
    expect(await syncAccount(claim, { provider: provider({ ok: true, value: { rows, pressure: null } }) })).toBe("synced");
    const stored = await db.select().from(campaignDay).where(eq(campaignDay.adAccountId, accountId));
    expect(stored).toHaveLength(3);
    // Campaign days are the sums of their ads' days; ads and ad sets are stored by name.
    expect(Number(stored.find((d) => d.campaignId === "700" && d.day === "2026-12-02")?.spend)).toBe(5);
    expect(await db.select().from(adDay).where(eq(adDay.adAccountId, accountId))).toHaveLength(4);
    expect((await db.select().from(ad).where(eq(ad.id, "7009")))[0]).toMatchObject({ name: "Ad 7009", adsetName: "Ad set 700", campaignId: "700", adAccountId: accountId });
    const [synced] = await db.select().from(adAccount).where(eq(adAccount.id, accountId));
    expect(synced.lastSyncedAt).not.toBeNull();
    expect(synced.syncRequestedAt).toBeNull();
    expect(synced.syncLease).toBeNull();
  });

  it("a refresh syncs that account alone, reads the lists at the same time and leaves one being synced to the other", async () => {
    const started: string[] = [];
    let open = () => {};
    const all = new Promise<void>((resolve) => (open = resolve));
    const read = <T,>(name: string, value: T) => async () => {
      if (started.push(name) === 4) open();
      // The results first; the lists wait for each other.
      if (name !== "days") await all;
      return { ok: true as const, value };
    };
    const source = await provider({ ok: true, value: { rows: [], pressure: null } })();
    const deps = { provider: async () => ({ ...source, days: read("days", { rows, pressure: null }), campaigns: read("campaigns", []), adsets: read("adsets", []), ads: read("ads", { ads: [], complete: false }) }) };
    const before = await db.select({ id: adAccount.id, at: adAccount.lastAttemptAt }).from(adAccount).orderBy(adAccount.id);
    expect(await refreshAccount(accountId, deps)).toBe(false);
    expect(started).toEqual([]);
    await db.update(adAccount).set({ syncRequestedAt: new Date(Date.now() - 1000) }).where(eq(adAccount.id, accountId));
    expect(await Promise.all([refreshAccount(accountId, deps), refreshAccount(accountId, deps)])).toEqual(expect.arrayContaining([true, false]));
    expect(started).toEqual(["days", "campaigns", "adsets", "ads"]);
    const after = await db.select({ id: adAccount.id, at: adAccount.lastAttemptAt }).from(adAccount).orderBy(adAccount.id);
    expect(after.filter((x, i) => x.at?.getTime() !== before[i].at?.getTime()).map((x) => x.id)).toEqual([accountId]);
  });

  it("a stale lease cannot overwrite the window", async () => {
    await db.update(adAccount).set({ lastSyncedAt: null }).where(eq(adAccount.id, accountId));
    const [claim] = (await claimDue()).filter((c) => c.id === accountId);
    await db.update(adAccount).set({ syncLease: sql`gen_random_uuid()` }).where(eq(adAccount.id, accountId));
    expect(await syncAccount(claim, { provider: provider({ ok: true, value: { rows: [], pressure: null } }) })).toBe("failed");
    expect(await db.select().from(campaignDay).where(eq(campaignDay.adAccountId, accountId))).toHaveLength(3);
    await db.update(adAccount).set({ syncLockedUntil: null, syncLease: null }).where(eq(adAccount.id, accountId));
  });

  it("a failure keeps the data and backs off; account access errors mark only the account", async () => {
    await db.update(adAccount).set({ lastSyncedAt: null }).where(eq(adAccount.id, accountId));
    let [claim] = (await claimDue()).filter((c) => c.id === accountId);
    expect(await syncAccount(claim, { provider: provider({ ok: false, error: { kind: "transient", code: "timeout" } }) })).toBe("failed");
    let [row] = await db.select().from(adAccount).where(eq(adAccount.id, accountId));
    expect(row.failures).toBe(1);
    expect(row.waitUntil!.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    expect(row.lastSyncError).toBe("timeout");
    expect(await db.select().from(campaignDay).where(eq(campaignDay.adAccountId, accountId))).toHaveLength(3);
    // Waiting accounts are not claimed.
    expect((await claimDue()).map((c) => c.id)).not.toContain(accountId);

    await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, accountId));
    [claim] = (await claimDue()).filter((c) => c.id === accountId);
    await syncAccount(claim, { provider: provider({ ok: false, error: { kind: "auth", scope: "account", code: "meta_200" } }) });
    [row] = await db.select().from(adAccount).where(eq(adAccount.id, accountId));
    expect(row.access).toBe("no_access");
    // Picking the current source again must not clear the mark (SR-009).
    expect(await setSource(accountId, connectionId, memberId)).toEqual({ ok: true });
    expect((await db.select().from(adAccount).where(eq(adAccount.id, accountId)))[0].access).toBe("no_access");
    const [connection] = await db.select().from(metaConnection).where(eq(metaConnection.id, connectionId));
    expect(connection.status).toBe("ok");
    await db.update(adAccount).set({ access: "ok", failures: 0 }).where(eq(adAccount.id, accountId));
  });

  it("a sync still running through the old source says nothing about the new one", async () => {
    const [other] = await db.insert(metaConnection).values({ id: crypto.randomUUID(), kind: "zernio", label: "Zernio · Other", zernioAccountId: `zacc_${digits()}` }).returning();
    await db.insert(adAccountReach).values({ adAccountId: accountId, connectionId: other.id });
    await db.update(adAccount).set({ lastSyncedAt: null, waitUntil: null }).where(eq(adAccount.id, accountId));
    const [claim] = (await claimDue()).filter((c) => c.id === accountId);
    const days = async () => {
      expect(await setSource(accountId, other.id, memberId)).toEqual({ ok: true });
      return { ok: false as const, error: { kind: "auth" as const, scope: "account" as const, code: "meta_200" } };
    };
    await syncAccount(claim, { provider: async () => ({ ...(await provider({ ok: true, value: { rows: [], pressure: null } })()), days }) });
    expect((await db.select().from(adAccount).where(eq(adAccount.id, accountId)))[0]).toMatchObject({ access: "ok", connectionId: other.id, syncLease: null, syncLockedUntil: null });
    await db.update(adAccount).set({ connectionId }).where(eq(adAccount.id, accountId));
    await db.delete(metaConnection).where(eq(metaConnection.id, other.id));
  });

  it("an invalid token breaks the connection, unless the token was replaced meanwhile", async () => {
    const tokenRefused = { ok: false as const, error: { kind: "auth" as const, scope: "connection" as const, code: "meta_190" } };
    await db.update(adAccount).set({ lastSyncedAt: null }).where(eq(adAccount.id, accountId));
    let [claim] = (await claimDue()).filter((c) => c.id === accountId);
    // A member pastes a new token while this sync still runs with the old one.
    const replacedMeanwhile = async () => ({
      list: listOk([]),
      days: async () => {
        await db.update(metaConnection).set({ secretVersion: sql`${metaConnection.secretVersion} + 1` }).where(eq(metaConnection.id, connectionId));
        return tokenRefused;
      },
      campaigns: noCampaigns,
      adsets: notRead,
      ads: notRead,
      reach: noReach,
      breakdown: noBreakdown,
    });
    await syncAccount(claim, { provider: replacedMeanwhile });
    expect((await db.select().from(metaConnection).where(eq(metaConnection.id, connectionId)))[0].status).toBe("ok");

    await db.update(adAccount).set({ lastSyncedAt: null }).where(eq(adAccount.id, accountId));
    [claim] = (await claimDue()).filter((c) => c.id === accountId);
    await syncAccount(claim, { provider: provider(tokenRefused) });
    const [broken] = await db.select().from(metaConnection).where(eq(metaConnection.id, connectionId));
    expect(broken.status).toBe("needs_reconnect");
    expect(broken.problem).toBe("meta_190");
    expect(await db.select().from(accountEvent).where(eq(accountEvent.type, "meta_connection_broken"))).not.toHaveLength(0);
    // Broken connections are not synced.
    await db.update(adAccount).set({ lastSyncedAt: null }).where(eq(adAccount.id, accountId));
    expect((await claimDue()).map((c) => c.id)).not.toContain(accountId);
  });

  it("removal deletes the credentials and keeps results, marked disconnected", async () => {
    expect(await removeConnection(connectionId, memberId)).toEqual({ ok: true });
    expect(await db.select().from(metaConnection).where(eq(metaConnection.id, connectionId))).toHaveLength(0);
    const [row] = await db.select().from(adAccount).where(eq(adAccount.id, accountId));
    expect(row.access).toBe("disconnected");
    expect(await db.select().from(campaignDay).where(eq(campaignDay.adAccountId, accountId))).toHaveLength(3);
  });

  it("a tracked account resumes when a new connection reaches it again (FR-011)", async () => {
    expect((await saveNativeConnection({ appId, appSecret, token }, await signedIn(memberId), { debug: debugOk(), list: listOk([account(accountId)]) })).ok).toBe(true);
    const [row] = await db.select().from(adAccount).where(eq(adAccount.id, accountId));
    expect(row.access).toBe("ok");
    expect(row.connectionId).not.toBeNull();
    expect((await claimDue()).map((c) => c.id)).toContain(accountId);
    expect(await db.select().from(campaignDay).where(eq(campaignDay.adAccountId, accountId))).toHaveLength(3);
  });
});

describe("Zernio", () => {
  const verify = (workspaceId: string) => async () => ({ ok: true as const, value: { workspaceId, readWrite: true, scope: "full", profileIds: [], disabledGroups: [] } });
  const profile = async () => ({ ok: true as const, value: "prof_1" });
  const create = async () => ({ ok: true as const, value: { id: "zconn_1", authUrl: "https://zernio.com/connect/x" } });
  const connected = (status = "connected", profileId = "prof_1") => async () => ({ ok: true as const, value: { id: "zconn_1", status, profileId, accountIds: ["zacc_1"] } });
  const metaAccount = async () => ({ ok: true as const, value: { id: "zacc_1", platform: "metaads" } });
  const zernioAccount = digits();
  const list = async () => ({ ok: true as const, value: [account(zernioAccount, { amountSpentMinor: null })] });

  it("refuses a read-only key and saves a read-write one", async () => {
    const readOnly = async () => ({ ok: true as const, value: { workspaceId: "w1", readWrite: false, scope: "full", profileIds: [], disabledGroups: [] } });
    expect(await saveZernioKey("zernio-key-123456", await signedIn(memberId), { verify: readOnly, profile })).toEqual({ ok: false, error: "zernio_key_read_only" });
    expect(await saveZernioKey("zernio-key-123456", await signedIn(memberId), { verify: verify("w1"), profile })).toEqual({ ok: true });
    const [row] = await db.select().from(appSetting).where(eq(appSetting.name, "zernio"));
    expect(row.value).not.toContain("zernio-key-123456");
  });

  it("a login started by somebody who lost access is recorded by nobody, and its profile is not adopted", async () => {
    const by = await signedIn(memberId);
    const started = await startZernioConnect(memberId, { mode: "business" }, { create }, (tx) => stillSignedIn(tx, by.id, by.sessionId));
    if (!started.ok) throw new Error(started.error);
    await deactivateMember(otherMemberId, memberId);
    await reactivateMember(otherMemberId, memberId);
    const deps = { connection: connected(), account: metaAccount, list, profileAccounts: async () => ({ ok: true as const, value: [{ id: "zacc_1", platform: "metaads", status: "connected" }] as never }) };
    expect(await completeZernioConnect(memberId, started.state, sealState(started.state), deps)).toEqual({ ok: false, error: "zernio_connect_expired" });
    expect(await reconcileZernioConnects(deps, otherMemberId)).toBe(0);
    expect(await db.$count(metaConnection, eq(metaConnection.kind, "zernio"))).toBe(0);
    // Nor can the ended session start another one.
    expect(await startZernioConnect(memberId, { mode: "business" }, { create, profile: async () => ({ ok: true, value: "prof_x" }) }, (tx) => stillSignedIn(tx, by.id, by.sessionId))).toEqual({ ok: false, error: "unauthorized" });
    await db.delete(zernioConnect);
  });

  it("finishes a hosted login once, only for the member and browser that started it", async () => {
    const started = await startZernioConnect(memberId, { mode: "business" }, { create });
    if (!started.ok) throw new Error(started.error);
    const cookie = sealState(started.state);
    const deps = { connection: connected(), account: metaAccount, list };
    expect(await completeZernioConnect(memberId, started.state, undefined, deps)).toEqual({ ok: false, error: "zernio_connect_expired" });
    expect(await completeZernioConnect(memberId, started.state, sealState("x".repeat(32)), deps)).toEqual({ ok: false, error: "zernio_connect_expired" });
    expect(await completeZernioConnect(otherMemberId, started.state, cookie, deps)).toEqual({ ok: false, error: "zernio_connect_expired" });
    expect(await completeZernioConnect(memberId, started.state, cookie, { ...deps, connection: connected("connected", "prof_other") })).toEqual({ ok: false, error: "zernio_connect_failed" });
    expect(await completeZernioConnect(memberId, started.state, cookie, { ...deps, connection: connected("awaiting_selection") })).toEqual({ ok: false, error: "zernio_connect_pending" });
    expect(await completeZernioConnect(memberId, started.state, cookie, deps)).toEqual({ ok: true, accounts: 1 });
    // Replayed return link.
    expect(await completeZernioConnect(memberId, started.state, cookie, deps)).toEqual({ ok: false, error: "zernio_connect_expired" });
    const [connection] = await db.select().from(metaConnection).where(eq(metaConnection.kind, "zernio"));
    expect(connection.zernioAccountId).toBe("zacc_1");
    expect((await db.select().from(adAccount).where(eq(adAccount.id, zernioAccount)))[0].connectionId).toBe(connection.id);
  });

  it("a second login (personal) goes to a new profile and is picked up after its return window", async () => {
    const modes: string[] = [];
    const created: string[] = [];
    const started = await startZernioConnect(
      memberId,
      { mode: "personal" },
      {
        create: async (_key, profileId, _url, mode) => {
          modes.push(`${profileId}:${mode}`);
          return { ok: true as const, value: { id: "zconn_2", authUrl: "https://zernio.com/connect/y" } };
        },
        profile: async (_key, _deployment, suffix) => {
          created.push(suffix);
          return { ok: true as const, value: "prof_2" };
        },
      },
    );
    if (!started.ok) throw new Error(started.error);
    // prof_1 holds the business login: Zernio keeps one Meta Ads login per profile.
    expect(modes).toEqual(["prof_2:personal"]);
    expect(started.profileCreated).toBe(true);
    const personalAccount = async () => ({ ok: true as const, value: { id: "zacc_2", platform: "metaads", displayName: "Jan Kowalski" } });
    expect(await reconcileZernioConnects({ connection: connected("awaiting_authorization", "prof_2"), account: personalAccount, list })).toBe(0);
    expect(await reconcileZernioConnects({ connection: async () => ({ ok: true as const, value: { id: "zconn_2", status: "connected", profileId: "prof_2", accountIds: ["zacc_2"] } }), account: personalAccount, list })).toBe(1);
    expect(await db.select().from(zernioConnect)).toHaveLength(0);
    const rows = await db.select().from(metaConnection).where(eq(metaConnection.kind, "zernio"));
    expect(rows.map((r) => [r.zernioAccountId, r.zernioProfileId, r.zernioMode, r.label]).sort()).toEqual([
      ["zacc_1", "prof_1", "business", "Zernio · Meta"],
      ["zacc_2", "prof_2", "personal", "Zernio · Jan Kowalski"],
    ]);
    const [setting] = await db.select().from(appSetting).where(eq(appSetting.name, "zernio"));
    expect(JSON.parse(setting.value).profiles).toEqual(["prof_2"]);
  });

  it("a reconnect stays on its connection's profile and mode; a login Zernio connects at once is recorded", async () => {
    const [personal] = await db.select().from(metaConnection).where(eq(metaConnection.zernioAccountId, "zacc_2"));
    const calls: string[] = [];
    const started = await startZernioConnect(
      memberId,
      { mode: "business", connectionId: personal.id },
      {
        create: async (_key, profileId, _url, mode) => {
          calls.push(`${profileId}:${mode}`);
          return { ok: true as const, value: { id: "zconn_3", authUrl: null } };
        },
        profile: async () => {
          throw new Error("no new profile for a reconnect");
        },
        connection: async () => ({ ok: true as const, value: { id: "zconn_3", status: "connected", profileId: "prof_2", accountIds: ["zacc_2"] } }),
        account: async () => ({ ok: true as const, value: { id: "zacc_2", platform: "metaads", displayName: "Jan Kowalski" } }),
        list,
      },
    );
    expect(calls).toEqual(["prof_2:personal"]);
    expect(started).toMatchObject({ ok: true, url: "/integrations?zernio=ok", profileCreated: false });
    expect(await db.select().from(zernioConnect)).toHaveLength(0);
    expect(await db.select().from(metaConnection).where(eq(metaConnection.kind, "zernio"))).toHaveLength(2);
  });

  it("a new login Zernio answers connected at once (a login left on the profile) is refused and never recorded", async () => {
    const started = await startZernioConnect(
      memberId,
      { mode: "personal" },
      {
        create: async () => ({ ok: true as const, value: { id: "zconn_4", authUrl: null } }),
        profile: async () => ({ ok: true as const, value: "prof_3" }),
        connection: async () => ({ ok: true as const, value: { id: "zconn_4", status: "connected", profileId: "prof_3", accountIds: ["zacc_3"] } }),
        account: async () => ({ ok: true as const, value: { id: "zacc_3", platform: "metaads", displayName: "Removed Login" } }),
        list,
      },
    );
    expect(started).toEqual({ ok: false, error: "zernio_connect_failed" });
    expect(await db.select().from(zernioConnect)).toHaveLength(0);
    expect(await db.select().from(metaConnection).where(eq(metaConnection.zernioAccountId, "zacc_3"))).toHaveLength(0);
  });

  it("two members starting a login at the same moment never share a profile", async () => {
    // prof_3 (kept from the refused login) is free: one of them gets it, the other a new profile.
    const profiles: string[] = [];
    let n = 0;
    // Both logins are inside Zernio's call at once: the profile choice cannot have waited for the other's answer.
    const bothAsked = Promise.withResolvers<void>();
    const deps = {
      create: async (_key: string, profileId: string) => {
        profiles.push(profileId);
        if (profiles.length === 2) bothAsked.resolve();
        await bothAsked.promise;
        return { ok: true as const, value: { id: `zconn_r${profiles.length}`, authUrl: "https://zernio.com/connect/r" } };
      },
      profile: async () => ({ ok: true as const, value: `prof_new${++n}` }),
    };
    const [a, b] = await Promise.all([startZernioConnect(memberId, { mode: "business" }, deps), startZernioConnect(otherMemberId, { mode: "business" }, deps)]);
    expect(a.ok && b.ok).toBe(true);
    expect(new Set(profiles).size).toBe(2);
    expect(profiles).toContain("prof_3");
    await db.delete(zernioConnect);
  });

  it("removing a Zernio connection disconnects its login at Zernio; a failure there keeps the removal", async () => {
    const [personal] = await db.select().from(metaConnection).where(eq(metaConnection.zernioAccountId, "zacc_2"));
    const revoked: string[] = [];
    const revoke = async (key: string, id: string) => {
      revoked.push(`${key}:${id}`);
      throw new Error("network down");
    };
    expect(await removeConnection(personal.id, memberId, { revoke })).toEqual({ ok: true });
    expect(revoked).toEqual(["zernio-key-123456:zacc_2"]);
    expect(await db.select().from(metaConnection).where(eq(metaConnection.id, personal.id))).toHaveLength(0);
  });

  it("a key from another workspace marks the old connections needs reconnect", async () => {
    expect(await saveZernioKey("zernio-key-654321", await signedIn(memberId), { verify: verify("w2"), profile })).toEqual({ ok: true });
    const [connection] = await db.select().from(metaConnection).where(eq(metaConnection.kind, "zernio"));
    expect(connection.status).toBe("needs_reconnect");
    expect(connection.problem).toBe("workspace_changed");
  });
});

describe("removing an ad account from ADTsunami", () => {
  it("deletes its results, keeps its leads, stays out of listings until restored", async () => {
    const connectionId = (await db.insert(metaConnection).values({ id: crypto.randomUUID(), kind: "zernio", label: "Zernio · Removal", zernioAccountId: `zacc_${digits()}` }).returning({ id: metaConnection.id }))[0].id;
    const id = digits();
    await db.transaction((tx) => applyListing(tx, connectionId, [account(id)]));
    const [kept] = await db.insert(lead).values({ metaLeadId: `l${digits()}`, source: "zernio", adAccountId: id, createdTime: new Date() }).returning({ id: lead.id });

    expect(await removeAdAccount(id, memberId)).toEqual({ ok: true });
    expect(await db.select().from(adAccount).where(eq(adAccount.id, id))).toHaveLength(0);
    expect(await db.select().from(adAccountReach).where(eq(adAccountReach.adAccountId, id))).toHaveLength(0);
    expect(await db.select().from(lead).where(eq(lead.id, kept.id))).toHaveLength(1);
    expect((await listRemovedAccounts()).map((r) => r.id)).toContain(id);

    // The connection still reaches it at Meta: listing again does not bring it back.
    await db.transaction((tx) => applyListing(tx, connectionId, [account(id)]));
    expect(await db.select().from(adAccount).where(eq(adAccount.id, id))).toHaveLength(0);

    expect(await restoreAdAccount(id, memberId)).toEqual({ ok: true });
    expect(await db.select().from(removedAdAccount).where(eq(removedAdAccount.id, id))).toHaveLength(0);
    expect((await db.select({ at: metaConnection.accountsListedAt }).from(metaConnection).where(eq(metaConnection.id, connectionId)))[0].at).toBeNull();
    await db.transaction((tx) => applyListing(tx, connectionId, [account(id)]));
    expect((await db.select({ tracked: adAccount.tracked }).from(adAccount).where(eq(adAccount.id, id)))[0]).toEqual({ tracked: false });
    expect(await removeAdAccount(digits(), memberId)).toEqual({ ok: false, error: "not_found" });
  });
});

import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn } from "@/test/signed-in";
import { adAccount, appSetting, campaign, metaConnection, notification, user } from "@/db/schema";
import { applyListing } from "@/lib/ad-accounts";
import type { AdAccountInfo, Outcome } from "@/lib/ads-types";
import { saveZernioKey } from "@/lib/connections";
import { db } from "@/lib/db";
import { sendPendingNotifications } from "@/lib/notifications";
import { createMember, type SignedIn } from "@/lib/team";
import type * as zernio from "@/lib/zernio";
import { applyZernioEvent } from "@/lib/zernio-events";
import { removeKeyWithWebhook, removeWebhook, saveKeyWithWebhook, setUpWebhook, webhookSigningSecret } from "@/lib/zernio-webhooks";

// These tests own the Meta, webhook and notification tables of the local database; stop the compose worker first
// (it would claim the notifications they queue).
let memberId: string;
let goneId: string;
const tag = randomBytes(4).toString("hex");
const digits = () => String(Math.floor(Math.random() * 1e12));
const account = (id: string, extra: Partial<AdAccountInfo> = {}) => ({ id, name: `Account ${id}`, status: 1, disableReason: 0, currency: "PLN", timeZone: "Europe/Warsaw", amountSpentMinor: null, spendCapMinor: null, ...extra }) satisfies AdAccountInfo;
const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });

async function clean() {
  await db.execute(sql`delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from notification; delete from zernio_delivery`);
  await db.delete(appSetting).where(sql`${appSetting.name} in ('zernio', 'zernio_webhook')`);
}

async function zernioConnection(zernioAccountId: string, status: "ok" | "needs_reconnect" = "ok", updatedAt = new Date(Date.now() - 60_000)) {
  const id = randomUUID();
  await db.insert(metaConnection).values({ id, kind: "zernio", label: `Zernio ${zernioAccountId}`, zernioAccountId, status, updatedAt, accountsListedAt: new Date() });
  return id;
}

async function listed(connectionId: string, accounts: AdAccountInfo[]) {
  await db.transaction((tx) => applyListing(tx, connectionId, accounts));
}

const apply = (body: unknown) => db.transaction((tx) => applyZernioEvent(tx, body));
const event = (type: string, data: unknown, createdAt = new Date().toISOString()) => ({ id: `evt_${randomUUID()}`, type, apiVersion: 2, createdAt, data });
const pending = () => db.select().from(notification).where(sql`${notification.sentAt} is null`);

beforeAll(async () => {
  await clean();
  const a = await createMember(`hooks.${tag}@db-test.example`, "Hook Tester", "db-test-password-1234");
  const b = await createMember(`gone.${tag}@db-test.example`, "Gone Tester", "db-test-password-1234");
  if (!a.ok || !b.ok) throw new Error("member");
  memberId = a.userId;
  goneId = b.userId;
  await db.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, goneId));
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

it("an event named like a method every object has changes nothing", async () => {
  for (const type of ["constructor", "toString", "__proto__", "hasOwnProperty"]) expect(await apply(event(type, { object: { id: "x" } }))).toEqual({ relist: [] });
});

describe("Zernio events", () => {
  beforeEach(clean);

  it("account.disconnected breaks our connection once, ignores foreign, stale and test events", async () => {
    const connectionId = await zernioConnection("zacc_ours");
    await apply(event("account.disconnected", { object: { id: "zacc_other" } }));
    await apply({ ...event("account.disconnected", { object: { id: "zacc_ours" } }), test: true });
    await apply(event("account.disconnected", { object: { id: "zacc_ours" } }, new Date(Date.now() - 3_600_000).toISOString()));
    expect((await db.select().from(metaConnection).where(eq(metaConnection.id, connectionId)))[0].status).toBe("ok");
    expect(await pending()).toHaveLength(0);

    await apply(event("account.disconnected", { object: { id: "zacc_ours" }, reason: { code: "token_revoked" } }));
    await apply(event("account.disconnected", { object: { id: "zacc_ours" } }));
    const [row] = await db.select().from(metaConnection).where(eq(metaConnection.id, connectionId));
    expect(row).toMatchObject({ status: "needs_reconnect", problem: "zernio_disconnected" });
    expect((await pending()).map((n) => [n.kind, n.subjectId])).toEqual([["connection_broken", connectionId]]);
  });

  it("initial sync completed lists the connection again and asks for syncs; a token failure breaks it", async () => {
    const connectionId = await zernioConnection("zacc_1");
    const accountId = digits();
    await listed(connectionId, [account(accountId)]);
    await db.update(adAccount).set({ tracked: true }).where(eq(adAccount.id, accountId));
    expect(await apply(event("account.ads.initial_sync_completed", { object: { id: "zacc_1" }, sync: { status: "success" } }))).toEqual({ relist: [connectionId] });
    const [c] = await db.select().from(metaConnection).where(eq(metaConnection.id, connectionId));
    expect(c.accountsListedAt).toBeNull();
    expect((await db.select().from(adAccount).where(eq(adAccount.id, accountId)))[0].syncRequestedAt).not.toBeNull();

    expect(await apply(event("account.ads.initial_sync_completed", { object: { id: "zacc_1" }, sync: { status: "failure", errorCategory: "token_invalid" } }))).toEqual({ relist: [] });
    expect((await db.select().from(metaConnection).where(eq(metaConnection.id, connectionId)))[0].status).toBe("needs_reconnect");
  });

  it("sync failed marks only an ad account the connection reaches; recovered clears it", async () => {
    const connectionId = await zernioConnection("zacc_2");
    const reached = digits();
    const notReached = digits();
    await listed(connectionId, [account(reached)]);
    await db.insert(adAccount).values({ ...account(notReached), status: 1, currency: "PLN", timeZone: "Europe/Warsaw" });
    await apply(event("account.ads.sync_failed", { object: { id: "zacc_2" }, adAccount: { platformAdAccountId: `act_${notReached}` }, sync: { errorCategory: "permission_denied" } }));
    await apply(event("account.ads.sync_failed", { object: { id: "zacc_2" }, adAccount: { platformAdAccountId: `act_${reached}` }, sync: { errorCategory: "permission_denied" } }));
    const problem = async (id: string) => (await db.select().from(adAccount).where(eq(adAccount.id, id)))[0].zernioSyncProblem;
    expect(await problem(notReached)).toBeNull();
    expect(await problem(reached)).toBe("permission_denied");
    await apply(event("account.ads.sync_recovered", { object: { id: "zacc_2" }, adAccount: { platformAdAccountId: `act_${reached}` } }));
    expect(await problem(reached)).toBeNull();
  });

  it("ad account status changed lists again the Zernio connections that reach it (all of them when truncated)", async () => {
    const first = await zernioConnection("zacc_3");
    const second = await zernioConnection("zacc_4");
    const accountId = digits();
    await listed(first, [account(accountId)]);
    await listed(second, []);
    expect(await apply(event("ad_account.status_changed", { object: { id: "zad_1", platformAdAccountId: `act_${accountId}`, status: "DISABLED" }, previousStatus: "1" }))).toEqual({ relist: [first] });
    expect((await apply(event("ad_account.status_changed", { object: { id: "zad_1", type: "ad_account" } }))).relist.sort()).toEqual([first, second].sort());
    expect(await apply(event("ad_account.status_changed", { object: { platformAdAccountId: "act_999999999999" } }))).toEqual({ relist: [] });
  });

  it("campaign status changed updates a campaign, never from an ad set, an ad or an older event", async () => {
    const accountId = digits();
    await db.insert(adAccount).values({ ...account(accountId), status: 1, currency: "PLN", timeZone: "Europe/Warsaw" });
    const campaignId = digits();
    await db.insert(campaign).values({ id: campaignId, adAccountId: accountId, name: "Winter sale", status: "active", statusAt: new Date(Date.now() - 60_000) });
    const status = async () => (await db.select().from(campaign).where(eq(campaign.id, campaignId)))[0].status;
    await apply(event("campaign.status_changed", { object: { platformCampaignId: campaignId, platformAdSetId: "1" }, status: { previous: "ACTIVE", current: "PAUSED" } }));
    await apply(event("campaign.status_changed", { object: { platformCampaignId: campaignId, platformAdId: "2" }, status: { previous: "ACTIVE", current: "PAUSED" } }));
    await apply(event("campaign.status_changed", { object: { platformCampaignId: campaignId }, status: { previous: "ACTIVE", current: "PAUSED" } }, new Date(Date.now() - 3_600_000).toISOString()));
    await apply(event("campaign.status_changed", { object: { platformCampaignId: campaignId }, status: { previous: "ACTIVE", current: "rejected" } }));
    // Not even a newer one while no Zernio login reaches the account.
    await apply(event("campaign.status_changed", { object: { platformCampaignId: campaignId }, status: { previous: "ACTIVE", current: "PAUSED" } }));
    expect(await status()).toBe("active");
    await listed(await zernioConnection("zacc_9"), [account(accountId)]);
    await apply(event("campaign.status_changed", { object: { platformCampaignId: campaignId }, status: { previous: "ACTIVE", current: "PAUSED" } }));
    expect(await status()).toBe("paused");
  });

  it("ignores unknown types and malformed data", async () => {
    await zernioConnection("zacc_5");
    expect(await apply(event("post.published", { object: { id: "zacc_5" } }))).toEqual({ relist: [] });
    expect(await apply(event("account.disconnected", { object: "zacc_5" }))).toEqual({ relist: [] });
    expect(await apply({ nope: true })).toEqual({ relist: [] });
    expect(await pending()).toHaveLength(0);
  });
});

describe("ad account disabled transition", () => {
  beforeEach(clean);

  it("queues one email for a tracked account going to disabled; not for untracked, unknown or repeated reports", async () => {
    const connectionId = await zernioConnection("zacc_6");
    const tracked = digits();
    const untracked = digits();
    await listed(connectionId, [account(tracked), account(untracked)]);
    await db.update(adAccount).set({ tracked: true }).where(eq(adAccount.id, tracked));
    await listed(connectionId, [account(tracked, { status: null }), account(untracked, { status: 2 })]);
    expect((await db.select().from(adAccount).where(eq(adAccount.id, tracked)))[0].status).toBe(1);
    expect(await pending()).toHaveLength(0);

    await listed(connectionId, [account(tracked, { status: 2, disableReason: 3 }), account(untracked, { status: 2 })]);
    await listed(connectionId, [account(tracked, { status: 2, disableReason: 3 }), account(untracked, { status: 2 })]);
    expect((await pending()).map((n) => [n.kind, n.subjectId, n.detail])).toEqual([["ad_account_disabled", tracked, "3"]]);
  });
});

describe("sending notifications", () => {
  beforeEach(clean);

  it("emails every active member once, re-checking the state; waits while no mail server is set, for a day", async () => {
    const connectionId = await zernioConnection("zacc_7");
    await apply(event("account.disconnected", { object: { id: "zacc_7" } }));
    const sent: { to: string; subject: string }[] = [];
    const send = async (messages: { to: string; subject: string }[]) => (sent.push(...messages), messages.map(() => null));
    expect(await sendPendingNotifications(send)).toBe(1);
    expect(sent.map((m) => m.to)).toContain(`hooks.${tag}@db-test.example`);
    expect(sent.map((m) => m.to)).not.toContain(`gone.${tag}@db-test.example`);
    expect(sent.every((m) => m.subject.includes(`Zernio zacc_7`) && !/[\r\n]/.test(m.subject))).toBe(true);
    expect(await sendPendingNotifications(send)).toBe(0);

    // Reconnected before the worker got to it: the email is no longer true and is not sent.
    const other = await zernioConnection("zacc_8");
    await apply(event("account.disconnected", { object: { id: "zacc_8" } }));
    await db.update(metaConnection).set({ status: "ok" }).where(eq(metaConnection.id, other));
    sent.length = 0;
    expect(await sendPendingNotifications(send)).toBe(1);
    expect(sent).toHaveLength(0);

    expect(connectionId).toBeTruthy();
    await db.update(metaConnection).set({ status: "ok" }).where(eq(metaConnection.id, connectionId));
    await apply(event("account.disconnected", { object: { id: "zacc_7" } }));
    let calls = 0;
    expect(await sendPendingNotifications(async () => (calls++, "not_configured" as const))).toBe(1);
    expect(calls).toBe(1);
    expect(await pending()).toHaveLength(1);
    const pass = (minutes: number) => db.execute(sql`with p as (update notification_pause set paused_until = paused_until - ${minutes}::int * interval '1 minute') update notification set created_at = created_at - ${minutes}::int * interval '1 minute', retry_at = retry_at - ${minutes}::int * interval '1 minute' where sent_at is null`);
    // Set within the day: it arrives at the next look, 5 minutes later.
    await pass(6);
    sent.length = 0;
    expect(await sendPendingNotifications(send)).toBe(1);
    expect(sent.map((m) => m.to)).toContain(`hooks.${tag}@db-test.example`);
    // Not within the day: dropped.
    await db.update(notification).set({ sentAt: null, attempts: 0, retryAt: null });
    await pass(25 * 60);
    expect(await sendPendingNotifications(async () => (calls++, "not_configured" as const))).toBe(0);
    expect(calls).toBe(1);
    expect(await pending()).toHaveLength(0);
  });
});

describe("webhook set up", () => {
  const publicUrl = process.env.BETTER_AUTH_URL;
  const verify = (workspaceId: string) => async () => ok({ workspaceId, readWrite: true, scope: "full", profileIds: [], disabledGroups: [] });
  const profile = async () => ok("prof_1");
  type Hook = { id: string; name: string; url: string; isActive: boolean; secret: string };

  function fakeZernio() {
    const hooks = new Map<string, Hook>();
    const calls: string[] = [];
    let next = 0;
    const view = (h: Hook) => ({ id: h.id, name: h.name, url: h.url, isActive: h.isActive });
    const api = {
      createWebhook: async (_key: string, input: { name: string; url: string; secret: string }) => {
        calls.push("create");
        // Slow enough that a second set-up started meanwhile meets the lock.
        await new Promise((resolve) => setTimeout(resolve, 200));
        const hook = { id: `wh_${++next}`, name: input.name, url: input.url, isActive: true, secret: input.secret };
        hooks.set(hook.id, hook);
        return ok(view(hook));
      },
      repairWebhook: async (_key: string, id: string, url: string) => {
        calls.push(`repair ${id}`);
        const hook = hooks.get(id);
        if (!hook) return ok(null);
        Object.assign(hook, { url, isActive: true });
        return ok(view(hook));
      },
      findWebhooks: async (_key: string, name: string) => ok({ matches: [...hooks.values()].filter((h) => h.name === name).map(view), total: hooks.size }),
      webhookSecret: async (_key: string, id: string) => ok(hooks.get(id)?.secret ?? null),
      deleteWebhook: async (_key: string, id: string) => (calls.push(`delete ${id}`), hooks.delete(id), ok(null)),
    } as unknown as typeof zernio;
    return { api, hooks, calls };
  }

  beforeEach(async () => {
    await clean();
    process.env.BETTER_AUTH_URL = "https://adtsunami.example.com";
    expect(await saveZernioKey("zernio-key-123456", await signedIn(memberId), { verify: verify("w1"), profile })).toEqual({ ok: true });
  });
  afterEach(() => {
    process.env.BETTER_AUTH_URL = publicUrl;
  });

  it("creates one webhook, then repairs it keeping its secret", async () => {
    const { api, hooks, calls } = fakeZernio();
    expect(await setUpWebhook(memberId, api)).toEqual({ ok: true });
    const secret = await webhookSigningSecret();
    expect(secret).toMatch(/^whsec_/);
    expect([...hooks.values()].map((h) => [h.url, h.secret])).toEqual([["https://adtsunami.example.com/api/webhooks/zernio", secret]]);

    process.env.BETTER_AUTH_URL = "https://ads.example.org";
    expect(await setUpWebhook(memberId, api)).toEqual({ ok: true });
    expect(hooks.size).toBe(1);
    expect([...hooks.values()][0].url).toBe("https://ads.example.org/api/webhooks/zernio");
    expect(await webhookSigningSecret()).toBe(secret);
    expect(calls).toEqual(["create", "repair wh_1"]);
  });

  it("adopts a webhook it lost track of by name, with its secret, and deletes duplicates", async () => {
    const { api, hooks, calls } = fakeZernio();
    expect(await setUpWebhook(memberId, api)).toEqual({ ok: true });
    const secret = await webhookSigningSecret();
    const [first] = hooks.values();
    hooks.set("wh_9", { ...first, id: "wh_9", secret: "whsec_other" });
    await db.delete(appSetting).where(eq(appSetting.name, "zernio_webhook"));
    expect(await setUpWebhook(memberId, api)).toEqual({ ok: true });
    expect(await webhookSigningSecret()).toBe(secret);
    expect([...hooks.keys()]).toEqual(["wh_1"]);
    expect(calls.slice(1)).toEqual(["repair wh_1", "delete wh_9"]);
  });

  it.each(["removed", "replaced"])("a key %s while Zernio answers leaves no webhook made with it", async (how) => {
    const { api, hooks } = fakeZernio();
    const slow = { ...api, createWebhook: async (...args: Parameters<typeof api.createWebhook>) => {
      const made = await api.createWebhook(...args);
      if (how === "removed") await removeKeyWithWebhook(memberId, api);
      else await saveZernioKey("zernio-key-replaced", await signedIn(memberId), { verify: verify("w1"), profile });
      return made;
    } } as typeof api;
    expect(await setUpWebhook(memberId, slow)).toEqual({ ok: false, error: "webhook_busy" });
    expect(await webhookSigningSecret()).toBeNull();
    expect(hooks.size).toBe(0);
  });

  it("refuses a deployment without a public address, and two set-ups at once make one webhook", async () => {
    const { api, hooks } = fakeZernio();
    process.env.BETTER_AUTH_URL = "http://localhost:3001";
    expect(await setUpWebhook(memberId, api)).toEqual({ ok: false, error: "webhook_not_public" });
    process.env.BETTER_AUTH_URL = "https://adtsunami.example.com";
    const results = await Promise.all([setUpWebhook(memberId, api), setUpWebhook(memberId, api)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, error: "webhook_busy" });
    expect(hooks.size).toBe(1);
  });

  it("another key of the same workspace gets another webhook and secret: the old key could read the first", async () => {
    const { api, hooks, calls } = fakeZernio();
    const save = (key: string, member: SignedIn) => saveZernioKey(key, member, { verify: verify("w1"), profile });
    const give = async (key: string) => saveKeyWithWebhook(key, await signedIn(memberId), { save, api });
    expect(await give("zernio-key-first-1")).toEqual({ ok: true, webhook: "set_up" });
    const [first, done] = [await webhookSigningSecret(), calls.length];
    // The same key again keeps it.
    await give("zernio-key-first-1");
    expect(await webhookSigningSecret()).toEqual(first);
    expect(calls.slice(done).filter((c) => /^(create|delete)/.test(c))).toEqual([]);
    expect(await give("zernio-key-second-2")).toEqual({ ok: true, webhook: "set_up" });
    expect(await webhookSigningSecret()).not.toEqual(first);
    expect(hooks.size).toBe(1);
    // Removed at a time Zernio could not delete it, then a new key: what is found there is not taken over.
    const second = await webhookSigningSecret();
    await removeKeyWithWebhook(memberId, { ...api, deleteWebhook: async () => ({ ok: false, error: { kind: "transient", code: "zernio_unavailable" } }) });
    expect(hooks.size).toBe(1);
    expect(await give("zernio-key-third-3")).toEqual({ ok: true, webhook: "set_up" });
    expect(await webhookSigningSecret()).not.toEqual(second);
    expect(hooks.size).toBe(1);
    await removeKeyWithWebhook(memberId, api);
  });

  it("a key of another workspace deletes the old webhook with the old key; removing the key deletes it too", async () => {
    const { api, hooks, calls } = fakeZernio();
    const save = (key: string, member: SignedIn) => saveZernioKey(key, member, { verify: verify("w2"), profile });
    expect(await setUpWebhook(memberId, api)).toEqual({ ok: true });
    expect(await saveKeyWithWebhook("zernio-key-654321", await signedIn(memberId), { save, api })).toEqual({ ok: true, webhook: "set_up" });
    expect(calls).toEqual(["create", "delete wh_1", "create"]);
    expect([...hooks.keys()]).toEqual(["wh_2"]);

    expect(await removeKeyWithWebhook(memberId, api)).toEqual({ ok: true });
    expect(hooks.size).toBe(0);
    expect(await webhookSigningSecret()).toBeNull();
    expect(await removeWebhook(memberId, undefined, api)).toEqual({ ok: false, error: "not_found" });
  });
});

import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, adAccount, adChange, campaign, changePreview, metaConnection, notification, session } from "@/db/schema";
import { applyChange, CHANGES_PER_WINDOW, type ChangeRequest, closeInterrupted, LIVE_READS_PER_MINUTE, liveCampaign, MAY_HAVE_LANDED, previewChange, refusalDetail, writeError } from "@/lib/ad-changes";
import { adsWrite, ForbiddenCall } from "@/lib/ads-http";
import { db } from "@/lib/db";
import { appsecretProof } from "@/lib/meta-graph";
import { sendPendingNotifications } from "@/lib/notifications";
import { encryptSecret } from "@/lib/secrets";
import { createMember, deactivateMember, stillSignedIn, type Tx } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

// Feature 014. These tests own the Meta tables (they start clean); Meta is a stubbed fetch that answers live reads of
// one campaign and records every write.
const ACCOUNT = "4001";
const CAMPAIGN = "94001";
const OTHER_CAMPAIGN = "94002";
const appSecret = "0123456789abcdef0123456789abcdef";
const token = `EAAB${randomBytes(16).toString("hex")}`;
let memberId: string;
let connectionId: string;

// Meta's side: the campaign as it is now, the writes it received, the live reads, and how it answers the next write.
let live: { status: string; daily: number };
let writes: { path: string; body: string; type: string | null }[];
let reads: number;
let unreadable: boolean;
/** The read (counted) from which the last write shows. */
let landsAt: number | null;
let answer: (fields: URLSearchParams) => Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const accept = async (fields: URLSearchParams) => {
  if (fields.get("status")) live.status = fields.get("status") as string;
  if (fields.get("daily_budget")) live.daily = Number(fields.get("daily_budget"));
  return json({ success: true });
};

async function clean() {
  await db.execute(sql`delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`);
  await db.delete(notification).where(eq(notification.kind, "ad_change"));
}

beforeAll(async () => {
  await clean();
  const member = await createMember(`changes.${randomBytes(4).toString("hex")}@db-test.example`, "Change Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
  connectionId = randomUUID();
  const secret = encryptSecret(JSON.stringify({ appSecret, token }), `meta_connection:${connectionId}:secret`);
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Meta app", appId: "1234567890", secret, canWrite: true });
  await db.insert(adAccount).values({ id: ACCOUNT, name: "Konto testowe", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId });
});

beforeEach(async () => {
  await db.delete(campaign).where(inArray(campaign.id, [CAMPAIGN, OTHER_CAMPAIGN]));
  await db.insert(campaign).values([
    { id: CAMPAIGN, adAccountId: ACCOUNT, name: "Kampania testowa", status: "active", dailyBudget: "150.00" },
    { id: OTHER_CAMPAIGN, adAccountId: ACCOUNT, name: "Kampania testowa", status: "active", dailyBudget: "150.00" },
  ]);
  await db.update(metaConnection).set({ canWrite: true }).where(eq(metaConnection.id, connectionId));
  live = { status: "ACTIVE", daily: 15000 };
  writes = [];
  reads = 0;
  unreadable = false;
  landsAt = null;
  answer = accept;
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    if (init.method === "POST") {
      writes.push({ path: url.pathname, body: String(init.body), type: new Headers(init.headers).get("content-type") });
      return answer(new URLSearchParams(String(init.body)));
    }
    if (++reads === landsAt) await accept(new URLSearchParams(writes.at(-1)?.body));
    if (unreadable) throw new TypeError("no answer");
    return json({ id: url.pathname.split("/").at(-1), name: "Kampania testowa", account_id: ACCOUNT, status: live.status, effective_status: live.status, daily_budget: String(live.daily), lifetime_budget: "0", budget_remaining: "0", adsets: { data: [] } });
  });
});

afterEach(() => vi.unstubAllGlobals());

afterAll(async () => {
  await clean();
  await db.$client.end();
});

const rows = () => db.select().from(adChange).where(eq(adChange.requestedBy, memberId));
const pause = (key: string = randomUUID()): ChangeRequest => ({ key, type: "campaign", id: CAMPAIGN, field: "status", before: "active", after: "paused" });
/** The request under the key of a preview the member just saw (the dialog's flow). */
async function previewed(request: ChangeRequest, member = memberId): Promise<ChangeRequest> {
  const preview = await previewChange(member, { type: request.type, id: request.id });
  if (!preview.ok) throw new Error(preview.error);
  return { ...request, key: preview.preview.key };
}

describe("applyChange", () => {
  it("writes once with exactly the change's body; the same key again changes nothing more", async () => {
    const preview = await previewChange(memberId, { type: "campaign", id: CAMPAIGN });
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.preview).toMatchObject({ name: "Kampania testowa", status: "active", dailyBudget: "15000", currency: "PLN" });
    expect(writes).toEqual([]);

    expect(await applyChange(memberId, pause(preview.preview.key))).toEqual({ ok: true, readBack: "paused" });
    expect(writes).toEqual([{ path: `/v27.0/${CAMPAIGN}`, body: `status=PAUSED&appsecret_proof=${appsecretProof(token, appSecret)}`, type: "application/x-www-form-urlencoded" }]);
    // A double click or a retry with the dialog's key: the stored outcome, no second write.
    expect(await applyChange(memberId, pause(preview.preview.key))).toEqual({ ok: true, readBack: "paused" });
    expect(writes).toHaveLength(1);

    const [row] = (await rows()).filter((r) => r.idempotencyKey === preview.preview.key);
    expect(row).toMatchObject({ state: "applied", before: "active", after: "paused", readBack: "paused", errorCode: null, connectionId, adAccountId: ACCOUNT, campaignId: CAMPAIGN, objectName: "Kampania testowa" });
    expect(row.appliedAt).not.toBeNull();
    // Our copy follows the value read back; the team history and the team's email get an entry.
    expect((await db.select({ status: campaign.status }).from(campaign).where(eq(campaign.id, CAMPAIGN)))[0].status).toBe("paused");
    const events = await db.select({ detail: accountEvent.detail }).from(accountEvent).where(and(eq(accountEvent.actorId, memberId), eq(accountEvent.type, "ad_change_applied")));
    expect(events.map((e) => e.detail)).toContain(`campaign ${CAMPAIGN} Kampania testowa · status: active → paused`);
    expect(await db.select({ channel: notification.channel }).from(notification).where(eq(notification.subjectId, row.id))).toEqual([{ channel: "email" }]);
  });

  it("refuses a value that moved since the preview (read once the change holds the object), and a value Meta already has, without writing", async () => {
    const moved = await previewed(pause());
    live.status = "PAUSED";
    expect(await applyChange(memberId, moved)).toEqual({ ok: false, error: "changed_meanwhile" });
    // The pending row was recorded first and closed as failed with the value read live.
    expect((await rows()).find((r) => r.idempotencyKey === moved.key)).toMatchObject({ state: "failed", errorCode: "changed_meanwhile", before: "active", readBack: "paused" });
    expect(await applyChange(memberId, await previewed({ ...pause(), before: "paused", after: "paused" }))).toEqual({ ok: false, error: "already_set" });
    expect(writes).toEqual([]);
  });

  it("changes only what the member previewed: the same member, object and value, within 10 minutes", async () => {
    expect(await applyChange(memberId, pause())).toEqual({ ok: false, error: "preview_expired" });
    const tag = randomBytes(3).toString("hex");
    const other = await createMember(`changes.other.${tag}@db-test.example`, "Other Tester", "db-test-password-1234");
    if (!other.ok) throw new Error("member");
    const theirs = await previewed(pause(), other.userId);
    expect(await applyChange(memberId, theirs)).toEqual({ ok: false, error: "preview_expired" });
    expect(await applyChange(memberId, { ...theirs, id: OTHER_CAMPAIGN })).toEqual({ ok: false, error: "preview_expired" });
    const mine = await previewed(pause());
    expect(await applyChange(memberId, { ...mine, before: "paused", after: "active" })).toEqual({ ok: false, error: "invalid" });
    await db.update(changePreview).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(changePreview.key, mine.key));
    expect(await applyChange(memberId, mine)).toEqual({ ok: false, error: "preview_expired" });
    expect(writes).toEqual([]);
  });

  it("asks for the name on a large budget change, and records Meta's refusal as failed with the value read back", async () => {
    const budget = (after: string, confirmName?: string) => previewed({ key: randomUUID(), type: "campaign", id: CAMPAIGN, field: "daily_budget", before: "15000", after, confirmName });
    expect(await applyChange(memberId, await budget("30000"))).toEqual({ ok: false, error: "name_mismatch" });
    expect(writes).toEqual([]);

    answer = async () => json({ error: { message: "too low", type: "OAuthException", code: 100, error_subcode: 1885272 } }, 400);
    const refused = await budget("100");
    expect(await applyChange(memberId, { ...refused, confirmName: " kampania  TESTOWA" })).toEqual({ ok: false, error: "budget_refused", detail: "too low" });
    expect(writes.map((w) => w.body.split("&")[0])).toEqual(["daily_budget=100"]);
    const [row] = (await rows()).filter((r) => r.idempotencyKey === refused.key);
    expect(row).toMatchObject({ state: "failed", errorCode: "budget_refused", before: "15000", after: "100", currency: "PLN", readBack: "15000", appliedAt: null });
    expect(await db.select().from(notification).where(eq(notification.subjectId, row.id))).toEqual([]);

    answer = accept;
    expect(await applyChange(memberId, await budget("20000"))).toEqual({ ok: true, readBack: "20000" });
    expect((await db.select({ daily: campaign.dailyBudget }).from(campaign).where(eq(campaign.id, CAMPAIGN)))[0].daily).toBe("200.00");
  });

  it("changes one object one change at a time", async () => {
    const gate = Promise.withResolvers<void>();
    answer = async (fields) => {
      await gate.promise;
      return accept(fields);
    };
    const [one, two] = [await previewed(pause()), await previewed(pause())];
    const first = applyChange(memberId, one);
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(await applyChange(memberId, two)).toEqual({ ok: false, error: "change_in_progress" });
    gate.resolve();
    expect(await first).toEqual({ ok: true, readBack: "paused" });
    expect(writes).toHaveLength(1);
  });

  it("changes nothing on an ad account the team does not track", async () => {
    const earlier = await previewed(pause());
    await db.update(adAccount).set({ tracked: false }).where(eq(adAccount.id, ACCOUNT));
    const reading = reads;
    expect(await previewChange(memberId, { type: "campaign", id: CAMPAIGN })).toEqual({ ok: false, error: "not_tracked" });
    expect(await applyChange(memberId, earlier)).toEqual({ ok: false, error: "not_tracked" });
    expect([reads, writes]).toEqual([reading, []]);
    await db.update(adAccount).set({ tracked: true }).where(eq(adAccount.id, ACCOUNT));
  });

  it("changes nothing through a read-only connection", async () => {
    const earlier = await previewed(pause());
    await db.update(metaConnection).set({ canWrite: false }).where(eq(metaConnection.id, connectionId));
    expect(await previewChange(memberId, { type: "campaign", id: CAMPAIGN })).toEqual({ ok: false, error: "write_not_allowed" });
    expect(await applyChange(memberId, earlier)).toEqual({ ok: false, error: "write_not_allowed" });
    expect(writes).toEqual([]);
  });

  it(`allows ${CHANGES_PER_WINDOW} changes per member in 10 minutes`, async () => {
    const tag = randomBytes(3).toString("hex");
    const member = await createMember(`changes.limit.${tag}@db-test.example`, "Busy Tester", "db-test-password-1234");
    if (!member.ok) throw new Error("member");
    const recent = Array.from({ length: CHANGES_PER_WINDOW }, (_, i) => ({ connectionId, source: "native" as const, adAccountId: ACCOUNT, campaignId: CAMPAIGN, objectType: "ad" as const, objectId: `${Date.now()}${i}`, objectName: "Ad", field: "status" as const, before: "active", after: "paused", requestedBy: member.userId, idempotencyKey: randomUUID() }));
    const ids = await db.insert(adChange).values(recent).returning({ id: adChange.id });
    for (const { id } of ids) await db.update(adChange).set({ state: "failed", errorCode: "interrupted" }).where(eq(adChange.id, id));
    expect(await applyChange(member.userId, await previewed(pause(), member.userId))).toEqual({ ok: false, error: "change_limit" });
    expect(writes).toEqual([]);
  });

  it("keeps the limit when two changes arrive at the same time", async () => {
    const tag = randomBytes(3).toString("hex");
    const member = await createMember(`changes.race.${tag}@db-test.example`, "Racing Tester", "db-test-password-1234");
    if (!member.ok) throw new Error("member");
    const recent = Array.from({ length: CHANGES_PER_WINDOW - 1 }, (_, i) => ({ connectionId, source: "native" as const, adAccountId: ACCOUNT, campaignId: CAMPAIGN, objectType: "ad" as const, objectId: `${Date.now()}${i}`, objectName: "Ad", field: "status" as const, before: "active", after: "paused", requestedBy: member.userId, idempotencyKey: randomUUID() }));
    const ids = await db.insert(adChange).values(recent).returning({ id: adChange.id });
    for (const { id } of ids) await db.update(adChange).set({ state: "failed", errorCode: "interrupted" }).where(eq(adChange.id, id));
    // Both previews first (the fake shares one live status), then the two changes at the same moment.
    const requests = await Promise.all([previewed(pause(), member.userId), previewed({ ...pause(), id: OTHER_CAMPAIGN }, member.userId)]);
    const both = await Promise.all(requests.map((r) => applyChange(member.userId, r)));
    expect(both.map((r) => (r.ok ? "ok" : r.error)).sort()).toEqual(["change_limit", "ok"]);
    expect(writes).toHaveLength(1);
  });
});

describe("a write Meta did not answer", () => {
  const rowOf = async (key: string) => (await db.select().from(adChange).where(eq(adChange.idempotencyKey, key)))[0];
  const raise = (after: string): ChangeRequest => ({ key: randomUUID(), type: "campaign", id: OTHER_CAMPAIGN, field: "daily_budget", before: "15000", after });
  const lost = async () => {
    throw new TypeError("no answer");
  };

  it("is told as not known: to the member, the team and the next sync, and is not sent again", async () => {
    await db.update(adAccount).set({ syncRequestedAt: null }).where(eq(adAccount.id, ACCOUNT));
    live.status = "PAUSED";
    const resume = await previewed({ ...pause(), before: "paused", after: "active" });
    // It lands, but neither the answer nor the read after it arrives.
    answer = async (fields) => {
      await accept(fields);
      unreadable = true;
      return lost();
    };
    expect(await applyChange(memberId, resume)).toEqual({ ok: false, error: "change_unknown" });
    expect(live.status).toBe("ACTIVE");
    const row = await rowOf(resume.key);
    expect(row).toMatchObject({ state: "failed", errorCode: "change_unknown", readBack: null });
    expect((await db.select({ id: adChange.id }).from(adChange).where(and(eq(adChange.id, row.id), MAY_HAVE_LANDED)))).toHaveLength(1);
    expect((await db.select({ at: adAccount.syncRequestedAt }).from(adAccount).where(eq(adAccount.id, ACCOUNT)))[0].at).not.toBeNull();
    expect(await applyChange(memberId, resume)).toEqual({ ok: false, error: "change_unknown" });
    expect(writes).toHaveLength(1);

    await db.delete(notification).where(and(eq(notification.kind, "ad_change"), ne(notification.subjectId, row.id)));
    const mails: { subject: string; text: string }[] = [];
    await sendPendingNotifications(async (all) => {
      mails.push(...all);
      return all.map(() => null);
    });
    expect(mails.length).toBeGreaterThan(0);
    for (const m of mails) {
      expect(m.subject).toMatch(/^(Nie wiadomo, czy zmieniono w Meta Ads|Not known if changed in Meta Ads): /);
      expect(m.text).toMatch(/nie wiadomo, czy zmiana została wprowadzona|do not know whether this was done/);
    }
  });

  it("sends no second change of a budget while the first may still land, and shows the one that did", async () => {
    answer = lost;
    expect(await applyChange(memberId, await previewed(raise("18000")))).toEqual({ ok: false, error: "change_unknown" });
    for (const after of ["18000", "19000"]) expect(await applyChange(memberId, await previewed(raise(after)))).toEqual({ ok: false, error: "change_settling" });
    expect(writes).toHaveLength(1);

    // It landed late: the dialog shows it, the same raise from the old amount goes nowhere, one from the new amount does.
    live.daily = 18000;
    answer = accept;
    const seen = await previewChange(memberId, { type: "campaign", id: OTHER_CAMPAIGN });
    expect(seen).toMatchObject({ ok: true, preview: { dailyBudget: "18000" } });
    expect(await applyChange(memberId, await previewed(raise("18000")))).toEqual({ ok: false, error: "invalid" });
    expect(writes).toHaveLength(1);
    expect(await applyChange(memberId, await previewed({ ...raise("20000"), before: "18000" }))).toEqual({ ok: true, readBack: "20000" });
  });

  it("lets a pause be repeated at once", async () => {
    answer = lost;
    expect(await applyChange(memberId, await previewed(pause()))).toEqual({ ok: false, error: "change_unknown" });
    answer = accept;
    expect(await applyChange(memberId, await previewed(pause()))).toEqual({ ok: true, readBack: "paused" });
  });

  it("is a success when the value read a moment later is the new one", async () => {
    answer = async () => {
      landsAt = reads + 2;
      return lost();
    };
    expect(await applyChange(memberId, await previewed(pause()))).toEqual({ ok: true, readBack: "paused" });
  });

  it("is not what a failed read before the write is called: nothing was sent then", async () => {
    const request = await previewed(pause());
    unreadable = true;
    expect(await applyChange(memberId, request)).toEqual({ ok: false, error: "change_read_failed" });
    const row = await rowOf(request.key);
    expect(await db.select({ id: adChange.id }).from(adChange).where(and(eq(adChange.id, row.id), MAY_HAVE_LANDED))).toEqual([]);
    expect(writes).toEqual([]);
  });
});

describe("what a confirmation answers", () => {
  let me: string;
  beforeAll(async () => {
    const member = await createMember(`changes.answers.${randomBytes(3).toString("hex")}@db-test.example`, "Asking Tester", "db-test-password-1234");
    if (!member.ok) throw new Error("member");
    me = member.userId;
  });
  const budget = (after: string): ChangeRequest => ({ key: randomUUID(), type: "campaign", id: CAMPAIGN, field: "daily_budget", before: "15000", after });

  it("gives Meta's own words for a refused switch or budget, as plain text and cut", async () => {
    answer = async () => json({ error: { message: "technical", code: 100, error_user_title: "Budżet", error_user_msg: `<b>Minimum</b> to 80,00 zł. ${"x".repeat(400)}` } }, 400);
    for (const [request, error] of [[budget("16000"), "budget_refused"], [pause(), "change_refused"]] as const) {
      const result = await applyChange(me, await previewed(request, me));
      if (result.ok) throw new Error("taken");
      expect(result).toMatchObject({ error, detail: expect.stringMatching(/^Budżet: Minimum to 80,00 zł\. x+/) });
      expect(result.detail?.length).toBeLessThanOrEqual(300);
    }
    // Its key is spent; the next one, read anew, goes through with the amount typed then.
    answer = accept;
    expect(await applyChange(me, await previewed(budget("16500"), me))).toEqual({ ok: true, readBack: "16500" });
  });

  it.each([["an old value for a moment", 2, "paused"], ["the old value for longer", 9, "active"]] as const)("reads again when Meta still shows %s after it took a pause", async (_, later, readBack) => {
    await db.update(adAccount).set({ syncRequestedAt: null }).where(eq(adAccount.id, ACCOUNT));
    await db.update(campaign).set({ statusAt: null }).where(eq(campaign.id, CAMPAIGN));
    answer = async () => {
      landsAt = reads + later;
      return json({ success: true });
    };
    expect(await applyChange(me, await previewed(pause(), me))).toEqual({ ok: true, readBack });
    const [copy] = await db.select({ status: campaign.status, statusAt: campaign.statusAt }).from(campaign).where(eq(campaign.id, CAMPAIGN));
    const [{ at }] = await db.select({ at: adAccount.syncRequestedAt }).from(adAccount).where(eq(adAccount.id, ACCOUNT));
    // The old value is not written into our copy as if it were new: the next sync reads it.
    expect([copy.status, copy.statusAt === null, at !== null]).toEqual(readBack === "paused" ? ["paused", false, false] : ["active", true, true]);
  });

  it("goes no more when the member's access ended while the object was read, and is told as stopped; a sign-out stops nothing", async () => {
    const colleague = await createMember(`colleague.${randomBytes(4).toString("hex")}@db-test.example`, "Colleague", "db-test-password-1234");
    const mine = await createMember(`mine.${randomBytes(4).toString("hex")}@db-test.example`, "Mine", "db-test-password-1234");
    if (!colleague.ok || !mine.ok) throw new Error("member");
    const by = await signedIn(mine.userId);
    const answered = globalThis.fetch;
    /** `then` happens with the first live read after the confirmation. */
    const reading = (then: () => Promise<unknown>) => {
      let first = true;
      vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
        if (first) await then();
        first = false;
        return answered(input, init);
      });
    };
    const allowed = (tx: Tx) => stillSignedIn(tx, by.id, by.sessionId);
    const [stopped, gone] = [await previewed(pause(), by.id), await previewed(pause(), by.id)];
    reading(() => db.delete(session).where(eq(session.id, by.sessionId)));
    expect(await applyChange(by.id, gone, allowed)).toMatchObject({ ok: true });
    live.status = "ACTIVE";
    const before = writes.length;
    reading(() => deactivateMember(colleague.userId, by.id));
    expect(await applyChange(by.id, stopped)).toEqual({ ok: false, error: "access_ended" });
    expect([writes.length, live.status]).toEqual([before, "ACTIVE"]);
    const [row] = await db.select().from(adChange).where(eq(adChange.idempotencyKey, stopped.key));
    expect(row).toMatchObject({ state: "failed", errorCode: "access_ended" });
    expect((await db.select().from(notification).where(eq(notification.subjectId, row.id))).length).toBeGreaterThan(0);
    vi.stubGlobal("fetch", answered);
  });

  it("shows no token or key that stands in Meta's words", () => {
    const detail = (message: string) => refusalDetail({ error: { message } });
    const token = "EAAB" + "x9".repeat(40);
    expect(detail(`Error validating access_token=${token}, try again`)).toBe("Error validating …, try again");
    expect(detail(`Bad EAABshort12 and key ${"ab12".repeat(10)}.`)).toBe("Bad … and key ….");
    // Ids, amounts and long words stay.
    expect(detail("Ad set 23850000000000123: minimum 80,00 zł (error_subcode 1885272)")).toBe("Ad set 23850000000000123: minimum 80,00 zł (error_subcode 1885272)");
  });

  it("reads a very long text of Meta's at once", () => {
    const started = performance.now();
    for (const text of ["<".repeat(200_000), "a".repeat(200_000), "a=".repeat(100_000)]) expect(refusalDetail({ error: { message: text } })?.length).toBeLessThanOrEqual(300);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("says that Meta asks to wait, not to try in a minute", async () => {
    answer = async () => json({ error: { message: "limit", code: 17 } }, 400);
    expect(await applyChange(me, await previewed(pause(), me))).toEqual({ ok: false, error: "provider_limit" });
  });

  it("reads Zernio's code before its status", () => {
    const said = (status: number, code: string, field: "status" | "daily_budget" = "daily_budget") => writeError("zernio", { ok: true, status, headers: new Headers(), body: { error: { code } } }, field);
    expect([said(403, "ads_allowance_exceeded"), said(403, "ads_allowance_exceeded", "status"), said(402, "payment_required")]).toEqual(Array(3).fill("zernio_payment_required"));
    expect(said(403, "usage_limit_reached")).toBe("zernio_usage_limit_reached");
    expect(said(403, "ads_connection_read_only")).toBe("no_write_permission");
    const logged = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect([said(409, "budget_on_campaign"), said(409, "Sklep 801 has it")]).toEqual(["budget_not_here", "budget_not_here"]);
    expect(logged.mock.calls).toEqual([["ad-changes: Zernio answered a budget with 409 (budget_on_campaign)"], ["ad-changes: Zernio answered a budget with 409 (no code)"]]);
    logged.mockRestore();
  });
});

describe("the campaign page's live read", () => {
  it(`reads Meta at most ${LIVE_READS_PER_MINUTE} times a minute per member, then shows our copy`, async () => {
    const member = randomUUID();
    for (let n = 0; n < LIVE_READS_PER_MINUTE; n++) expect(await liveCampaign(member, CAMPAIGN)).not.toBeNull();
    expect(await liveCampaign(member, CAMPAIGN)).toBeNull();
    expect(reads).toBe(LIVE_READS_PER_MINUTE);
    expect(await liveCampaign(randomUUID(), CAMPAIGN)).not.toBeNull();
  });
});

describe("a change the server did not live to finish", () => {
  const stuck = async (objectId: string, minutes: number, field: "status" | "create" = "status") => {
    const row = { connectionId, source: "native" as const, adAccountId: ACCOUNT, objectType: "campaign" as const, objectId, objectName: "Przerwana", field, before: field === "status" ? "active" : "", after: field === "status" ? "paused" : "{}", requestedBy: memberId, idempotencyKey: randomUUID(), requestedAt: new Date(Date.now() - minutes * 60_000) };
    return (await db.insert(adChange).values(row).returning({ id: adChange.id }))[0].id;
  };
  const stateOf = async (id: string) => (await db.select({ code: adChange.errorCode }).from(adChange).where(eq(adChange.id, id)))[0].code;

  it("is closed as interrupted, told and noted in the team history; one that a slow copy may still be running and one that makes something are left", async () => {
    const [old, young, making] = [await stuck("94101", 11), await stuck("94102", 9), await stuck("94103", 11, "create")];
    expect(await closeInterrupted()).toBeGreaterThanOrEqual(1);
    expect([await stateOf(old), await stateOf(young), await stateOf(making)]).toEqual(["interrupted", null, null]);
    expect(await db.select({ channel: notification.channel }).from(notification).where(eq(notification.subjectId, old))).toEqual([{ channel: "email" }]);
    const events = await db.select({ detail: accountEvent.detail }).from(accountEvent).where(and(eq(accountEvent.actorId, memberId), eq(accountEvent.type, "ad_change_failed")));
    expect(events.map((e) => e.detail)).toContain("campaign 94101 Przerwana · status: active → paused · interrupted");
    for (const id of [young, making]) await db.update(adChange).set({ state: "failed", errorCode: "refused" }).where(eq(adChange.id, id));
  });
});

describe("the change history (append-only)", () => {
  it("starts pending, moves once to applied or failed, and is never rewritten or removed", async () => {
    expect(await applyChange(memberId, await previewed(pause()))).toMatchObject({ ok: true });
    const [row] = await rows();
    const fails = async (statement: Promise<unknown>) => expect(await statement.then(() => "ok", () => "refused")).toBe("refused");
    await fails(db.update(adChange).set({ after: "active" }).where(eq(adChange.id, row.id)));
    await fails(db.update(adChange).set({ state: "failed" }).where(eq(adChange.id, row.id)));
    await fails(db.delete(adChange).where(eq(adChange.id, row.id)));
    await fails(db.execute(sql`truncate ad_change`));
    const base = { connectionId, source: "native" as const, adAccountId: ACCOUNT, campaignId: CAMPAIGN, objectType: "campaign" as const, objectId: "94999", objectName: "X", field: "status" as const, before: "active", after: "paused", requestedBy: memberId };
    await fails(db.insert(adChange).values({ ...base, idempotencyKey: randomUUID(), state: "applied" }));
    // Only active and paused, and budgets as whole offset units, never on an ad.
    await fails(db.insert(adChange).values({ ...base, idempotencyKey: randomUUID(), after: "archived" }));
    await fails(db.insert(adChange).values({ ...base, idempotencyKey: randomUUID(), objectType: "ad", field: "daily_budget", after: "500", currency: "PLN" }));
    expect((await db.select().from(adChange).where(eq(adChange.id, row.id)))[0]).toEqual(row);
  });
});

describe("adsWrite", () => {
  it("sends nothing without a confirmed change that is still pending", async () => {
    const auth = { bearer: token, appsecretProof: appsecretProof(token, appSecret) };
    await expect(adsWrite(randomUUID(), auth)).rejects.toThrow(ForbiddenCall);
    await expect(adsWrite("not-a-uuid", auth)).rejects.toThrow(ForbiddenCall);
    expect(await applyChange(memberId, await previewed(pause()))).toMatchObject({ ok: true });
    const [applied] = (await rows()).filter((r) => r.state === "applied");
    await expect(adsWrite(applied.id, auth)).rejects.toThrow(ForbiddenCall);
    expect(writes).toHaveLength(1);
  });
});

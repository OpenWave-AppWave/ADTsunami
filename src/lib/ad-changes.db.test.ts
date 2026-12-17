import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, adAccount, adChange, campaign, metaConnection, notification } from "@/db/schema";
import { applyChange, CHANGES_PER_WINDOW, type ChangeRequest, previewChange } from "@/lib/ad-changes";
import { adsWrite, ForbiddenCall } from "@/lib/ads-http";
import { db } from "@/lib/db";
import { appsecretProof } from "@/lib/meta-graph";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

// Feature 014. These tests own the Meta tables (they start clean); Meta is a stubbed fetch that answers live reads of
// one campaign and records every write.
const ACCOUNT = "4001";
const CAMPAIGN = "94001";
const appSecret = "0123456789abcdef0123456789abcdef";
const token = `EAAB${randomBytes(16).toString("hex")}`;
let memberId: string;
let connectionId: string;

// Meta's side: the campaign as it is now, the writes it received, and how it answers the next write.
let live: { status: string; daily: number };
let writes: { path: string; body: string; type: string | null }[];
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
  await db.delete(campaign).where(eq(campaign.id, CAMPAIGN));
  await db.insert(campaign).values({ id: CAMPAIGN, adAccountId: ACCOUNT, name: "Kampania testowa", status: "active", dailyBudget: "150.00" });
  await db.update(metaConnection).set({ canWrite: true }).where(eq(metaConnection.id, connectionId));
  live = { status: "ACTIVE", daily: 15000 };
  writes = [];
  answer = accept;
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    if (init.method === "POST") {
      writes.push({ path: url.pathname, body: String(init.body), type: new Headers(init.headers).get("content-type") });
      return answer(new URLSearchParams(String(init.body)));
    }
    return json({ id: CAMPAIGN, name: "Kampania testowa", account_id: ACCOUNT, status: live.status, effective_status: live.status, daily_budget: String(live.daily), lifetime_budget: "0", budget_remaining: "0", adsets: { data: [] } });
  });
});

afterEach(() => vi.unstubAllGlobals());

afterAll(async () => {
  await clean();
  await db.$client.end();
});

const rows = () => db.select().from(adChange).where(eq(adChange.requestedBy, memberId));
const pause = (key: string = randomUUID()): ChangeRequest => ({ key, type: "campaign", id: CAMPAIGN, field: "status", before: "active", after: "paused" });

describe("applyChange", () => {
  it("writes once with exactly the change's body; the same key again changes nothing more", async () => {
    const preview = await previewChange({ type: "campaign", id: CAMPAIGN });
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

  it("refuses a value that moved since the preview, and a value Meta already has, without writing", async () => {
    live.status = "PAUSED";
    expect(await applyChange(memberId, pause())).toEqual({ ok: false, error: "changed_meanwhile" });
    expect(await applyChange(memberId, { ...pause(), before: "paused", after: "paused" })).toEqual({ ok: false, error: "already_set" });
    expect(writes).toEqual([]);
  });

  it("asks for the name on a large budget change, and records Meta's refusal as failed with the value read back", async () => {
    const budget = (after: string, confirmName?: string): ChangeRequest => ({ key: randomUUID(), type: "campaign", id: CAMPAIGN, field: "daily_budget", before: "15000", after, confirmName });
    expect(await applyChange(memberId, budget("30000"))).toEqual({ ok: false, error: "name_mismatch" });
    expect(writes).toEqual([]);

    answer = async () => json({ error: { message: "too low", type: "OAuthException", code: 100, error_subcode: 1885272 } }, 400);
    const refused = budget("100");
    expect(await applyChange(memberId, { ...refused, confirmName: " kampania  TESTOWA" })).toEqual({ ok: false, error: "budget_refused" });
    expect(writes.map((w) => w.body.split("&")[0])).toEqual(["daily_budget=100"]);
    const [row] = (await rows()).filter((r) => r.idempotencyKey === refused.key);
    expect(row).toMatchObject({ state: "failed", errorCode: "budget_refused", before: "15000", after: "100", currency: "PLN", readBack: "15000", appliedAt: null });
    expect(await db.select().from(notification).where(eq(notification.subjectId, row.id))).toEqual([]);

    answer = accept;
    expect(await applyChange(memberId, budget("20000"))).toEqual({ ok: true, readBack: "20000" });
    expect((await db.select({ daily: campaign.dailyBudget }).from(campaign).where(eq(campaign.id, CAMPAIGN)))[0].daily).toBe("200.00");
  });

  it("changes one object one change at a time", async () => {
    const gate = Promise.withResolvers<void>();
    answer = async (fields) => {
      await gate.promise;
      return accept(fields);
    };
    const first = applyChange(memberId, pause());
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(await applyChange(memberId, pause())).toEqual({ ok: false, error: "change_in_progress" });
    gate.resolve();
    expect(await first).toEqual({ ok: true, readBack: "paused" });
    expect(writes).toHaveLength(1);
  });

  it("changes nothing through a read-only connection", async () => {
    await db.update(metaConnection).set({ canWrite: false }).where(eq(metaConnection.id, connectionId));
    expect(await previewChange({ type: "campaign", id: CAMPAIGN })).toEqual({ ok: false, error: "write_not_allowed" });
    expect(await applyChange(memberId, pause())).toEqual({ ok: false, error: "write_not_allowed" });
    expect(writes).toEqual([]);
  });

  it(`allows ${CHANGES_PER_WINDOW} changes per member in 10 minutes`, async () => {
    const tag = randomBytes(3).toString("hex");
    const member = await createMember(`changes.limit.${tag}@db-test.example`, "Busy Tester", "db-test-password-1234");
    if (!member.ok) throw new Error("member");
    const recent = Array.from({ length: CHANGES_PER_WINDOW }, (_, i) => ({ connectionId, source: "native" as const, adAccountId: ACCOUNT, campaignId: CAMPAIGN, objectType: "ad" as const, objectId: `${Date.now()}${i}`, objectName: "Ad", field: "status" as const, before: "active", after: "paused", requestedBy: member.userId, idempotencyKey: randomUUID() }));
    const ids = await db.insert(adChange).values(recent).returning({ id: adChange.id });
    for (const { id } of ids) await db.update(adChange).set({ state: "failed", errorCode: "interrupted" }).where(eq(adChange.id, id));
    expect(await applyChange(member.userId, pause())).toEqual({ ok: false, error: "rate_limited" });
    expect(writes).toEqual([]);
  });
});

describe("the change history (append-only)", () => {
  it("starts pending, moves once to applied or failed, and is never rewritten or removed", async () => {
    expect(await applyChange(memberId, pause())).toMatchObject({ ok: true });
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
    expect(await applyChange(memberId, pause())).toMatchObject({ ok: true });
    const [applied] = (await rows()).filter((r) => r.state === "applied");
    await expect(adsWrite(applied.id, auth)).rejects.toThrow(ForbiddenCall);
    expect(writes).toHaveLength(1);
  });
});

import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ad, adAccount, adAccountGoal, adChange, adDay, adset, analysisView, campaign, lead, metaConnection, notification, session, user } from "@/db/schema";
import { accountTotals, adAnalysis, analysisRows, parseAnalysisFilters } from "@/lib/ad-analysis";
import { applyBulkStatus, BULK_MAX, bulkStatusRequest, previewBulkStatus } from "@/lib/ad-changes";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import { syncWindow } from "@/lib/ads-sync";
import { createView, deleteView, listViews, renameView } from "@/lib/analysis-views";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/secrets";
import { addDays } from "@/lib/report-period";
import { createMember, stillSignedIn, type Tx } from "@/lib/team";
import { knowLeads } from "@/test/leads-known";
import { signedIn } from "@/test/signed-in";

// Feature 020, phase B. These tests own the ads tables (they start clean). Meta is a stubbed fetch that answers live
// reads of the account's ads and records every write.
const ACCOUNT = "981";
const today = syncWindow("Europe/Warsaw").until;
const day = (n: number) => addDays(today, -n);
const appSecret = "0123456789abcdef0123456789abcdef";
const token = `EAAB${randomBytes(16).toString("hex")}`;
let memberId: string;

let live: Record<string, string>;
let writes: { path: string; body: string }[];

async function clean() {
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad_score; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from analysis_view`);
  await db.delete(notification).where(eq(notification.kind, "ad_change"));
}

beforeAll(async () => {
  await clean();
  const member = await createMember(`analysis.${randomBytes(4).toString("hex")}@db-test.example`, "Analysis Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
  const connectionId = randomUUID();
  const secret = encryptSecret(JSON.stringify({ appSecret, token }), `meta_connection:${connectionId}:secret`);
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Meta app", appId: "1234567890", secret, canWrite: true });
  await db.insert(adAccount).values([
    { id: ACCOUNT, name: "Sklep 981", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId, storedSince: day(29), lastSyncedAt: new Date() },
    { id: "982", name: "Inne 982", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId },
  ]);
  await db.insert(campaign).values([
    { id: "9981", adAccountId: ACCOUNT, name: "Zima", status: "active" },
    { id: "9982", adAccountId: ACCOUNT, name: "Lato", status: "paused" },
    { id: "9983", adAccountId: "982", name: "Obca" },
  ]);
  await db.insert(adset).values({ id: "8981", campaignId: "9981", adAccountId: ACCOUNT, name: "Polska" });
  const creative = (format: string) => ({ format, title: null, body: null, description: null, cta: null, linkUrl: null, pageId: null, leadFormId: null, cards: [], videoId: null }) as never;
  await db.insert(ad).values([
    { id: "7981", adAccountId: ACCOUNT, campaignId: "9981", adsetId: "8981", name: "Zima - wideo", status: "active", creative: creative("video") },
    { id: "7982", adAccountId: ACCOUNT, campaignId: "9981", adsetId: "8981", name: "Zima - obraz", status: "paused", creative: creative("image") },
    { id: "7983", adAccountId: ACCOUNT, campaignId: "9982", name: "Lato - karuzela", status: "active", creative: creative("carousel") },
    { id: "7984", adAccountId: ACCOUNT, campaignId: "9982", name: "Lato - leady", status: "active" },
    { id: "7985", adAccountId: "982", campaignId: "9983", name: "Obca reklama", status: "active" },
  ]);
  const n = (v: number | null) => (v === null ? null : BigInt(v));
  const row = (adId: string, d: string, campaignId: string, adsetId: string | null, spend: string, impressions: number, clicks: number, more: [number | null, number | null, number | null, number | null] = [null, null, null, null]) => ({
    adId,
    day: d,
    adAccountId: adId === "7985" ? "982" : ACCOUNT,
    campaignId,
    adsetId,
    spend,
    impressions: BigInt(impressions),
    clicks: BigInt(clicks),
    linkClicks: n(more[0]),
    landingPageViews: n(more[1]),
    videoPlays: n(more[2]),
    thruplays: n(more[3]),
  });
  await db.insert(adDay).values([
    // The video ad: one day with the new figures, one stored before they were read (null).
    row("7981", day(1), "9981", "8981", "30", 3000, 60, [30, 10, 900, 300]),
    row("7981", day(2), "9981", "8981", "20", 2000, 40),
    // An image ad reporting 3-second plays: not a video, so no hook or hold rate.
    row("7982", day(1), "9981", "8981", "50", 5000, 50, [25, 5, 100, 10]),
    // Only older than the sync window.
    row("7983", day(60), "9982", null, "40", 1000, 10, [5, 0, 0, 0]),
    row("7985", day(1), "9983", null, "99", 9000, 90),
  ]);
  const at = (d: string, hour = 12) => new Date(`${d}T${String(hour).padStart(2, "0")}:00:00Z`);
  await db.insert(lead).values([
    { metaLeadId: "A1", source: "native", adAccountId: ACCOUNT, adId: "7981", adsetId: "8981", campaignId: "9981", createdTime: at(day(1)), qualifiedAt: new Date(), stage: "won" },
    { metaLeadId: "A2", source: "native", adAccountId: ACCOUNT, adId: "7981", adsetId: "8981", campaignId: "9981", createdTime: at(day(2)) },
    { metaLeadId: "A3", source: "native", adAccountId: ACCOUNT, adId: "7981", adsetId: "8981", campaignId: "9981", createdTime: at(day(3)) },
    { metaLeadId: "A4", source: "native", adAccountId: ACCOUNT, adId: "7982", adsetId: "8981", campaignId: "9981", createdTime: at(day(1)), qualifiedAt: new Date() },
    // A lead of an ad without any spend in the period, one outside it and one of another account.
    { metaLeadId: "A5", source: "native", adAccountId: ACCOUNT, adId: "7984", campaignId: "9982", createdTime: at(day(4)) },
    { metaLeadId: "A6", source: "native", adAccountId: ACCOUNT, adId: "7983", campaignId: "9982", createdTime: at(day(45)) },
    { metaLeadId: "A7", source: "native", adAccountId: "982", adId: "7985", campaignId: "9983", createdTime: at(day(1)) },
  ]);
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

const filters = (params: Record<string, string> = {}) => parseAnalysisFilters(params, today, null);
const account = { id: ACCOUNT, timeZone: "Europe/Warsaw" };
const byKey = async (params: Record<string, string> = {}) => new Map((await analysisRows(account, filters(params))).map((r) => [r.key, r]));

describe("analysis rows", () => {
  it("adds up an ad's days and its CRM leads, with the new figures over the days that carry them", async () => {
    const rows = await byKey();
    expect([...rows.keys()].sort()).toEqual(["7981", "7982", "7984"]);
    expect(rows.get("7981")).toMatchObject({
      name: "Zima - wideo",
      parent: "Zima",
      status: "active",
      format: "video",
      spend: 50,
      impressions: 5000,
      clicks: 100,
      linkClicks: 30,
      linkImpressions: 3000,
      linkSpend: 30,
      landingPageViews: 10,
      landingSpend: 30,
      videoPlays: 900,
      videoImpressions: 3000,
      thruplays: 300,
      holdPlays: 900,
      leads: 3,
      qualified: 1,
      won: 1,
    });
    expect(rows.get("7982")).toMatchObject({ spend: 50, linkClicks: 25, videoPlays: null, videoImpressions: null, thruplays: null, leads: 1, qualified: 1 });
    // A lead without spend still shows its ad, at zero spend.
    expect(rows.get("7984")).toMatchObject({ spend: 0, impressions: 0, linkClicks: null, leads: 1 });
  });

  it("groups by campaign and ad set; ad filters pick the ads they add up", async () => {
    const campaigns = await byKey({ level: "campaign" });
    expect(campaigns.get("9981")).toMatchObject({ name: "Zima", status: "active", spend: 100, videoPlays: 900, leads: 4, qualified: 2 });
    expect((await byKey({ level: "adset" })).get("8981")).toMatchObject({ name: "Polska", parent: "Zima", spend: 100, leads: 4 });
    expect((await byKey({ level: "campaign", format: "video" })).get("9981")).toMatchObject({ spend: 50, leads: 3 });
    expect([...(await byKey({ status: "paused" })).keys()]).toEqual(["7982"]);
    expect([...(await byKey({ format: "other" })).keys()]).toEqual(["7984"]);
    expect([...(await byKey({ campaign: "9982" })).keys()]).toEqual(["7984"]);
  });

  it("reads older days when the period reaches past the sync window", async () => {
    const older = await byKey({ period: "custom", since: day(70), until: today });
    expect(older.get("7983")).toMatchObject({ spend: 40, linkClicks: 5, leads: 1 });
    expect((await byKey({ period: "today" })).size).toBe(0);
  });

  it("judges against the target CPL when set, else the account average; the lane filter leaves the lanes whole", async () => {
    await knowLeads();
    expect(await accountTotals(account, filters().period)).toEqual({ spend: 100, leads: 5, basis: { spend: 100, leads: 5, qualified: 2 }, target: null });
    const average = await adAnalysis(account, filters(), DEFAULT_SCORE_RULES);
    expect(average.basis).toEqual({ kind: "average", cpl: 20 });
    await db.insert(adAccountGoal).values({ adAccountId: ACCOUNT, targetCpl: "25.00" });
    // Floor PLN 50 or 5 leads: the video ad at CPL 16.67 scales, the image ad at CPL 50 stops, the lead-only ad waits.
    const target = await adAnalysis(account, filters({ lane: "unknown" }), DEFAULT_SCORE_RULES);
    expect(target.basis).toEqual({ kind: "target", cpl: 25 });
    expect(target.lanes.map((l) => [l.lane, l.count, l.top.map((r) => r.key)])).toEqual([
      ["scale", 1, ["7981"]],
      ["watch", 0, []],
      ["stop", 1, ["7982"]],
      ["unknown", 1, ["7984"]],
    ]);
    expect(target.rows.map((r) => r.key)).toEqual(["7984"]);
    await db.delete(adAccountGoal).where(eq(adAccountGoal.adAccountId, ACCOUNT));
  });
});

describe("saved views", () => {
  beforeEach(async () => {
    await db.delete(analysisView);
  });

  it("are created with a cleaned query, unique by name regardless of case, renamed and deleted", async () => {
    const first = await createView(memberId, { name: "  Wideo do skalowania ", query: "format=video&lane=scale&token=x" }, today);
    expect(first.ok).toBe(true);
    expect(await listViews()).toEqual([{ id: first.ok ? first.id : "", name: "Wideo do skalowania", query: "format=video&lane=scale" }]);
    expect(await createView(memberId, { name: "WIDEO DO SKALOWANIA", query: "" }, today)).toEqual({ ok: false, error: "view_name_taken" });
    expect(await createView(memberId, { name: "x".repeat(61), query: "" }, today)).toEqual({ ok: false, error: "invalid" });
    const second = await createView(memberId, { name: "Bez leadów", query: "leads=no" }, today);
    if (!second.ok || !first.ok) throw new Error("create");
    expect(await renameView({ id: second.id, name: "wideo do skalowania" })).toEqual({ ok: false, error: "view_name_taken" });
    expect(await renameView({ id: second.id, name: "Bez leadów (30 dni)" })).toEqual({ ok: true });
    expect(await renameView({ id: randomUUID(), name: "Nic" })).toEqual({ ok: false, error: "not_found" });
    expect((await listViews()).map((v) => v.name)).toEqual(["Bez leadów (30 dni)", "Wideo do skalowania"]);
    expect(await deleteView(first.id)).toEqual({ ok: true });
    expect(await deleteView(first.id)).toEqual({ ok: false, error: "not_found" });
    expect((await listViews()).map((v) => v.name)).toEqual(["Bez leadów (30 dni)"]);
  });
});

describe("bulk pause and resume", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const names: Record<string, string> = { "7981": "Zima - wideo", "7982": "Zima - obraz", "7983": "Lato - karuzela", "7984": "Lato - leady" };
  const changes = () => db.select().from(adChange).where(eq(adChange.requestedBy, memberId)).orderBy(adChange.requestedAt);

  beforeEach(async () => {
    live = { "7981": "ACTIVE", "7982": "PAUSED", "7983": "ACTIVE", "7984": "ACTIVE" };
    writes = [];
    vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
      const url = new URL(input);
      const id = url.pathname.split("/").at(-1) as string;
      if (init.method === "POST") {
        writes.push({ path: url.pathname, body: String(init.body) });
        live[id] = new URLSearchParams(String(init.body)).get("status") as string;
        return json({ success: true });
      }
      return json({ id, name: names[id], account_id: ACCOUNT, campaign_id: "9981", status: live[id], effective_status: live[id], ...(id === "8981" && { daily_budget: "5000" }) });
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("reads every selected ad live, then pauses each active one with its own history row; paused ones are left out", async () => {
    const preview = await previewBulkStatus(memberId, ACCOUNT, "ad", ["7981", "7982", "7983"]);
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.objects.map((a) => [a.id, a.status])).toEqual([
      ["7981", "active"],
      ["7982", "paused"],
      ["7983", "active"],
    ]);
    const active = preview.objects.filter((a) => a.status === "active").map((a) => ({ key: a.key as string, id: a.id }));
    const results = await applyBulkStatus(memberId, { type: "ad", after: "paused", items: active });
    expect(results).toEqual([
      { id: "7981", outcome: { ok: true, readBack: "paused" } },
      { id: "7983", outcome: { ok: true, readBack: "paused" } },
    ]);
    expect(writes.map((w) => [w.path.split("/").at(-1), new URLSearchParams(w.body).get("status")])).toEqual([
      ["7981", "PAUSED"],
      ["7983", "PAUSED"],
    ]);
    expect((await changes()).map((c) => [c.objectType, c.objectId, c.field, c.before, c.after, c.state])).toEqual([
      ["ad", "7981", "status", "active", "paused", "applied"],
      ["ad", "7983", "status", "active", "paused", "applied"],
    ]);
    // A key confirms only what it previewed: the paused ad's key cannot pause anything.
    const paused = preview.objects.find((a) => a.id === "7982")?.key as string;
    expect(await applyBulkStatus(memberId, { type: "ad", after: "paused", items: [{ key: paused, id: "7982" }] })).toEqual([{ id: "7982", outcome: { ok: false, error: "invalid" } }]);
    expect(writes).toHaveLength(2);
    expect((await db.select().from(ad).where(eq(ad.id, "7981")))[0]).toMatchObject({ status: "paused", ownStatus: "paused", effectiveStatus: "PAUSED" });
  });

  it("closes the row of an ad that changed since the preview without writing", async () => {
    const preview = await previewBulkStatus(memberId, ACCOUNT, "ad", ["7984"]);
    if (!preview.ok) throw new Error(preview.error);
    live["7984"] = "PAUSED";
    const before = writes.length;
    expect(await applyBulkStatus(memberId, { type: "ad", after: "paused", items: [{ key: preview.objects[0].key as string, id: "7984" }] })).toEqual([{ id: "7984", outcome: { ok: false, error: "changed_meanwhile" } }]);
    expect(writes).toHaveLength(before);
    expect((await changes()).at(-1)).toMatchObject({ objectId: "7984", state: "failed", errorCode: "changed_meanwhile" });
  });

  it("resumes campaigns and pauses ad sets the same way, keeps what Meta read back, and refuses another account's or another kind's ids", async () => {
    live = { "9982": "PAUSED", "8981": "ACTIVE" };
    const campaigns = await previewBulkStatus(memberId, ACCOUNT, "campaign", ["9982"]);
    if (!campaigns.ok) throw new Error(campaigns.error);
    expect(await applyBulkStatus(memberId, { type: "campaign", after: "active", items: [{ key: campaigns.objects[0].key as string, id: "9982" }] })).toEqual([{ id: "9982", outcome: { ok: true, readBack: "active", heldBy: ["adsets"] } }]);
    expect((await db.select({ status: campaign.status }).from(campaign).where(eq(campaign.id, "9982")))[0].status).toBe("active");
    const adsets = await previewBulkStatus(memberId, ACCOUNT, "adset", ["8981"]);
    if (!adsets.ok) throw new Error(adsets.error);
    expect(await applyBulkStatus(memberId, { type: "adset", after: "paused", items: [{ key: adsets.objects[0].key as string, id: "8981" }] })).toEqual([{ id: "8981", outcome: { ok: true, readBack: "paused" } }]);
    const [set] = await db.select().from(adset).where(eq(adset.id, "8981"));
    expect(set).toMatchObject({ ownStatus: "paused", effectiveStatus: "PAUSED", dailyBudget: "50.00", lifetimeBudget: null });
    expect(set.statusAt).not.toBeNull();
    expect(writes.map((w) => new URLSearchParams(w.body).get("status"))).toEqual(["ACTIVE", "PAUSED"]);
    expect(await previewBulkStatus(memberId, ACCOUNT, "campaign", ["9982", "9983"])).toEqual({ ok: false, error: "not_found" });
    expect(await previewBulkStatus(memberId, ACCOUNT, "adset", ["7981"])).toEqual({ ok: false, error: "not_found" });
    expect(bulkStatusRequest.safeParse({ type: "ad", after: "archived", items: [{ key: randomUUID(), id: "7981" }] }).success).toBe(false);
  });

  it("stops at a limit: what is left stays as it was and is said to be", async () => {
    live = { "7981": "ACTIVE", "7983": "ACTIVE", "7984": "ACTIVE" };
    const preview = await previewBulkStatus(memberId, ACCOUNT, "ad", ["7981", "7983", "7984"]);
    if (!preview.ok) throw new Error(preview.error);
    const answered = globalThis.fetch;
    let writesSent = 0;
    vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
      if (init.method === "POST" && ++writesSent > 1) return new Response(JSON.stringify({ error: { message: "limit", code: 17 } }), { status: 400 });
      return answered(input, init);
    });
    const results = await applyBulkStatus(memberId, { type: "ad", after: "paused", items: preview.objects.map(({ key, id }) => ({ key: key as string, id })) });
    const waits = { ok: false, error: "provider_limit" };
    expect(results.map((r) => r.outcome)).toEqual([{ ok: true, readBack: "paused" }, waits, waits]);
    expect(writesSent).toBe(2);
  });

  it("ends with the member's access: what was not asked for yet stays as it was and is said to be", async () => {
    const left = await createMember(`left.${randomBytes(4).toString("hex")}@db-test.example`, "Left Tester", "db-test-password-1234");
    if (!left.ok) throw new Error("member");
    const by = await signedIn(left.userId);
    const signedOut = () => db.delete(session).where(eq(session.id, by.sessionId));
    const deactivated = () => db.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, by.id));
    const answered = globalThis.fetch;
    // The second ends the access of a member asked for without a session.
    for (const [ends, allowed] of [[signedOut, (tx: Tx) => stillSignedIn(tx, by.id, by.sessionId)], [deactivated, undefined]] as const) {
      live = { "7981": "ACTIVE", "7983": "ACTIVE", "7984": "ACTIVE" };
      const preview = await previewBulkStatus(by.id, ACCOUNT, "ad", ["7981", "7983", "7984"]);
      if (!preview.ok) throw new Error(preview.error);
      let sent = 0;
      vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
        const answer = await answered(input, init);
        if (init.method === "POST" && ++sent === 1) await ends();
        return answer;
      });
      const results = await applyBulkStatus(by.id, { type: "ad", after: "paused", items: preview.objects.map(({ key, id }) => ({ key: key as string, id })) }, allowed);
      const ended = { ok: false, error: "unauthorized" };
      expect(results.map((r) => r.outcome)).toEqual([{ ok: true, readBack: "paused" }, ended, ended]);
      expect([sent, live]).toEqual([1, { "7981": "PAUSED", "7983": "ACTIVE", "7984": "ACTIVE" }]);
      expect(await db.select().from(adChange).where(and(eq(adChange.requestedBy, by.id), eq(adChange.state, "pending")))).toEqual([]);
    }
  });

  it(`refuses ads of another account and more than ${BULK_MAX} ads in one confirmation`, async () => {
    expect(await previewBulkStatus(memberId, ACCOUNT, "ad", ["7981", "7985"])).toEqual({ ok: false, error: "not_found" });
    const many = Array.from({ length: BULK_MAX + 1 }, (_, i) => String(70_000 + i));
    expect(await previewBulkStatus(memberId, ACCOUNT, "ad", many)).toEqual({ ok: false, error: "too_many_ads" });
    expect(bulkStatusRequest.safeParse({ type: "ad", after: "paused", items: many.map((id) => ({ key: randomUUID(), id })) }).success).toBe(false);
    // While Meta asked the account (or its connection) to wait, nothing is read live.
    const reads = vi.fn(fetch);
    vi.stubGlobal("fetch", reads);
    const soon = new Date(Date.now() + 10 * 60_000);
    await db.update(adAccount).set({ waitUntil: soon }).where(eq(adAccount.id, ACCOUNT));
    expect(await previewBulkStatus(memberId, ACCOUNT, "ad", ["7981"])).toEqual({ ok: false, error: "provider_limit" });
    await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, ACCOUNT));
    const [{ connectionId }] = await db.select({ connectionId: adAccount.connectionId }).from(adAccount).where(eq(adAccount.id, ACCOUNT));
    await db.update(metaConnection).set({ waitUntil: soon }).where(eq(metaConnection.id, connectionId as string));
    expect(await previewBulkStatus(memberId, ACCOUNT, "ad", ["7981"])).toEqual({ ok: false, error: "provider_limit" });
    await db.update(metaConnection).set({ waitUntil: null }).where(eq(metaConnection.id, connectionId as string));
    expect(reads).not.toHaveBeenCalled();
    expect(await db.select().from(adChange).where(inArray(adChange.objectId, ["7985", ...many]))).toEqual([]);
  });
});

import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { createFormatter, createTranslator } from "next-intl";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import plMessages from "../../../messages/pl.json";
import { accountEvent, ad, adAccount, adAccountGoal, adChange, adDay, adScore, adset, appSetting, campaign, campaignGoal, generationCost, lead, managerAutopilot, managerRecommendation, managerRun, managerTest, metaConnection, notification } from "@/db/schema";
import { setTracked } from "@/lib/ad-accounts";
import { changeHistory, previewChange } from "@/lib/ad-changes";
import { rowChanges } from "@/lib/ad-edit-words";
import { aiJson } from "@/lib/ai-text";
import { db } from "@/lib/db";
import { managerDigest } from "@/lib/digest";
import { writeCursor } from "@/lib/lead-cursors";
import { saveCampaignGoal } from "@/lib/campaign-goal";
import { runAutopilot } from "@/lib/manager/autopilot";
import { suggestedBudget } from "@/lib/manager/builder";
import { DEFAULT_MANAGER_RULES, explanationSchema, KIND_ORDER, type Proposed, type Snapshot } from "@/lib/manager/engine";
import { explanationInput, dueAccounts, latestRuns, loadFacts, runPlan } from "@/lib/manager/plan";
import { allowAutopilot, autopilotAllowed, planDay, saveAutopilot, saveGoal, stopAutopilot, teamAutopilot } from "@/lib/manager/settings";
import { applyRecommendation, dismissRecommendation, managerAccounts, planRows, testLog } from "@/lib/manager/view";
import { addDays } from "@/lib/report-period";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

// Feature 019. Owns the Meta tables (they start clean); Meta is a stubbed fetch that answers live reads of the
// campaign and the ads and records every write. `ad_change` is append-only, so every test gets its own account,
// campaign and ads (cooldowns and daily counts never see another test's changes, nor an earlier run's).
const RUN = String(Date.now()).slice(-7);
let n = 0;
let ACCOUNT: string;
let CAMPAIGN: string;
let LOSER: string;
let OTHER: string;
let SET: string;
let SET2: string;
let NAME: string;
const appSecret = "0123456789abcdef0123456789abcdef";
const token = `EAAB${randomBytes(16).toString("hex")}`;
let memberId: string;
let connectionId: string;

type LiveAdset = { id: string; status: string; end?: string; daily?: number; lifetime?: number };
let live: Record<string, { status: string; delivery?: string; end?: string; daily?: number; lifetime?: number; adsets?: LiveAdset[]; /** Not on the first page of what holds it. */ unlisted?: boolean }>;
let writes: { id: string; body: URLSearchParams }[];
// A test's hook into Meta's side: runs before each request is answered (changes a setting mid-run); "TREE" reads what an
// object holds.
let onRequest: ((method: string, id: string) => Promise<void>) | null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function clean() {
  await db.execute(sql`delete from manager_recommendation; delete from manager_run; delete from manager_test; delete from ad_account_goal; delete from manager_autopilot;
    delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection;
    delete from app_setting where name in ('ai_text', 'manager_rules', 'manager_autopilot_global', 'openrouter', 'runware', 'change_notifications', 'leads_cursor_native', 'leads_cursor_zernio')`);
  await db.delete(notification).where(eq(notification.kind, "ad_change"));
}

const { date: today, monday } = planDay();
const accountToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
/** Of the three days of 70 every test starts with, those of this week: on a Monday one, on a Tuesday two. */
const spentThisWeek = 70 * [0, -1, -2].filter((d) => addDays(accountToday, d) >= monday).length;

beforeAll(async () => {
  await clean();
  const member = await createMember(`manager.${randomBytes(4).toString("hex")}@db-test.example`, "Manager Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
  connectionId = randomUUID();
  const secret = encryptSecret(JSON.stringify({ appSecret, token }), `meta_connection:${connectionId}:secret`);
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Meta app", appId: "1234567890", secret, canWrite: true });
});

beforeEach(async () => {
  await db.execute(sql`delete from manager_recommendation; delete from manager_run; delete from manager_autopilot; delete from ad_account_goal; delete from lead; delete from ad_day; delete from ad; delete from adset; delete from campaign; delete from ad_account;
    delete from app_setting where name in ('ai_text', 'manager_rules', 'manager_autopilot_global', 'openrouter')`);
  n++;
  ACCOUNT = `4${RUN}${n}`;
  CAMPAIGN = `9${RUN}${n}`;
  LOSER = `71${RUN}${n}`;
  OTHER = `72${RUN}${n}`;
  SET = `84${RUN}${n}`;
  SET2 = `85${RUN}${n}`;
  NAME = `Konto menedżera ${RUN}${n}`;
  await db.insert(adAccount).values({ id: ACCOUNT, name: NAME, status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId, lastSyncedAt: new Date(), storedSince: addDays(accountToday, -29) });
  await db.insert(campaign).values({ id: CAMPAIGN, adAccountId: ACCOUNT, name: "Kampania", status: "active", dailyBudget: "100.00" });
  await db.insert(ad).values([
    { id: LOSER, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, name: "Przegrywa", status: "active", creative, creativeFetchedAt: new Date() },
    { id: OTHER, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, name: "Druga", status: "active", creative, creativeFetchedAt: new Date() },
  ]);
  await formRead(new Date());
  // Three days of 40 PLN without a lead for the loser (120 ≥ 2 × 50), 30 for the other (90): the campaign spent 210 in
  // 7 days without a lead (≥ 3 × 50: cut).
  await db.insert(adDay).values(
    [0, -1, -2].flatMap((d) => [
      { adId: LOSER, day: addDays(accountToday, d), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, spend: "40", impressions: BigInt(1000), clicks: BigInt(20) },
      { adId: OTHER, day: addDays(accountToday, d), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, spend: "30", impressions: BigInt(1000), clicks: BigInt(20) },
    ]),
  );
  await db.insert(adAccountGoal).values({ adAccountId: ACCOUNT, targetCpl: "50", dailySpendCap: "500", weeklySpendCap: "100000", updatedById: memberId });
  live = { [CAMPAIGN]: { status: "ACTIVE", daily: 10000 }, [LOSER]: { status: "ACTIVE" }, [OTHER]: { status: "ACTIVE" } };
  writes = [];
  onRequest = null;
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    const id = url.pathname.split("/").at(-1) as string;
    const tree = url.searchParams.get("fields")?.includes("ads.limit(200){id,name,adset_id");
    await onRequest?.(tree ? "TREE" : (init.method ?? "GET"), id);
    if (tree) {
      if (live[id]?.status === "LIMITED") return json({ error: { code: 17, message: "x" } }, 400);
      if (live[id]?.status === "UNREADABLE") return json({ error: { code: 2, message: "x" } }, 500);
      const held = await db.select().from(ad).where(or(eq(ad.campaignId, id), eq(ad.adsetId, id)));
      const adsets = [...new Set(held.map((a) => a.adsetId))].map((s) => ({ id: s, status: "ACTIVE", end_time: live[s as string]?.end }));
      const ads = held.filter((a) => !live[a.id]?.unlisted).map((a) => ({ id: a.id, adset_id: a.adsetId, status: live[a.id]?.status ?? "ACTIVE", effective_status: live[a.id]?.delivery ?? live[a.id]?.status ?? "ACTIVE" }));
      return json({ id, account_id: ACCOUNT, status: "ACTIVE", end_time: live[id]?.end, ...(id.startsWith("9") && { adsets: { data: adsets } }), ads: { data: ads, ...(ads.length < held.length && { paging: { next: "https://graph.facebook.com/next" } }) } });
    }
    if (init.method === "POST") {
      const body = new URLSearchParams(String(init.body));
      writes.push({ id, body });
      if (body.get("status")) live[id].status = body.get("status") as string;
      if (body.get("daily_budget")) live[id].daily = Number(body.get("daily_budget"));
      return json({ success: true });
    }
    const amounts = (o: { daily?: number; lifetime?: number }) => ({ daily_budget: String(o.daily ?? 0), lifetime_budget: String(o.lifetime ?? 0) });
    if (id === "campaigns") return live.campaigns ? json({ error: { code: 2, message: "x" } }, 500) : json({ data: Object.entries(live).filter(([key]) => key.startsWith("9")).map(([key, o]) => ({ id: key, name: key, effective_status: o.status, ...amounts(o) })) });
    const o = live[id];
    if (!o) return json({ error: { code: 100, message: "x" } }, 400);
    return json({ id, name: id === CAMPAIGN ? "Kampania" : "Reklama", account_id: ACCOUNT, campaign_id: CAMPAIGN, status: o.status, effective_status: o.status, ...((id.startsWith("9") || o.daily !== undefined) && amounts(o)), adsets: { data: (o.adsets ?? []).map((s) => ({ id: s.id, name: s.id, status: s.status, end_time: s.end, ...amounts(s) })) } });
  });
});

afterEach(() => vi.unstubAllGlobals());

afterAll(async () => {
  await clean();
  await db.$client.end();
});

/** An ad that is off now spent as well (60 a day): the campaign goes over the lower budget even without the ad to pause, so its cut has a card of its own. */
const spentElsewhere = async (spend = "60") => {
  const off = `70${RUN}${n}`;
  live[off] = { status: "PAUSED" };
  await db.insert(ad).values({ id: off, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, name: "Wyłączona", status: "paused", ownStatus: "paused", effectiveStatus: "PAUSED", creative, creativeFetchedAt: new Date() });
  await db.insert(adDay).values([0, -1, -2].map((d) => ({ adId: off, day: addDays(accountToday, d), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, spend, impressions: BigInt(1000), clicks: BigInt(20) })));
};

const moreElsewhere = () => db.update(adDay).set({ spend: "100" }).where(eq(adDay.adId, `70${RUN}${n}`));

const FORM = "3001";
const creative = { format: "image", pageId: "4001", leadFormId: FORM } as never;
/** When all leads of the ads' form were last read; null: never. */
const formRead = async (at: Date | null, name: "leads_cursor_native" | "leads_cursor_zernio" = "leads_cursor_native") => {
  await db.execute(sql`delete from app_setting where name in ('leads_cursor_native', 'leads_cursor_zernio')`);
  const cursor = { since: 1, polledAt: Date.now(), forms: { [FORM]: 1 }, ...(at && { readAt: { [FORM]: at.getTime() } }) };
  await writeCursor(name, cursor);
};

/** Every open card but the cuts kept for autopilot, which `covered` lists. */
const openRows = () => db.select().from(managerRecommendation).where(and(eq(managerRecommendation.adAccountId, ACCOUNT), eq(managerRecommendation.status, "open")));
const open = async () => (await openRows()).filter((r) => !r.snapshot.covered);
const covered = async () => (await openRows()).filter((r) => r.snapshot.covered);
const byKind = async (kind: string) => (await open()).find((r) => r.kind === kind);

describe("runPlan", () => {
  beforeEach(() => spentElsewhere());

  it("writes the rules' rows with their numbers; a new run supersedes them, an older plan date expires", async () => {
    const stale = await db
      .insert(managerRecommendation)
      .values({ adAccountId: ACCOUNT, planDate: addDays(today, -1), kind: "more_ads", level: "account", objectId: ACCOUNT, objectName: "", snapshot: { currency: "PLN", target: 50, reasons: [], writable: true }, proposed: { type: "info" }, priority: 1 })
      .returning();
    const first = await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect(first).toMatchObject({ ok: true, ai: "skipped" });
    const rows = await open();
    expect(rows.map((r) => r.kind).sort()).toEqual(["cut_budget", "new_test", "pause_ad"]);
    const pause = rows.find((r) => r.kind === "pause_ad");
    expect(pause).toMatchObject({ objectId: LOSER, level: "ad", planDate: today, proposed: { type: "pause", objectType: "ad" } });
    expect(pause?.snapshot).toMatchObject({ spend: 120, leads: 0, target: 50, deliveryDays: 3, reasons: ["no_leads"], writable: true });
    expect(rows.find((r) => r.kind === "cut_budget")?.proposed).toEqual({ type: "budget", objectType: "campaign", before: 100, after: 80 });
    expect((await db.select().from(managerRecommendation).where(eq(managerRecommendation.id, stale[0].id)))[0].status).toBe("expired");

    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const old = await db.select({ status: managerRecommendation.status }).from(managerRecommendation).where(inArray(managerRecommendation.id, rows.map((r) => r.id)));
    expect(old.every((r) => r.status === "superseded")).toBe(true);
    expect(await open()).toHaveLength(3);
  });

  it("proposes no pause and no budget change for a campaign that is not for leads, though it has none", async () => {
    await db.update(campaign).set({ objective: "OUTCOME_SALES" }).where(eq(campaign.id, CAMPAIGN));
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect(await open()).toEqual([]);
  });

  it("judges a campaign with its own maximum CPL by that, and tells the AI", async () => {
    const goal = { customerValue: 10_000, marketingPct: 10, closeRate: 10, notify: false };
    expect(await saveCampaignGoal(memberId, CAMPAIGN, goal)).toEqual({ ok: true });
    const kept = await db.delete(adDay).where(eq(adDay.adId, `70${RUN}${n}`)).returning();
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    // 120 without a lead against a maximum of 100: nothing to pause or cut yet.
    expect((await open()).map((r) => r.kind)).toEqual(["new_test"]);
    expect(await saveCampaignGoal(memberId, CAMPAIGN, { ...goal, customerValue: 1000 })).toEqual({ ok: true });
    // Enough for the budget to be over the lower one without both ads.
    await db.insert(adDay).values(kept.map((d) => ({ ...d, spend: "100" })));
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const rows = (await open()).filter((r) => r.kind !== "new_test");
    expect(rows.map((r) => [r.kind, r.objectId, r.snapshot.basis, r.snapshot.maxCpl]).sort()).toEqual([["cut_budget", CAMPAIGN, "campaign", 10], ["pause_ad", LOSER, "campaign", 10], ["pause_ad", OTHER, "campaign", 10]]);
    expect(JSON.parse(explanationInput({ currency: "PLN", phase: "track" }, rows)).recommendations[0].numbers).toMatchObject({ basis: "campaign", maxCpl: 10 });
  });

  it("a proposal judged by another maximum than the campaign has now is not applied", async () => {
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const id = (await byKind("pause_ad"))?.id as string;
    const apply = async () => {
      const preview = await previewChange(memberId, { type: "ad", id: LOSER });
      if (!preview.ok) throw new Error(preview.error);
      return applyRecommendation(memberId, id, { key: preview.preview.key, type: "ad", id: LOSER, field: "status", before: "active", after: "paused" });
    };
    await saveCampaignGoal(memberId, CAMPAIGN, { customerValue: 10_000, marketingPct: 10, closeRate: 10, notify: false });
    expect(await apply()).toEqual({ ok: false, error: "max_cpl_changed" });
    expect(writes).toEqual([]);
    await saveCampaignGoal(memberId, CAMPAIGN, null);
    // One being saved while the member confirms: the confirmation waits for it, right before its row is recorded.
    let applying: ReturnType<typeof apply> | undefined;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`manager_autopilot:${ACCOUNT}`}))`);
      await tx.insert(campaignGoal).values({ campaignId: CAMPAIGN, customerValue: "1000", marketingPct: "10", closeRate: "10", maxCpl: "10" });
      applying = apply();
      const waiting = async () => (await db.execute(sql`select 1 from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`)).rows.length;
      await expect.poll(waiting, { timeout: 10_000 }).toBe(1);
    });
    expect(await applying).toEqual({ ok: false, error: "max_cpl_changed" });
    expect(writes).toEqual([]);
    await saveCampaignGoal(memberId, CAMPAIGN, null);
    expect(await apply()).toMatchObject({ ok: true });
  });

  it("a dismissal holds 7 days, for that kind of proposal alone", async () => {
    const dismissedDaysAgo = (days: number) => db.update(managerRecommendation).set({ decidedAt: new Date(Date.now() - days * 86_400_000), planDate: addDays(today, -Math.floor(days)) }).where(eq(managerRecommendation.status, "dismissed"));
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect(await dismissRecommendation(memberId, (await byKind("pause_ad"))?.id as string, "nowa oferta")).toEqual({ ok: true });
    await dismissedDaysAgo(6.9);
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect((await open()).map((r) => r.kind).sort()).toEqual(["cut_budget", "new_test"]);
    await db.update(ad).set({ ownStatus: "active", effectiveStatus: "DISAPPROVED" }).where(eq(ad.id, LOSER));
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect(await byKind("fix_rejected")).toMatchObject({ objectId: LOSER });
    await db.update(ad).set({ ownStatus: null, effectiveStatus: null }).where(eq(ad.id, LOSER));
    await dismissedDaysAgo(7.1);
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect(await byKind("pause_ad")).toMatchObject({ objectId: LOSER });
  });

  it("a dismissed ad set gives its ads and its budget their own cards back, for a member to decide", async () => {
    await db.insert(adset).values([SET, SET2].map((id) => ({ id, adAccountId: ACCOUNT, campaignId: CAMPAIGN, name: id, ownStatus: "active" as const, effectiveStatus: "ACTIVE" })));
    await db.insert(ad).values({ id: `73${RUN}${n}`, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET2, name: "Inna", status: "active", creative, creativeFetchedAt: new Date() });
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect(await byKind("pause_ad")).toBeUndefined();
    await dismissRecommendation(memberId, (await byKind("pause_adset"))?.id as string, null);
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect((await open()).map((r) => [r.kind, r.objectId]).sort()).toEqual([["cut_budget", CAMPAIGN], ["new_test", ACCOUNT], ["pause_ad", LOSER]]);
  });

  it("a recommendation decided today is not proposed again the same day", async () => {
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const row = await byKind("new_test");
    expect(await dismissRecommendation(memberId, row?.id as string, "nie teraz")).toEqual({ ok: true });
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect((await open()).map((r) => r.kind).sort()).toEqual(["cut_budget", "pause_ad"]);
  });

  it("a read-only connection makes every row advice", async () => {
    await db.update(metaConnection).set({ canWrite: false }).where(eq(metaConnection.id, connectionId));
    try {
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      expect((await byKind("pause_ad"))?.snapshot.writable).toBe(false);
    } finally {
      await db.update(metaConnection).set({ canWrite: true }).where(eq(metaConnection.id, connectionId));
    }
  });

  it("keeps the plan, and says so, when the AI's part fails after it was stored", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const ask of [async () => Promise.reject(new Error("private words")), async () => ({ ok: true, data: { focus: "a\0b", items: [] }, provider: "runware", model: "m:x", costUsd: 0.01 })]) {
      await db.update(managerRun).set({ createdAt: new Date(Date.now() - 2 * 3_600_000) }).where(eq(managerRun.adAccountId, ACCOUNT));
      expect(await runPlan(ACCOUNT, { ai: true, memberId, ask: ask as never })).toMatchObject({ ok: true, ai: "ai_failed" });
      expect(await byKind("pause_ad")).toMatchObject({ status: "open" });
      const [run] = await db.select().from(managerRun).where(eq(managerRun.adAccountId, ACCOUNT)).orderBy(sql`created_at desc`).limit(1);
      expect(run).toMatchObject({ withAi: true, aiError: "ai_failed", focus: null });
    }
    expect(errors).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(errors.mock.calls)).not.toContain("private words");
    errors.mockRestore();
    await db.delete(managerRun).where(and(eq(managerRun.adAccountId, ACCOUNT), eq(managerRun.aiError, "ai_failed")));
  });

  it("the AI writes the focus and the texts from numbers only, at most once an hour", async () => {
    let seen = "";
    const ask = (async (input: { user: string }) => {
      seen = input.user;
      const ids = (JSON.parse(input.user).recommendations as { id: string }[]).map((r) => r.id);
      return { ok: true, data: explanationSchema.parse({ focus: "Najpierw pauza.", items: ids.map((id) => ({ id, text: `Tekst ${id}` })) }), provider: "runware", model: "m:x", costUsd: 0.01 };
    }) as never;
    expect(await runPlan(ACCOUNT, { ai: true, memberId, ask })).toMatchObject({ ok: true, ai: "done" });
    expect(seen).toContain('"kind":"pause_ad"');
    expect(seen).not.toMatch(/@|token|EAAB/);
    const pause = await byKind("pause_ad");
    expect(pause).toMatchObject({ explanation: `Tekst ${pause?.priority}`, explanationModel: "runware:m:x" });
    const [run] = await db.select().from(managerRun).where(eq(managerRun.adAccountId, ACCOUNT)).orderBy(sql`created_at desc`).limit(1);
    expect(run).toMatchObject({ withAi: true, focus: "Najpierw pauza." });
    // Within the hour: template or the earlier texts, no second AI call.
    expect(await runPlan(ACCOUNT, { ai: true, memberId, ask })).toMatchObject({ ok: true, ai: "limited" });
    expect((await byKind("pause_ad"))?.explanation).toBe(`Tekst ${pause?.priority}`);
    // A run without the AI, after a sync, keeps the day's focus.
    const latest = async () => (await latestRuns([ACCOUNT, "1"])).get(ACCOUNT);
    expect(await runPlan(ACCOUNT, { ai: false, memberId: null })).toMatchObject({ ok: true, ai: "skipped" });
    expect(await latest()).toMatchObject({ withAi: false, focus: "Najpierw pauza.", model: "runware:m:x" });
    // The next day's is another one.
    await db.update(managerRun).set({ planDate: "2026-01-01" }).where(eq(managerRun.adAccountId, ACCOUNT));
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect(await latest()).toMatchObject({ focus: null, model: null });
    // A text about another target does not stay beside the new numbers.
    await saveGoal(memberId, ACCOUNT, { targetCpl: 49 });
    await runPlan(ACCOUNT, { ai: false, memberId });
    expect((await byKind("pause_ad"))?.explanation).toBeNull();
  });
});

describe("applyRecommendation", () => {
  it("goes through the 014 preview and change, then points at the ad_change", async () => {
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const row = await byKind("pause_ad");
    const preview = await previewChange(memberId, { type: "ad", id: LOSER });
    if (!preview.ok) throw new Error(preview.error);
    const result = await applyRecommendation(memberId, row?.id as string, { key: preview.preview.key, type: "ad", id: LOSER, field: "status", before: "active", after: "paused" });
    expect(result).toEqual({ ok: true, readBack: "paused" });
    expect(writes.map((w) => [w.id, w.body.get("status")])).toEqual([[LOSER, "PAUSED"]]);
    const [after] = await db.select().from(managerRecommendation).where(eq(managerRecommendation.id, row?.id as string));
    const [change] = await db.select().from(adChange).where(eq(adChange.idempotencyKey, preview.preview.key));
    expect(after).toMatchObject({ status: "applied", adChangeId: change.id, decidedById: memberId });
    expect(change).toMatchObject({ actor: "member", requestedBy: memberId });
  });

  it("leaves the recommendation open for a member who is not signed in any more", async () => {
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const row = await byKind("pause_ad");
    const preview = await previewChange(memberId, { type: "ad", id: LOSER });
    if (!preview.ok) throw new Error(preview.error);
    expect(await applyRecommendation(memberId, row?.id as string, { key: preview.preview.key, type: "ad", id: LOSER, field: "status", before: "active", after: "paused" }, async () => false)).toEqual({ ok: false, error: "unauthorized" });
    expect([writes, (await byKind("pause_ad"))?.id]).toEqual([[], row?.id]);
  });

  it("pressed again after a lost answer it says what became of the first press, and who came late reads that it is decided", async () => {
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const id = (await byKind("pause_ad"))?.id as string;
    const request = async () => {
      const preview = await previewChange(memberId, { type: "ad", id: LOSER });
      if (!preview.ok) throw new Error(preview.error);
      return { key: preview.preview.key, type: "ad" as const, id: LOSER, field: "status" as const, before: "active", after: "paused" };
    };
    const [mine, late] = [await request(), await request()];
    const first = await applyRecommendation(memberId, id, mine);
    expect(first).toEqual({ ok: true, readBack: "paused" });
    expect(await applyRecommendation(memberId, id, mine)).toEqual(first);
    expect(await applyRecommendation(memberId, id, late)).toEqual({ ok: false, error: "not_open" });
    expect(await dismissRecommendation(memberId, id, null)).toEqual({ ok: false, error: "not_open" });
    expect(await applyRecommendation(memberId, randomUUID(), late)).toEqual({ ok: false, error: "not_found" });
    expect(writes).toHaveLength(1);
  });

  it("refuses a request for another object than the recommendation's", async () => {
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const row = await byKind("pause_ad");
    expect(await applyRecommendation(memberId, row?.id as string, { key: randomUUID(), type: "ad", id: OTHER, field: "status", before: "active", after: "paused" })).toEqual({ ok: false, error: "invalid" });
  });

  const budgetRow = async (id: string, after: number, kind: "scale_budget" | "cut_budget" = "scale_budget") =>
    (
      await db
        .insert(managerRecommendation)
        .values({ adAccountId: ACCOUNT, planDate: today, kind, level: "campaign", objectId: id, objectName: "Kampania", snapshot: { currency: "PLN", target: 50, reasons: [], writable: true }, proposed: { type: "budget", objectType: "campaign", before: 100, after }, priority: 1 })
        .returning()
    )[0].id;
  const confirm = async (recommendation: string, id: string, after: string) => {
    const preview = await previewChange(memberId, { type: "campaign", id });
    if (!preview.ok) throw new Error(preview.error);
    return applyRecommendation(memberId, recommendation, { key: preview.preview.key, type: "campaign", id, field: "daily_budget", before: String(live[id].daily), after });
  };
  const budgets = () => writes.map((w) => [w.id, w.body.get("daily_budget")]);

  it("refuses a budget that moved since the plan: a cut to 80 would raise a live 60", async () => {
    live[CAMPAIGN].daily = 6000;
    const row = await budgetRow(CAMPAIGN, 80, "cut_budget");
    expect(await confirm(row, CAMPAIGN, "8000")).toEqual({ ok: false, error: "plan_outdated" });
    expect(writes).toEqual([]);
    live[CAMPAIGN].daily = 10000;
    expect(await confirm(row, CAMPAIGN, "8000")).toMatchObject({ ok: true });
  });

  it("two raises accepted one after another stay within the daily cap", async () => {
    await db.update(adAccountGoal).set({ dailySpendCap: "230" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    const second = `99${RUN}${n}`;
    await db.insert(campaign).values({ id: second, adAccountId: ACCOUNT, name: "Kampania", status: "active", dailyBudget: "100.00" });
    live[second] = { status: "ACTIVE", daily: 10000 };
    expect(await confirm(await budgetRow(CAMPAIGN, 120), CAMPAIGN, "12000")).toMatchObject({ ok: true });
    const row = await budgetRow(second, 120);
    expect(await confirm(row, second, "12000")).toEqual({ ok: false, error: "daily_cap", most: 110 });
    expect(budgets()).toEqual([[CAMPAIGN, "12000"]]);
    // What still fits is the member's to choose.
    expect(await confirm(row, second, "11000")).toMatchObject({ ok: true });
  });

  it.each(["daily", "weekly"])("refuses a raise while another one without an answer may still land (%s cap)", async (cap) => {
    await db.update(adAccountGoal).set(cap === "daily" ? { dailySpendCap: "220" } : { weeklySpendCap: "1540" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    const second = `99${RUN}${n}`;
    await db.insert(campaign).values({ id: second, adAccountId: ACCOUNT, name: "Kampania", status: "active", dailyBudget: "100.00" });
    live[second] = { status: "ACTIVE", daily: 10000 };
    const lost = async () => {
      const [row] = await db.insert(adChange).values({ connectionId, source: "native", adAccountId: ACCOUNT, objectType: "campaign", objectId: CAMPAIGN, objectName: "x", field: "daily_budget", before: "10000", after: "12000", currency: "PLN", requestedBy: memberId, idempotencyKey: randomUUID() }).returning();
      await db.update(adChange).set({ state: "failed", errorCode: "change_unknown" }).where(eq(adChange.id, row.id));
    };
    await lost();
    const row = await budgetRow(second, 120);
    expect(await confirm(row, second, "12000")).toEqual({ ok: false, error: "change_in_progress" });
    expect(writes).toEqual([]);
  });

  it("refuses a raise while Meta does not show another one yet that it took", async () => {
    await db.update(adAccountGoal).set({ dailySpendCap: "220" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    const second = `99${RUN}${n}`;
    await db.insert(campaign).values({ id: second, adAccountId: ACCOUNT, name: "Kampania", status: "active", dailyBudget: "100.00" });
    live[second] = { status: "ACTIVE", daily: 10000 };
    const applied = async (readBack: string | null, minutesAgo: number) => {
      const [row] = await db.insert(adChange).values({ connectionId, source: "native", adAccountId: ACCOUNT, objectType: "campaign", objectId: CAMPAIGN, objectName: "x", field: "daily_budget", before: "10000", after: "12000", currency: "PLN", requestedBy: memberId, idempotencyKey: randomUUID(), requestedAt: new Date(Date.now() - minutesAgo * 60_000) }).returning();
      await db.update(adChange).set({ state: "applied", appliedAt: new Date(Date.now() - minutesAgo * 60_000), readBack }).where(eq(adChange.id, row.id));
    };
    const row = await budgetRow(second, 120);
    await applied("10000", 1);
    expect(await confirm(row, second, "12000")).toEqual({ ok: false, error: "change_in_progress" });
    expect(writes).toEqual([]);
  });

  it("a raise that Meta shows, or that is older, holds no other one back", async () => {
    await db.update(adAccountGoal).set({ dailySpendCap: "240" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    const second = `99${RUN}${n}`;
    await db.insert(campaign).values({ id: second, adAccountId: ACCOUNT, name: "Kampania", status: "active", dailyBudget: "100.00" });
    live[second] = { status: "ACTIVE", daily: 10000 };
    live[CAMPAIGN].daily = 12000;
    for (const [readBack, minutesAgo] of [["12000", 1], ["10000", 6]] as const) {
      const at = new Date(Date.now() - minutesAgo * 60_000);
      const [row] = await db.insert(adChange).values({ connectionId, source: "native", adAccountId: ACCOUNT, objectType: "campaign", objectId: CAMPAIGN, objectName: "x", field: "daily_budget", before: "10000", after: "12000", currency: "PLN", requestedBy: memberId, idempotencyKey: randomUUID(), requestedAt: at }).returning();
      await db.update(adChange).set({ state: "applied", appliedAt: at, readBack }).where(eq(adChange.id, row.id));
    }
    expect(await confirm(await budgetRow(second, 120), second, "12000")).toMatchObject({ ok: true });
  });

  it("names the highest amount that fits to the last grosz", async () => {
    await db.update(adDay).set({ spend: "1" });
    await db.update(adAccountGoal).set({ weeklySpendCap: "775" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    const row = await budgetRow(CAMPAIGN, 120);
    expect(await confirm(row, CAMPAIGN, "12000")).toEqual({ ok: false, error: "weekly_cap", most: 110.71 });
    expect(await confirm(row, CAMPAIGN, "11071")).toMatchObject({ ok: true });
  });

  it("refuses a raise under a cap when the budgets or the week cannot be known, and asks nothing without a cap", async () => {
    const other = `98${RUN}${n}`;
    live[other] = { status: "ACTIVE", lifetime: 100000 };
    const row = await budgetRow(CAMPAIGN, 120);
    expect(await confirm(row, CAMPAIGN, "12000")).toEqual({ ok: false, error: "budgets_unknown" });
    delete live[other];
    await db.update(adAccount).set({ lastSyncedAt: new Date(Date.now() - 3 * 86_400_000) }).where(eq(adAccount.id, ACCOUNT));
    expect(await confirm(row, CAMPAIGN, "12000")).toEqual({ ok: false, error: "spend_unknown" });
    await db.update(adAccount).set({ lastSyncedAt: new Date() }).where(eq(adAccount.id, ACCOUNT));
    await db.update(adAccountGoal).set({ weeklySpendCap: "150" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    expect(await confirm(row, CAMPAIGN, "12000")).toEqual({ ok: false, error: "weekly_cap", most: null });
    // Room for this week alone is no room: 770 a week is 110 a day.
    await db.update(adAccountGoal).set({ weeklySpendCap: "770" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    await db.update(adDay).set({ spend: "1" });
    expect(await confirm(row, CAMPAIGN, "12000")).toEqual({ ok: false, error: "weekly_cap", most: 110 });
    expect(writes).toEqual([]);
    await db.delete(adAccountGoal).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    expect(await confirm(row, CAMPAIGN, "12000")).toMatchObject({ ok: true });
  });
});

describe("feature 023: ad sets, replacements, rejected ads, the account's own average", () => {
  const NEW = () => `73${RUN}${n}`;
  const adsets = () =>
    db.insert(adset).values([SET, SET2].map((id) => ({ id, adAccountId: ACCOUNT, campaignId: CAMPAIGN, name: `Zestaw ${id}`, ownStatus: "active" as const, effectiveStatus: "ACTIVE" })));
  const addAd = (id: string, over: Partial<typeof ad.$inferInsert> = {}) => db.insert(ad).values({ id, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, name: `Reklama ${id}`, status: "active", ownStatus: "active", effectiveStatus: "ACTIVE", creative, creativeFetchedAt: new Date(), ...over });
  const spare = { status: "paused", ownStatus: "paused", effectiveStatus: "PAUSED" } as const;
  const tire = (adId: string) => db.insert(adScore).values({ adId, adAccountId: ACCOUNT, badge: "neutral", tired: true, windowDays: 14, spend: "90", leads: 0, qualified: 0, frequency: "3.4", reasons: [] });
  const olderData = () => db.update(adAccount).set({ storedSince: "2020-01-01" }).where(eq(adAccount.id, ACCOUNT));
  /** A change of ours that landed `days` ago. */
  const changed = async ({ readBack = null, ...over }: Partial<typeof adChange.$inferInsert>, days = 0) => {
    const [row] = await db.insert(adChange).values({ connectionId, source: "native", adAccountId: ACCOUNT, objectType: "ad", objectId: LOSER, objectName: "x", field: "status", before: "paused", after: "active", requestedBy: memberId, idempotencyKey: randomUUID(), ...over }).returning();
    await db.update(adChange).set({ state: "applied", appliedAt: new Date(Date.now() - days * 86_400_000), readBack }).where(eq(adChange.id, row.id));
  };
  const facts = () => loadFacts({ id: ACCOUNT, name: NAME, currency: "PLN", timeZone: "Europe/Warsaw" }, DEFAULT_MANAGER_RULES);
  const leads = (count: number, over: Partial<typeof lead.$inferInsert> = {}) =>
    db.insert(lead).values(Array.from({ length: count }, () => ({ metaLeadId: randomUUID(), source: "zernio" as const, adAccountId: ACCOUNT, adId: OTHER, adsetId: SET, campaignId: CAMPAIGN, createdTime: new Date(), intakeAt: new Date(), firstContactAt: new Date(), ...over })));
  const plan = () => runPlan(ACCOUNT, { ai: false, memberId: null });

  it("pauses a losing ad set in place of its ads, through the live preview", async () => {
    await adsets();
    await addAd(NEW(), { adsetId: SET2 });
    // An ad switched off already does not speak against the ad set, nor does its spend, nor that its leads are not known.
    await addAd(`74${RUN}${n}`, { ...spare, creative: null });
    await db.insert(adDay).values({ adId: `74${RUN}${n}`, day: accountToday, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, spend: "500", impressions: BigInt(1), clicks: BigInt(1) });
    expect((await facts()).adsets).toEqual([
      expect.objectContaining({ id: SET, campaignId: CAMPAIGN, spend: 210, leads: 0, deliveryDays: 3, spend7: 210, days7: 3, changedDaysAgo: null }),
      expect.objectContaining({ id: SET2, spend: 0, deliveryDays: 0 }),
    ]);
    await plan();
    expect((await open()).map((r) => r.kind)).not.toContain("pause_ad");
    const row = await byKind("pause_adset");
    expect(row).toMatchObject({ objectId: SET, level: "adset", objectName: `Zestaw ${SET}`, proposed: { type: "pause", objectType: "adset" }, snapshot: { spend: 210, ads: 2, effect: { kind: "saves", amount: 70 }, stake: 70 } });
    live[SET] = { status: "ACTIVE" };
    const preview = await previewChange(memberId, { type: "adset", id: SET });
    if (!preview.ok) throw new Error(preview.error);
    const request = { key: preview.preview.key, type: "adset" as const, id: SET, field: "status" as const, before: "active", after: "paused" };
    expect(await applyRecommendation(memberId, row?.id as string, { ...request, type: "ad" })).toEqual({ ok: false, error: "invalid" });
    expect(await applyRecommendation(memberId, row?.id as string, request)).toEqual({ ok: true, readBack: "paused" });
    expect(writes.map((w) => [w.id, w.body.get("status")])).toEqual([[SET, "PAUSED"]]);
    expect((await facts()).adsets.map((s) => s.id)).toEqual([SET2]);
  });

  it("an ad set waits its quiet days after one of its ads was changed", async () => {
    await adsets();
    const [change] = await db.insert(adChange).values({ connectionId, source: "native", adAccountId: ACCOUNT, objectType: "ad", objectId: LOSER, objectName: "x", field: "status", before: "paused", after: "active", requestedBy: memberId, idempotencyKey: randomUUID() }).returning();
    await db.update(adChange).set({ state: "applied", appliedAt: new Date() }).where(eq(adChange.id, change.id));
    const [first] = (await facts()).adsets;
    expect(first.id).toBe(SET);
    expect(first.changedDaysAgo).toBeLessThan(1);
  });

  it("switches on the ready ad beside a tired one, through the live preview, and then leaves the tired one alone", async () => {
    await adsets();
    await tire(OTHER);
    await addAd(NEW(), spare);
    // It spent nothing in our 30 days, which says nothing of the months before them.
    expect((await facts()).ads.filter((a) => a.spare)).toEqual([]);
    await olderData();
    // Not ready: spent before, has a lead, rejected, only paused above it, in another ad set.
    const [spent, withLead, rejected, above, elsewhere] = [75, 76, 77, 78, 79].map((p) => `${p}${RUN}${n}`);
    await addAd(spent, spare);
    await db.insert(adDay).values({ adId: spent, day: addDays(accountToday, -100), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, spend: "1", impressions: BigInt(1), clicks: BigInt(1) });
    await addAd(withLead, spare);
    await leads(1, { adId: withLead });
    await addAd(rejected, { ...spare, effectiveStatus: "DISAPPROVED" });
    await addAd(above, { status: "paused", effectiveStatus: "ADSET_PAUSED" });
    await addAd(elsewhere, { ...spare, adsetId: SET2 });
    expect((await facts()).ads.filter((a) => a.spare).map((a) => a.id).sort()).toEqual([NEW(), elsewhere].sort());
    await plan();
    const row = await byKind("swap_creative");
    expect(row).toMatchObject({ objectId: NEW(), level: "ad", proposed: { type: "resume", objectType: "ad" }, snapshot: { tired: { id: OTHER, name: "Druga" }, frequency: 3.4, spend: 90, effect: { kind: "tired", amount: 30 } } });
    expect(await byKind("refresh_creative")).toBeUndefined();
    // Its own switch off: Meta rejected it, but nobody waits for it.
    expect(await byKind("fix_rejected")).toBeUndefined();

    live[NEW()] = { status: "PAUSED" };
    live[SET] = { status: "ACTIVE" };
    const preview = await previewChange(memberId, { type: "ad", id: NEW() });
    if (!preview.ok) throw new Error(preview.error);
    const request = { key: preview.preview.key, type: "ad" as const, id: NEW(), field: "status" as const, before: "paused", after: "active" };
    expect(await applyRecommendation(memberId, row?.id as string, { ...request, after: "paused" })).toEqual({ ok: false, error: "invalid" });
    expect(await applyRecommendation(memberId, row?.id as string, request)).toEqual({ ok: true, readBack: "active" });
    expect(writes.map((w) => [w.id, w.body.get("status")])).toEqual([[NEW(), "ACTIVE"]]);
    await plan();
    expect((await open()).filter((r) => r.kind === "swap_creative" || r.kind === "refresh_creative")).toEqual([]);
  });

  it("a rejected ad gets one card, whatever the older read of its creative said", async () => {
    await db.update(ad).set({ ownStatus: "active", effectiveStatus: "DISAPPROVED" }).where(eq(ad.id, LOSER));
    await plan();
    expect((await open()).filter((r) => r.objectId === LOSER)).toEqual([expect.objectContaining({ kind: "fix_rejected", proposed: { type: "link", href: `/ads/${LOSER}` } })]);
    await db.update(campaign).set({ status: "paused" }).where(eq(campaign.id, CAMPAIGN));
    await plan();
    expect(await byKind("fix_rejected")).toBeUndefined();
  });

  it("without a target judges against the account's average of counted leads, and suggests it", async () => {
    await db.delete(adAccountGoal);
    await leads(4);
    await leads(3, { excludedAt: new Date() });
    const mine = async () => (await managerAccounts()).find((a) => a.id === ACCOUNT);
    expect(await mine()).toMatchObject({ target: null, average30: null });
    await plan();
    expect(await open()).toEqual([]);
    await leads(1);
    // 210 over 5 leads: the ad without one spent 120, more than 2 × 42.
    expect(await mine()).toMatchObject({ average30: 42 });
    await plan();
    expect((await byKind("pause_ad"))?.snapshot).toMatchObject({ basis: "average", average: 42, target: null, spend: 120 });
    expect(await dueAccounts("daily")).toEqual([ACCOUNT]);
    await db.delete(managerRun);
    expect(await dueAccounts("sync")).toEqual([ACCOUNT]);
    const wait = (waitUntil: Date | null) => ({ account: () => db.update(adAccount).set({ waitUntil }), connection: () => db.update(metaConnection).set({ waitUntil }) });
    for (const of of ["account", "connection"] as const) {
      await wait(new Date(Date.now() + 60_000))[of]();
      expect(await dueAccounts("sync")).toEqual([]);
      expect(await dueAccounts("daily")).toEqual([ACCOUNT]);
      await wait(null)[of]();
    }
  });

  it("judges by the cost of a lead in lead campaigns alone, and suggests a budget from it", async () => {
    await db.delete(adAccountGoal);
    await leads(5);
    const other = `${CAMPAIGN}9`;
    await db.insert(campaign).values({ id: other, adAccountId: ACCOUNT, name: "Ruch", status: "paused", objective: "OUTCOME_TRAFFIC" });
    await db.insert(adDay).values({ adId: `${CAMPAIGN}8`, day: today, adAccountId: ACCOUNT, campaignId: other, spend: "1000", impressions: BigInt(100), clicks: BigInt(100) });
    // 210 over 5 leads; the 1,000 of the campaign for visits bought none and is not in it.
    expect((await managerAccounts()).find((a) => a.id === ACCOUNT)).toMatchObject({ average30: 42 });
    expect(await suggestedBudget(ACCOUNT)).toMatchObject({ cpl: 42 });
    expect(await loadFacts({ id: ACCOUNT, name: NAME, currency: "PLN", timeZone: "Europe/Warsaw" }, DEFAULT_MANAGER_RULES, new Date())).toMatchObject({ spend30: 210, leads30: 5, weekSpend: 1000 + spentThisWeek });
  });

  it("an ad ADTsunami made is new for sure, without the older data", async () => {
    await adsets();
    await tire(OTHER);
    await addAd(NEW(), spare);
    await changed({ objectId: randomUUID(), field: "create", before: "", after: "{}", readBack: NEW() });
    expect((await facts()).ads.filter((a) => a.spare).map((a) => a.id)).toEqual([NEW()]);
  });

  it("an ad edited or switched on lately is not judged by its results from before", async () => {
    await adsets();
    await changed({ field: "edit", before: "{}", after: '{"text":"Nowa"}', currency: "PLN" }, 1);
    expect((await facts()).ads.find((a) => a.id === LOSER)?.adsetChangedDaysAgo).toBeCloseTo(1, 1);
    await plan();
    expect(await byKind("pause_ad")).toBeUndefined();
    // Nor is its campaign's budget cut for them.
    expect(await byKind("cut_budget")).toBeUndefined();
  });

  it("an ad edited or switched on is judged only by what it spent and brought since", async () => {
    await adsets();
    await db.insert(adDay).values([-3, -4, -5, -6].map((d) => ({ adId: LOSER, day: addDays(accountToday, d), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, spend: "40", impressions: BigInt(1), clicks: BigInt(1) })));
    await db.update(adDay).set({ spend: "3" }).where(and(eq(adDay.adId, LOSER), sql`${adDay.day} > ${addDays(accountToday, -4)}`));
    await leads(1, { adId: LOSER, createdTime: new Date(Date.now() - 5 * 86_400_000) });
    const loser = async () => (await facts()).ads.find((a) => a.id === LOSER);
    expect(await loser()).toMatchObject({ spend: 132, leads: 1, deliveryDays: 7, window: undefined });
    await changed({ field: "edit", before: "{}", after: '{"text":"Nowa"}', currency: "PLN", requestedAt: new Date(Date.now() - 4 * 86_400_000) }, 4);
    expect(await loser()).toMatchObject({ spend: 12, leads: 0, deliveryDays: 4, window: 4 });
    expect((await facts()).adsets[0]).toMatchObject({ id: SET, spend: 102, leads: 0 });
    await plan();
    expect(await byKind("pause_ad")).toBeUndefined();
    // The new version loses as well: said with its own days, which autopilot counts the leads of, too.
    await db.update(adDay).set({ spend: "40" }).where(eq(adDay.adId, LOSER));
    await plan();
    expect(await byKind("pause_ad")).toMatchObject({ objectId: LOSER, snapshot: { spend: 160, leads: 0, window: 4 } });
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["pause_ad"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 })).toEqual({ ok: true });
    expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 1 });
  });

  it("a new name makes no other ad, a new audience of its ad set does", async () => {
    await adsets();
    const loser = async () => (await facts()).ads.find((a) => a.id === LOSER)?.window;
    await changed({ field: "edit", before: '{"name":"a"}', after: '{"name":"b"}', currency: "PLN" }, 4);
    await changed({ objectType: "adset", objectId: SET, field: "edit", before: '{"bid":null}', after: '{"bid":null}', currency: "PLN" }, 4);
    expect(await loser()).toBeUndefined();
    await changed({ objectType: "adset", objectId: SET, field: "edit", before: '{"targeting":{}}', after: '{"targeting":{"age_min":30}}', currency: "PLN" }, 5);
    expect(await loser()).toBe(5);
    expect((await facts()).ads.find((a) => a.id === OTHER)?.window).toBe(5);
  });

  it("does not call an ad tired by a score from before it was changed", async () => {
    await adsets();
    await tire(OTHER);
    await db.update(adScore).set({ computedAt: new Date(Date.now() - 3_600_000) }).where(eq(adScore.adId, OTHER));
    const tired = async () => (await facts()).ads.find((a) => a.id === OTHER)?.tired;
    expect(await tired()).toBe(true);
    await changed({ objectId: OTHER, field: "edit", before: "{}", after: '{"text":"Nowa"}', currency: "PLN" });
    expect(await tired()).toBe(false);
    await db.update(adScore).set({ computedAt: new Date(Date.now() + 1000) }).where(eq(adScore.adId, OTHER));
    expect(await tired()).toBe(true);
  });

  it("what has ended counts nowhere: no card, no budget, no reason to know nothing", async () => {
    await adsets();
    const [ended, going] = [new Date(Date.now() - 86_400_000), new Date(Date.now() + 86_400_000)];
    const other = `98${RUN}${n}`;
    await db.insert(campaign).values({ id: other, adAccountId: ACCOUNT, name: "Bez budżetu", status: "active" });
    const old: LiveAdset = { id: "841", status: "ACTIVE", lifetime: 100000, end: ended.toISOString() };
    live[other] = { status: "ACTIVE", adsets: [old, { id: "842", status: "ACTIVE", daily: 30000, end: ended.toISOString() }, { id: "843", status: "ACTIVE", daily: 4000, end: going.toISOString() }] };
    expect(await facts()).toMatchObject({ budgetsKnown: true, budgetsTotal: 140 });
    expect((await facts()).budgets.map((b) => b.id).sort()).toEqual(["843", CAMPAIGN].sort());
    old.end = going.toISOString();
    expect(await facts()).toMatchObject({ budgetsKnown: false });
    old.end = ended.toISOString();
    await db.update(adAccountGoal).set({ monthlyLeadGoal: 30 });
    await db.update(campaign).set({ objective: "OUTCOME_LEADS" });
    expect(await suggestedBudget(ACCOUNT)).toMatchObject({ running: 100 });
    // The campaign's own budget, once every ad set in it has ended.
    await db.update(adset).set({ ownStatus: "paused" }).where(eq(adset.id, SET2));
    await db.update(adset).set({ endTime: ended }).where(eq(adset.id, SET));
    live[CAMPAIGN].adsets = [{ id: SET, status: "ACTIVE", end: ended.toISOString() }];
    const over = await facts();
    expect(over).toMatchObject({ budgetsKnown: true, budgetsTotal: 40, ads: [], adsets: [] });
    expect(over.budgets.map((b) => b.id)).toEqual(["843"]);
    expect(await suggestedBudget(ACCOUNT)).toMatchObject({ running: 0 });
    // Its end was moved since the sync: Meta's word counts.
    live[CAMPAIGN].adsets = [{ id: SET, status: "ACTIVE", end: going.toISOString() }];
    expect(await facts()).toMatchObject({ budgetsTotal: 140 });
  });

  it("counts a change made in Ads Manager like one made here", async () => {
    await adsets();
    const day = 86_400_000;
    const ago = async () => {
      const f = await facts();
      return [f.ads.find((a) => a.id === LOSER)?.adsetChangedDaysAgo, f.adsets.find((s) => s.id === SET)?.changedDaysAgo, f.budgets[0].changedDaysAgo].map((d) => (d == null ? null : Math.round(d)));
    };
    expect(await ago()).toEqual([null, null, null]);
    await db.update(campaign).set({ changedAt: new Date(Date.now() - 2 * day) }).where(eq(campaign.id, CAMPAIGN));
    expect(await ago()).toEqual([2, 2, 2]);
    await plan();
    expect((await open()).map((r) => r.kind)).toEqual(["new_test"]);
    await db.update(campaign).set({ changedAt: new Date(Date.now() - 5 * day) }).where(eq(campaign.id, CAMPAIGN));
    await db.update(ad).set({ ownStatus: "active", changedAt: new Date(Date.now() - day) }).where(eq(ad.id, OTHER));
    expect(await ago()).toEqual([5, 1, 1]);
    // Switched on there, an ad is judged from then on, too.
    expect((await facts()).ads.find((a) => a.id === OTHER)?.window).toBe(1);
    // Autopilot's cooldown, for a proposal from before the sync found it.
    await db.update(ad).set({ changedAt: null }).where(eq(ad.id, OTHER));
    await plan();
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["pause_ad"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 })).toEqual({ ok: true });
    await db.update(ad).set({ changedAt: new Date(Date.now() - day) }).where(eq(ad.id, LOSER));
    expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0, refused: 1, stopped: null });
    expect((await byKind("pause_ad"))?.errorCode).toBe("cooldown");
  });

  it("a change nobody knows the outcome of holds a budget back, but no second pause", async () => {
    const unknown = async (over: Partial<typeof adChange.$inferInsert>) => {
      const [row] = await db.insert(adChange).values({ connectionId, source: "native", adAccountId: ACCOUNT, objectType: "ad", objectId: LOSER, objectName: "x", field: "status", before: "active", after: "paused", requestedBy: memberId, idempotencyKey: randomUUID(), ...over }).returning();
      await db.update(adChange).set({ state: "failed", errorCode: "change_unknown" }).where(eq(adChange.id, row.id));
    };
    await unknown({});
    await plan();
    expect((await open()).map((r) => r.kind).sort()).toEqual(["new_test", "pause_ad"]);
    // Meta did not take it: autopilot may do it again, whatever its cooldown.
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["pause_ad"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 })).toEqual({ ok: true });
    expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 1 });
    await unknown({ objectType: "campaign", objectId: CAMPAIGN, field: "daily_budget", before: "10000", after: "12000", currency: "PLN" });
    expect((await facts()).budgets[0].changedDaysAgo).toBeLessThan(1);
  });

  it("ads under a paused campaign or ad set do not run, whatever their own last read says", async () => {
    await adsets();
    await db.update(campaign).set({ status: "paused" }).where(eq(campaign.id, CAMPAIGN));
    expect((await facts()).ads).toEqual([]);
    await db.update(campaign).set({ status: "active" }).where(eq(campaign.id, CAMPAIGN));
    expect((await facts()).ads).toHaveLength(2);
    await db.update(adset).set({ ownStatus: "paused" }).where(eq(adset.id, SET));
    expect((await facts()).ads).toEqual([]);
  });

  it("knows the budgets of the account only when everything that may spend is one of them", async () => {
    const other = `98${RUN}${n}`;
    live[other] = { status: "WITH_ISSUES", daily: 18000 };
    live[CAMPAIGN].daily = 12000;
    // As Meta has them now, also what the plan has no card for.
    const known = await facts();
    expect(known).toMatchObject({ budgetsKnown: true, budgetsTotal: 300 });
    expect(known.budgets.map((b) => [b.id, b.daily])).toEqual([[CAMPAIGN, 120]]);
    live[other] = { status: "ACTIVE", lifetime: 100000 };
    expect(await facts()).toMatchObject({ budgetsKnown: false });
  });

  it("a dismissed pause brings the budget cut back that its saving had covered, and autopilot may do it", async () => {
    await plan();
    expect((await open()).map((r) => r.kind).sort()).toEqual(["new_test", "pause_ad"]);
    await dismissRecommendation(memberId, (await byKind("pause_ad"))?.id as string, null);
    await plan();
    expect((await open()).map((r) => r.kind).sort()).toEqual(["cut_budget", "new_test"]);
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["pause_ad", "cut_budget"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 })).toEqual({ ok: true });
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 1, refused: 0, stopped: null });
    expect(writes.map((w) => [w.id, w.body.get("daily_budget")])).toEqual([[CAMPAIGN, "8000"]]);
  });

  it("a covered cut is no card for people, and autopilot leaves it once it made the pause", async () => {
    await plan();
    expect((await covered()).map((r) => [r.kind, r.objectId])).toEqual([["cut_budget", CAMPAIGN]]);
    expect((await planRows([ACCOUNT])).rows.map((r) => r.kind).sort()).toEqual(["new_test", "pause_ad"]);
    expect((await managerDigest({ since: today, until: today }, "Europe/Warsaw")).accounts).toEqual([{ name: NAME, counts: { new_test: 1, pause_ad: 1 } }]);
    const policy = { enabled: true, maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 };
    const run = async (actions: string[]) => {
      expect(await saveAutopilot(memberId, ACCOUNT, { ...policy, actions })).toEqual({ ok: true });
      return [await runAutopilot(ACCOUNT), writes.map((w) => [w.id, w.body.get("status") ?? w.body.get("daily_budget")])];
    };
    // It may pause: the pause is made, and the budget is left alone.
    expect(await run(["pause_ad", "cut_budget"])).toEqual([{ applied: 1, refused: 0, stopped: null }, [[LOSER, "PAUSED"]]]);
    expect(await covered()).toHaveLength(1);
  });

  it.each([
    ["it may only cut", ["cut_budget"], 0],
    ["the ad is the last one shown", ["pause_ad", "cut_budget"], 1],
  ])("autopilot makes a covered cut when %s", async (_name, actions, refused) => {
    if (refused) await db.update(ad).set({ adsetId: SET2 }).where(eq(ad.id, OTHER));
    await plan();
    expect(await covered()).toHaveLength(1);
    // Told before, on the card that waits.
    expect((await planRows([ACCOUNT])).rows.find((r) => r.kind === "pause_ad")?.instead?.proposed).toMatchObject({ type: "budget", before: 100, after: 80 });
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions, maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 })).toEqual({ ok: true });
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 1, refused, stopped: null });
    expect(writes.map((w) => [w.id, w.body.get("daily_budget")])).toEqual([[CAMPAIGN, "8000"]]);
    // And after: in what was done today, in the history and in the message.
    expect((await planRows([ACCOUNT])).rows.find((r) => r.kind === "cut_budget")).toMatchObject({ status: "applied", snapshot: { covered: { by: [{ id: LOSER, name: "Przegrywa" }] } } });
    const [told] = await changeHistory({ accountId: ACCOUNT });
    expect(told.insteadOf).toEqual(["Przegrywa"]);
    expect(rowChanges({ t: createTranslator({ locale: "pl", messages: plMessages, namespace: "changes" }) as never, format: createFormatter({ locale: "pl" }), locale: "pl" }, told)[1]).toBe("Zamiast wstrzymania, które czeka na decyzję: Przegrywa");
  });

  it("names only what still waited when the cut was made, not the ad autopilot paused itself", async () => {
    await db.update(adDay).set({ spend: "100" }).where(eq(adDay.adAccountId, ACCOUNT));
    await plan();
    expect((await covered())[0].snapshot.covered?.by.map((o) => o.name).sort()).toEqual(["Druga", "Przegrywa"]);
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["pause_ad", "cut_budget"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 })).toEqual({ ok: true });
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 2, refused: 1, stopped: null });
    expect(writes.map((w) => w.body.get("status") ?? w.body.get("daily_budget"))).toEqual(["PAUSED", "8000"]);
    const told = (await changeHistory({ accountId: ACCOUNT })).find((c) => c.field === "daily_budget");
    expect(told?.insteadOf).toEqual([writes[0].id === LOSER ? "Druga" : "Przegrywa"]);
  });

  it.each([
    ["makes the cut while nobody can see that the ad is off", ["cut_budget"], "8000"],
    ["leaves the cut once it paused the ad itself", ["pause_ad", "cut_budget"], "PAUSED"],
  ])("with more ads than one page lists, autopilot %s", async (_name, actions, sent) => {
    await plan();
    live[LOSER].unlisted = true;
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions, maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 })).toEqual({ ok: true });
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 1, refused: 0, stopped: null });
    expect(writes.map((w) => w.body.get("status") ?? w.body.get("daily_budget"))).toEqual([sent]);
  });

  it.each<[string, number, () => Promise<unknown> | void]>([
    ["in Ads Manager since the last sync", 1, () => void (live[LOSER].status = "PAUSED")],
    ["in Ads Manager right before the cut", 2, () => void (live[LOSER].status = "PAUSED")],
    ["in the campaigns view, and Meta still shows it", 2, () => db.insert(adChange).values({ connectionId, source: "native", adAccountId: ACCOUNT, objectType: "ad", objectId: LOSER, objectName: "x", field: "status", before: "active", after: "paused", requestedBy: memberId, idempotencyKey: randomUUID() })],
  ])("a covered cut is not made when the ad was paused %s", async (_name, at, pause) => {
    await plan();
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["cut_budget"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 })).toEqual({ ok: true });
    let trees = 0;
    onRequest = async (method) => void (method === "TREE" && ++trees === at && (await pause()));
    expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0, stopped: null });
    expect(writes).toEqual([]);
  });

  it("proposes nothing for an ad whose leads the app cannot read, nor for what contains it, says why, and judges the rest", async () => {
    await adsets();
    await addAd(NEW(), { adsetId: SET2 });
    await db.insert(adDay).values([0, -1, -2].map((d) => ({ adId: NEW(), day: addDays(accountToday, d), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET2, spend: "50", impressions: BigInt(1), clicks: BigInt(1) })));
    await db.update(ad).set({ creative: { format: "image", pageId: "4009", leadFormId: "3009" } as never }).where(inArray(ad.id, [LOSER, OTHER]));
    await db.update(metaConnection).set({ leadPages: [{ id: "4009", name: "Strona", readable: false }] }).where(eq(metaConnection.id, connectionId));
    const cards = async () => (await open()).filter((r) => r.kind !== "new_test").map((r) => [r.kind, r.objectId]).sort();
    try {
      await plan();
      expect(await cards()).toEqual([["pause_ad", NEW()]]);
      expect((await managerAccounts()).find((a) => a.id === ACCOUNT)).toMatchObject({ leadsUnread: { why: "pages", pages: ["Strona"], ads: 2 }, average30: null });
      await db.update(ad).set({ creative }).where(eq(ad.adAccountId, ACCOUNT));
      await plan();
      // No cut of the budget beside them: with both paused nothing of it is spent.
      expect(await cards()).toEqual([["pause_adset", SET], ["pause_ad", NEW()]].sort());
    } finally {
      await db.update(metaConnection).set({ leadPages: null }).where(eq(metaConnection.id, connectionId));
    }
  });

  it("proposes no raise for a campaign with a lead we know we miss", async () => {
    await leads(12);
    await db.insert(adDay).values([-3, -4, -5, -6].map((d) => ({ adId: OTHER, day: addDays(accountToday, d), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, spend: "100", impressions: BigInt(1), clicks: BigInt(1) })));
    await db.update(adAccountGoal).set({ targetCpl: "100" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    await db.update(adDay).set({ spend: "100" }).where(eq(adDay.adId, OTHER));
    await plan();
    expect(await byKind("scale_budget")).toBeDefined();
    await db.update(adDay).set({ results: "13", resultType: "lead" }).where(and(eq(adDay.adId, OTHER), eq(adDay.day, accountToday)));
    await plan();
    expect(await byKind("scale_budget")).toBeUndefined();
  });

  it("proposes no pause and no cut for a lead campaign whose leads come in on a website", async () => {
    await db.update(campaign).set({ objective: "OUTCOME_LEADS" }).where(eq(campaign.id, CAMPAIGN));
    await db.update(adDay).set({ results: "13", resultType: "offsite_conversion.fb_pixel_lead" }).where(eq(adDay.adId, LOSER));
    await plan();
    expect(await open()).toEqual([]);
    expect(await facts()).toMatchObject({ spend30: 90, weekSpend: spentThisWeek });
  });

  it("autopilot refuses the new kinds, even when its stored policy names them", async () => {
    const policy = { enabled: true, maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 };
    for (const kind of ["pause_adset", "swap_creative", "fix_rejected"]) expect(await saveAutopilot(memberId, ACCOUNT, { ...policy, actions: [kind] })).toEqual({ ok: false, error: "invalid" });
    await adsets();
    await addAd(NEW(), { adsetId: SET2 });
    await tire(NEW());
    await addAd(`74${RUN}${n}`, { ...spare, adsetId: SET2 });
    await olderData();
    await addAd(`75${RUN}${n}`, { adsetId: SET2, effectiveStatus: "DISAPPROVED" });
    await plan();
    const before = await open();
    expect(before.map((r) => r.kind)).toEqual(expect.arrayContaining(["pause_adset", "swap_creative", "fix_rejected"]));
    for (const id of [SET, `74${RUN}${n}`]) live[id] = { status: id === SET ? "ACTIVE" : "PAUSED" };
    expect(await saveAutopilot(memberId, ACCOUNT, { ...policy, actions: ["pause_ad"] })).toEqual({ ok: true });
    await db.update(managerAutopilot).set({ actions: KIND_ORDER.filter((k) => k !== "cut_budget") as never }).where(eq(managerAutopilot.adAccountId, ACCOUNT));
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 0, stopped: null });
    expect(writes).toEqual([]);
    expect(await open()).toEqual(before);
  });

  it("names no winner of a test by cost per lead while the leads of one ad are not known", async () => {
    const start = addDays(accountToday, -2);
    await db.insert(managerTest).values({ adAccountId: ACCOUNT, variable: "hook", hypothesis: "x", adAId: LOSER, adBId: OTHER, startedOn: start, endsOn: accountToday, createdById: memberId } as typeof managerTest.$inferInsert);
    await leads(40);
    const test = async () => (await testLog([ACCOUNT])).tests[0];
    expect(await test()).toMatchObject({ a: { cpl: null }, b: { cpl: 2.25 }, tests: { cpl: { verdict: "95" } } });
    // The sync stops while leads go on: neither ad has a cost.
    await db.update(adAccount).set({ lastSyncedAt: new Date(Date.now() - 2 * 86_400_000) }).where(eq(adAccount.id, ACCOUNT));
    expect(await test()).toMatchObject({ a: { cpl: null }, b: { cpl: null }, tests: { cpl: null } });
    await db.update(adAccount).set({ lastSyncedAt: new Date() }).where(eq(adAccount.id, ACCOUNT));
    await db.update(ad).set({ creative: { format: "image", leadFormId: "3009" } as never }).where(eq(ad.id, LOSER));
    expect(await test()).toMatchObject({ a: { leadsUnknown: true }, tests: { cpl: null, ctr: { verdict: expect.any(String) } } });
  });

  it("lists every account's proposals together, most money at stake first", async () => {
    const second = `5${RUN}${n}`;
    await db.insert(adAccount).values({ id: second, name: "Drugie", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId });
    await spentElsewhere();
    await plan();
    await db.insert(managerRecommendation).values({ adAccountId: second, planDate: today, kind: "scale_budget", level: "campaign", objectId: "1", objectName: "x", snapshot: { currency: "PLN", target: 50, stake: 30, reasons: [], writable: true }, proposed: { type: "info" }, priority: 1 });
    const { rows } = await planRows([ACCOUNT, second]);
    expect(rows.map((r) => [r.adAccountId, r.kind, r.snapshot.stake])).toEqual([
      [ACCOUNT, "pause_ad", 40],
      [second, "scale_budget", 30],
      [ACCOUNT, "cut_budget", 20],
      [ACCOUNT, "new_test", undefined],
    ]);
    expect((await planRows([second])).rows).toHaveLength(1);
  });
});

describe("autopilot", () => {
  beforeEach(() => spentElsewhere());

  const turnOn = async (actions: string[], extra = {}) =>
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions, maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5, ...extra })).toEqual({ ok: true });
  const scaleRow = async (snapshot: Partial<Snapshot> = {}, objectId = CAMPAIGN, priority = 1, planDate = today) => {
    const proposed: Proposed = { type: "budget", objectType: "campaign", before: 100, after: 120 };
    const [row] = await db
      .insert(managerRecommendation)
      .values({ adAccountId: ACCOUNT, planDate, kind: "scale_budget", level: "campaign", objectId, objectName: "Kampania", snapshot: { currency: "PLN", target: 50, budgetBefore: 100, budgetsTotal: 100, reasons: ["cpl_low"], writable: true, ...snapshot }, proposed, priority })
      .returning();
    return row;
  };
  /** Two campaigns of PLN 100.00 a day, each with a scale row computed when both were 100 (total 200). */
  const twoScaleRows = async () => {
    const second = `99${RUN}${n}`;
    await db.insert(campaign).values({ id: second, adAccountId: ACCOUNT, name: "Kampania 2", status: "active", dailyBudget: "100.00" });
    await db.insert(ad).values({ id: `79${RUN}${n}`, adAccountId: ACCOUNT, campaignId: second, adsetId: SET2, name: "Trzecia", status: "active", creative, creativeFetchedAt: new Date() });
    live[second] = { status: "ACTIVE", daily: 10000 };
    const rows = [await scaleRow({ budgetsTotal: 200 }), await scaleRow({ budgetsTotal: 200 }, second, 2)];
    return { second, rows };
  };
  const errorOf = async (id: string) => (await db.select().from(managerRecommendation).where(eq(managerRecommendation.id, id)))[0].errorCode;

  const neighbour = (id = `78${RUN}${n}`) => db.insert(ad).values({ id, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, name: "Sąsiadka", status: "active", creative, creativeFetchedAt: new Date() });

  describe("never stops a whole ad set, nor touches a budget nothing runs on", () => {
    const bothLose = async () => {
      await moreElsewhere();
      await db.update(adDay).set({ spend: "40" }).where(eq(adDay.adId, OTHER));
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      expect((await open()).filter((r) => r.kind === "pause_ad")).toHaveLength(2);
    };
    const codes = async () => (await open()).filter((r) => r.errorCode).map((r) => [r.kind, r.errorCode]);

    it("of two losing ads it pauses one, and cuts the budget the other still spends", async () => {
      await turnOn(["pause_ad", "cut_budget"]);
      await bothLose();
      expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 2, refused: 1, stopped: null });
      expect(writes.map((w) => w.body.get("status") ?? w.body.get("daily_budget"))).toEqual(["PAUSED", "8000"]);
      expect(await codes()).toEqual([["pause_ad", "last_ad"]]);
    });

    it("counts its own pause also while Meta still answers the old state", async () => {
      await turnOn(["pause_ad"]);
      await bothLose();
      onRequest = async (method, id) => void (method === "TREE" && id === SET && [LOSER, OTHER].forEach((a) => (live[a].delivery = "ACTIVE")));
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 1, refused: 1 });
      expect(await codes()).toEqual([["pause_ad", "last_ad"]]);
    });

    it.each(["DISAPPROVED", "PENDING_REVIEW", "CAMPAIGN_PAUSED", "PAUSED"])("an ad that is %s is not one that runs", async (delivery) => {
      await turnOn(["pause_ad"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      live[OTHER].delivery = delivery;
      expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 1, stopped: null });
      expect(await codes()).toEqual([["pause_ad", "last_ad"]]);
      expect(writes).toEqual([]);
    });

    it("looks again right before the write: the other ad was paused in Ads Manager meanwhile", async () => {
      await turnOn(["pause_ad"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      let trees = 0;
      onRequest = async (method) => void (method === "TREE" && ++trees === 2 && (live[OTHER].status = "PAUSED"));
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0, stopped: null });
      expect(trees).toBe(2);
      expect(writes).toEqual([]);
    });

    it("changes nothing when Meta does not say which ads run", async () => {
      await turnOn(["pause_ad", "cut_budget"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      live[SET] = { status: "UNREADABLE" };
      live[CAMPAIGN].status = "UNREADABLE";
      expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 2, stopped: null });
      expect((await codes()).map(([, code]) => code)).toEqual(["ads_unread", "ads_unread"]);
      expect(writes).toEqual([]);
    });

    it("an ad of an ad set that has ended is not one that runs", async () => {
      await turnOn(["cut_budget"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      live[SET] = { status: "ACTIVE", end: new Date(Date.now() - 86_400_000).toISOString() };
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0, refused: 1 });
      expect(await codes()).toEqual([["cut_budget", "no_running_ad"]]);
      live[SET].end = new Date(Date.now() + 86_400_000).toISOString();
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 1 });
    });

    it("stops the run at Meta's limit instead of asking for every card, and tries again in the next one", async () => {
      await turnOn(["pause_ad", "cut_budget"]);
      await bothLose();
      live[SET] = { status: "LIMITED" };
      let asked = 0;
      onRequest = async () => void asked++;
      expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 1, stopped: "provider_limit" });
      expect(asked).toBe(1);
      live[SET] = { status: "ACTIVE" };
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 2 });
    });

    it("never raises with a cut: the budget was lowered while the ads were read", async () => {
      await turnOn(["cut_budget"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      let trees = 0;
      onRequest = async (method) => void (method === "TREE" && ++trees === 2 && (live[CAMPAIGN].daily = 5000));
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0 });
      expect(trees).toBe(2);
      expect(writes).toEqual([]);
    });

    it("a value that moved holds its own card, not the rest of the day", async () => {
      await turnOn(["pause_ad", "cut_budget"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      let reads = 0;
      onRequest = async (method, id) => void (method === "GET" && id === LOSER && ++reads === 2 && (live[LOSER].status = "PAUSED"));
      expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 1, refused: 1, stopped: null });
      expect(await codes()).toEqual([["pause_ad", "changed_meanwhile"]]);
      expect(writes.map((w) => w.body.get("daily_budget"))).toEqual(["8000"]);
    });

    it("asks the switches again after the last read of the budget", async () => {
      await turnOn(["cut_budget"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      let trees = 0;
      onRequest = async (method, id) => {
        if (method === "TREE") trees++;
        // The first read after the ads were looked at the second time is the last one before the write.
        else if (trees === 2 && id === CAMPAIGN && method === "GET") await stopAutopilot(memberId);
      };
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0, stopped: "autopilot_off" });
      expect(writes).toEqual([]);
    });

    it("leaves the budget of a campaign alone once none of its ads can be shown", async () => {
      await turnOn(["cut_budget"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      live[LOSER].status = "PAUSED";
      live[OTHER].delivery = "DISAPPROVED";
      expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 1, stopped: null });
      expect(await codes()).toEqual([["cut_budget", "no_running_ad"]]);
      expect(writes).toEqual([]);
    });
  });

  describe("takes no ad set apart that a member kept or is still to decide on", () => {
    const THIRD = () => `78${RUN}${n}`;
    /** An ad set of three losing ads beside another one that does well; `own`: it holds its own budget. */
    const losingSet = async (own = false) => {
      await db.insert(adset).values([SET, SET2].map((id) => ({ id, adAccountId: ACCOUNT, campaignId: CAMPAIGN, name: id, ownStatus: "active" as const, effectiveStatus: "ACTIVE" })));
      await neighbour();
      live[THIRD()] = { status: "ACTIVE" };
      await db.insert(ad).values({ id: `73${RUN}${n}`, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET2, name: "Dobra", status: "active", creative, creativeFetchedAt: new Date() });
      await db.update(adDay).set({ spend: "40" });
      await db.insert(adDay).values([0, -1, -2].map((d) => ({ adId: THIRD(), day: addDays(accountToday, d), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, spend: "40", impressions: BigInt(1000), clicks: BigInt(20) })));
      if (!own) return;
      // Over the lower budget even without the three, so that the budget has a card of its own.
      await moreElsewhere();
      await db.update(campaign).set({ dailyBudget: null }).where(eq(campaign.id, CAMPAIGN));
      live[CAMPAIGN] = { status: "ACTIVE", adsets: [{ id: SET, status: "ACTIVE", daily: 10000 }] };
      live[SET] = { status: "ACTIVE", daily: 10000 };
    };
    const plan = () => runPlan(ACCOUNT, { ai: false, memberId: null });
    const codes = async () => (await open()).filter((r) => r.errorCode).map((r) => [r.kind, r.objectId, r.errorCode]).sort();

    it("dismissed: its ads' cards are a member's, for 7 days", async () => {
      await losingSet();
      await turnOn(["pause_ad"]);
      await plan();
      await dismissRecommendation(memberId, (await byKind("pause_adset"))?.id as string, "nowa oferta");
      await plan();
      expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 3, stopped: null });
      expect(await codes()).toEqual([LOSER, OTHER, THIRD()].map((id) => ["pause_ad", id, "dismissed"]).sort());
      expect(writes).toEqual([]);
      // After that the plan proposes the ad set again, and it waits for a member as ever.
      await db.update(managerRecommendation).set({ decidedAt: new Date(Date.now() - 7.1 * 86_400_000) }).where(eq(managerRecommendation.status, "dismissed"));
      await plan();
      expect(await byKind("pause_adset")).toMatchObject({ objectId: SET });
      expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 0, stopped: null });
    });

    it("dismissed: its own budget as well", async () => {
      await losingSet(true);
      await turnOn(["cut_budget"]);
      await plan();
      await dismissRecommendation(memberId, (await byKind("pause_adset"))?.id as string, null);
      await plan();
      expect(await byKind("cut_budget")).toMatchObject({ objectId: SET, level: "adset" });
      expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 1, stopped: null });
      expect(await codes()).toEqual([["cut_budget", SET, "dismissed"]]);
      expect(writes).toEqual([]);
    });

    it.each(["under the lock", "right before the write"])("waiting in the plan: an older card of one of its ads is left, too (%s)", async (when) => {
      await turnOn(["pause_ad"]);
      await plan();
      expect(await byKind("pause_ad")).toBeDefined();
      const card = () =>
        db.insert(managerRecommendation).values({ adAccountId: ACCOUNT, planDate: today, kind: "pause_adset", level: "adset", objectId: SET, objectName: "x", snapshot: { currency: "PLN", target: 50, reasons: [], writable: true }, proposed: { type: "pause", objectType: "adset" }, priority: 1 });
      let trees = 0;
      if (when === "under the lock") await card();
      else onRequest = async (method) => void (method === "TREE" && ++trees === 2 && (await card()));
      expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 1, stopped: null });
      expect(await codes()).toEqual([["pause_ad", LOSER, "adset_waits"]]);
      expect(writes).toEqual([]);
    });
  });

  it("leaves alone what a member dismissed in the last 7 days, also when a card of it is open", async () => {
    await turnOn(["pause_ad"]);
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const row = await byKind("pause_ad");
    await db.insert(managerRecommendation).values({ ...(row as NonNullable<typeof row>), id: randomUUID(), planDate: addDays(today, -3), status: "dismissed", decidedAt: new Date(Date.now() - 3 * 86_400_000) });
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 1, stopped: null });
    expect(await errorOf(row?.id as string)).toBe("dismissed");
    expect(writes).toEqual([]);
  });

  it("counts increases made since the plan (this run included) against the daily cap", async () => {
    await turnOn(["scale_budget"]);
    await db.update(adAccountGoal).set({ dailySpendCap: "220" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    const { rows } = await twoScaleRows();
    expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 1, refused: 1 });
    // 120 + 100 = 220: the second has no room left, though the plan saw 100 + 100.
    expect(writes.map((w) => [w.id, w.body.get("daily_budget")])).toEqual([[CAMPAIGN, "12000"]]);
    expect(await errorOf(rows[1].id)).toBe("daily_cap");
  });

  describe("raises nothing it cannot fit under the daily cap for sure", () => {
    const third = () => `98${RUN}${n}`;
    const cap = (dailySpendCap: string) => db.update(adAccountGoal).set({ dailySpendCap }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    const known = (id: string, dailyBudget: string | null = null) => db.insert(campaign).values({ id, adAccountId: ACCOUNT, name: id, status: "active", dailyBudget });
    const change = (over: Partial<typeof adChange.$inferInsert>) =>
      db.insert(adChange).values({ connectionId, source: "native", adAccountId: ACCOUNT, objectType: "campaign", objectId: third(), objectName: "x", field: "daily_budget", before: "10000", after: "20000", currency: "PLN", requestedBy: memberId, idempotencyKey: randomUUID(), ...over }).returning();
    const settled = async (id: string) => db.update(adChange).set({ state: "applied", appliedAt: new Date() }).where(eq(adChange.id, id));

    it("counts every active budget as Meta has it now, whatever the plan or our copy says", async () => {
      await turnOn(["scale_budget"]);
      // Ad sets of a campaign that spent nothing and one switched on elsewhere: 100 + 60 + 40 + 180 = 380.
      live[third()] = { status: "ACTIVE", adsets: [{ id: "841", status: "ACTIVE", daily: 6000 }, { id: "842", status: "ACTIVE", daily: 4000 }, { id: "843", status: "PAUSED", daily: 90000 }] };
      live[`97${RUN}${n}`] = { status: "WITH_ISSUES", daily: 18000 };
      live[`96${RUN}${n}`] = { status: "PAUSED", daily: 90000 };
      await known(third());
      await cap("399.99");
      const row = await scaleRow({ budgetsTotal: 100 });
      // 119 fits under the cap, 120 does not: autopilot takes what fits, whole units down.
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 1 });
      expect(writes.map((w) => w.body.get("daily_budget"))).toEqual(["11900"]);
      expect(await errorOf(row.id)).toBeNull();
    });

    it("has no room when the others already fill it", async () => {
      await turnOn(["scale_budget"]);
      live[third()] = { status: "ACTIVE", daily: 40000 };
      const row = await scaleRow({ budgetsTotal: 100 });
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0, refused: 1 });
      expect(await errorOf(row.id)).toBe("daily_cap");
    });

    it.each<[string, string, { spent: string; today: string; cap: string; synced?: string }, { budget?: string; error?: string }]>([
      ["Wednesday with 60 % of the week spent", "2026-03-11", { spent: "550", today: "50", cap: "1000" }, { error: "weekly_cap" }],
      ["Wednesday with room for part of the step", "2026-03-11", { spent: "430", today: "50", cap: "1000" }, { budget: "11400" }],
      ["Sunday, when only today is left", "2026-03-15", { spent: "550", today: "50", cap: "1000" }, { budget: "12000" }],
      ["Sunday, for the week after it too", "2026-03-15", { spent: "550", today: "50", cap: "700" }, { error: "weekly_cap" }],
      ["Monday morning", "2026-03-16", { spent: "0", today: "0", cap: "770" }, { budget: "11000" }],
      ["the Sunday the clock goes forward", "2026-03-29", { spent: "550", today: "50", cap: "770" }, { budget: "11000" }],
      ["the Sunday the clock goes back", "2026-10-25", { spent: "550", today: "50", cap: "770" }, { budget: "11000" }],
      ["the Saturday before it, two days with 120 a day left", "2026-10-24", { spent: "760", today: "50", cap: "1000" }, { budget: "12000" }],
      ["Sunday with the week almost spent", "2026-03-15", { spent: "900", today: "50", cap: "1000" }, { error: "weekly_cap" }],
      ["a day whose results are not synced yet", "2026-03-11", { spent: "0", today: "0", cap: "100000", synced: "2026-03-10T22:59:00Z" }, { error: "spend_unknown" }],
    ])("the week: %s", async (_name, day, { spent, today: spentToday, cap: weeklySpendCap, synced }, expected) => {
      await turnOn(["scale_budget"]);
      await db.update(adAccountGoal).set({ weeklySpendCap }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
      const { monday } = planDay(new Date(`${day}T06:30:00Z`));
      await db.delete(adDay);
      await db.insert(adDay).values([[addDays(monday, -1), "5000"], ...(day === monday ? [] : [[monday, spent]]), [day, spentToday]].map(([at, spend]) => ({ adId: LOSER, day: at, adAccountId: ACCOUNT, campaignId: CAMPAIGN, spend, impressions: BigInt(1), clicks: BigInt(1) })));
      await db.update(adAccount).set({ lastSyncedAt: new Date(synced ?? `${day}T05:00:00Z`) }).where(eq(adAccount.id, ACCOUNT));
      const row = await scaleRow({}, CAMPAIGN, 1, day);
      await runAutopilot(ACCOUNT, new Date(`${day}T06:30:00Z`));
      expect(writes.map((w) => w.body.get("daily_budget"))).toEqual(expected.budget ? [expected.budget] : []);
      expect(await errorOf(row.id)).toBe(expected.error ?? null);
    });

    it.each<[string, () => unknown]>([
      ["the campaigns cannot be read", () => (live.campaigns = { status: "x" })],
      ["a campaign's ad sets cannot be read", () => (live[third()] = { status: "ACTIVE" })],
      ["a campaign has a lifetime budget", () => (live[third()] = { status: "ACTIVE", lifetime: 100000 })],
      ["an ad set has a lifetime budget", async () => (await known(third()), (live[third()] = { status: "ACTIVE", adsets: [{ id: "841", status: "ACTIVE", lifetime: 100000 }] }))],
      ["an ad set is in a state we do not know", async () => (await known(third()), (live[third()] = { status: "ACTIVE", adsets: [{ id: "841", status: "NEW_STATE", daily: 100 }] }))],
      ["a campaign has more ad sets than one read gives", async () => (await known(third()), (live[third()] = { status: "ACTIVE", adsets: Array.from({ length: 200 }, (_, i) => ({ id: `84${i}`, status: "PAUSED" })) }))],
      ["the campaign itself is not active any more", () => (live[CAMPAIGN].status = "PAUSED")],
    ])("not when %s; a cut still goes through", async (_name, set) => {
      await turnOn(["scale_budget", "cut_budget"]);
      await set();
      const row = await scaleRow();
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0, refused: 1, stopped: null });
      expect(await errorOf(row.id)).toBe("budgets_unknown");
      expect(writes).toEqual([]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      await runAutopilot(ACCOUNT);
      // The budget of a campaign that Meta shows as paused is nothing to cut.
      expect(writes.map((w) => w.body.get("daily_budget"))).toEqual(live[CAMPAIGN].status === "PAUSED" ? [] : ["8000"]);
    });

    it.each<[string, () => Promise<unknown>]>([
      ["a member's increase is on its way", () => change({})],
      ["an increase landed after the budgets were read", async () => settled((await change({}))[0].id)],
      ["a campaign was switched on", async () => settled((await change({ field: "status", before: "paused", after: "active", currency: null }))[0].id)],
      // A cut makes room only once it is read: before that nobody knows whether the total had it.
      ["a budget was cut", async () => settled((await change({ after: "1000" }))[0].id)],
    ])("not when %s", async (_name, meanwhile) => {
      await turnOn(["scale_budget"]);
      let done = false;
      // Right after the list of budgets was read.
      onRequest = async (method, id) => {
        if (method !== "GET" || id !== CAMPAIGN || done) return;
        done = true;
        await meanwhile();
      };
      const row = await scaleRow();
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0, refused: 1, stopped: null });
      expect(await errorOf(row.id)).toBe("change_in_progress");
      expect(writes).toEqual([]);
    });

    it("not when the row is dismissed or the cap lowered during the last read before the write", async () => {
      for (const [code, meanwhile] of [
        ["not_open", async (id: string) => dismissRecommendation(memberId, id, "nie teraz")],
        ["daily_cap", async () => cap("110")],
      ] as const) {
        await turnOn(["scale_budget"]);
        const row = await scaleRow();
        let reads = 0;
        onRequest = async (method, id) => {
          if (method === "GET" && id === CAMPAIGN && ++reads === 2) await meanwhile(row.id);
        };
        expect((await runAutopilot(ACCOUNT)).applied).toBe(0);
        expect(writes).toEqual([]);
        expect((await db.select().from(adChange).where(eq(adChange.idempotencyKey, `autopilot:${row.id}`)))[0]).toMatchObject({ state: "failed", errorCode: code });
        await db.delete(managerRecommendation).where(eq(managerRecommendation.id, row.id));
        await cap("500");
      }
    });

    it.each(["meta_unavailable", "change_unknown", "edit_not_kept"])("a write nobody knows the outcome of counts for the cooldown and the day's limit (%s)", async (errorCode) => {
      await turnOn(["scale_budget"], { maxChangesPerDay: 1 });
      const failed = async (code: string, objectId: string) => {
        // Pauses: a budget without an answer would hold back every raise by itself.
        const [row] = await change({ objectId, field: "status", before: "active", after: "paused", currency: null, actor: "autopilot", requestedBy: null });
        await db.update(adChange).set({ state: "failed", errorCode: code }).where(eq(adChange.id, row.id));
      };
      await failed("meta_refused", CAMPAIGN);
      // An edit Meta took but did not keep whole counts as well.
      await failed(errorCode, third());
      const row = await scaleRow();
      live[third()] = { status: "PAUSED", daily: 100 };
      vi.useFakeTimers({ now: Date.now() + 1000, toFake: ["Date"] });
      expect((await runAutopilot(ACCOUNT)).stopped).toBe("autopilot_daily_limit");
      vi.useRealTimers();
      expect(await errorOf(row.id)).toBe("autopilot_daily_limit");
      expect(writes).toEqual([]);
    });

    it("ends with the day it started on", async () => {
      await turnOn(["scale_budget"], { maxChangesPerDay: 1 });
      const { rows } = await twoScaleRows();
      // Midnight passes while the first change is written: the new day has its own count, and its own plan.
      const real = Date.now();
      onRequest = async (method) => void (method === "POST" && vi.useFakeTimers({ now: real + 24 * 3_600_000, toFake: ["Date"] }));
      const summary = await runAutopilot(ACCOUNT);
      vi.useRealTimers();
      expect(summary.applied).toBe(1);
      expect(writes).toHaveLength(1);
      expect(await errorOf(rows[1].id)).toBeNull();
    });
  });

  it("an account no longer tracked is left alone, and tracking it again does not switch autopilot on", async () => {
    await turnOn(["scale_budget"]);
    await scaleRow();
    expect(await setTracked(ACCOUNT, false, memberId)).toEqual({ ok: true });
    const [policy] = await db.select().from(managerAutopilot).where(eq(managerAutopilot.adAccountId, ACCOUNT));
    expect(policy.enabled).toBe(false);
    await db.update(adAccount).set({ tracked: true }).where(eq(adAccount.id, ACCOUNT));
    expect((await runAutopilot(ACCOUNT)).applied).toBe(0);
    // Not tracked in the middle of a run.
    await turnOn(["scale_budget"]);
    onRequest = async (_method, id) => void (id === CAMPAIGN && (await db.update(adAccount).set({ tracked: false }).where(eq(adAccount.id, ACCOUNT))));
    expect((await runAutopilot(ACCOUNT)).stopped).toBe("autopilot_off");
    expect(writes).toEqual([]);
  });

  it("reads the policy again for every change: a smaller step applies to the next row", async () => {
    await turnOn(["scale_budget"]);
    const { second } = await twoScaleRows();
    onRequest = async (method) => {
      if (method === "POST") await db.update(managerAutopilot).set({ maxStepPct: 5 }).where(eq(managerAutopilot.adAccountId, ACCOUNT));
    };
    await runAutopilot(ACCOUNT);
    expect(writes.map((w) => [w.id, w.body.get("daily_budget")])).toEqual([
      [CAMPAIGN, "12000"],
      [second, "10500"],
    ]);
  });

  it("reads the goal again for every change: a weekly cap lowered mid-run stops the next increase", async () => {
    await turnOn(["scale_budget"]);
    const { rows } = await twoScaleRows();
    onRequest = async (method) => {
      if (method === "POST") await db.update(adAccountGoal).set({ weeklySpendCap: "1" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    };
    expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 1, refused: 1 });
    expect(await errorOf(rows[1].id)).toBe("weekly_cap");
  });

  it("refuses an action taken away mid-run", async () => {
    await turnOn(["scale_budget"]);
    const { rows } = await twoScaleRows();
    onRequest = async (method) => {
      if (method === "POST") await db.update(managerAutopilot).set({ actions: ["pause_ad"] }).where(eq(managerAutopilot.adAccountId, ACCOUNT));
    };
    expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 1, refused: 1 });
    expect(await errorOf(rows[1].id)).toBe("action_off");
    expect(writes).toHaveLength(1);
  });

  it("a kill switch turned off during the live read stops the write: the change closes failed", async () => {
    await turnOn(["scale_budget"]);
    const row = await scaleRow();
    let reads = 0;
    onRequest = async (method, id) => {
      // The second read is the one right before the write (the first decided the value).
      if (method === "GET" && id === CAMPAIGN && ++reads === 2) await stopAutopilot(memberId);
    };
    expect((await runAutopilot(ACCOUNT)).stopped).toBe("autopilot_off");
    expect(writes).toEqual([]);
    const [change] = await db.select().from(adChange).where(eq(adChange.idempotencyKey, `autopilot:${row.id}`));
    expect(change).toMatchObject({ state: "failed", errorCode: "autopilot_off", actor: "autopilot" });
    expect(await errorOf(row.id)).toBe("autopilot_off");
  });

  it("needs a target and both caps, and write access", async () => {
    await db.update(adAccountGoal).set({ weeklySpendCap: null }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["pause_ad"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 })).toEqual({ ok: false, error: "autopilot_needs_goals" });
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["pause_ad"], maxStepPct: 31, cooldownDays: 3, maxChangesPerDay: 5 })).toEqual({ ok: false, error: "invalid" });
  });

  it("pauses and cuts through adsWrite as autopilot, announced to the team, and never twice under concurrent runs", async () => {
    await turnOn(["pause_ad", "cut_budget"]);
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const [a, b] = await Promise.all([runAutopilot(ACCOUNT), runAutopilot(ACCOUNT)]);
    expect(a.applied + b.applied).toBe(2);
    expect(writes.map((w) => [w.id, w.body.get("status") ?? w.body.get("daily_budget")]).sort()).toEqual([
      [LOSER, "PAUSED"],
      [CAMPAIGN, "8000"],
    ].sort());
    const changes = await db.select().from(adChange).where(and(eq(adChange.adAccountId, ACCOUNT), eq(adChange.actor, "autopilot")));
    expect(changes).toHaveLength(2);
    for (const c of changes) {
      expect(c).toMatchObject({ requestedBy: null, state: "applied" });
      expect(c.idempotencyKey).toMatch(/^autopilot:/);
      expect(await db.select({ channel: notification.channel }).from(notification).where(eq(notification.subjectId, c.id))).toEqual([{ channel: "email" }]);
    }
    const events = await db.select({ detail: accountEvent.detail }).from(accountEvent).where(and(eq(accountEvent.type, "ad_change_applied"), sql`${accountEvent.detail} like 'autopilot · %'`));
    expect(events.length).toBeGreaterThanOrEqual(2);
    const applied = await db.select().from(managerRecommendation).where(and(eq(managerRecommendation.adAccountId, ACCOUNT), eq(managerRecommendation.status, "applied")));
    expect(applied.map((r) => r.adChangeId).sort()).toEqual(changes.map((c) => c.id).sort());
    // A third run finds nothing to do: no more writes.
    await runAutopilot(ACCOUNT);
    expect(writes).toHaveLength(2);
  });

  it("leaves a campaign with its own maximum CPL to a member, also one set right before the write", async () => {
    const goal = { customerValue: 1000, marketingPct: 10, closeRate: 10, notify: false };
    await turnOn(["pause_ad", "cut_budget"]);
    await moreElsewhere();
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const pause = (await byKind("pause_ad"))?.id as string;
    let set: unknown;
    // The last read of the ad comes after autopilot first asked.
    onRequest = async (method, id) => {
      if (method === "GET" && id === LOSER && !set) set = await saveCampaignGoal(memberId, CAMPAIGN, goal);
    };
    expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0 });
    expect(set).toEqual({ ok: true });
    expect(await errorOf(pause)).toBe("own_max_cpl");
    await db.update(managerAutopilot).set({ stoppedOn: null, stopReason: null }).where(eq(managerAutopilot.adAccountId, ACCOUNT));
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 3, stopped: null });
    expect(writes).toEqual([]);
    // Taken away without a new plan: what it was judged by is not what autopilot was confirmed for.
    expect(await saveCampaignGoal(memberId, CAMPAIGN, null)).toEqual({ ok: true });
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 3, stopped: null });
    expect(writes).toEqual([]);
    // Without it autopilot works as before.
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 2 });
  });

  describe("does nothing by leads it cannot be sure of", () => {
    // The plan is made while the leads are known: of what is not known it proposes nothing itself.
    beforeEach(async () => {
      await turnOn(["pause_ad", "cut_budget"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
    });
    const run = async () => {
      const result = await runAutopilot(ACCOUNT);
      return { ...result, codes: Object.fromEntries((await open()).filter((r) => r.kind !== "new_test").map((r) => [r.kind, r.errorCode])) };
    };
    const results = (adId: string, count: string, resultType: string) => db.update(adDay).set({ results: count, resultType }).where(and(eq(adDay.adId, adId), eq(adDay.day, addDays(accountToday, -1))));
    const held = (pause: string, cut = pause) => ({ applied: 0, refused: 2, stopped: null, codes: { pause_ad: pause, cut_budget: cut } });
    const none = { applied: 2, refused: 0, stopped: null, codes: {} };

    it.each<[string, () => Promise<unknown>]>([
      ["the form was never read whole", () => formRead(null)],
      ["the last whole read is over an hour old", () => formRead(new Date(Date.now() - 61 * 60_000))],
      ["one ad of the account has another, unread form", () => db.update(ad).set({ creative: { leadFormId: "3999" } as never }).where(eq(ad.id, OTHER))],
      ["an ad's form is not known", () => db.update(ad).set({ creative: null }).where(eq(ad.id, OTHER))],
      ["an ad that spent is not in our list", () => db.delete(ad).where(eq(ad.id, OTHER))],
    ])("%s: the whole account waits, and the proposals say why", async (_name, change) => {
      await change();
      expect(await run()).toEqual(held("leads_unknown"));
      expect(writes).toEqual([]);
    });

    const addLeads = (adId: string, count: number, over: object = {}) =>
      db.insert(lead).values(Array.from({ length: count }, (_, i) => ({ metaLeadId: `L${RUN}${n}${adId}${i}`, source: "native" as const, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, adId, createdTime: new Date(), receivedAt: new Date(Date.now() - 86_400_000), ...over })));

    it("Meta counts more leads of one ad than we hold: the whole account waits", async () => {
      await results(OTHER, "1", "lead");
      expect(await run()).toEqual(held("leads_unknown"));
      expect(writes).toEqual([]);
    });

    it("more leads of one ad do not hide those missing from another", async () => {
      await results(LOSER, "1", "lead");
      await addLeads(OTHER, 1);
      expect((await run()).codes).toMatchObject({ pause_ad: "leads_unknown" });
      expect(writes).toEqual([]);
    });

    it("leads not linked to the account, which the plan does not see, are not taken for known", async () => {
      await results(LOSER, "2", "lead");
      await addLeads(LOSER, 2, { adAccountId: null });
      expect(await run()).toEqual(held("leads_unknown"));
    });

    it.each<[string, () => Promise<unknown>]>([
      ["received since", () => addLeads(LOSER, 1, { receivedAt: new Date() })],
      ["linked to the account since", () => addLeads(LOSER, 1)],
    ])("a proposal waits for a new plan once a lead was %s", async (_name, arrive) => {
      await turnOn(["pause_ad", "cut_budget"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      await results(LOSER, "1", "lead");
      await arrive();
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0 });
      expect(await errorOf((await byKind("pause_ad"))?.id as string)).toBe("leads_newer");
      expect(writes).toEqual([]);
    });

    it.each(["offsite_conversion.fb_pixel_lead", "link_click"])("results from outside Meta's forms (%s) hold the ad and the budget above it", async (type) => {
      await results(LOSER, "4", type);
      await db.update(ad).set({ creative: null }).where(eq(ad.id, LOSER));
      expect(await run()).toEqual(held("site_leads"));
      expect(writes).toEqual([]);
    });

    it("a campaign's budget waits for one ad set with website leads, and an ad of another one is still paused", async () => {
      await db.update(adDay).set({ adsetId: SET2 }).where(eq(adDay.adId, OTHER));
      await db.update(ad).set({ adsetId: SET2 }).where(eq(ad.id, OTHER));
      await neighbour();
      await results(OTHER, "3", "offsite_conversion.fb_pixel_lead");
      expect(await run()).toEqual({ applied: 1, refused: 1, stopped: null, codes: { cut_budget: "site_leads" } });
      expect(writes.map((w) => w.id)).toEqual([LOSER]);
    });

    // Read 1 comes before the change is recorded, read 2 after it, right before it would be sent.
    it.each([1, 2])("asks again right before the write, for a proposal made while the leads were known (access lost at read %i)", async (at) => {
      await turnOn(["pause_ad"]);
      await runPlan(ACCOUNT, { ai: false, memberId: null });
      const row = await byKind("pause_ad");
      let reads = 0;
      onRequest = async (method, id) => {
        if (method === "GET" && id === LOSER && ++reads === at) await formRead(null);
      };
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0 });
      expect(reads).toBeGreaterThanOrEqual(at);
      expect(writes).toEqual([]);
      expect(await errorOf(row?.id as string)).toBe("leads_unknown");
    });

    it.each(["leads_cursor_native", "leads_cursor_zernio"] as const)("a confirmed zero still pauses and cuts (%s)", async (cursor) => {
      await formRead(new Date(), cursor);
      await results(LOSER, "0", "lead");
      expect(await run()).toEqual(none);
    });

    it("counts a lead of the ad that a member took out of the statistics as one we hold", async () => {
      await results(LOSER, "1", "lead");
      await addLeads(LOSER, 1, { excludedAt: new Date() });
      expect(await run()).toEqual(none);
    });

    it("results other than leads hold an ad that opens a form, too: Meta's count says nothing of its leads", async () => {
      await results(LOSER, "4", "link_click");
      expect(await run()).toEqual(held("site_leads"));
      expect(writes).toEqual([]);
    });

    it("results Meta gives without a type count as leads we may miss", async () => {
      await db.update(adDay).set({ results: "5", resultType: null }).where(eq(adDay.adId, LOSER));
      expect(await run()).toEqual(held("leads_unknown"));
      expect(writes).toEqual([]);
    });

    it("an ad for a website without a result yet holds the whole account, one that has some only what contains it", async () => {
      await db.update(ad).set({ creative: { format: "image", leadFormId: null, linkUrl: "https://sklep.example/" } as never, adsetId: SET2 }).where(eq(ad.id, OTHER));
      await neighbour();
      await db.update(adDay).set({ adsetId: SET2 }).where(eq(adDay.adId, OTHER));
      expect(await run()).toEqual(held("leads_unknown"));
      await results(OTHER, "1", "offsite_conversion.fb_pixel_lead");
      expect(await run()).toEqual({ applied: 1, refused: 1, stopped: null, codes: { cut_budget: "site_leads" } });
      expect(writes.map((w) => w.id)).toEqual([LOSER]);
    });

    it("an ad that stopped holds the account as well, once its form is not read any more", async () => {
      const stopped = `75${RUN}${n}`;
      await db.insert(ad).values({ id: stopped, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, name: "Stara", status: "paused", effectiveStatus: "PAUSED", creative: { format: "image", leadFormId: "3999" } as never, creativeFetchedAt: new Date() });
      await db.insert(adDay).values({ adId: stopped, day: addDays(accountToday, -10), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, spend: "1", impressions: BigInt(1), clicks: BigInt(1) });
      await writeCursor("leads_cursor_native", { polledAt: 0, forms: {}, readAt: { [FORM]: Date.now(), "3999": Date.now() - 5 * 86_400_000 } });
      expect(await run()).toEqual(held("leads_unknown"));
      // Read up to its end before it was deleted: known, for an ad that is off.
      await db.update(adAccount).set({ createdAt: new Date(Date.now() - 20 * 86_400_000) }).where(eq(adAccount.id, ACCOUNT));
      await writeCursor("leads_cursor_native", { polledAt: 0, forms: {}, readAt: { [FORM]: Date.now() }, ended: { "3999": Date.now() - 5 * 86_400_000 } });
      expect(await run()).toEqual(none);
    });
  });

  describe("a raise and the leads", () => {
    const addLeads = (adId: string, count: number, over: object = {}) =>
      db.insert(lead).values(Array.from({ length: count }, (_, i) => ({ metaLeadId: `L${RUN}${n}${adId}${i}`, source: "native" as const, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: SET, adId, createdTime: new Date(), ...over })));

    it("names the leads as the reason of a raise before it reads any budget at Meta", async () => {
      await turnOn(["scale_budget"]);
      const row = await scaleRow({ leads: 0, window: 7 });
      await formRead(null);
      live.campaigns = { status: "broken" };
      const read: string[] = [];
      onRequest = async (_method, id) => void read.push(id);
      expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 0, refused: 1 });
      expect(await errorOf(row.id)).toBe("leads_unknown");
      expect(read).toEqual([]);
    });

    it.each([[0, null], [2, "leads_newer"]])("a new lead speaks for a raise, one fewer than the plan's %i against it", async (before, code) => {
      await turnOn(["scale_budget"]);
      const row = await scaleRow({ leads: before as number, window: 7 });
      await addLeads(OTHER, 1, { receivedAt: new Date() });
      await runAutopilot(ACCOUNT);
      expect(await errorOf(row.id)).toBe(code);
      expect(writes).toHaveLength(code ? 0 : 1);
    });
  });

  it("the team's stop can be said again; a permission counts only for what the member saw, and not without access", async () => {
    await turnOn(["pause_ad"]);
    const no = async () => false;
    expect(await stopAutopilot(memberId)).toEqual({ ok: true });
    expect(await stopAutopilot(memberId)).toEqual({ ok: true });
    const shown = await teamAutopilot();
    expect(shown).toMatchObject({ allowed: false, by: expect.any(String), at: expect.any(Date), on: [{ id: ACCOUNT, actions: ["pause_ad"], maxStepPct: 20, maxChangesPerDay: 5, waits: null }] });

    // Somebody stops it again while the question is open, or turns on another account's: not what was confirmed.
    await new Promise((later) => setTimeout(later, 5));
    await stopAutopilot(memberId);
    expect(await allowAutopilot(memberId, shown.seen)).toEqual({ ok: false, error: "autopilot_changed" });
    const { seen } = await teamAutopilot();
    await turnOn(["pause_ad", "cut_budget"]);
    expect(await allowAutopilot(memberId, seen)).toEqual({ ok: false, error: "autopilot_changed" });
    expect(await allowAutopilot(memberId, (await teamAutopilot()).seen, no)).toEqual({ ok: false, error: "unauthorized" });
    expect(await autopilotAllowed()).toBe(false);

    expect(await allowAutopilot(memberId, (await teamAutopilot()).seen)).toEqual({ ok: true });
    expect(await stopAutopilot(memberId, no)).toEqual({ ok: false, error: "unauthorized" });
    // Off for the account: nothing starts with a permission.
    await saveAutopilot(memberId, ACCOUNT, { enabled: false, actions: ["pause_ad"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 });
    expect(await teamAutopilot()).toMatchObject({ allowed: true, on: [] });
  });

  it("a permission is refused after a change of anything the question showed", async () => {
    await saveGoal(memberId, ACCOUNT, { targetCpl: 40, profit30d: null, closeRate: null, monthlyLeadGoal: null, dailySpendCap: 500, weeklySpendCap: 3000 });
    await turnOn(["pause_ad"]);
    await stopAutopilot(memberId);
    const { seen, on } = await teamAutopilot();
    expect(on).toEqual([{ id: ACCOUNT, name: expect.any(String), currency: "PLN", actions: ["pause_ad"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5, targetCpl: "40.00", dailySpendCap: "500.00", weeklySpendCap: "3000.00", waits: null }]);
    const pilot = (change: Partial<typeof managerAutopilot.$inferInsert>) => () => db.update(managerAutopilot).set(change).where(eq(managerAutopilot.adAccountId, ACCOUNT));
    const goal = (change: Partial<typeof adAccountGoal.$inferInsert>) => () => db.update(adAccountGoal).set(change).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    const account = (change: Partial<typeof adAccount.$inferInsert>) => () => db.update(adAccount).set(change).where(eq(adAccount.id, ACCOUNT));
    const { name, currency, targetCpl, dailySpendCap, weeklySpendCap } = on[0];
    // Each with the way back. A field added to the question needs its line here.
    const changes: Record<Exclude<keyof (typeof on)[number], "id">, [() => Promise<unknown>, () => Promise<unknown>]> = {
      name: [account({ name: "Inna nazwa" }), account({ name })],
      currency: [account({ currency: "EUR" }), account({ currency })],
      actions: [pilot({ actions: ["pause_ad", "scale_budget"] }), pilot({ actions: ["pause_ad"] })],
      maxStepPct: [pilot({ maxStepPct: 30 }), pilot({ maxStepPct: 20 })],
      cooldownDays: [pilot({ cooldownDays: 1 }), pilot({ cooldownDays: 3 })],
      maxChangesPerDay: [pilot({ maxChangesPerDay: 20 }), pilot({ maxChangesPerDay: 5 })],
      targetCpl: [goal({ targetCpl: "400" }), goal({ targetCpl })],
      dailySpendCap: [goal({ dailySpendCap: "50000" }), goal({ dailySpendCap })],
      weeklySpendCap: [goal({ weeklySpendCap: "900000" }), goal({ weeklySpendCap })],
      waits: [pilot({ stoppedOn: planDay().date }), pilot({ stoppedOn: null })],
    };
    for (const [field, [change, back]] of Object.entries(changes)) {
      await change();
      expect(await allowAutopilot(memberId, seen), field).toEqual({ ok: false, error: "autopilot_changed" });
      await back();
    }
    expect(await allowAutopilot(memberId, seen)).toEqual({ ok: true });
  });

  it("names what keeps an account from starting at once: no right to write, a connection that does not work, no cap, its own stop of today", async () => {
    await turnOn(["pause_ad"]);
    const waits = async () => (await teamAutopilot()).on.map((a) => a.waits);
    expect(await waits()).toEqual([null]);
    await db.update(managerAutopilot).set({ stoppedOn: planDay().date }).where(eq(managerAutopilot.adAccountId, ACCOUNT));
    expect(await waits()).toEqual(["today"]);
    await db.update(managerAutopilot).set({ stoppedOn: "2026-01-01" }).where(eq(managerAutopilot.adAccountId, ACCOUNT));
    expect(await waits()).toEqual([null]);
    const [before] = await db.select().from(adAccountGoal).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    await db.update(adAccountGoal).set({ dailySpendCap: null }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    expect(await waits()).toEqual(["goals"]);
    await db.update(adAccountGoal).set(before).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    await db.update(metaConnection).set({ canWrite: false }).where(eq(metaConnection.id, connectionId));
    try {
      expect(await waits()).toEqual(["access"]);
      // Whatever it may do, it has to be connected anew first; through Zernio there is nothing else to say.
      for (const broken of [{ status: "needs_reconnect" as const }, { canWrite: true, status: "needs_reconnect" as const }]) {
        await db.update(metaConnection).set(broken).where(eq(metaConnection.id, connectionId));
        expect(await waits()).toEqual(["connection"]);
      }
      await db.update(adAccount).set({ connectionId: null }).where(eq(adAccount.id, ACCOUNT));
      expect(await waits()).toEqual(["connection"]);
    } finally {
      await db.update(adAccount).set({ connectionId }).where(eq(adAccount.id, ACCOUNT));
      await db.update(metaConnection).set({ canWrite: true, status: "ok" }).where(eq(metaConnection.id, connectionId));
    }
  });

  it("the team's switch, an account's autopilot and its goals change one after the other", async () => {
    await turnOn(["pause_ad"]);
    await stopAutopilot(memberId);
    const { seen } = await teamAutopilot();
    const moment = () => new Promise((later) => setTimeout(later, 200));
    // Asked while the stop is not done yet: it waits for it, and then no longer holds.
    let allowing: ReturnType<typeof allowAutopilot> | undefined;
    await stopAutopilot(memberId, async () => {
      allowing = allowAutopilot(memberId, seen);
      await moment();
      return true;
    });
    expect(await allowing).toEqual({ ok: false, error: "autopilot_changed" });

    // While a permission is being given, nothing it was given for moves.
    const goal = { targetCpl: 40, profit30d: null, closeRate: null, monthlyLeadGoal: null, dailySpendCap: 500, weeklySpendCap: 3000 };
    for (const change of [
      () => saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["cut_budget"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 }),
      () => saveGoal(memberId, ACCOUNT, goal),
      () => saveGoal(memberId, ACCOUNT, { targetCpl: 45 }),
    ]) {
      const done: string[] = [];
      let changing: Promise<unknown> | undefined;
      await allowAutopilot(memberId, "", async () => {
        changing = change().then((result) => done.push(result.ok ? "changed" : result.error));
        await moment();
        done.push("permission");
        return true;
      });
      await changing;
      expect(done).toEqual(["permission", "changed"]);
    }
    await allowAutopilot(memberId, (await teamAutopilot()).seen);

    // All at once: they take their locks in the same order, so none is ended by the database.
    const crowd = await Promise.all(
      Array.from({ length: 6 }, () => [
        saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["pause_ad"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 }),
        saveGoal(memberId, ACCOUNT, goal),
        saveGoal(memberId, ACCOUNT, { targetCpl: 45 }),
        stopAutopilot(memberId),
      ]).flat(),
    );
    expect(crowd.every((result) => result.ok)).toBe(true);
    await allowAutopilot(memberId, (await teamAutopilot()).seen);
  });

  it("new caps from a page that still shows autopilot on do not turn on one that was stopped meanwhile", async () => {
    const policy = { enabled: true, actions: ["pause_ad"], maxStepPct: 10, cooldownDays: 3, maxChangesPerDay: 5 };
    const pilot = async () => (await db.select({ enabled: managerAutopilot.enabled, step: managerAutopilot.maxStepPct }).from(managerAutopilot).where(eq(managerAutopilot.adAccountId, ACCOUNT)))[0];
    await turnOn(["pause_ad"]);
    expect(await saveAutopilot(memberId, ACCOUNT, { ...policy, onlyIfOn: true })).toEqual({ ok: true });
    expect(await pilot()).toEqual({ enabled: true, step: 10 });
    await saveAutopilot(memberId, ACCOUNT, { ...policy, enabled: false });
    expect(await saveAutopilot(memberId, ACCOUNT, { ...policy, maxStepPct: 30, onlyIfOn: true })).toEqual({ ok: false, error: "autopilot_off" });
    expect(await pilot()).toEqual({ enabled: false, step: 10 });
  });

  it("does nothing with the team's switch off or the account's off, and only the actions it was given", async () => {
    await turnOn(["pause_ad"]);
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    await stopAutopilot(memberId);
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 0, stopped: null });
    await allowAutopilot(memberId, (await teamAutopilot()).seen);
    await saveAutopilot(memberId, ACCOUNT, { enabled: false, actions: ["pause_ad"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 });
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 0, stopped: null });
    await turnOn(["pause_ad"]);
    expect((await runAutopilot(ACCOUNT)).applied).toBe(1);
    expect(writes.map((w) => w.id)).toEqual([LOSER]);
    expect(await byKind("cut_budget")).toBeDefined();
  });

  it("respects the cooldown, the daily count, the step, the daily and weekly caps", async () => {
    await turnOn(["scale_budget"], { maxChangesPerDay: 1 });
    // Daily cap: the other budgets (400) + 120 > 500.
    live[`98${RUN}${n}`] = { status: "ACTIVE", daily: 40000 };
    const capped = await scaleRow({ budgetsTotal: 100 });
    expect((await runAutopilot(ACCOUNT)).refused).toBe(1);
    expect((await db.select().from(managerRecommendation).where(eq(managerRecommendation.id, capped.id)))[0]).toMatchObject({ status: "open", errorCode: "daily_cap" });
    delete live[`98${RUN}${n}`];
    await db.delete(managerRecommendation).where(eq(managerRecommendation.id, capped.id));
    // Weekly cap reached: no increase.
    await db.update(adAccountGoal).set({ weeklySpendCap: "100" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    const weekly = await scaleRow();
    await runAutopilot(ACCOUNT);
    expect((await db.select().from(managerRecommendation).where(eq(managerRecommendation.id, weekly.id)))[0].errorCode).toBe("weekly_cap");
    await db.delete(managerRecommendation).where(eq(managerRecommendation.id, weekly.id));
    await db.update(adAccountGoal).set({ weeklySpendCap: "100000" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    expect(writes).toEqual([]);
    // Within the caps: +20 % (100 → 120), then the cooldown and the daily count stop the next one.
    await scaleRow();
    expect((await runAutopilot(ACCOUNT)).applied).toBe(1);
    expect(writes.map((w) => w.body.get("daily_budget"))).toEqual(["12000"]);
    const again = await scaleRow();
    const second = await runAutopilot(ACCOUNT);
    expect(second.stopped).toBe("autopilot_daily_limit");
    expect((await db.select().from(managerRecommendation).where(eq(managerRecommendation.id, again.id)))[0].errorCode).toBe("autopilot_daily_limit");
    await db.update(managerAutopilot).set({ maxChangesPerDay: 5 }).where(eq(managerAutopilot.adAccountId, ACCOUNT));
    await runAutopilot(ACCOUNT);
    expect((await db.select().from(managerRecommendation).where(eq(managerRecommendation.id, again.id)))[0].errorCode).toBe("cooldown");
    expect(writes).toHaveLength(1);
  });

  it("a failed change keeps the row open with its code and stops the account's autopilot for the day", async () => {
    await turnOn(["pause_ad", "cut_budget"]);
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    live[LOSER].status = "WITH_ISSUES";
    delete live[CAMPAIGN];
    const s = await runAutopilot(ACCOUNT);
    expect(s.stopped).not.toBeNull();
    const [pilot] = await db.select().from(managerAutopilot).where(eq(managerAutopilot.adAccountId, ACCOUNT));
    expect(pilot.stoppedOn).toBe(today);
    expect((await open()).some((r) => r.errorCode)).toBe(true);
    expect(writes).toEqual([]);
  });

  it("goals cannot drop the caps while autopilot is on", async () => {
    await turnOn(["pause_ad"]);
    expect(await saveGoal(memberId, ACCOUNT, { targetCpl: 50, profit30d: null, closeRate: null, monthlyLeadGoal: null, dailySpendCap: null, weeklySpendCap: 1000 })).toEqual({ ok: false, error: "autopilot_needs_goals" });
  });

  it("the plan's target-only save changes the target and keeps the caps a colleague set", async () => {
    const [before] = await db.select().from(adAccountGoal).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    expect(await saveGoal(memberId, ACCOUNT, { targetCpl: 42 })).toEqual({ ok: true });
    const [after] = await db.select().from(adAccountGoal).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    expect(Number(after.targetCpl)).toBe(42);
    expect([after.dailySpendCap, after.weeklySpendCap, after.profit30d]).toEqual([before.dailySpendCap, before.weeklySpendCap, before.profit30d]);
    // A target alone must be a positive number.
    expect(await saveGoal(memberId, ACCOUNT, { targetCpl: null })).toEqual({ ok: false, error: "invalid" });
    expect(await saveGoal(memberId, ACCOUNT, { targetCpl: -1 })).toMatchObject({ ok: false });
  });
});

describe("ad_change stays append-only with its actor", () => {
  it("refuses an autopilot row with a member, and changing who asked", async () => {
    const base = { connectionId, source: "native" as const, adAccountId: ACCOUNT, objectType: "ad" as const, objectName: "x", field: "status" as const, before: "active", after: "paused" };
    await expect(db.insert(adChange).values({ ...base, objectId: `1${RUN}`, requestedBy: memberId, actor: "autopilot", idempotencyKey: randomUUID() })).rejects.toThrow();
    const [row] = await db.insert(adChange).values({ ...base, objectId: `2${RUN}`, requestedBy: null, actor: "autopilot", idempotencyKey: randomUUID() }).returning();
    await expect(db.update(adChange).set({ state: "failed", errorCode: "x", actor: "member", requestedBy: memberId }).where(eq(adChange.id, row.id))).rejects.toThrow();
    await db.update(adChange).set({ state: "failed", errorCode: "test" }).where(eq(adChange.id, row.id));
  });
});

describe("aiJson with OpenRouter", () => {
  const configure = async (budgetUsd: number) => {
    const value = JSON.stringify({ key: encryptSecret("sk-or-v1-test-0000", "app_setting:openrouter:key"), last4: "0000", sttModel: "a/b", llmModel: "a/c", budgetUsd });
    await db.insert(appSetting).values([
      { name: "openrouter", value },
      { name: "ai_text", value: JSON.stringify({ provider: "openrouter", model: "google/gemini-3.8-flash" }) },
    ]);
  };
  const input = { purpose: "manager" as const, system: "s", user: "u", schema: explanationSchema, memberId: null, maxTokens: 100 };

  it("reserves under its own budget and settles what OpenRouter charged, repairing once", async () => {
    await configure(10);
    const answers = ["not json", JSON.stringify({ focus: "f", items: [] })];
    const call = vi.fn(async () => ({ ok: true as const, value: { text: answers.shift() as string, cost: 0.003 } }));
    const result = await aiJson(input, { call });
    expect(result).toMatchObject({ ok: true, provider: "openrouter", model: "google/gemini-3.8-flash", costUsd: 0.006 });
    expect(call).toHaveBeenCalledTimes(2);
    const [row] = await db.select().from(generationCost).where(eq(generationCost.provider, "openrouter")).orderBy(sql`created_at desc`).limit(1);
    expect(row).toMatchObject({ kind: "manager", cost: "0.006000" });
  });

  it.each<[string, object, number | null]>([
    ["refused by the provider", { code: "openrouter_balance", free: true }, 0],
    ["charged for an answer without text", { code: "openrouter_invalid_response", cost: 0.02 }, 0.02],
    ["lost on the way", { code: "openrouter_timeout" }, null],
  ])("a call %s costs what is known, else its ceiling", async (_name, error, expected) => {
    await configure(10);
    expect(await aiJson(input, { call: async () => ({ ok: false, error: error as { code: string } }) })).toMatchObject({ ok: false });
    const [row] = await db.select().from(generationCost).where(eq(generationCost.provider, "openrouter")).orderBy(sql`created_at desc`).limit(1);
    if (expected === null) expect(Number(row.cost)).toBeGreaterThan(0);
    else expect(Number(row.cost)).toBe(expected);
  });

  it("stops at the budget: budget_reached, nothing asked", async () => {
    await configure(0);
    const call = vi.fn();
    expect(await aiJson(input, { call })).toEqual({ ok: false, error: "budget_reached" });
    expect(call).not.toHaveBeenCalled();
  });
});

describe("digest", () => {
  beforeEach(() => spentElsewhere());

  it("counts open recommendations per account and lists the autopilot's changes of the period", async () => {
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["pause_ad"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 });
    await runAutopilot(ACCOUNT);
    const d = await managerDigest({ since: addDays(today, -1), until: today }, "Europe/Warsaw");
    expect(d.accounts).toEqual([{ name: NAME, counts: { cut_budget: 1, new_test: 1 } }]);
    expect(d.autopilot.filter((c) => c.account === NAME)).toEqual([{ account: NAME, name: "Reklama", field: "status", before: "active", after: "paused", currency: null }]);
  });
});

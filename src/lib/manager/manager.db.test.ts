import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, ad, adAccount, adAccountGoal, adChange, adDay, appSetting, campaign, generationCost, managerAutopilot, managerRecommendation, managerRun, metaConnection, notification } from "@/db/schema";
import { previewChange } from "@/lib/ad-changes";
import { aiJson } from "@/lib/ai-text";
import { db } from "@/lib/db";
import { managerDigest } from "@/lib/digest";
import { runAutopilot } from "@/lib/manager/autopilot";
import { explanationSchema, type Proposed, type Snapshot } from "@/lib/manager/engine";
import { runPlan } from "@/lib/manager/plan";
import { planDay, saveAutopilot, saveGoal, setAutopilotAllowed } from "@/lib/manager/settings";
import { applyRecommendation, dismissRecommendation } from "@/lib/manager/view";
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
let NAME: string;
const appSecret = "0123456789abcdef0123456789abcdef";
const token = `EAAB${randomBytes(16).toString("hex")}`;
let memberId: string;
let connectionId: string;

let live: Record<string, { status: string; daily?: number }>;
let writes: { id: string; body: URLSearchParams }[];
// A test's hook into Meta's side: runs before each request is answered (changes a setting mid-run).
let onRequest: ((method: string, id: string) => Promise<void>) | null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function clean() {
  await db.execute(sql`delete from manager_recommendation; delete from manager_run; delete from manager_test; delete from ad_account_goal; delete from manager_autopilot;
    delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection;
    delete from app_setting where name in ('ai_text', 'manager_rules', 'manager_autopilot_global', 'openrouter', 'runware', 'change_notifications')`);
  await db.delete(notification).where(eq(notification.kind, "ad_change"));
}

const { date: today } = planDay();
const accountToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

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
  await db.execute(sql`delete from manager_recommendation; delete from manager_run; delete from manager_autopilot; delete from ad_account_goal; delete from ad_day; delete from ad; delete from campaign; delete from ad_account;
    delete from app_setting where name in ('ai_text', 'manager_rules', 'manager_autopilot_global', 'openrouter')`);
  n++;
  ACCOUNT = `4${RUN}${n}`;
  CAMPAIGN = `9${RUN}${n}`;
  LOSER = `71${RUN}${n}`;
  OTHER = `72${RUN}${n}`;
  NAME = `Konto menedżera ${RUN}${n}`;
  await db.insert(adAccount).values({ id: ACCOUNT, name: NAME, status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId });
  await db.insert(campaign).values({ id: CAMPAIGN, adAccountId: ACCOUNT, name: "Kampania", status: "active", dailyBudget: "100.00" });
  await db.insert(ad).values([
    { id: LOSER, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: "84101", name: "Przegrywa", status: "active" },
    { id: OTHER, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: "84101", name: "Druga", status: "active" },
  ]);
  // Three days of 40 PLN without a lead for the loser (120 ≥ 2 × 50), 30 for the other (90): the campaign spent 210 in
  // 7 days without a lead (≥ 3 × 50: cut).
  await db.insert(adDay).values(
    [0, -1, -2].flatMap((d) => [
      { adId: LOSER, day: addDays(accountToday, d), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: "84101", spend: "40", impressions: BigInt(1000), clicks: BigInt(20) },
      { adId: OTHER, day: addDays(accountToday, d), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: "84101", spend: "30", impressions: BigInt(1000), clicks: BigInt(20) },
    ]),
  );
  await db.insert(adAccountGoal).values({ adAccountId: ACCOUNT, targetCpl: "50", dailySpendCap: "500", weeklySpendCap: "100000", updatedById: memberId });
  live = { [CAMPAIGN]: { status: "ACTIVE", daily: 10000 }, [LOSER]: { status: "ACTIVE" }, [OTHER]: { status: "ACTIVE" } };
  writes = [];
  onRequest = null;
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    const id = url.pathname.split("/").at(-1) as string;
    await onRequest?.(init.method ?? "GET", id);
    if (init.method === "POST") {
      const body = new URLSearchParams(String(init.body));
      writes.push({ id, body });
      if (body.get("status")) live[id].status = body.get("status") as string;
      if (body.get("daily_budget")) live[id].daily = Number(body.get("daily_budget"));
      return json({ success: true });
    }
    const o = live[id];
    if (!o) return json({ error: { code: 100, message: "x" } }, 400);
    return json({ id, name: id === CAMPAIGN ? "Kampania" : "Reklama", account_id: ACCOUNT, campaign_id: CAMPAIGN, status: o.status, effective_status: o.status, ...(o.daily !== undefined && { daily_budget: String(o.daily), lifetime_budget: "0" }), adsets: { data: [] } });
  });
});

afterEach(() => vi.unstubAllGlobals());

afterAll(async () => {
  await clean();
  await db.$client.end();
});

const open = () => db.select().from(managerRecommendation).where(and(eq(managerRecommendation.adAccountId, ACCOUNT), eq(managerRecommendation.status, "open")));
const byKind = async (kind: string) => (await open()).find((r) => r.kind === kind);

describe("runPlan", () => {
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

  it("refuses a request for another object than the recommendation's", async () => {
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    const row = await byKind("pause_ad");
    expect(await applyRecommendation(memberId, row?.id as string, { key: randomUUID(), type: "ad", id: OTHER, field: "status", before: "active", after: "paused" })).toEqual({ ok: false, error: "invalid" });
  });
});

describe("autopilot", () => {
  const turnOn = async (actions: string[], extra = {}) =>
    expect(await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions, maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5, ...extra })).toEqual({ ok: true });
  const scaleRow = async (snapshot: Partial<Snapshot> = {}, objectId = CAMPAIGN, priority = 1) => {
    const proposed: Proposed = { type: "budget", objectType: "campaign", before: 100, after: 120 };
    const [row] = await db
      .insert(managerRecommendation)
      .values({ adAccountId: ACCOUNT, planDate: today, kind: "scale_budget", level: "campaign", objectId, objectName: "Kampania", snapshot: { currency: "PLN", target: 50, budgetBefore: 100, budgetsTotal: 100, reasons: ["cpl_low"], writable: true, ...snapshot }, proposed, priority })
      .returning();
    return row;
  };
  /** Two campaigns of PLN 100.00 a day, each with a scale row computed when both were 100 (total 200). */
  const twoScaleRows = async () => {
    const second = `99${RUN}${n}`;
    await db.insert(campaign).values({ id: second, adAccountId: ACCOUNT, name: "Kampania 2", status: "active", dailyBudget: "100.00" });
    live[second] = { status: "ACTIVE", daily: 10000 };
    const rows = [await scaleRow({ budgetsTotal: 200 }), await scaleRow({ budgetsTotal: 200 }, second, 2)];
    return { second, rows };
  };
  const errorOf = async (id: string) => (await db.select().from(managerRecommendation).where(eq(managerRecommendation.id, id)))[0].errorCode;

  it("counts increases made since the plan (this run included) against the daily cap", async () => {
    await turnOn(["scale_budget"]);
    await db.update(adAccountGoal).set({ dailySpendCap: "220" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    const { rows } = await twoScaleRows();
    expect(await runAutopilot(ACCOUNT)).toMatchObject({ applied: 1, refused: 1 });
    // 120 + 100 = 220: the second has no room left, though the plan saw 100 + 100.
    expect(writes.map((w) => [w.id, w.body.get("daily_budget")])).toEqual([[CAMPAIGN, "12000"]]);
    expect(await errorOf(rows[1].id)).toBe("daily_cap");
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
      if (method !== "POST" && id === CAMPAIGN && ++reads === 2) await setAutopilotAllowed(memberId, false);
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

  it("does nothing with the team's switch off or the account's off, and only the actions it was given", async () => {
    await turnOn(["pause_ad"]);
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    await setAutopilotAllowed(memberId, false);
    expect(await runAutopilot(ACCOUNT)).toEqual({ applied: 0, refused: 0, stopped: null });
    await setAutopilotAllowed(memberId, true);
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
    const capped = await scaleRow({ budgetsTotal: 500 });
    expect((await runAutopilot(ACCOUNT)).refused).toBe(1);
    expect((await db.select().from(managerRecommendation).where(eq(managerRecommendation.id, capped.id)))[0]).toMatchObject({ status: "open", errorCode: "daily_cap" });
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

  it("stops at the budget: budget_reached, nothing asked", async () => {
    await configure(0);
    const call = vi.fn();
    expect(await aiJson(input, { call })).toEqual({ ok: false, error: "budget_reached" });
    expect(call).not.toHaveBeenCalled();
  });
});

describe("digest", () => {
  it("counts open recommendations per account and lists the autopilot's changes of the period", async () => {
    await runPlan(ACCOUNT, { ai: false, memberId: null });
    await saveAutopilot(memberId, ACCOUNT, { enabled: true, actions: ["pause_ad"], maxStepPct: 20, cooldownDays: 3, maxChangesPerDay: 5 });
    await runAutopilot(ACCOUNT);
    const d = await managerDigest({ since: addDays(today, -1), until: today }, "Europe/Warsaw");
    expect(d.accounts).toEqual([{ name: NAME, counts: { cut_budget: 1, new_test: 1 } }]);
    expect(d.autopilot.filter((c) => c.account === NAME)).toEqual([{ account: NAME, name: "Reklama", field: "status", before: "active", after: "paused", currency: null }]);
  });
});

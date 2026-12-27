import { createHash } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, ad, adAccount, adAccountGoal, appSetting, AUTOPILOT_ACTIONS, managerAutopilot, managerRecommendation, managerTest, metaConnection, TEST_VARIABLES, user } from "@/db/schema";
import { accessFor, changeAccess } from "@/lib/ad-changes";
import { db } from "@/lib/db";
import { readSetting, writeSetting } from "@/lib/lead-alerts";
import { DEFAULT_MANAGER_RULES, DISMISSED_DAYS, type ManagerRules, managerRulesSchema } from "@/lib/manager/engine";
import { addDays, localTime } from "@/lib/report-period";
import { actorIsActive, type Allowed, type Result, type Tx } from "@/lib/team";

// Feature 019: what members set for the AI manager (goals, thresholds, autopilot, the test log). Every change is one
// transaction with its `account_event`.

export const MANAGER_TIME_ZONE = "Europe/Warsaw";
/** The plan's date and the week's Monday: Europe/Warsaw, for the whole team. */
export function planDay(now = new Date()) {
  const { date, weekday } = localTime(now, MANAGER_TIME_ZONE);
  return { date, monday: addDays(date, -(weekday - 1)) };
}

/** Proposals a member dismissed within `DISMISSED_DAYS`: they hold for the plan and for autopilot. */
export const dismissedLately = (now: Date) => and(eq(managerRecommendation.status, "dismissed"), gt(managerRecommendation.decidedAt, new Date(now.getTime() - DISMISSED_DAYS * 86_400_000)));

/** Without the cuts kept for autopilot alone (`Snapshot.covered`). */
export const shownToMembers = sql`not jsonb_exists(${managerRecommendation.snapshot}, 'covered')`;

const isAccountId = (id: unknown): id is string => typeof id === "string" && /^\d{1,32}$/.test(id);
const invalid = { ok: false, error: "invalid" } as const;

export async function trackedAccount(id: unknown) {
  if (!isAccountId(id)) return null;
  const [row] = await db.select({ id: adAccount.id, name: adAccount.name }).from(adAccount).where(and(eq(adAccount.id, id), eq(adAccount.tracked, true)));
  return row ?? null;
}

// ---- Rules

export async function managerRules(): Promise<ManagerRules> {
  return (await readSetting("manager_rules", managerRulesSchema)) ?? DEFAULT_MANAGER_RULES;
}

export async function saveManagerRules(memberId: string, input: unknown): Promise<Result> {
  const parsed = managerRulesSchema.safeParse(input);
  if (!parsed.success) return invalid;
  await db.transaction(async (tx) => {
    await writeSetting(tx, "manager_rules", parsed.data, memberId);
    await tx.insert(accountEvent).values({ type: "manager_rules_set", actorId: memberId, detail: `step ${parsed.data.stepPct}%` });
  });
  return { ok: true };
}

/** Taken first by everything that changes what a permission for the whole team would start: the switch, an account's autopilot and its goals. */
const lockTeamAutopilot = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('manager_autopilot_global'))`);

// ---- Goals

const money = z.number().positive().max(1e9).nullable();
export const goalInput = z.object({
  targetCpl: money,
  profit30d: money,
  closeRate: z.number().min(0.01).max(100).nullable(),
  monthlyLeadGoal: z.number().int().min(1).max(1_000_000).nullable(),
  dailySpendCap: money,
  weeklySpendCap: money,
});
const decimal = (v: number | null) => (v === null ? null : String(v));
// The plan's inline form changes the target alone, so a colleague's newer caps are never written back stale.
const targetOnly = z.object({ targetCpl: money.unwrap() }).strict();

export async function saveGoal(memberId: string, accountId: unknown, input: unknown): Promise<Result> {
  const account = await trackedAccount(accountId);
  const only = targetOnly.safeParse(input);
  if (account && only.success)
    return db.transaction(async (tx) => {
      await lockTeamAutopilot(tx);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`manager_autopilot:${account.id}`}))`);
      const values = { targetCpl: decimal(only.data.targetCpl), updatedById: memberId, updatedAt: new Date() };
      await tx.insert(adAccountGoal).values({ adAccountId: account.id, ...values }).onConflictDoUpdate({ target: adAccountGoal.adAccountId, set: values });
      await tx.insert(accountEvent).values({ type: "goal_set", actorId: memberId, detail: `${account.name.slice(0, 80)} · CPL ${only.data.targetCpl}` });
      return { ok: true };
    });
  const parsed = goalInput.safeParse(input);
  if (!account || !parsed.success) return invalid;
  const g = parsed.data;
  const values = {
    targetCpl: decimal(g.targetCpl),
    profit30d: decimal(g.profit30d),
    closeRate: decimal(g.closeRate),
    monthlyLeadGoal: g.monthlyLeadGoal,
    dailySpendCap: decimal(g.dailySpendCap),
    weeklySpendCap: decimal(g.weeklySpendCap),
    updatedById: memberId,
    updatedAt: new Date(),
  };
  return db.transaction(async (tx) => {
    await lockTeamAutopilot(tx);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`manager_autopilot:${account.id}`}))`);
    const [pilot] = await tx.select({ enabled: managerAutopilot.enabled }).from(managerAutopilot).where(eq(managerAutopilot.adAccountId, account.id));
    // Autopilot never runs without its caps.
    if (pilot?.enabled && (g.targetCpl === null || g.dailySpendCap === null || g.weeklySpendCap === null)) return { ok: false, error: "autopilot_needs_goals" };
    await tx.insert(adAccountGoal).values({ adAccountId: account.id, ...values }).onConflictDoUpdate({ target: adAccountGoal.adAccountId, set: values });
    await tx.insert(accountEvent).values({ type: "goal_set", actorId: memberId, detail: `${account.name.slice(0, 80)} · CPL ${g.targetCpl ?? "—"}` });
    return { ok: true };
  });
}

// ---- Autopilot

export const autopilotInput = z.object({
  enabled: z.boolean(),
  actions: z.array(z.enum(AUTOPILOT_ACTIONS)).max(3).transform((v) => [...new Set(v)]),
  maxStepPct: z.number().int().min(5).max(30),
  cooldownDays: z.number().int().min(1).max(14),
  maxChangesPerDay: z.number().int().min(1).max(20),
  /** Other actions and caps for an autopilot that is on: they never turn on one that was stopped meanwhile. */
  onlyIfOn: z.boolean().default(false),
});

export async function saveAutopilot(memberId: string, accountId: unknown, input: unknown, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result> {
  const account = await trackedAccount(accountId);
  const parsed = autopilotInput.safeParse(input);
  if (!account || !parsed.success) return invalid;
  const { onlyIfOn, ...p } = parsed.data;
  if (p.enabled) {
    if (!p.actions.length) return invalid;
    if ((await accessFor(account.id)) !== "ok") return { ok: false, error: "no_write_permission" };
  }
  return db.transaction(async (tx) => {
    await lockTeamAutopilot(tx);
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`manager_autopilot:${account.id}`}))`);
    const [goal] = await tx.select().from(adAccountGoal).where(eq(adAccountGoal.adAccountId, account.id));
    if (p.enabled && (!goal?.targetCpl || !goal.dailySpendCap || !goal.weeklySpendCap)) return { ok: false, error: "autopilot_needs_goals" };
    const [before] = await tx.select({ enabled: managerAutopilot.enabled }).from(managerAutopilot).where(eq(managerAutopilot.adAccountId, account.id)).for("update");
    const turnedOn = p.enabled && !before?.enabled;
    if (turnedOn && onlyIfOn) return { ok: false, error: "autopilot_off" };
    const values = {
      ...p,
      ...(turnedOn && { enabledById: memberId, enabledAt: new Date(), stoppedOn: null, stopReason: null }),
      updatedAt: new Date(),
    };
    await tx.insert(managerAutopilot).values({ adAccountId: account.id, ...values }).onConflictDoUpdate({ target: managerAutopilot.adAccountId, set: values });
    const type = turnedOn ? "autopilot_on" : !p.enabled && before?.enabled ? "autopilot_off" : "autopilot_changed";
    await tx.insert(accountEvent).values({
      type,
      actorId: memberId,
      detail: `${account.name.slice(0, 80)} · ${p.actions.join(",") || "—"} · step ${p.maxStepPct}% · cooldown ${p.cooldownDays} d · ${p.maxChangesPerDay}/day`,
    });
    return { ok: true };
  });
}

const globalStored = z.object({ enabled: z.boolean() });

/** The team's switch over every autopilot (default on: allowed). */
export async function autopilotAllowed(conn: Tx | typeof db = db) {
  return (await readSetting("manager_autopilot_global", globalStored, conn))?.enabled ?? true;
}

/** The team's switch as a member sees it: who set it last, the accounts whose autopilot is on with its limits (`waits`: why one would not start at once), and `seen`, which stands for all of it: what the question shows is taken from `on`, and so is what is confirmed. */
export async function teamAutopilot(conn: Tx | typeof db = db) {
  const [last] = await conn.select({ at: appSetting.updatedAt, by: user.name }).from(appSetting).leftJoin(user, eq(user.id, appSetting.updatedById)).where(eq(appSetting.name, "manager_autopilot_global"));
  const rows = await conn
    .select({
      account: { id: adAccount.id, name: adAccount.name, currency: adAccount.currency },
      limits: { actions: managerAutopilot.actions, maxStepPct: managerAutopilot.maxStepPct, cooldownDays: managerAutopilot.cooldownDays, maxChangesPerDay: managerAutopilot.maxChangesPerDay },
      goal: { targetCpl: adAccountGoal.targetCpl, dailySpendCap: adAccountGoal.dailySpendCap, weeklySpendCap: adAccountGoal.weeklySpendCap },
      connection: { kind: metaConnection.kind, status: metaConnection.status, canWrite: metaConnection.canWrite },
      stoppedOn: managerAutopilot.stoppedOn,
    })
    .from(managerAutopilot)
    .innerJoin(adAccount, and(eq(adAccount.id, managerAutopilot.adAccountId), eq(adAccount.tracked, true)))
    .leftJoin(adAccountGoal, eq(adAccountGoal.adAccountId, adAccount.id))
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(managerAutopilot.enabled, true))
    .orderBy(adAccount.name, adAccount.id);
  const today = planDay().date;
  const on = rows.map(({ account, limits, goal, connection, stoppedOn }) => {
    const { targetCpl = null, dailySpendCap = null, weeklySpendCap = null } = goal ?? {};
    const access = changeAccess(connection ?? { kind: null, status: null, canWrite: null });
    const waits = access === "unavailable" ? ("connection" as const) : access === "read_only" ? ("access" as const) : !targetCpl || !dailySpendCap || !weeklySpendCap ? ("goals" as const) : stoppedOn === today ? ("today" as const) : null;
    return { ...account, ...limits, targetCpl, dailySpendCap, weeklySpendCap, waits };
  });
  const seen = createHash("sha256").update(JSON.stringify([last?.at.getTime(), on])).digest("hex");
  return { allowed: await autopilotAllowed(conn), by: last?.by ?? null, at: last?.at ?? null, on, seen };
}
export type TeamAutopilot = Awaited<ReturnType<typeof teamAutopilot>>;

async function setTeamAutopilot(tx: Tx, memberId: string, enabled: boolean): Promise<Result> {
  await writeSetting(tx, "manager_autopilot_global", { enabled }, memberId);
  await tx.insert(accountEvent).values({ type: enabled ? "autopilot_on" : "autopilot_off", actorId: memberId, detail: "team" });
  return { ok: true };
}

/** Stops every autopilot. Said again it stops again: a permission somebody is about to confirm no longer counts. */
export async function stopAutopilot(memberId: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result> {
  return db.transaction(async (tx) => {
    await lockTeamAutopilot(tx);
    return (await allowed(tx)) ? setTeamAutopilot(tx, memberId, false) : { ok: false, error: "unauthorized" };
  });
}

/** Allows autopilot again, only while everything still stands as the member saw it (`seen` of `teamAutopilot`). */
export async function allowAutopilot(memberId: string, seen: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result> {
  return db.transaction(async (tx) => {
    await lockTeamAutopilot(tx);
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const now = await teamAutopilot(tx);
    if (now.allowed) return { ok: true };
    return now.seen === seen ? setTeamAutopilot(tx, memberId, true) : { ok: false, error: "autopilot_changed" };
  });
}

// ---- Test log

export const testInput = z.object({
  accountId: z.string().regex(/^\d{1,32}$/),
  variable: z.enum(TEST_VARIABLES),
  hypothesis: z.string().trim().min(1).max(500),
  adAId: z.string().regex(/^\d{1,32}$/),
  adBId: z.string().regex(/^\d{1,32}$/),
  days: z.number().int().min(1).max(60).default(7),
});

export async function createTest(memberId: string, input: unknown, now = new Date()): Promise<Result<{ id: string }>> {
  const parsed = testInput.safeParse(input);
  if (!parsed.success || parsed.data.adAId === parsed.data.adBId) return invalid;
  const t = parsed.data;
  if (!(await trackedAccount(t.accountId))) return invalid;
  const ads = await db.select({ id: ad.id }).from(ad).where(and(eq(ad.adAccountId, t.accountId), sql`${ad.id} in (${t.adAId}, ${t.adBId})`));
  if (ads.length !== 2) return { ok: false, error: "not_found" };
  const { date } = planDay(now);
  const [row] = await db
    .insert(managerTest)
    .values({ adAccountId: t.accountId, variable: t.variable, hypothesis: t.hypothesis, adAId: t.adAId, adBId: t.adBId, startedOn: date, endsOn: addDays(date, t.days), createdById: memberId })
    .returning({ id: managerTest.id });
  return { ok: true, id: row.id };
}

const decision = z.object({ id: z.uuid(), status: z.enum(["won_a", "won_b", "no_winner", "stopped"]), note: z.string().trim().max(500).optional() });

export async function decideTest(memberId: string, input: unknown): Promise<Result> {
  const parsed = decision.safeParse(input);
  if (!parsed.success) return invalid;
  const { id, status, note } = parsed.data;
  const [row] = await db
    .update(managerTest)
    .set({ status, note: note || null, decidedById: memberId, decidedAt: new Date() })
    .where(and(eq(managerTest.id, id), eq(managerTest.status, "running")))
    .returning({ id: managerTest.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

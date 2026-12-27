import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, expect, it } from "vitest";
import { accountEvent, adAccount, adDay, alert, alertRule, campaign, campaignGoal, lead } from "@/db/schema";
import { deleteRule, evaluateAlerts, listRules, saveRule, switchRuleOff } from "@/lib/alerts";
import { campaignGoalForm, campaignGoalOf, saveCampaignGoal } from "@/lib/campaign-goal";
import { db } from "@/lib/db";
import { createMember } from "@/lib/team";

// Feature 025. These tests own the ads, lead and alert tables.
const tag = randomBytes(4).toString("hex");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
const input = { customerValue: 5000, marketingPct: 20, closeRate: 10, notify: true };
let member: string;

const clean = () => db.execute(sql`delete from alert; delete from alert_rule; delete from notification; delete from lead_event; delete from lead; delete from ad_day; delete from ad; delete from campaign; delete from ad_account`);
const rules = () => db.select().from(alertRule);

beforeEach(async () => {
  await clean();
  if (!member) {
    const made = await createMember(`goal.${tag}@db-test.example`, "Goal", "db-test-password-1234");
    if (!made.ok) throw new Error(made.error);
    member = made.userId;
  }
  await db.insert(adAccount).values([
    { id: "2501", name: "Konto", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, storedSince: "2020-01-01", lastSyncedAt: new Date() },
    { id: "2502", name: "Nieśledzone", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: false },
  ]);
  await db.insert(campaign).values([
    { id: "251", adAccountId: "2501", name: "Zima", status: "active" },
    { id: "252", adAccountId: "2501", name: "Lato", status: "active" },
    { id: "259", adAccountId: "2502", name: "Obca", status: "active" },
  ]);
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

it("keeps the three numbers, their product and an event; changes and removes them", async () => {
  expect(await saveCampaignGoal(member, "251", input)).toEqual({ ok: true });
  expect(await campaignGoalOf("251")).toEqual({ ...input, maxCpl: 100, at: expect.any(Number), rule: { id: expect.any(String), at: expect.any(Number), alerts: 0 } });
  expect(await saveCampaignGoal(member, "251", { ...input, closeRate: 5 })).toEqual({ ok: true });
  expect(await campaignGoalOf("251")).toMatchObject({ closeRate: 5, maxCpl: 50 });
  expect(await saveCampaignGoal(member, "251", null)).toEqual({ ok: true });
  expect(await campaignGoalOf("251")).toBeNull();
  const events = await db.select({ detail: accountEvent.detail }).from(accountEvent).where(sql`${accountEvent.type} = 'campaign_goal_set' and ${accountEvent.actorId} = ${member}`).orderBy(accountEvent.createdAt);
  expect(events.map((e) => e.detail)).toEqual(["Zima · max CPL 100", "Zima · max CPL 50", "Zima · max CPL —"]);
});

it("refuses numbers that make no limit, and campaigns that are not of a tracked account", async () => {
  for (const wrong of [{ customerValue: 0 }, { customerValue: -5 }, { marketingPct: 0 }, { marketingPct: 101 }, { closeRate: 100.5 }, { closeRate: NaN }, { customerValue: "5000" }, { customerValue: 1, marketingPct: 0.01, closeRate: 0.01 }])
    expect(await saveCampaignGoal(member, "251", { ...input, ...wrong }), JSON.stringify(wrong)).toEqual({ ok: false, error: "invalid" });
  for (const id of ["259", "404", "x' or 1=1", null]) {
    expect(await saveCampaignGoal(member, id, input)).toEqual({ ok: false, error: "not_found" });
    expect(await campaignGoalForm(id)).toEqual({ ok: false, error: "not_found" });
  }
  expect(await db.select().from(campaignGoal)).toEqual([]);
  expect(await rules()).toEqual([]);
});

it("keeps one alert rule in step with the limit, and leaves alone one a member made into something else", async () => {
  await saveCampaignGoal(member, "251", input);
  const [rule] = await rules();
  expect(rule).toMatchObject({ kind: "cpl_above", scopeAccountId: "2501", scopeCampaignId: "251", threshold: "100.0000", windowDays: 7, active: true });
  // A member's own channels stay.
  await db.update(alertRule).set({ channels: ["email"], windowDays: 3 });
  await saveCampaignGoal(member, "251", { ...input, closeRate: 5 });
  expect(await rules()).toMatchObject([{ id: rule.id, threshold: "50.0000", channels: ["email"], windowDays: 3 }]);
  await saveCampaignGoal(member, "251", { ...input, notify: false });
  expect(await rules()).toMatchObject([{ id: rule.id, threshold: "100.0000", active: false }]);
  expect(await campaignGoalOf("251")).toMatchObject({ maxCpl: 100, notify: false });
  await saveCampaignGoal(member, "251", input);
  expect(await rules()).toMatchObject([{ id: rule.id, channels: ["email"], active: true }]);
  await saveCampaignGoal(member, "251", null);
  expect(await rules()).toEqual([]);

  for (const own of [{ kind: "frequency_above" as const, threshold: "3.0000" }, { threshold: "80.0000" }, { scopeCampaignId: "252" }]) {
    await saveCampaignGoal(member, "251", input);
    await db.update(alertRule).set(own);
    expect(await campaignGoalOf("251"), JSON.stringify(own)).toMatchObject({ notify: false });
    await saveCampaignGoal(member, "251", { ...input, closeRate: 5, notify: false });
    await saveCampaignGoal(member, "251", null);
    expect(await rules(), JSON.stringify(own)).toMatchObject([own]);
    await db.delete(alertRule);
  }
});

it("leaves a rule a member made by hand as the only one, and never changes or deletes it", async () => {
  const byHand = (more = {}) => saveRule(member, null, { kind: "cpl_above", scope: "campaign:251", threshold: 100, windowDays: 7, channels: ["slack", "email"], active: true, ...more });
  expect(await byHand()).toEqual({ ok: true });
  const [theirs] = await rules();
  await saveCampaignGoal(member, "251", input);
  expect(await rules()).toEqual([theirs]);
  // The team hears, and it is said from where.
  expect(await campaignGoalForm("251")).toMatchObject({ goal: { notify: false }, byHand: [100] });
  await saveCampaignGoal(member, "251", { ...input, notify: false });
  await saveCampaignGoal(member, "251", null);
  expect(await rules()).toEqual([theirs]);

  // Another limit has a rule of its own, which is off while it would say the same as theirs.
  await saveCampaignGoal(member, "251", { ...input, closeRate: 5 });
  expect((await rules()).map((r) => r.threshold).sort()).toEqual(["100.0000", "50.0000"]);
  expect(await campaignGoalForm("251")).toMatchObject({ goal: { maxCpl: 50, notify: true }, byHand: [100] });
  await saveCampaignGoal(member, "251", input);
  expect((await rules()).filter((r) => r.active)).toEqual([theirs]);
  await saveCampaignGoal(member, "251", null);
  expect(await rules()).toEqual([theirs]);

  // Without theirs the maximum has its own again; one that tells other people is no replacement.
  await deleteRule(member, theirs.id);
  await byHand({ channels: ["email"] });
  await saveCampaignGoal(member, "251", input);
  expect(await rules()).toHaveLength(2);
  expect(await campaignGoalForm("251")).toMatchObject({ goal: { notify: true }, byHand: [] });
});

const standard = { kind: "cpl_above" as const, scopeAccountId: "2501", scopeCampaignId: "251", threshold: "100.0000", windowDays: 7, channels: ["email" as const, "slack" as const] };
const changed = { channels: ["email" as const], windowDays: 3 };

it("does not give way to a rule that is not the standard one, even when its own was changed into the same", async () => {
  await saveCampaignGoal(member, "251", { ...input, closeRate: 5 });
  const [own] = await db.update(alertRule).set(changed).returning();
  await db.insert(alertRule).values({ ...standard, ...changed });
  await saveCampaignGoal(member, "251", input);
  expect(await db.select().from(alertRule).where(eq(alertRule.id, own.id))).toMatchObject([{ ...changed, threshold: "100.0000", active: true }]);
  // So the dialog says that the team hears.
  expect(await campaignGoalForm("251")).toMatchObject({ goal: { notify: true }, byHand: [] });
});

it("never switches its own changed rule on beside a standard one made by hand", async () => {
  await saveCampaignGoal(member, "251", input);
  const [{ id }] = await db.update(alertRule).set({ ...changed, active: false }).returning();
  const own = async () => (await db.select().from(alertRule).where(eq(alertRule.id, id)))[0];
  await db.insert(alertRule).values(standard);
  await saveCampaignGoal(member, "251", input);
  expect(await own()).toMatchObject({ ...changed, active: false });
  // One that is on stays on until it is unticked.
  await db.update(alertRule).set({ active: true }).where(eq(alertRule.id, id));
  await saveCampaignGoal(member, "251", input);
  expect(await own()).toMatchObject({ ...changed, active: true });
  await saveCampaignGoal(member, "251", { ...input, notify: false });
  expect(await own()).toMatchObject({ ...changed, active: false });
});

it("tells of a standard one made by hand also while its own is on, and leaves only that one on", async () => {
  await saveCampaignGoal(member, "251", input);
  const [theirs] = await db.insert(alertRule).values(standard).returning();
  expect(await campaignGoalForm("251")).toMatchObject({ goal: { notify: true }, byHand: [100] });
  await saveCampaignGoal(member, "251", input);
  expect((await rules()).filter((r) => r.active)).toEqual([theirs]);
});

it("keeps the alerts of its own rule while a standard one made by hand watches, and switches it on again after", async () => {
  await saveCampaignGoal(member, "251", { ...input, closeRate: 5 });
  const [{ id }] = await rules();
  const own = async () => (await db.select().from(alertRule).where(eq(alertRule.id, id)))[0];
  await db.insert(alert).values({ ruleId: id, subjectType: "campaign", subjectId: "251", value: "70", threshold: "50", resolvedAt: new Date() });
  const [theirs] = await db.insert(alertRule).values(standard).returning();
  await saveCampaignGoal(member, "251", input);
  expect(await own()).toMatchObject({ threshold: "100.0000", active: false });
  expect(await db.select().from(alert)).toMatchObject([{ ruleId: id }]);
  // What the dialog ticks and locks: theirs watches. It sends that tick with the next limit.
  expect(await campaignGoalForm("251")).toMatchObject({ goal: { notify: false }, byHand: [100] });

  // In Alerts it is on the list as off. It cannot be switched on beside theirs, while theirs can be switched off.
  const rule = { kind: "cpl_above", scope: "campaign:251", threshold: 100, windowDays: 7, channels: ["email", "slack"] };
  expect((await listRules()).filter((r) => !r.active).map((r) => r.id)).toEqual([id]);
  expect(await saveRule(member, id, { ...rule, active: true })).toEqual({ ok: false, error: "alert_rule_exists" });
  expect(await saveRule(member, theirs.id, { ...rule, active: false })).toEqual({ ok: true });
  expect(await saveRule(member, theirs.id, { ...rule, active: true })).toEqual({ ok: true });

  await saveCampaignGoal(member, "251", { ...input, closeRate: 5 });
  expect(await own()).toMatchObject({ threshold: "50.0000", active: true });
  expect(await db.select().from(alert)).toMatchObject([{ ruleId: id }]);
  // Without a limit there is no rule of its own, nor its alerts.
  await saveCampaignGoal(member, "251", null);
  expect((await rules()).map((r) => r.id)).toEqual([theirs.id]);
  expect(await db.select().from(alert)).toEqual([]);
});

it("is removed only as the question told it, with its own rule and that rule's alerts", async () => {
  const told = async () => {
    const goal = (await campaignGoalOf("251"))!;
    return { at: goal.at, rule: goal.rule && { at: goal.rule.at, alerts: goal.rule.alerts } };
  };
  const refused = { ok: false, error: "max_cpl_limit_changed" };
  await saveCampaignGoal(member, "251", input);
  const [own] = await rules();
  const none = await told();
  expect(none.rule?.alerts).toBe(0);
  await db.insert(alert).values({ ruleId: own.id, subjectType: "campaign", subjectId: "251", value: "120", threshold: "100" });
  expect(await saveCampaignGoal(member, "251", null, none)).toEqual(refused);
  const one = await told();
  expect(one.rule?.alerts).toBe(1);

  // Only its notifications off: the limit and the alerts stay.
  expect(await switchRuleOff(member, own.id, one.rule!.at)).toEqual({ ok: true });
  expect(await campaignGoalOf("251")).toMatchObject({ maxCpl: 100, notify: false, rule: { id: own.id, alerts: 1 } });
  expect(await saveCampaignGoal(member, "251", null, one)).toEqual(refused);

  // A rule a member made into something else is not the limit's: nothing is told of it, and it stays.
  await db.update(alertRule).set({ threshold: "80" });
  const without = await told();
  expect(without.rule).toBeNull();
  expect(await saveCampaignGoal(member, "251", null, without)).toEqual({ ok: true });
  expect(await saveCampaignGoal(member, "251", null, without)).toEqual({ ok: true });
  expect(await rules()).toHaveLength(1);
  expect(await db.$count(alert)).toBe(1);
});

it("is not removed by an answer about an earlier one, also without a rule that would tell", async () => {
  await saveCampaignGoal(member, "251", { ...input, notify: false });
  const { at, rule } = (await campaignGoalOf("251"))!;
  expect(rule).toBeNull();
  await saveCampaignGoal(member, "251", { ...input, closeRate: 5, notify: false });
  expect(await saveCampaignGoal(member, "251", null, { at, rule: null })).toEqual({ ok: false, error: "max_cpl_limit_changed" });
  expect(await campaignGoalOf("251")).toMatchObject({ maxCpl: 50 });
});

it("waits for a rule somebody is just adding by hand, and then makes none of its own", async () => {
  let saving: ReturnType<typeof saveCampaignGoal> | undefined;
  await db.transaction(async (tx) => {
    // As `saveRule` does.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('alert_rule'))`);
    saving = saveCampaignGoal(member, "251", input);
    await new Promise((later) => setTimeout(later, 300));
    await tx.insert(alertRule).values({ kind: "cpl_above", scopeAccountId: "2501", scopeCampaignId: "251", threshold: "100", windowDays: 7, channels: ["email", "slack"] });
  });
  expect(await saving).toEqual({ ok: true });
  expect(await rules()).toHaveLength(1);
  expect(await campaignGoalForm("251")).toMatchObject({ goal: { notify: false }, byHand: [100] });
});

it("opens an alert once the campaign's cost per lead passes the limit, for that campaign only", async () => {
  await saveCampaignGoal(member, "251", input);
  const day = (campaignId: string, spend: string) => ({ adId: `${campaignId}1`, day: today, adAccountId: "2501", campaignId, spend, impressions: BigInt(1), clicks: BigInt(1), results: "1", resultType: "lead" });
  await db.insert(adDay).values([day("251", "100"), day("252", "900")]);
  await evaluateAlerts();
  expect(await db.select().from(alert)).toEqual([]);
  await db.update(adDay).set({ spend: "100.5" }).where(eq(adDay.campaignId, "251"));
  await evaluateAlerts();
  expect(await db.select().from(alert)).toMatchObject([{ subjectType: "campaign", subjectId: "251", value: "100.5000", threshold: "100.0000" }]);
});

it("suggests the share of leads won: the campaign's from 3 won up, else the account's", async () => {
  const leads = (campaignId: string, won: number, of: number) =>
    db.insert(lead).values(Array.from({ length: of }, (_, i) => ({ metaLeadId: randomBytes(6).toString("hex"), source: "zernio" as const, adAccountId: "2501", campaignId, adId: `${campaignId}1`, createdTime: new Date(), intakeAt: new Date(), stage: i < won ? ("won" as const) : ("new" as const) })));
  expect(await campaignGoalForm("251")).toEqual({ ok: true, goal: null, byHand: [], won: null });
  await leads("251", 2, 10);
  await leads("252", 2, 10);
  expect(await campaignGoalForm("251")).toMatchObject({ won: { rate: 20, from: "account" } });
  await leads("251", 1, 1);
  await leads("252", 0, 19);
  expect(await campaignGoalForm("251")).toMatchObject({ won: { rate: 27.27, from: "campaign" } });
  expect(await campaignGoalForm("252")).toMatchObject({ won: { rate: 12.5, from: "account" } });
});

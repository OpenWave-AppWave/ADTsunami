import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, ad, adAccount, adDay, alert, alertRule, appSetting, campaign, digestSent, lead, metaConnection, notification, user } from "@/db/schema";
import { campaignReach } from "@/lib/ads-sync";
import type { ReachById } from "@/lib/ads-types";
import { deleteRule, evaluateAlerts, listRules, saveRule, snoozeAlert, switchRuleOff } from "@/lib/alerts";
import { db } from "@/lib/db";
import { digestData, sendDigestNow, sendDueDigests } from "@/lib/digest";
import { saveNotificationPreferences, saveSlack, slackRefusedAt } from "@/lib/lead-alerts";
import { sendPendingNotifications } from "@/lib/notifications";
import type { SystemMessage } from "@/lib/system-mail";
import { createMember } from "@/lib/team";
import { knowLeads } from "@/test/leads-known";

// Alerts and digests (feature 010). These tests own the ads, leads, alert, notification and digest rows of the local
// database; stop the compose worker first (it evaluates alerts, sends the outbox and digests).
const tag = randomBytes(4).toString("hex");
const emails = (key: string) => `report-${key}.${tag}@db-test.example`;
// Wednesday 16 December 2026, 12:00 in Warsaw: the 3-day window is 14–16 December.
const NOW = new Date("2026-12-16T11:00:00Z");
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
// Read whole for as long as these tests play.
const synced = { storedSince: "2026-11-01", lastSyncedAt: later(3 * 24 * 60) };
let ids: Record<"a" | "b" | "c", string>;
let connectionId: string;

async function clean() {
  await db.execute(
    sql`delete from alert; delete from alert_rule; delete from notification; delete from campaign_reach; delete from lead_event; delete from lead; delete from ad_day; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`,
  );
  await db.delete(appSetting).where(inArray(appSetting.name, ["slack", "slack_summary", "team_time_zone"]));
}

const paidLead = (account: string, created: string, extra: Partial<typeof lead.$inferInsert> = {}) => ({
  metaLeadId: randomBytes(6).toString("hex"),
  source: "zernio" as const,
  adAccountId: account,
  adId: account === "801" ? "8011" : "8021",
  campaignId: account === "801" ? "c801" : "c802",
  createdTime: new Date(created),
  intakeAt: new Date(created),
  ...extra,
});

beforeAll(async () => {
  const made = await Promise.all((["a", "b", "c"] as const).map((k) => createMember(emails(k), `Report ${k.toUpperCase()}`, "db-test-password-1234")));
  if (!made.every((m) => m.ok)) throw new Error("member");
  const [a, b, c] = made.map((m) => (m.ok ? m.userId : ""));
  ids = { a, b, c };
});

beforeEach(async () => {
  await clean();
  connectionId = randomUUID();
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Native", accountsListedAt: new Date() });
  await db.insert(adAccount).values([
    { id: "801", name: "Sklep 801", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId, amountSpentMinor: BigInt(95000), spendCapMinor: BigInt(100000), ...synced },
    { id: "802", name: "Shop 802", status: 1, currency: "EUR", timeZone: "Europe/Berlin", tracked: true, ...synced },
    { id: "803", name: "Untracked 803", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: false },
  ]);
  await db.insert(campaign).values([
    { id: "c801", adAccountId: "801", name: "Zima", status: "active", lifetimeBudget: "1000", budgetRemaining: "50" },
    { id: "c802", adAccountId: "802", name: "Winter", status: "active" },
  ]);
  await db.insert(ad).values([
    { id: "8011", adAccountId: "801", campaignId: "c801", name: "Zima - karuzela", thumbnail: PNG, thumbnailType: "image/png" },
    { id: "8021", adAccountId: "802", campaignId: "c802", name: "Winter - video" },
  ]);
  const day = (adId: string, adAccountId: string, campaignId: string, d: string, spend: string, impressions: number, results: string | null = null) => ({
    adId,
    day: d,
    adAccountId,
    campaignId,
    spend,
    impressions: BigInt(impressions),
    clicks: BigInt(10),
    results,
    resultType: results === null ? null : "lead",
  });
  await db.insert(adDay).values([
    day("8011", "801", "c801", "2026-12-13", "50", 1000),
    day("8011", "801", "c801", "2026-12-15", "300", 5000, "2"),
    day("8021", "802", "c802", "2026-12-16", "80", 2000, "0"),
  ]);
  // 801 has leads in the app (CPL 300 / 2 = PLN 150 over 14–16 December); 802 has none, so its results count (0).
  await db.insert(lead).values([
    paidLead("801", "2026-12-13T10:00:00Z", { fullName: "Anna Secret", email: "anna.secret@example.com", phone: "+48 600 100 200", meetingBookedAt: new Date("2026-12-13T12:00:00Z") }),
    paidLead("801", "2026-12-15T10:00:00Z"),
    paidLead("801", "2026-12-15T11:00:00Z"),
  ]);
  await knowLeads(NOW);
  await db.delete(digestSent).where(inArray(digestSent.userId, Object.values(ids)));
  for (const id of Object.values(ids)) await saveNotificationPreferences(id, { leadAlerts: "off", digest: "off", alerts: true });
});

afterAll(async () => {
  await clean();
  await db.update(user).set({ deactivatedAt: new Date() }).where(sql`${user.email} like ${`%.${tag}@db-test.example`}`);
  await db.$client.end();
});

const rule = (input: Record<string, unknown>) => saveRule(ids.a, null, { scope: "all", windowDays: 3, channels: ["email"], active: true, ...input });
const ruleId = async (kind: string) => (await db.select({ id: alertRule.id }).from(alertRule).where(sql`${alertRule.kind} = ${kind}`))[0].id;
const openAlerts = () => db.select().from(alert).where(isNull(alert.resolvedAt));
const queued = () => db.select({ channel: notification.channel, subjectId: notification.subjectId }).from(notification).where(and(eq(notification.kind, "alert_opened"), isNull(notification.sentAt)));
const outbox = () => {
  const mails: SystemMessage[] = [];
  const slack: string[] = [];
  return { mails, slack, send: async (m: SystemMessage[]) => (mails.push(...m), m.map(() => null)), post: async (_: string, text: string) => (slack.push(text), null) };
};
const ours = (mails: SystemMessage[]) => mails.filter((m) => m.to.endsWith(`.${tag}@db-test.example`));

describe("rules", () => {
  it("are validated, scoped to tracked accounts and their campaigns, and every change is in the history", async () => {
    expect(await rule({ kind: "cpl_above", threshold: 0 })).toEqual({ ok: false, error: "alert_threshold_invalid" });
    expect(await rule({ kind: "cpl_above", threshold: 10, scope: "account:803" })).toEqual({ ok: false, error: "alert_scope_invalid" });
    expect(await rule({ kind: "cpl_above", threshold: 10, scope: "campaign:c801" })).toEqual({ ok: false, error: "invalid" });
    await db.insert(campaign).values({ id: "9801", adAccountId: "801", name: "Numeric" });
    expect(await rule({ kind: "cpl_above", threshold: 10, scope: "campaign:9801" })).toEqual({ ok: true });
    const [saved] = await db.select().from(alertRule);
    expect([saved.scopeAccountId, saved.scopeCampaignId]).toEqual(["801", "9801"]);
    expect(await saveRule(ids.b, saved.id, { kind: "spend_no_leads", scope: "account:802", threshold: 25, windowDays: 7, channels: ["slack"], active: false })).toEqual({ ok: true });
    expect(await deleteRule(ids.b, saved.id)).toEqual({ ok: true });
    expect(await deleteRule(ids.b, saved.id)).toEqual({ ok: false, error: "not_found" });
    const events = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(inArray(accountEvent.actorId, [ids.a, ids.b])).orderBy(accountEvent.createdAt);
    expect(events.map((e) => e.type)).toEqual(["alert_rule_created", "alert_rule_updated", "alert_rule_deleted"]);
    expect(events[1].detail).toBe("spend_no_leads · 25 · 7 d · account:802 · slack · off");
  });
});

describe("removing a rule", () => {
  const fired = (id: string, subjectId: string, resolvedAt: Date | null) => ({ ruleId: id, subjectType: "account" as const, subjectId, value: "20", threshold: "10", resolvedAt });
  const listed = async (id: string) => (await listRules()).find((r) => r.id === id);

  it("is told with all its alerts, and refused once it was changed or got another", async () => {
    await rule({ kind: "cpl_above", threshold: 10 });
    await rule({ kind: "spend_no_leads", threshold: 10 });
    const id = await ruleId("cpl_above");
    const other = await ruleId("spend_no_leads");
    await db.insert(alert).values([fired(id, "801", null), fired(id, "802", new Date()), fired(other, "801", null)]);
    const seen = (await listed(id))!.seen;
    expect(seen.alerts).toBe(2);
    await db.insert(alert).values(fired(id, "803", new Date()));
    expect(await deleteRule(ids.a, id, seen)).toEqual({ ok: false, error: "alert_rule_changed" });
    const now = (await listed(id))!.seen;
    expect(now).toEqual({ ...seen, alerts: 3 });
    await saveRule(ids.b, id, { kind: "cpl_above", scope: "all", threshold: 12, windowDays: 3, channels: ["email"], active: true });
    expect(await deleteRule(ids.a, id, now)).toEqual({ ok: false, error: "alert_rule_changed" });
    expect(await db.$count(alert)).toBe(4);
    expect(await deleteRule(ids.a, id, (await listed(id))!.seen)).toEqual({ ok: true });
    expect(await db.select({ ruleId: alert.ruleId }).from(alert)).toEqual([{ ruleId: other }]);
  });

  it("can be switching it off instead: its alerts stay, and saying it again never switches it on", async () => {
    await rule({ kind: "cpl_above", threshold: 10 });
    const id = await ruleId("cpl_above");
    await db.insert(alert).values(fired(id, "801", new Date()));
    const { seen } = (await listed(id))!;
    expect(await switchRuleOff(ids.a, id, seen.at - 1)).toEqual({ ok: false, error: "alert_rule_changed" });
    expect(await listed(id)).toMatchObject({ active: true });
    expect(await switchRuleOff(ids.a, id, seen.at)).toEqual({ ok: true });
    expect(await switchRuleOff(ids.a, id, seen.at)).toEqual({ ok: true });
    expect(await listed(id)).toMatchObject({ active: false, threshold: 10, seen: { alerts: 1 } });
    expect(await deleteRule(ids.a, id)).toEqual({ ok: true });
    expect(await switchRuleOff(ids.a, id, seen.at)).toEqual({ ok: false, error: "not_found" });
  });
});

describe("a new rule", () => {
  it("that is there already is refused, also twice at once; one that differs in anything is added", async () => {
    const cpl = { kind: "cpl_above", threshold: 40, scope: "account:801", channels: ["email", "slack"] };
    const twice = await Promise.all([rule(cpl), rule(cpl)]);
    expect(twice.filter((r) => r.ok)).toHaveLength(1);
    expect(twice.find((r) => !r.ok)).toEqual({ ok: false, error: "alert_rule_exists" });
    expect(await rule({ ...cpl, channels: ["slack", "email"] })).toEqual({ ok: false, error: "alert_rule_exists" });
    for (const other of [{ scope: "all" }, { scope: "account:802" }, { threshold: 40.5 }, { windowDays: 7 }, { channels: ["email"] }, { active: false }, { kind: "spend_no_leads" }]) expect(await rule({ ...cpl, ...other }), JSON.stringify(other)).toEqual({ ok: true });
    expect(await rule({ ...cpl, scope: "all" })).toEqual({ ok: false, error: "alert_rule_exists" });
  });

  it("is the same also when an old one is edited or switched on, by more decimals than are kept, and for a budget with any window", async () => {
    const exists = { ok: false, error: "alert_rule_exists" };
    const cpl = { kind: "cpl_above", threshold: 33.33333, scope: "account:801", windowDays: 3, channels: ["email"], active: true };
    expect(await rule({ ...cpl, active: false })).toEqual({ ok: true });
    const off = await ruleId("cpl_above");
    expect(await rule(cpl)).toEqual({ ok: true });
    expect(await rule(cpl)).toEqual(exists);
    expect(await saveRule(ids.a, off, cpl)).toEqual(exists);
    // Saved as it is, or as another one, it is no double.
    expect(await saveRule(ids.a, off, { ...cpl, active: false })).toEqual({ ok: true });
    expect(await saveRule(ids.a, off, { ...cpl, windowDays: 7 })).toEqual({ ok: true });
    const budget = { ...cpl, kind: "budget_ending", threshold: 90 };
    expect(await rule(budget)).toEqual({ ok: true });
    expect(await rule({ ...budget, windowDays: 7 })).toEqual(exists);
    // One from before, with the window it was saved with.
    await db.update(alertRule).set({ windowDays: 3 }).where(eq(alertRule.kind, "budget_ending"));
    expect(await rule(budget)).toEqual(exists);
  });
});

describe("evaluation", () => {
  it("opens one alert per rule and subject, queues its notifications once, and resolves it when the condition stops", async () => {
    await saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "en");
    await rule({ kind: "cpl_above", threshold: 100, channels: ["email", "slack"] });
    await rule({ kind: "spend_no_leads", threshold: 50, scope: "account:802" });
    expect(await evaluateAlerts(NOW)).toEqual({ rules: 2, opened: 2, resolved: 0 });
    const open = await openAlerts();
    // Per account, in its own currency: 801 PLN 150 per lead; 802 spent EUR 80 (under 100) and reports no lead.
    expect(open.map((a) => [a.subjectType, a.subjectId, Number(a.value), Number(a.threshold)]).sort()).toEqual([
      ["account", "801", 150, 100],
      ["account", "802", 80, 50],
    ]);
    expect((await queued()).map((n) => n.channel).sort()).toEqual(["email", "email", "slack"]);

    // Again: no duplicate alert, no new notification.
    expect(await evaluateAlerts(later(5))).toEqual({ rules: 2, opened: 0, resolved: 0 });
    expect(await openAlerts()).toHaveLength(2);
    expect(await queued()).toHaveLength(3);

    // Two more leads: PLN 300 / 4 = 75, under the threshold; resolved without a notification.
    await db.insert(lead).values([paidLead("801", "2026-12-16T08:00:00Z"), paidLead("801", "2026-12-16T09:00:00Z")]);
    expect(await evaluateAlerts(later(10))).toEqual({ rules: 2, opened: 0, resolved: 1 });
    expect(await queued()).toHaveLength(3);
  });

  it("judges an account by its lead campaigns alone, and any campaign by a rule of its own", async () => {
    await db.insert(campaign).values({ id: "803001", adAccountId: "801", name: "Ruch", status: "active", objective: "OUTCOME_TRAFFIC" });
    await db.insert(adDay).values({ adId: "8031", day: "2026-12-16", adAccountId: "801", campaignId: "803001", spend: "900", impressions: BigInt(100), clicks: BigInt(9) });
    try {
      await rule({ kind: "cpl_above", threshold: 100, scope: "account:801" });
      await rule({ kind: "spend_no_leads", threshold: 50, scope: "campaign:803001" });
      await evaluateAlerts(NOW);
      expect((await openAlerts()).map((a) => [a.subjectId, Number(a.value)]).sort()).toEqual([["801", 150], ["803001", 900]]);
    } finally {
      await db.delete(alertRule);
      await db.delete(adDay).where(eq(adDay.campaignId, "803001"));
      await db.delete(campaign).where(eq(campaign.id, "803001"));
    }
  });

  it("judges the cost per meeting where leads reach the app, and resolves it with more meetings (feature 017)", async () => {
    await rule({ kind: "cost_per_meeting_above", threshold: 200 });
    // 801: PLN 300 over 14–16 December and no meeting yet (cost at least the spend); 802's leads do not reach the app.
    expect(await evaluateAlerts(NOW)).toEqual({ rules: 1, opened: 1, resolved: 0 });
    expect((await openAlerts()).map((a) => [a.subjectId, Number(a.value)])).toEqual([["801", 300]]);
    await db.update(lead).set({ meetingBookedAt: new Date("2026-12-15T12:00:00Z") }).where(eq(lead.adAccountId, "801"));
    // Two meetings in the window: PLN 150 each.
    expect(await evaluateAlerts(later(5))).toEqual({ rules: 1, opened: 0, resolved: 1 });
  });

  it("emails members with alert emails on and posts to Slack, without personal data; a resolved alert is not sent", async () => {
    await saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "en");
    await saveNotificationPreferences(ids.c, { leadAlerts: "off", digest: "off", alerts: false });
    await rule({ kind: "cpl_above", threshold: 100, channels: ["email", "slack"] });
    await evaluateAlerts(NOW);
    const out = outbox();
    await sendPendingNotifications(out.send, out.post);
    expect(ours(out.mails).map((m) => m.to).sort()).toEqual([emails("a"), emails("b")]);
    const mail = ours(out.mails)[0];
    expect(mail.subject).toMatch(/^Alert: (Cost per lead above|Koszt leada powyżej progu) – Sklep 801$/);
    expect(mail.text.replace(/\s/g, " ")).toMatch(/150[.,]00/);
    expect(mail.text).not.toMatch(/Anna|secret|600 100/i);
    expect(out.slack).toHaveLength(1);
    expect(out.slack[0]).toContain("Sklep 801");

    // Resolved before the outbox ran: nothing is said.
    await rule({ kind: "spend_no_leads", threshold: 50, scope: "account:802" });
    await evaluateAlerts(later(1));
    await db.update(alert).set({ resolvedAt: later(2) }).where(eq(alert.subjectId, "802"));
    const after = outbox();
    await sendPendingNotifications(after.send, after.post);
    expect(ours(after.mails)).toEqual([]);
  });

  it("keeps a snooze across a quick resolve and reopen: no new notification while snoozed", async () => {
    await rule({ kind: "spend_no_leads", threshold: 50, scope: "account:802" });
    await evaluateAlerts(NOW);
    const [first] = await openAlerts();
    expect(await snoozeAlert(first.id, NOW)).toEqual({ ok: true });
    await db.update(notification).set({ sentAt: NOW });
    // A lead for 802: its leads now come from the app (1 lead), so the alert resolves.
    const [extra] = await db.insert(lead).values(paidLead("802", "2026-12-16T10:00:00Z")).returning({ id: lead.id });
    expect((await evaluateAlerts(later(5))).resolved).toBe(1);
    await db.delete(lead).where(eq(lead.id, extra.id));
    expect((await evaluateAlerts(later(10))).opened).toBe(1);
    const [reopened] = await openAlerts();
    expect(reopened.id).not.toBe(first.id);
    expect(reopened.snoozedUntil?.getTime()).toBe(NOW.getTime() + 24 * 60 * 60_000);
    expect(await queued()).toHaveLength(0);
    // After the snooze a new opening notifies again.
    await db.update(alert).set({ resolvedAt: later(11) }).where(eq(alert.id, reopened.id));
    expect((await evaluateAlerts(later(25 * 60))).opened).toBe(1);
    expect(await queued()).toHaveLength(1);
    expect(await snoozeAlert(reopened.id, NOW)).toEqual({ ok: false, error: "not_found" });
  });

  it("frequency: reads reach per window, keeps an alert it cannot judge, resolves it when frequency drops", async () => {
    await rule({ kind: "frequency_above", threshold: 3, windowDays: 7, scope: "account:801" });
    let reach: ReachById | null = { c801: { reach: 1000, impressions: 5000 } };
    const calls: string[] = [];
    const deps = { reach: async (accountId: string, days: number, since: string, today: string) => (calls.push(`${accountId}|${days}|${since}|${today}`), reach) };
    expect((await evaluateAlerts(NOW, deps)).opened).toBe(1);
    expect(calls).toEqual(["801|7|2026-12-10|2026-12-16"]);
    const [open] = await openAlerts();
    expect([open.subjectType, open.subjectId, Number(open.value)]).toEqual(["campaign", "c801", 5]);
    reach = null;
    expect(await evaluateAlerts(later(60), deps)).toEqual({ rules: 1, opened: 0, resolved: 0 });
    reach = { c801: { reach: 2000, impressions: 5000 } };
    expect((await evaluateAlerts(later(120), deps)).resolved).toBe(1);
  });

  it("frequency: nothing opens for an archived or deleted campaign, and an open alert of one is resolved", async () => {
    await rule({ kind: "frequency_above", threshold: 3, windowDays: 7, scope: "account:801" });
    const deps = { reach: async () => ({ c801: { reach: 1000, impressions: 5000 } }) };
    const [{ status }] = await db.select({ status: campaign.status }).from(campaign).where(eq(campaign.id, "c801"));
    const set = (to: typeof status) => db.update(campaign).set({ status: to }).where(eq(campaign.id, "c801"));
    try {
      await set("archived");
      expect((await evaluateAlerts(NOW, deps)).opened).toBe(0);
      await set("active");
      expect((await evaluateAlerts(later(60), deps)).opened).toBe(1);
      // Impressions of nobody: Meta left the reach out, which does not close an alert.
      expect((await evaluateAlerts(later(90), { reach: async () => ({ c801: { reach: 0, impressions: 5000 } }) })).resolved).toBe(0);
      await set("deleted");
      expect((await evaluateAlerts(later(120), deps)).resolved).toBe(1);
    } finally {
      await set(status);
    }
  });

  it("frequency: a figure its column cannot hold is not judged, and the rules after it still are", async () => {
    await rule({ kind: "frequency_above", threshold: 3, windowDays: 7, scope: "account:801" });
    await rule({ kind: "budget_ending", threshold: 90 });
    expect((await evaluateAlerts(NOW, { reach: async () => ({ c801: { reach: 1, impressions: 1e17 } }) })).opened).toBe(2);
    await db.delete(alert);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await evaluateAlerts(NOW, { reach: async () => Promise.reject(new Error("x")) })).opened).toBe(2);
    quiet.mockRestore();
  });

  it("budget: a spend cap used past the percent, and a lifetime budget with less than a day of recent spend left", async () => {
    await rule({ kind: "budget_ending", threshold: 90 });
    await evaluateAlerts(NOW);
    const open = await openAlerts();
    // 950 of 1,000 used; PLN 50 left against (50 + 0 + 300) / 3 a day over 13–15 December.
    expect(open.map((a) => [a.subjectType, a.subjectId, Number(a.value), Number(a.threshold).toFixed(2)]).sort()).toEqual([
      ["account", "801", 95, "90.00"],
      ["campaign", "c801", 50, "116.67"],
    ]);
  });

  it("resolves the alerts of a rule turned off, and of a scope no longer tracked", async () => {
    await rule({ kind: "cpl_above", threshold: 100, scope: "account:801" });
    await rule({ kind: "spend_no_leads", threshold: 50, scope: "account:802" });
    await evaluateAlerts(NOW);
    expect(await openAlerts()).toHaveLength(2);
    await saveRule(ids.a, await ruleId("cpl_above"), { kind: "cpl_above", scope: "account:801", threshold: 100, windowDays: 3, channels: ["email"], active: false });
    await db.update(adAccount).set({ tracked: false }).where(eq(adAccount.id, "802"));
    expect(await evaluateAlerts(later(5))).toEqual({ rules: 1, opened: 0, resolved: 2 });
  });
});

describe("campaign reach cache", () => {
  it("reads an account's campaigns at most once an hour per window, and falls back to the last reading", async () => {
    let calls = 0;
    let fail = false;
    const value = { c801: { reach: 100, impressions: 400 } };
    const provider = async () =>
      ({
        reach: async () => (calls++, fail ? { ok: false as const, error: { kind: "transient" as const, code: "x" } } : { ok: true as const, value: { objects: value } }),
      }) as never;
    expect(await campaignReach("801", 7, "2026-12-10", "2026-12-16", { provider, now: NOW })).toEqual(value);
    expect(await campaignReach("801", 7, "2026-12-10", "2026-12-16", { provider, now: later(59) })).toEqual(value);
    expect(calls).toBe(1);
    fail = true;
    expect(await campaignReach("801", 7, "2026-12-10", "2026-12-16", { provider, now: later(61) })).toEqual(value);
    expect(calls).toBe(2);
    // An account without a working connection and no reading: unknown.
    expect(await campaignReach("802", 7, "2026-12-10", "2026-12-16", { provider, now: NOW })).toBeNull();
  });
});

describe("digests", () => {
  // Monday 14 December 2026, 08:30 in Warsaw: the weekly digest covers 7–13 December, the daily one 13 December.
  const MONDAY = new Date("2026-12-14T07:30:00Z");

  it("go once per member and period, by preference, with the numbers, inline thumbnails and no personal data", async () => {
    await saveNotificationPreferences(ids.a, { leadAlerts: "off", digest: "weekly", alerts: true });
    await saveNotificationPreferences(ids.b, { leadAlerts: "off", digest: "daily", alerts: true });
    const out = outbox();
    expect(await sendDueDigests(new Date("2026-12-14T06:59:00Z"), out.send, out.post)).toBe(0);
    await sendDueDigests(MONDAY, out.send, out.post);
    const mails = ours(out.mails);
    expect(mails.map((m) => m.to).sort()).toEqual([emails("a"), emails("b")]);
    const weekly = mails.find((m) => m.to === emails("a")) as SystemMessage;
    const text = weekly.text.replace(/\s/g, " ");
    // 801 spent PLN 50 on 13 December for its one lead; 802 (EUR) had nothing in either week and is left out.
    expect(text).toMatch(/50[.,]00/);
    expect(text).toContain("Zima - karuzela");
    // The lead of 13 December had a meeting booked (feature 017): PLN 50 per meeting.
    expect(text).toMatch(/(Spotkania|Meetings): 1 /);
    expect(text).toMatch(/(Koszt spotkania|Cost per meeting): (PLN )?50[.,]00/);
    expect(text).not.toContain("EUR");
    expect(weekly.images?.map((i) => i.cid)).toEqual(["ad-8011@adtsunami"]);
    for (const m of mails) expect(m.subject + m.text + JSON.stringify(m.html)).not.toMatch(/Anna|secret|600 100/i);

    const again = outbox();
    await sendDueDigests(new Date(MONDAY.getTime() + 60 * 60_000), again.send, again.post);
    expect(ours(again.mails)).toEqual([]);
    const rows = await db.select().from(digestSent).where(inArray(digestSent.userId, [ids.a, ids.b]));
    expect(rows.map((r) => [r.periodKey, r.sentAt !== null]).sort()).toEqual([
      ["daily:2026-12-13", true],
      ["weekly:2026-12-07", true],
    ]);
  });

  it("rank only the ads that are for leads, while the spend is everything", async () => {
    await db.insert(campaign).values({ id: "803002", adAccountId: "801", name: "Ruch", status: "active", objective: "OUTCOME_TRAFFIC" });
    await db.insert(ad).values({ id: "8032", adAccountId: "801", campaignId: "803002", name: "Ruch - film" });
    await db.insert(adDay).values({ adId: "8032", day: "2026-12-13", adAccountId: "801", campaignId: "803002", spend: "300", impressions: BigInt(100), clicks: BigInt(9) });
    try {
      const { currencies } = await digestData("weekly", { since: "2026-12-07", until: "2026-12-13" });
      expect(currencies.find((c) => c.currency === "PLN")).toMatchObject({ now: { spend: 350 }, best: [{ id: "8011" }], worst: [] });
    } finally {
      await db.delete(adDay).where(eq(adDay.adId, "8032"));
      await db.delete(ad).where(eq(ad.id, "8032"));
      await db.delete(campaign).where(eq(campaign.id, "803002"));
    }
  });

  it("try again with a growing pause for as long as the day lasts, until the mail server is back", async () => {
    await saveNotificationPreferences(ids.c, { leadAlerts: "off", digest: "daily", alerts: true });
    const failing = async (m: SystemMessage[]) => m.map(() => "connection_refused" as const);
    await sendDueDigests(MONDAY, failing);
    const count = async () => (await db.select().from(digestSent).where(eq(digestSent.userId, ids.c)))[0];
    expect(await count()).toMatchObject({ attempts: 1, sentAt: null });
    await sendDueDigests(new Date(MONDAY.getTime() + 5 * 60_000), failing);
    expect((await count()).attempts).toBe(1);
    await sendDueDigests(new Date(MONDAY.getTime() + 11 * 60_000), failing);
    await sendDueDigests(new Date(MONDAY.getTime() + 22 * 60_000), failing);
    expect((await count()).attempts).toBe(2);
    for (const minutes of [32, 63, 104, 165, 226]) await sendDueDigests(new Date(MONDAY.getTime() + minutes * 60_000), failing);
    expect(await count()).toMatchObject({ attempts: 7, sentAt: null });
    const out = outbox();
    await sendDueDigests(new Date(MONDAY.getTime() + 287 * 60_000), out.send, out.post);
    await sendDueDigests(new Date(MONDAY.getTime() + 400 * 60_000), out.send, out.post);
    expect(ours(out.mails).map((m) => m.to)).toEqual([emails("c")]);
  });

  it("a later try has the figures of then: an account left out in the morning is in it once its sync ran", async () => {
    await saveNotificationPreferences(ids.c, { leadAlerts: "off", digest: "daily", alerts: true });
    const [{ lastSyncedAt }] = await db.select({ lastSyncedAt: adAccount.lastSyncedAt }).from(adAccount).where(eq(adAccount.id, "801"));
    const texts: string[] = [];
    const later = new Date(MONDAY.getTime() + 11 * 60_000);
    try {
      await db.update(adAccount).set({ lastSyncedAt: new Date("2026-12-12T12:00:00Z") }).where(eq(adAccount.id, "801"));
      await sendDueDigests(MONDAY, async (m) => (texts.push(...ours(m).map((x) => x.text)), m.map(() => "connection_refused" as const)));
      await db.update(adAccount).set({ lastSyncedAt: later }).where(eq(adAccount.id, "801"));
      await sendDueDigests(later, async (m) => (texts.push(...ours(m).map((x) => x.text)), m.map(() => null)));
    } finally {
      await db.update(adAccount).set({ lastSyncedAt }).where(eq(adAccount.id, "801"));
    }
    expect(texts.map((text) => /50[.,]00/.test(text))).toEqual([false, true]);
  });

  it("post the weekly Slack summary once when the team turned it on; the CLI helper sends one member's digest once", async () => {
    await saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "en");
    await db.insert(appSetting).values({ name: "slack_summary", value: JSON.stringify({ enabled: true, sentWeek: null }) });
    const out = outbox();
    const at = (minutes: number) => new Date(MONDAY.getTime() + minutes * 60_000);
    const down = vi.fn(async () => "slack_unavailable" as const);
    await sendDueDigests(MONDAY, out.send, down);
    await sendDueDigests(at(5), out.send, out.post);
    expect([down.mock.calls.length, out.slack.length]).toEqual([1, 0]);
    // Slack is back.
    await sendDueDigests(at(10), out.send, out.post);
    await sendDueDigests(at(60), out.send, out.post);
    expect(out.slack).toHaveLength(1);
    expect(out.slack[0]).toContain("Weekly summary");
    // A summary Slack refuses is told to the team like any other message.
    await db.update(appSetting).set({ value: JSON.stringify({ enabled: true, sentWeek: null }) }).where(eq(appSetting.name, "slack_summary"));
    await sendDueDigests(at(120), out.send, async () => "slack_refused");
    expect(await slackRefusedAt()).not.toBeNull();

    const sent: SystemMessage[] = [];
    const send = async (m: SystemMessage[]) => (sent.push(...m), m.map(() => null));
    expect(await sendDigestNow(emails("c"), "daily", NOW, send)).toBe("sent");
    expect(await sendDigestNow(emails("c"), "daily", NOW, send)).toBe("already_sent");
    expect(await sendDigestNow("nobody@db-test.example", "daily", NOW, send)).toBe("not_found");
    expect(sent.map((m) => m.to)).toEqual([emails("c")]);
  });
});

import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adChange, appSetting, lead, leadEvent, memberPreference, metaConnection, notification, notificationPause, user } from "@/db/schema";
import { UNKNOWN_OUTCOMES } from "@/lib/ad-change-text";
import { applyAd } from "@/lib/ad-creatives";
import { applyListing } from "@/lib/ad-accounts";
import type { AdAccountInfo } from "@/lib/ads-types";
import { db } from "@/lib/db";
import { leadSettings, postToSlack, queueLeadReminders, saveAlertSettings, saveNotificationPreferences, saveRouting, saveSlack, slackRefusedAt, slackWebhook } from "@/lib/lead-alerts";
import { logContact, setFollowUp, updateLead } from "@/lib/leads";
import { importZernioLead } from "@/lib/leads-import";
import { pruneOld, sendPendingNotifications } from "@/lib/notifications";
import type { SlackError } from "@/lib/slack";
import type { SystemMessage } from "@/lib/system-mail";
import { createMember } from "@/lib/team";
import type { ZernioLead } from "@/lib/zernio";

// These tests own the lead, Meta, notification and lead settings rows of the local database; stop the compose worker
// first (it claims notifications and queues reminders).
const tag = randomBytes(4).toString("hex");
const OURS = "500200";
const digits = () => String(Math.floor(1e11 + Math.random() * 8e11));
const account = (id: string): AdAccountInfo => ({ id, name: `Account ${id}`, status: 1, disableReason: 0, currency: "PLN", timeZone: "Europe/Warsaw", amountSpentMinor: null, spendCapMinor: null });
let ids: Record<"a" | "b" | "c" | "d", string>;
const emails = (key: keyof typeof ids) => `alerts-${key}.${tag}@db-test.example`;

const zLead = (extra: Partial<ZernioLead> = {}): ZernioLead => ({
  platform: "meta",
  publisherPlatform: "facebook",
  leadgenId: digits(),
  formId: "3001",
  formName: "Zimowy",
  accountId: "zacc_alerts",
  adId: null,
  adsetId: null,
  campaignId: null,
  isOrganic: true,
  createdTime: new Date(Date.now() - 60_000).toISOString(),
  fieldData: [
    { name: "full_name", values: ["Anna Secret"] },
    { name: "email", values: ["anna.secret@example.com"] },
  ],
  contentNotRetained: false,
  ...extra,
});

async function importLead(extra: Partial<ZernioLead> = {}) {
  const raw = zLead(extra);
  await db.transaction((t) => importZernioLead(t, raw));
  const [row] = await db.select().from(lead).where(eq(lead.metaLeadId, raw.leadgenId));
  return { raw, row };
}

const pending = (kind?: string) =>
  db
    .select({ subjectId: notification.subjectId, channel: notification.channel, kind: notification.kind })
    .from(notification)
    .where(and(sql`${notification.sentAt} is null`, kind ? sql`${notification.kind} = ${kind}` : undefined));

/** Fake channels recording what would leave. */
function outbox() {
  const mails: SystemMessage[] = [];
  const slack: string[] = [];
  return {
    mails,
    slack,
    send: async (messages: SystemMessage[]) => (mails.push(...messages), messages.map(() => null)),
    post: async (_url: string, text: string) => (slack.push(text), null),
  };
}
/** Lets time go by for everything that waits. */
const pass = (minutes: number) => db.execute(sql`update notification_pause set paused_at = paused_at - ${sql.raw(String(minutes))} * interval '1 minute', paused_until = paused_until - ${sql.raw(String(minutes))} * interval '1 minute'; update app_setting set updated_at = updated_at - ${sql.raw(String(minutes))} * interval '1 minute' where name = 'slack'; ${passed(minutes)}`);
const passed = (minutes: number) => sql.raw(`update notification set created_at = created_at - ${minutes} * interval '1 minute', retry_at = retry_at - ${minutes} * interval '1 minute' where sent_at is null`);
const ours = (mails: SystemMessage[]) => mails.filter((m) => m.to.endsWith(`.${tag}@db-test.example`)).map((m) => m.to);

async function clean() {
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from notification; delete from notification_pause`);
  await db.delete(appSetting).where(sql`${appSetting.name} in ('lead_routing', 'lead_alerts', 'slack', 'zernio')`);
}

beforeAll(async () => {
  const made = await Promise.all((["a", "b", "c", "d"] as const).map((k) => createMember(emails(k), `Alert ${k.toUpperCase()}`, "db-test-password-1234")));
  if (!made.every((m) => m.ok)) throw new Error("member");
  const [a, b, c, d] = made.map((m) => (m.ok ? m.userId : ""));
  ids = { a, b, c, d };
});

beforeEach(async () => {
  await clean();
  await db.update(user).set({ deactivatedAt: null }).where(sql`${user.id} in (${sql.join(Object.values(ids).map((id) => sql`${id}`), sql`, `)})`);
  await db.delete(memberPreference).where(sql`${memberPreference.userId} in (${sql.join(Object.values(ids).map((id) => sql`${id}`), sql`, `)})`);
  const id = randomUUID();
  await db.insert(metaConnection).values({ id, kind: "zernio", label: "Zernio", zernioAccountId: "zacc_alerts", accountsListedAt: new Date() });
  await db.transaction((t) => applyListing(t, id, [account(OURS)]));
});

afterAll(async () => {
  await clean();
  await db.update(user).set({ deactivatedAt: new Date() }).where(sql`${user.email} like ${`%.${tag}@db-test.example`}`);
  await db.$client.end();
});

describe("round-robin", () => {
  it("assigns in turn, skips inactive members and writes an automatic owner event", async () => {
    expect(await saveRouting(ids.a, { enabled: true, memberIds: [ids.a, ids.b, ids.c] })).toEqual({ ok: true });
    await db.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, ids.b));
    const owners = [];
    for (let i = 0; i < 4; i++) owners.push((await importLead()).row.ownerId);
    expect(owners).toEqual([ids.a, ids.c, ids.a, ids.c]);
    const events = await db.select().from(leadEvent).where(eq(leadEvent.type, "owner"));
    expect(events).toHaveLength(4);
    expect(events.every((e) => e.actorId === null && e.fromValue === null)).toBe(true);
  });

  it("gives two concurrent imports different slots", async () => {
    await saveRouting(ids.a, { enabled: true, memberIds: [ids.a, ids.b] });
    const leads = [zLead(), zLead()];
    await Promise.all(leads.map((raw) => db.transaction((t) => importZernioLead(t, raw))));
    const rows = await db.select({ ownerId: lead.ownerId }).from(lead);
    expect(rows.map((r) => r.ownerId).sort()).toEqual([ids.a, ids.b].sort());
  });

  it("is off by default and never replaces an owner; a lead waiting for its ad is routed when it is linked", async () => {
    expect((await importLead()).row.ownerId).toBeNull();
    await saveRouting(ids.a, { enabled: true, memberIds: [ids.b] });
    // A paid lead with an unknown ad: not ours yet, so neither routed nor alerted.
    const { row } = await importLead({ isOrganic: false, adId: "77001", campaignId: "77002" });
    expect(row.ownerId).toBeNull();
    expect(row.intakeAt).toBeNull();
    const before = (await pending("lead_new")).length;
    await applyAd({ id: "77001", adAccountId: OURS, name: "Ad", adsetId: "1", adsetName: "S", campaignId: "77002", campaignName: "C", creativeId: null, thumbnailUrl: null });
    const [linked] = await db.select().from(lead).where(eq(lead.id, row.id));
    expect(linked.ownerId).toBe(ids.b);
    expect((await pending("lead_new")).length).toBe(before + 1);
    expect(await saveRouting(ids.a, { enabled: true, memberIds: [] })).toEqual({ ok: false, error: "routing_empty" });
  });
});

describe("new-lead alerts", () => {
  it("are queued once per lead (a redelivery adds nothing), with Slack when a webhook is saved, and never for old leads", async () => {
    await saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "pl");
    const { raw, row } = await importLead();
    await db.transaction((t) => importZernioLead(t, raw));
    await db.transaction((t) => importZernioLead(t, raw));
    expect((await pending("lead_new")).filter((n) => n.subjectId === row.id).map((n) => n.channel).sort()).toEqual(["email", "slack"]);
    const old = await importLead({ createdTime: new Date(Date.now() - 25 * 3_600_000).toISOString() });
    expect((await pending()).filter((n) => n.subjectId === old.row.id)).toHaveLength(0);
    expect(old.row.intakeAt).not.toBeNull();
  });

  it("go by each member's preference, without personal data by default", async () => {
    await saveNotificationPreferences(ids.b, { leadAlerts: "all", digest: "weekly", alerts: true });
    await saveNotificationPreferences(ids.c, { leadAlerts: "off", digest: "weekly", alerts: true });
    // d keeps the default (mine). Owned by a: a and b get it, c and d do not.
    const { row } = await importLead();
    await updateLead(row.id, ids.a, row.version, { ownerId: ids.a });
    const unowned = await importLead();
    const out = outbox();
    await sendPendingNotifications(out.send, out.post);
    const about = (id: string) => ours(out.mails.filter((m) => m.text.includes(id)));
    expect(about(row.id).sort()).toEqual([emails("a"), emails("b")].sort());
    // Nobody assigned: every `mine` and `all` member.
    expect(about(unowned.row.id).sort()).toEqual([emails("a"), emails("b"), emails("d")].sort());
    expect(out.mails.some((m) => /Anna Secret|anna\.secret/.test(m.subject + m.text))).toBe(false);
    expect(out.mails.every((m) => m.subject === "New lead: Zimowy" || m.subject === "Nowy lead: Zimowy")).toBe(true);
    expect(out.slack).toHaveLength(0);
  });

  it("include contact details only when the team turned them on", async () => {
    await saveAlertSettings(ids.a, { slaMinutes: 15, includeContact: true });
    await importLead();
    const out = outbox();
    await sendPendingNotifications(out.send, out.post);
    expect(out.mails.some((m) => m.text.includes("anna.secret@example.com"))).toBe(true);
    expect(out.mails.some((m) => m.subject.includes("Anna"))).toBe(false);
  });

  it("become one summary per channel when more than 20 wait", async () => {
    await saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "en");
    for (let i = 0; i < 23; i++) await importLead();
    const out = outbox();
    await sendPendingNotifications(out.send, out.post);
    expect(out.slack).toHaveLength(1);
    expect(out.slack[0]).toContain("23 new leads");
    expect(ours(out.mails).sort()).toEqual(Object.keys(ids).map((k) => emails(k as keyof typeof ids)).sort());
    expect(out.mails.every((m) => !m.subject.startsWith("Nowy lead") && !m.subject.startsWith("New lead"))).toBe(true);
    expect(await pending()).toHaveLength(0);
  });

  it("tell the team that Slack refuses messages, until one goes out again or another webhook is saved", async () => {
    const webhook = () => saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "pl");
    const answered = async (error: SlackError | null) => {
      await importLead();
      await sendPendingNotifications(outbox().send, async () => error);
      return slackRefusedAt();
    };
    await webhook();
    const [saved] = await db.select({ at: appSetting.updatedAt }).from(appSetting).where(eq(appSetting.name, "slack"));
    const refused = await answered("slack_refused");
    expect(Date.now() - (refused?.getTime() ?? 0)).toBeLessThan(60_000);
    expect((await leadSettings()).slack?.refusedAt).toEqual(refused);
    // It is still the webhook a member saved then, and an outage says nothing about it.
    expect((await db.select({ at: appSetting.updatedAt }).from(appSetting).where(eq(appSetting.name, "slack")))[0]).toEqual(saved);
    expect(await answered("slack_unavailable")).toEqual(refused);
    await db.delete(notificationPause);
    expect(await answered(null)).toBeNull();

    expect(await answered("slack_refused")).not.toBeNull();
    await webhook();
    expect(await slackRefusedAt()).toBeNull();
    // One saved while the old one was being used refused nothing.
    const old = (await slackWebhook())!;
    await webhook();
    await postToSlack(old, "x", async () => "slack_refused");
    expect(await slackRefusedAt()).toBeNull();
  });

  it("retry a failed Slack post for 24 hours with a growing pause, without resending the email", async () => {
    await saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "pl");
    await importLead();
    let posts = 0;
    let mails = 0;
    const send = async (messages: SystemMessage[]) => ((mails += messages.length), messages.map(() => null));
    const post = async () => (posts++, "slack_unavailable" as const);
    await sendPendingNotifications(send, post);
    const sentOnce = mails;
    const at: number[] = [];
    for (let minute = 5; minute <= 25 * 60; minute += 5) {
      const before = posts;
      await pass(5);
      await sendPendingNotifications(send, post);
      if (posts > before) at.push(minute);
    }
    expect(at.slice(0, 5)).toEqual([5, 15, 30, 50, 75]);
    // Then every hour, until the alert is a day old.
    expect(at.slice(-2).map((m) => m - at.at(-3)!)).toEqual([60, 120]);
    expect(at.at(-1)).toBeGreaterThan(22 * 60);
    expect(at.at(-1)).toBeLessThanOrEqual(24 * 60);
    expect(await pending()).toHaveLength(0);
    expect(mails).toBe(sentOnce);
  });

  it("arrive after an outage of the mail server: what waited as one summary, each member's own and only what is still true", async () => {
    await saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "en");
    await saveAlertSettings(ids.a, { slaMinutes: 15, includeContact: false });
    const out = outbox();
    let tries = 0;
    const down = async (messages: SystemMessage[]) => (tries++, messages.map(() => "connection_refused" as const));
    const leads = [];
    for (let i = 0; i < 6; i++) leads.push((await importLead()).row);
    // One try in a round, not one for each row.
    await sendPendingNotifications(down, out.post);
    expect(tries).toBe(1);
    // Slack works: it got them all, and gets none again.
    expect(out.slack).toHaveLength(6);
    for (let i = 0; i < 45; i++) {
      await pass(1);
      await sendPendingNotifications(down, out.post);
    }
    expect(tries).toBeLessThan(8);
    expect(out.slack).toHaveLength(6);

    await updateLead(leads[0].id, ids.a, leads[0].version, { ownerId: ids.a });
    await db.delete(lead).where(eq(lead.id, leads[1].id));
    await pass(60);
    await sendPendingNotifications(out.send, out.post);
    const got = (key: keyof typeof ids) => out.mails.filter((m) => m.to === emails(key)).map((m) => Number(/\d+/.exec(m.subject)?.[0]));
    expect([got("a"), got("b")]).toEqual([[5], [4]]);
    expect(await pending()).toHaveLength(0);
    await pass(60);
    await sendPendingNotifications(out.send, out.post);
    expect([got("a"), out.slack.length]).toEqual([[5], 6]);
  });

  it("of another kind go out a few a minute after an outage", async () => {
    const connections = await db.insert(metaConnection).values(Array.from({ length: 12 }, (_, i) => ({ id: randomUUID(), kind: "zernio" as const, label: `Login ${i}`, zernioAccountId: `zacc_out_${i}`, status: "needs_reconnect" as const, problem: "meta_190" }))).returning({ id: metaConnection.id });
    await db.insert(notification).values(connections.map((c) => ({ kind: "connection_broken" as const, subjectId: c.id })));
    await pass(30);
    const rounds = [];
    for (let i = 0; i < 4; i++) {
      const out = outbox();
      await sendPendingNotifications(out.send, out.post);
      rounds.push(out.mails.filter((m) => m.to === emails("a")).length);
    }
    expect(rounds).toEqual([5, 5, 2, 0]);
  });

  it("reach a member the server dropped in the middle, and nobody twice", async () => {
    await saveNotificationPreferences(ids.b, { leadAlerts: "all", digest: "weekly", alerts: true });
    const { row } = await importLead();
    await updateLead(row.id, ids.a, row.version, { ownerId: ids.a });
    const got: string[] = [];
    /** The owner's mails are lost while the others' go. */
    const half = async (messages: SystemMessage[]) => messages.map((m) => (m.to === emails("a") ? ("timeout" as const) : (got.push(m.to), null)));
    const out = outbox();
    await sendPendingNotifications(half, out.post);
    expect(ours(got.map((to) => ({ to }) as SystemMessage))).toEqual([emails("b")]);
    await pass(5);
    await sendPendingNotifications(out.send, out.post);
    expect(ours(out.mails)).toEqual([emails("a")]);

    // As one summary: only the owner of these is left.
    got.length = 0;
    out.mails.length = 0;
    for (let i = 0; i < 4; i++) {
      const more = (await importLead()).row;
      await updateLead(more.id, ids.a, more.version, { ownerId: ids.a });
    }
    await pass(11);
    await sendPendingNotifications(half, out.post);
    expect(got.filter((to) => to === emails("b"))).toHaveLength(1);
    await pass(5);
    await sendPendingNotifications(out.send, out.post);
    expect(ours(out.mails)).toEqual([emails("a")]);
    expect(out.mails[0].subject).toContain("4");
    expect(await pending()).toHaveLength(0);
  });

  it("wait for the channel together: one try a pause however many there are, everything due after the first that goes, or a new setting", async () => {
    const connections = await db.insert(metaConnection).values(Array.from({ length: 40 }, (_, i) => ({ id: randomUUID(), kind: "zernio" as const, label: `Login ${i}`, zernioAccountId: `zacc_pause_${i}`, status: "needs_reconnect" as const, problem: "meta_190" }))).returning({ id: metaConnection.id });
    await db.insert(notification).values(connections.map((c) => ({ kind: "connection_broken" as const, subjectId: c.id })));
    let tries = 0;
    const refused = async (messages: SystemMessage[]) => (tries++, messages.map(() => "wrong_password" as const));
    const out = outbox();
    for (let minute = 0; minute < 12 * 60; minute += 5) {
      await sendPendingNotifications(refused, out.post);
      await pass(5);
    }
    // At 0, 5, 15 … 390 minutes, then every hour.
    expect(tries).toBe(18);
    // The password is corrected: not an hour later, but now.
    await db.insert(appSetting).values({ name: "system_smtp", value: JSON.stringify({ trusted: true }), updatedAt: new Date() });
    await db.update(notificationPause).set({ pausedUntil: new Date(Date.now() + 3_600_000) });
    const { row } = await importLead();
    await sendPendingNotifications(out.send, out.post);
    await db.delete(appSetting).where(eq(appSetting.name, "system_smtp"));
    expect(out.mails.some((m) => m.text.includes(row.id))).toBe(true);
    expect(await db.select().from(notificationPause)).toEqual([]);
    for (let i = 0; i < 7; i++) await sendPendingNotifications(out.send, out.post);
    expect(await pending()).toHaveLength(0);
  });

  it("are no news after a day or once somebody took care of the lead", async () => {
    const [old, contacted, moved, waiting] = [(await importLead()).row, (await importLead()).row, (await importLead()).row, (await importLead()).row];
    await db.update(notification).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(notification.subjectId, old.id));
    await logContact(contacted.id, ids.a, "call");
    await updateLead(moved.id, ids.a, moved.version, { stage: "qualified" });
    const out = outbox();
    await sendPendingNotifications(out.send, out.post);
    expect([old, contacted, moved, waiting].map((l) => out.mails.some((m) => m.text.includes(l.id)))).toEqual([false, false, false, true]);
    expect(await pending()).toHaveLength(0);
  });

  it("about what autopilot changed, and every change of unknown outcome, outlast an outage and the clean-up", async () => {
    const made = [];
    for (const errorCode of [null, ...UNKNOWN_OUTCOMES]) {
      const objectId = digits();
      const [{ id }] = await db.insert(adChange).values({ connectionId: randomUUID(), source: "native", adAccountId: OURS, objectType: "ad", objectId, objectName: `Ad ${objectId}`, field: "status", before: "active", after: "paused", actor: "autopilot", idempotencyKey: `autopilot:${randomUUID()}` }).returning({ id: adChange.id });
      await db.update(adChange).set(errorCode ? { state: "failed", errorCode } : { state: "applied", readBack: "paused", appliedAt: new Date() }).where(eq(adChange.id, id));
      await db.insert(notification).values({ kind: "ad_change", subjectId: id });
      made.push({ objectId, errorCode });
    }
    const out = outbox();
    await sendPendingNotifications(async (messages) => messages.map(() => "connection_refused" as const), out.post);
    await pass(12 * 60);
    await pruneOld();
    for (let i = 0; i < 2; i++) await sendPendingNotifications(out.send, out.post);
    const mails = out.mails.filter((m) => m.to === emails("a"));
    for (const { objectId, errorCode } of made) {
      const about = mails.filter((m) => m.subject.includes(objectId));
      expect(about, String(errorCode)).toHaveLength(1);
      expect(/^(Not known|Nie wiadomo)/.test(about[0].subject), `${errorCode}: ${about[0].subject}`).toBe(errorCode !== null);
    }
    expect(await pending()).toHaveLength(0);
  });

  it("claimed by a worker that was killed come back", async () => {
    const { row } = await importLead();
    // As a kill leaves it: the mail server never answers.
    let started = () => {};
    const sending = new Promise<void>((resolve) => (started = resolve));
    void sendPendingNotifications(() => (started(), new Promise(() => {})), async () => null);
    await sending;
    const out = outbox();
    await sendPendingNotifications(out.send, out.post);
    expect(out.mails).toHaveLength(0);
    await pass(11);
    await sendPendingNotifications(out.send, out.post);
    expect(out.mails.some((m) => m.text.includes(row.id))).toBe(true);
  });

  it("a row that throws is put back for another try and the rest of the batch is still sent", async () => {
    const first = await importLead();
    const second = await importLead();
    const out = outbox();
    let calls = 0;
    const send = async (messages: SystemMessage[]) => {
      if (++calls === 1) throw new Error("smtp exploded");
      return out.send(messages);
    };
    await sendPendingNotifications(send, out.post);
    expect(calls).toBe(2);
    const [failed] = await db.select().from(notification).where(and(eq(notification.kind, "lead_new"), sql`${notification.sentAt} is null`));
    expect([first.row.id, second.row.id]).toContain(failed.subjectId);
    expect(failed.retryAt).not.toBeNull();
    expect(out.mails.some((m) => m.text.includes(first.row.id === failed.subjectId ? second.row.id : first.row.id))).toBe(true);
  });

  it("an unreadable Slack webhook means no Slack, and email alerts still go out", async () => {
    await saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "pl");
    // As when the key that sealed it was dropped from ENCRYPTION_KEYS.
    await db.execute(sql`update app_setting set value = jsonb_set(value::jsonb, '{url}', '"v9:sealed-elsewhere"')::text where name = 'slack'`);
    const first = await importLead();
    const second = await importLead();
    const out = outbox();
    await sendPendingNotifications(out.send, out.post);
    expect(out.slack).toHaveLength(0);
    for (const id of [first.row.id, second.row.id]) expect(out.mails.some((m) => m.text.includes(id))).toBe(true);
  });
});

describe("reminders", () => {
  it("queue a follow-up once, again only after the time changes, and not for closed leads", async () => {
    const { row } = await importLead();
    await updateLead(row.id, ids.a, row.version, { ownerId: ids.a });
    const set = await setFollowUp(row.id, ids.a, 2, new Date(Date.now() + 60_000));
    expect(set).toEqual({ ok: true, version: 3 });
    const later = new Date(Date.now() + 120_000);
    expect((await queueLeadReminders()).followUps).toBe(0);
    expect((await queueLeadReminders(later)).followUps).toBe(1);
    expect((await queueLeadReminders(later)).followUps).toBe(0);
    // The reminder goes to the owner only.
    await saveNotificationPreferences(ids.b, { leadAlerts: "all", digest: "weekly", alerts: true });
    const out = outbox();
    await sendPendingNotifications(out.send, out.post);
    expect(ours(out.mails.filter((m) => m.subject.includes("Zimowy") && !m.subject.includes("Nowy") && !m.subject.includes("New")))).toEqual([emails("a")]);

    expect((await setFollowUp(row.id, ids.a, 3, new Date(Date.now() + 60_000))).ok).toBe(true);
    expect((await queueLeadReminders(later)).followUps).toBe(1);
    expect((await setFollowUp(row.id, ids.a, 3, null)).ok).toBe(false);

    // Closing the lead clears the date.
    await setFollowUp(row.id, ids.a, 4, new Date(Date.now() + 60_000));
    await updateLead(row.id, ids.a, 5, { stage: "lost" });
    const [closed] = await db.select().from(lead).where(eq(lead.id, row.id));
    expect(closed.followUpAt).toBeNull();
    expect((await queueLeadReminders(later)).followUps).toBe(0);
    const history = await db.select().from(leadEvent).where(and(eq(leadEvent.leadId, row.id), eq(leadEvent.type, "follow_up")));
    expect(history.at(-1)?.toValue).toBeNull();
  });

  it("queue a meeting reminder once at the team's lead time, again after a new time, only in Meeting booked (feature 017)", async () => {
    await saveAlertSettings(ids.a, { slaMinutes: 15, includeContact: false, meetingReminderMinutes: 30 });
    await saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "en");
    const { row } = await importLead();
    // The new-lead alerts go first.
    await sendPendingNotifications(outbox().send, outbox().post);
    const meetingAt = new Date(Date.now() + 3 * 3_600_000);
    expect((await updateLead(row.id, ids.a, row.version, { ownerId: ids.a, stage: "meeting_booked", meetingAt: meetingAt.toISOString() })).ok).toBe(true);
    const at = (minutesBefore: number) => new Date(meetingAt.getTime() - minutesBefore * 60_000);
    expect((await queueLeadReminders(at(31))).meetings).toBe(0);
    expect((await queueLeadReminders(at(30))).meetings).toBe(1);
    expect((await queueLeadReminders(at(10))).meetings).toBe(0);
    expect((await pending("lead_meeting")).map((n) => n.channel).sort()).toEqual(["email", "slack"]);

    // Only the owner gets the email; the Slack message carries no contact details.
    await saveNotificationPreferences(ids.b, { leadAlerts: "all", digest: "weekly", alerts: true });
    const out = outbox();
    await sendPendingNotifications(out.send, out.post);
    expect(ours(out.mails)).toEqual([emails("a")]);
    expect(out.mails[0].subject).toContain("Zimowy");
    expect(out.slack).toHaveLength(1);
    expect(out.slack[0]).not.toMatch(/Anna Secret|anna\.secret/);

    // A new time re-arms it; a reminder of a time since changed is dropped.
    const [current] = await db.select().from(lead).where(eq(lead.id, row.id));
    const moved = new Date(meetingAt.getTime() + 3_600_000);
    expect((await updateLead(row.id, ids.a, current.version, { meetingAt: moved.toISOString() })).ok).toBe(true);
    expect((await queueLeadReminders(new Date(moved.getTime() - 20 * 60_000))).meetings).toBe(1);
    const [rearmed] = await db.select().from(lead).where(eq(lead.id, row.id));
    expect((await updateLead(row.id, ids.a, rearmed.version, { stage: "qualified" })).ok).toBe(true);
    const dropped = outbox();
    await sendPendingNotifications(dropped.send, dropped.post);
    expect(dropped.mails).toHaveLength(0);
    expect(dropped.slack).toHaveLength(0);
    // Not in Meeting booked: no reminder for a new time either.
    const [qualified] = await db.select().from(lead).where(eq(lead.id, row.id));
    await updateLead(row.id, ids.a, qualified.version, { meetingAt: new Date(moved.getTime() + 3_600_000).toISOString() });
    expect((await queueLeadReminders(new Date(moved.getTime() + 3_600_000 - 60_000))).meetings).toBe(0);
  });

  it("queue one SLA alert per uncontacted lead past the team's limit", async () => {
    await saveAlertSettings(ids.a, { slaMinutes: 30, includeContact: false });
    const late = await importLead({ createdTime: new Date(Date.now() - 31 * 60_000).toISOString() });
    const contacted = await importLead({ createdTime: new Date(Date.now() - 40 * 60_000).toISOString() });
    await importLead({ createdTime: new Date(Date.now() - 5 * 60_000).toISOString() });
    await logContact(contacted.row.id, ids.a, "call");
    expect((await queueLeadReminders()).sla).toBe(1);
    expect((await queueLeadReminders()).sla).toBe(0);
    expect((await pending("lead_sla")).map((n) => n.subjectId)).toEqual([late.row.id]);
  });

  it("a burst of SLA alerts becomes one summary per channel", async () => {
    await saveAlertSettings(ids.a, { slaMinutes: 30, includeContact: false });
    await saveSlack(ids.a, "https://hooks.slack.com/services/T1/B2/abc123", "en");
    for (let i = 0; i < 22; i++) await importLead({ createdTime: new Date(Date.now() - 31 * 60_000).toISOString() });
    // The new-lead alerts of the burst go first (their own summary).
    await sendPendingNotifications(outbox().send, outbox().post);
    expect((await queueLeadReminders()).sla).toBe(22);
    const out = outbox();
    await sendPendingNotifications(out.send, out.post);
    expect(out.slack).toEqual([expect.stringContaining("22 leads are waiting without contact")]);
    expect(ours(out.mails).sort()).toEqual(Object.keys(ids).map((k) => emails(k as keyof typeof ids)).sort());
    expect(out.mails.every((m) => !m.subject.includes("Zimowy"))).toBe(true);
    expect(await pending()).toHaveLength(0);
  });
});

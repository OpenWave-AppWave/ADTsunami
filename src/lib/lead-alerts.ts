import { and, eq, gt, inArray, isNotNull, isNull, lte, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, appSetting, DIGEST_PREFERENCES, lead, LEAD_ALERT_PREFERENCES, leadEvent, type LeadStage, memberPreference, notification, user } from "@/db/schema";
import { db } from "@/lib/db";
import type { LeadAlertKind } from "@/lib/lead-messages";
import { isLocale, type Locale } from "@/lib/locale";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { postSlack, type SlackError, slackWebhookUrl } from "@/lib/slack";
import { actorIsActive, type Allowed, type Result, type Tx } from "@/lib/team";

// Speed to lead (feature 009): team settings, the member's own alert preference, routing and alerts of new leads, and
// the worker's follow-up and SLA reminders.

const DAY_MS = 86_400_000;
const SLACK_AAD = "app_setting:slack:url";
const CLOSED: LeadStage[] = ["won", "lost", "disqualified", "unreachable"];
// A paid lead whose ad is not resolved yet may not be ours (same rule as the leads list).
const resolved = sql`(${lead.organic} or ${lead.adAccountId} is not null)`;

const routingStored = z.object({ enabled: z.boolean(), memberIds: z.array(z.string()), next: z.number().int().min(0) });
// Feature 017 added the meeting reminder: settings saved before it read with its default.
const alertsStored = z.object({ slaMinutes: z.number().int().min(1).max(1440), includeContact: z.boolean(), meetingReminderMinutes: z.number().int().min(5).max(1440).default(60) });
// `refusedAt`: the last message Slack refused, until a later one goes out or a webhook is saved anew.
const slackStored = z.object({ url: z.string(), last4: z.string(), locale: z.string(), refusedAt: z.iso.datetime().optional() });
export const DEFAULT_ALERTS = { slaMinutes: 15, includeContact: false, meetingReminderMinutes: 60 };

/** Team settings stored as JSON in `app_setting` (features 009, 010, 012, 014, 019 and 028). */
type SettingName = "lead_routing" | "lead_alerts" | "slack" | "team_time_zone" | "slack_summary" | "ad_scoring" | "change_notifications" | "publish_pages" | "ai_text" | "manager_rules" | "manager_autopilot_global" | "report_brand" | "library_news";
export async function readSetting<T>(name: SettingName, schema: z.ZodType<T>, tx: Tx | typeof db = db): Promise<T | null> {
  const [row] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, name));
  return row ? (schema.safeParse(JSON.parse(row.value)).data ?? null) : null;
}

export async function writeSetting(tx: Tx, name: SettingName, value: object, memberId: string) {
  const row = { value: JSON.stringify(value), updatedById: memberId, updatedAt: new Date() };
  await tx.insert(appSetting).values({ name, ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
}

/** SLA minutes, whether alerts carry the lead's contact details and the meeting reminder's lead time (defaults: 15 min, off, 60 min). */
export async function alertSettings() {
  return (await readSetting("lead_alerts", alertsStored)) ?? DEFAULT_ALERTS;
}

/** What `/settings/leads` shows: rotation (all active members when never saved), alerts, Slack's last 4 characters. */
export async function leadSettings() {
  const [routing, alerts, slack] = await Promise.all([
    readSetting("lead_routing", routingStored),
    alertSettings(),
    db
      .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
      .from(appSetting)
      .leftJoin(user, eq(user.id, appSetting.updatedById))
      .where(eq(appSetting.name, "slack")),
  ]);
  const saved = slack[0] ? slackStored.safeParse(JSON.parse(slack[0].value)).data : undefined;
  return {
    routing: { enabled: routing?.enabled ?? false, memberIds: routing?.memberIds ?? null },
    alerts,
    slack: saved ? { last4: saved.last4, updatedAt: slack[0].updatedAt, updatedBy: slack[0].updatedBy, refusedAt: saved.refusedAt ? new Date(saved.refusedAt) : null } : null,
  };
}

const routingInput = z.object({ enabled: z.boolean(), memberIds: z.array(z.string().min(1).max(100)).max(500) });

/** Turns round-robin on or off and sets who is in the rotation (members that exist; inactive ones are skipped later). */
export async function saveRouting(memberId: string, input: z.input<typeof routingInput>): Promise<Result> {
  const parsed = routingInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const ids = [...new Set(parsed.data.memberIds)];
  return db.transaction(async (tx) => {
    const known = ids.length ? await tx.select({ id: user.id }).from(user).where(inArray(user.id, ids)) : [];
    if (known.length !== ids.length) return { ok: false, error: "invalid" };
    if (parsed.data.enabled && !ids.length) return { ok: false, error: "routing_empty" };
    const [current] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "lead_routing")).for("update");
    const next = current ? (routingStored.safeParse(JSON.parse(current.value)).data?.next ?? 0) : 0;
    await writeSetting(tx, "lead_routing", { enabled: parsed.data.enabled, memberIds: ids, next: ids.length ? next % ids.length : 0 }, memberId);
    await tx.insert(accountEvent).values({ type: "lead_routing_saved", actorId: memberId });
    return { ok: true };
  });
}

/** SLA minutes (1–1440), whether alerts carry contact details and minutes before a meeting to remind (5–1440). */
export async function saveAlertSettings(memberId: string, input: z.input<typeof alertsStored>): Promise<Result> {
  const parsed = alertsStored.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  await db.transaction(async (tx) => {
    await writeSetting(tx, "lead_alerts", parsed.data, memberId);
    await tx.insert(accountEvent).values({ type: "lead_alerts_saved", actorId: memberId, detail: `${parsed.data.slaMinutes} min · ${parsed.data.meetingReminderMinutes} min` });
  });
  return { ok: true };
}

/** Stores a Slack incoming webhook URL (hooks.slack.com/services/… only), encrypted; messages use the saver's language. */
export async function saveSlack(memberId: string, url: string, locale: Locale, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result> {
  const valid = slackWebhookUrl(url);
  if (!valid) return { ok: false, error: "slack_url_invalid" };
  const last4 = valid.slice(-4);
  return db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    await writeSetting(tx, "slack", { url: encryptSecret(valid, SLACK_AAD), last4, locale }, memberId);
    await tx.insert(accountEvent).values({ type: "slack_saved", actorId: memberId, detail: `…${last4}` });
    return { ok: true };
  });
}

export async function removeSlack(memberId: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result> {
  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [removed] = await tx.delete(appSetting).where(eq(appSetting.name, "slack")).returning({ value: appSetting.value });
    if (!removed) return { ok: false, error: "not_found" };
    await tx.insert(accountEvent).values({ type: "slack_removed", actorId: memberId, detail: `…${slackStored.parse(JSON.parse(removed.value)).last4}` });
    return { ok: true };
  });
}

/** The decrypted Slack webhook and its message language, for the outbox only; `sealed`: the address as it is stored. */
export type SlackTarget = { url: string; locale: Locale; sealed: string };
export async function slackWebhook(): Promise<SlackTarget | null> {
  const saved = await readSetting("slack", slackStored);
  return saved ? { url: decryptSecret(saved.url, SLACK_AAD), locale: isLocale(saved.locale) ? saved.locale : "pl", sealed: saved.url } : null;
}

/** When Slack last refused a message and none went out since; null when it takes them, or no webhook is saved. */
export async function slackRefusedAt(): Promise<Date | null> {
  const refusedAt = (await readSetting("slack", slackStored))?.refusedAt;
  return refusedAt ? new Date(refusedAt) : null;
}

/**
 * Posts to the team's webhook and keeps in its setting whether Slack refused the message, so that the team sees it. Only
 * for the address that was used: one saved meanwhile refused nothing. `updated_at` stays the time a member saved it.
 */
export async function postToSlack({ url, sealed }: SlackTarget, text: string, post = postSlack): Promise<SlackError | null> {
  const error = await post(url, text);
  if (error === "slack_unavailable") return error;
  const value = error ? sql`jsonb_set(value::jsonb, '{refusedAt}', to_jsonb(${new Date().toISOString()}::text))` : sql`value::jsonb - 'refusedAt'`;
  try {
    await db.execute(sql`update app_setting set value = (${value})::text where name = 'slack' and value::jsonb ->> 'url' = ${sealed} ${error ? sql`` : sql`and value::jsonb ->> 'refusedAt' is not null`}`);
  } catch {
    // Not worth an error: the caller would post the message again.
    console.error("slack: its answer was not kept");
  }
  return error;
}

/** Posts `text` to the saved Slack webhook. */
export async function sendSlackTest(text: string): Promise<Result> {
  const slack = await slackWebhook();
  if (!slack) return { ok: false, error: "not_found" };
  const error = await postToSlack(slack, text);
  return error ? { ok: false, error } : { ok: true };
}

// ---- The member's own preferences

const preferencesInput = z.object({ leadAlerts: z.enum(LEAD_ALERT_PREFERENCES), digest: z.enum(DIGEST_PREFERENCES), alerts: z.boolean() });
export type NotificationPreferences = z.infer<typeof preferencesInput>;

/** Lead emails, the email report and alert emails (defaults: mine, weekly, on). */
export async function notificationPreferences(userId: string): Promise<NotificationPreferences> {
  const [row] = await db
    .select({ leadAlerts: memberPreference.leadAlerts, digest: memberPreference.digest, alerts: memberPreference.alerts })
    .from(memberPreference)
    .where(eq(memberPreference.userId, userId));
  return row ?? { leadAlerts: "mine", digest: "weekly", alerts: true };
}

export async function saveNotificationPreferences(userId: string, input: unknown): Promise<Result> {
  const parsed = preferencesInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const row = { ...parsed.data, updatedAt: new Date() };
  await db.insert(memberPreference).values({ userId, ...row }).onConflictDoUpdate({ target: memberPreference.userId, set: row });
  return { ok: true };
}

// ---- Routing and alerts

/** Queues one alert per lead: email, and Slack when a webhook is saved. */
async function queueLeadAlerts(tx: Tx, kind: LeadAlertKind, leads: { id: string; detail?: string | null }[]) {
  if (!leads.length) return;
  const [slack] = await tx.select({ name: appSetting.name }).from(appSetting).where(eq(appSetting.name, "slack"));
  const channels = slack ? (["email", "slack"] as const) : (["email"] as const);
  await tx.insert(notification).values(leads.flatMap((l) => channels.map((channel) => ({ kind, channel, subjectId: l.id, detail: l.detail ?? null }))));
}

/**
 * Runs once per lead, in the transaction that stores it or links it to one of our ad accounts: assigns an owner by
 * round-robin when that is on and the lead has none, and queues the new-lead alert unless the lead is older than 24 h
 * (first sync of an old form). Leads not known to be ours yet, erased leads and leads already handled are skipped.
 */
export async function leadIntake(tx: Tx, ids: string[], now = new Date()) {
  if (!ids.length) return;
  const leads = await tx
    .update(lead)
    .set({ intakeAt: now })
    .where(and(inArray(lead.id, ids), isNull(lead.intakeAt), isNull(lead.erasedAt), resolved))
    .returning({ id: lead.id, ownerId: lead.ownerId, createdTime: lead.createdTime });
  if (!leads.length) return;
  const unowned = leads.filter((l) => !l.ownerId);
  if (unowned.length) {
    // The row lock serialises imports: each one takes the next slot and moves the pointer on.
    const [row] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "lead_routing")).for("update");
    const routing = row ? routingStored.safeParse(JSON.parse(row.value)).data : undefined;
    if (routing?.enabled && routing.memberIds.length) {
      const { memberIds } = routing;
      const active = new Set(
        (await tx.select({ id: user.id }).from(user).where(and(inArray(user.id, memberIds), isNull(user.deactivatedAt)))).map((m) => m.id),
      );
      let next = routing.next % memberIds.length;
      for (const l of unowned) {
        const offset = memberIds.findIndex((_, k) => active.has(memberIds[(next + k) % memberIds.length]));
        if (offset < 0) break;
        const slot = (next + offset) % memberIds.length;
        await tx.update(lead).set({ ownerId: memberIds[slot], version: sql`${lead.version} + 1` }).where(eq(lead.id, l.id));
        await tx.insert(leadEvent).values({ leadId: l.id, type: "owner", actorId: null, toValue: memberIds[slot], createdAt: now });
        next = (slot + 1) % memberIds.length;
      }
      await tx.update(appSetting).set({ value: JSON.stringify({ ...routing, next }) }).where(eq(appSetting.name, "lead_routing"));
    }
  }
  await queueLeadAlerts(
    tx,
    "lead_new",
    leads.filter((l) => now.getTime() - l.createdTime.getTime() <= DAY_MS),
  );
}

/** Meetings to remind of at `now`: those starting after `now` and at most `minutes` later (feature 017). */
export const meetingReminderWindow = (now: Date, minutes: number) => ({ after: now, until: new Date(now.getTime() + minutes * 60_000) });

/**
 * One worker tick: queues a follow-up reminder for each lead whose next contact time has come (once per time set; not
 * for closed leads), one SLA alert per lead still uncontacted past the team's limit (leads younger than 24 h), and a
 * meeting reminder once per meeting time of a lead in Meeting booked, the team's lead time before it. None for a lead
 * taken out of the statistics.
 */
export async function queueLeadReminders(now = new Date()) {
  const { slaMinutes, meetingReminderMinutes } = await alertSettings();
  const meetings = meetingReminderWindow(now, meetingReminderMinutes);
  return db.transaction(async (tx) => {
    const due = await tx
      .update(lead)
      .set({ followUpNotifiedAt: now })
      .where(and(isNotNull(lead.followUpAt), lte(lead.followUpAt, now), isNull(lead.followUpNotifiedAt), notInArray(lead.stage, CLOSED), isNull(lead.erasedAt), isNull(lead.excludedAt), resolved))
      .returning({ id: lead.id, followUpAt: lead.followUpAt });
    const late = await tx
      .update(lead)
      .set({ slaAlertedAt: now })
      .where(
        and(
          eq(lead.stage, "new"),
          isNull(lead.firstContactAt),
          isNull(lead.slaAlertedAt),
          isNotNull(lead.intakeAt),
          isNull(lead.erasedAt), isNull(lead.excludedAt),
          lte(lead.createdTime, new Date(now.getTime() - slaMinutes * 60_000)),
          gt(lead.createdTime, new Date(now.getTime() - DAY_MS)),
        ),
      )
      .returning({ id: lead.id });
    const soon = await tx
      .update(lead)
      .set({ meetingRemindedAt: now })
      .where(and(eq(lead.stage, "meeting_booked"), gt(lead.meetingAt, meetings.after), lte(lead.meetingAt, meetings.until), isNull(lead.meetingRemindedAt), isNull(lead.erasedAt), isNull(lead.excludedAt), resolved))
      .returning({ id: lead.id, meetingAt: lead.meetingAt });
    await queueLeadAlerts(tx, "lead_follow_up", due.map((l) => ({ id: l.id, detail: l.followUpAt?.toISOString() })));
    await queueLeadAlerts(tx, "lead_sla", late);
    await queueLeadAlerts(tx, "lead_meeting", soon.map((l) => ({ id: l.id, detail: l.meetingAt?.toISOString() })));
    return { followUps: due.length, sla: late.length, meetings: soon.length };
  });
}

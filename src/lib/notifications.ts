import { and, eq, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { createFormatter, createTranslator } from "next-intl";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { ad, adAccount, adChange, campaign, lead, type LeadAlertPreference, memberPreference, metaConnection, NOTIFICATION_CHANNELS, NOTIFICATION_KINDS, notification, oceanInbox, oceanProposal, user, zernioDelivery } from "@/db/schema";
import { type ChangeT, isUnknown, UNKNOWN_OUTCOMES } from "@/lib/ad-change-text";
import { rowChanges } from "@/lib/ad-edit-words";
import { db } from "@/lib/db";
import { alertMail, alertSlack } from "@/lib/alert-messages";
import { alertToNotify } from "@/lib/alerts";
import { alertSettings, type SlackTarget, slackWebhook } from "@/lib/lead-alerts";
import { batchMail, batchSlack, LEAD_ALERT_KINDS, type LeadAlertKind, leadAlertMail, leadAlertSlack, type LeadFacts, type Render } from "@/lib/lead-messages";
import { isLocale, type Locale } from "@/lib/locale";
import { postSlack, slackEscape } from "@/lib/slack";
import { sendSystemMails, smtpWaits, type SystemMessage } from "@/lib/system-mail";
import type { Tx } from "@/lib/team";

type Kind = (typeof NOTIFICATION_KINDS)[number];
type Channel = (typeof NOTIFICATION_CHANNELS)[number];
const MESSAGES = { pl, en } as const;
const BATCH = 20;
// More lead alerts of one kind than this waiting at once become one summary per channel.
const SUMMARY_OVER = 20;
const MAX_ATTEMPTS = 3;
const RETRY_MS = 5 * 60_000;
const KEEP_MS = 30 * 24 * 60 * 60_000;
const KNOWN_REASONS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]);
const CLOSED = new Set(["won", "lost", "disqualified", "unreachable"]);
// The app's time zone (src/i18n/request.ts): times in alerts read as on the panel.
const TIME_ZONE = "Europe/Warsaw";

/** Records a transition to email about; call inside the transaction that made the transition, so it is sent once. */
export async function queueNotification(tx: Tx, kind: Kind, subjectId: string, detail: string | null = null) {
  await tx.insert(notification).values({ kind, subjectId, detail });
}

type Mail = Omit<SystemMessage, "to">;
type Member = { id: string; email: string; locale: Locale; leadAlerts: LeadAlertPreference; alerts: boolean };
type Row = { id: string; kind: Kind; channel: Channel; subject_id: string; detail: string | null; attempts: number };
type Team = { includeContact: boolean; slaMinutes: number };

/** What one claimed row says: who gets it and its text per language; null when its subject is no longer in that state. */
type Prepared = { to: Member[]; mail: (locale: Locale) => Mail; slack?: (locale: Locale) => string } | null;

const translator = (locale: Locale) => createTranslator({ locale, messages: MESSAGES[locale] });
// Names come from Meta or Zernio: one line in the subject, escaped in HTML by systemMailHtml.
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 120);

function render(locale: Locale, team: Team): Render {
  const format = createFormatter({ locale, timeZone: TIME_ZONE });
  return {
    t: createTranslator({ locale, messages: MESSAGES[locale], namespace: "notifications.lead" }),
    when: (date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" }),
    baseUrl: process.env.BETTER_AUTH_URL ?? "",
    ...team,
  };
}

const owner = alias(user, "owner");

/** The lead an alert is about, or null when the alert is no longer true (gone, erased, not counted, contacted, date changed, stage moved on). */
async function leadFacts(kind: LeadAlertKind, id: string, detail: string | null): Promise<(LeadFacts & { ownerId: string | null }) | null> {
  const [row] = await db
    .select({
      id: lead.id,
      formName: lead.formName,
      campaignName: sql<string | null>`coalesce(${campaign.name}, ${ad.campaignName})`,
      adName: ad.name,
      organic: lead.organic,
      createdTime: lead.createdTime,
      ownerId: lead.ownerId,
      ownerName: owner.name,
      followUpAt: lead.followUpAt,
      meetingAt: lead.meetingAt,
      fullName: lead.fullName,
      email: lead.email,
      phone: lead.phone,
      stage: lead.stage,
      firstContactAt: lead.firstContactAt,
    })
    .from(lead)
    .leftJoin(ad, eq(ad.id, lead.adId))
    .leftJoin(campaign, eq(campaign.id, lead.campaignId))
    .leftJoin(owner, eq(owner.id, lead.ownerId))
    .where(and(sql`${lead.id}::text = ${id}`, isNull(lead.erasedAt), isNull(lead.excludedAt), or(eq(lead.organic, true), sql`${lead.adAccountId} is not null`)));
  if (!row) return null;
  if (kind === "lead_follow_up" && (row.followUpAt?.toISOString() !== detail || CLOSED.has(row.stage))) return null;
  if (kind === "lead_sla" && (row.stage !== "new" || row.firstContactAt)) return null;
  if (kind === "lead_meeting" && (row.meetingAt?.toISOString() !== detail || row.stage !== "meeting_booked")) return null;
  return row;
}

/**
 * Who gets a lead alert by email. New lead and SLA: members with `all`, plus the owner with `mine` — or every `mine`
 * member when the lead has no active owner. Follow-up and meeting: the owner, or `all` and `mine` members when it has none.
 */
function leadRecipients(kind: LeadAlertKind, ownerId: string | null, members: Member[]) {
  const ownerActive = members.some((m) => m.id === ownerId);
  if ((kind === "lead_follow_up" || kind === "lead_meeting") && ownerActive) return members.filter((m) => m.id === ownerId && m.leadAlerts !== "off");
  return members.filter((m) => m.leadAlerts === "all" || (m.leadAlerts === "mine" && (!ownerActive || m.id === ownerId)));
}

async function prepare(row: Row, members: Member[], team: () => Promise<Team>): Promise<Prepared> {
  const base = process.env.BETTER_AUTH_URL;
  if (row.kind === "alert_opened") {
    // Resolved or snoozed since it was queued: nothing to say.
    const facts = await alertToNotify(row.subject_id);
    if (!facts) return null;
    const args = (locale: Locale) => [facts, translator(locale), createFormatter({ locale, timeZone: TIME_ZONE }), base ?? ""] as const;
    return { to: members.filter((m) => m.alerts), mail: (locale) => alertMail(...args(locale)), slack: (locale) => alertSlack(...args(locale)) };
  }
  if (row.kind === "ad_change") {
    const [c] = await db
      .select({ objectType: adChange.objectType, name: adChange.objectName, field: adChange.field, before: adChange.before, after: adChange.after, currency: adChange.currency, errorCode: adChange.errorCode, account: adAccount.name, member: user.name })
      .from(adChange)
      .leftJoin(user, eq(user.id, adChange.requestedBy))
      .leftJoin(adAccount, eq(adAccount.id, adChange.adAccountId))
      .where(and(sql`${adChange.id}::text = ${row.subject_id}`, or(eq(adChange.state, "applied"), inArray(adChange.errorCode, ["edit_not_kept", ...UNKNOWN_OUTCOMES]))));
    if (!c) return null;
    const url = new URL("/changes", base).toString();
    const values = (locale: Locale) => {
      const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "changes" }) as unknown as ChangeT;
      const format = createFormatter({ locale, timeZone: TIME_ZONE });
      // What was asked for, and that Meta shows something else or did not answer; the text around it adds the full stop.
      const told = c.errorCode === "edit_not_kept" || isUnknown(c.errorCode) ? c.errorCode : null;
      const said = [...(told ? [translator(locale)(`errors.${told}`).replace(/\.$/, "")] : []), ...rowChanges({ t, format, locale }, c)];
      return {
        outcome: isUnknown(c.errorCode) ? "unknown" : "done",
        object: t(`objects.${c.objectType}`),
        name: oneLine(c.name),
        account: oneLine(c.account ?? ""),
        // An edit may change several settings, each with a name or a list of places in it.
        change: said.join("; ").replace(/[\r\n]+/g, " ").slice(0, 1000),
        // No member: the account's autopilot made it (feature 019).
        member: oneLine(c.member ?? t("autopilot")),
        url,
      };
    };
    return {
      to: members,
      mail: (locale) => {
        const t = translator(locale);
        const v = values(locale);
        return {
          subject: t("notifications.adChange.subject", v),
          text: t("notifications.adChange.body", v),
          html: {
            preheader: t("notifications.adChange.preheader", v),
            heading: t("notifications.adChange.heading", v),
            paragraphs: [t("notifications.adChange.intro", v)],
            button: { label: t("notifications.adChange.button"), url },
            footer: t("notifications.footer"),
          },
        };
      },
      slack: (locale) => {
        const v = values(locale);
        return translator(locale)("notifications.adChange.slack", { ...v, name: slackEscape(v.name), change: slackEscape(v.change), account: slackEscape(v.account), member: slackEscape(v.member) });
      },
    };
  }
  if (row.kind === "connection_broken") {
    const [c] = await db
      .select({ label: metaConnection.label, problem: metaConnection.problem })
      .from(metaConnection)
      .where(and(eq(metaConnection.id, row.subject_id), eq(metaConnection.status, "needs_reconnect")));
    if (!c) return null;
    const url = new URL("/integrations", base).toString();
    return {
      to: members,
      mail: (locale) => {
        const t = translator(locale);
        const key = `errors.${c.problem}` as "errors.generic";
        const problem = c.problem && t.has(key) ? t(key) : t("notifications.unknownProblem");
        const values = { label: oneLine(c.label), problem, url };
        return {
          subject: t("notifications.connectionBroken.subject", values),
          text: t("notifications.connectionBroken.body", values),
          html: {
            preheader: t("notifications.connectionBroken.preheader"),
            heading: t("notifications.connectionBroken.heading"),
            paragraphs: [t("notifications.connectionBroken.intro", values)],
            button: { label: t("notifications.connectionBroken.button"), url },
            footer: t("notifications.footer"),
          },
        };
      },
    };
  }
  if (row.kind === "ad_account_disabled") {
    const [a] = await db
      .select({ name: adAccount.name, disableReason: adAccount.disableReason })
      .from(adAccount)
      .where(and(eq(adAccount.id, row.subject_id), eq(adAccount.status, 2), eq(adAccount.tracked, true)));
    if (!a) return null;
    const url = new URL(`/accounts/${row.subject_id}`, base).toString();
    return {
      to: members,
      mail: (locale) => {
        const t = translator(locale);
        const reason = t(`accounts.disableReason.${KNOWN_REASONS.has(a.disableReason) ? a.disableReason : "other"}` as "accounts.disableReason.other");
        const values = { name: oneLine(a.name), id: row.subject_id, reason, url };
        return {
          subject: t("notifications.adAccountDisabled.subject", values),
          text: t("notifications.adAccountDisabled.body", values),
          html: {
            preheader: t("notifications.adAccountDisabled.preheader", values),
            heading: t("notifications.adAccountDisabled.heading"),
            paragraphs: [t("notifications.adAccountDisabled.intro", values)],
            button: { label: t("notifications.adAccountDisabled.button"), url },
            footer: t("notifications.footer"),
          },
        };
      },
    };
  }
  const kind = row.kind;
  const facts = await leadFacts(kind, row.subject_id, row.detail);
  if (!facts) return null;
  const settings = await team();
  return {
    to: leadRecipients(kind, facts.ownerId, members),
    mail: (locale) => leadAlertMail(kind, facts, render(locale, settings)),
    slack: (locale) => leadAlertSlack(kind, facts, render(locale, settings)),
  };
}

/** Sends one mail per member in their language; true when the channel failed as a whole (worth another attempt). */
async function mailAll(to: Member[], mail: (locale: Locale) => Mail, send: typeof sendSystemMails, label: string): Promise<boolean> {
  if (!to.length) return false;
  const mails = new Map<Locale, Mail>();
  const messages = to.map((m) => {
    if (!mails.has(m.locale)) mails.set(m.locale, mail(m.locale));
    return { to: m.email, ...(mails.get(m.locale) as Mail) };
  });
  // One SMTP connection for every member; a failure to one never stops the others.
  const results = await send(messages);
  if (results === "not_configured") return false;
  // The server stopped being trusted after the rows were claimed: they wait like the rest.
  if (results === "unconfirmed") return true;
  const failed = results.filter(Boolean);
  if (failed.length) console.error(`notification ${label}: ${failed.length} of ${results.length} not sent (${failed[0]})`);
  return failed.length === results.length;
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : "error");

/** Puts claimed rows back for another try in 5 min × attempts, unless they had their 3 attempts. */
async function rearm(ids: string[]) {
  if (!ids.length) return;
  await db
    .update(notification)
    .set({ sentAt: null, retryAt: sql`now() + ${notification.attempts} * ${RETRY_MS} * interval '1 millisecond'` })
    .where(and(inArray(notification.id, ids), lt(notification.attempts, MAX_ATTEMPTS)));
}

/**
 * More than 20 lead alerts of one kind waiting on one channel: all of them are claimed and sent as one summary. A
 * summary that fails (or throws) puts its rows back for another try.
 */
async function sendSummaries(open: SQL, members: () => Promise<Member[]>, team: () => Promise<Team>, slackTarget: () => Promise<SlackTarget | null>, send: typeof sendSystemMails, post: typeof postSlack) {
  let claimed = 0;
  for (const kind of LEAD_ALERT_KINDS) {
    for (const channel of NOTIFICATION_CHANNELS) {
      const rows = await db.execute<{ id: string }>(sql`
        with pending as (
          select id from ${notification}
          where sent_at is null and kind = ${kind} and channel = ${channel} and ${open} and (retry_at is null or retry_at <= now())
          for update skip locked
        )
        update ${notification} set sent_at = now(), attempts = attempts + 1
        where id in (select id from pending) and (select count(*) from pending) > ${SUMMARY_OVER}
        returning id`);
      const count = rows.rows.length;
      if (!count) continue;
      claimed += count;
      let failed = false;
      try {
        const base = { baseUrl: process.env.BETTER_AUTH_URL ?? "", slaMinutes: (await team()).slaMinutes };
        const t = (locale: Locale) => createTranslator({ locale, messages: MESSAGES[locale], namespace: "notifications.lead" });
        if (channel === "email") {
          const to = (await members()).filter((m) => m.leadAlerts !== "off");
          failed = await mailAll(to, (locale) => batchMail(kind, count, { ...base, t: t(locale) }), send, `${kind} summary`);
        } else {
          const slack = await slackTarget();
          const error = slack && (await post(slack.url, batchSlack(kind, count, { ...base, t: t(slack.locale) })));
          if (error) console.error(`notification ${kind} summary: Slack not sent (${error})`);
          failed = error === "slack_unavailable";
        }
      } catch (error) {
        console.error(`notification ${kind} summary: not sent (${errorName(error)})`);
        failed = true;
      }
      if (failed) await rearm(rows.rows.map((r) => r.id));
    }
  }
  return claimed;
}

/**
 * Sends the outbox: new-lead summaries first, then up to 20 pending rows (two workers never claim the same row). Email
 * rows go to their recipients in their language (team events: every active member; lead alerts: by each member's
 * preference), Slack rows to the team's webhook. A channel that fails as a whole is tried again in 5 min, at most 3
 * times; failures are logged by code only. Returns the rows claimed.
 */
export async function sendPendingNotifications(send = sendSystemMails, post = postSlack): Promise<number> {
  let roster: Member[] | undefined;
  const members = async () =>
    (roster ??= (
      await db
        .select({ id: user.id, email: user.email, locale: user.locale, leadAlerts: memberPreference.leadAlerts, alerts: memberPreference.alerts })
        .from(user)
        .leftJoin(memberPreference, eq(memberPreference.userId, user.id))
        .where(isNull(user.deactivatedAt))
    ).map((m) => ({ id: m.id, email: m.email, locale: isLocale(m.locale) ? m.locale : "en", leadAlerts: m.leadAlerts ?? "mine", alerts: m.alerts ?? true })));
  let settings: Team | undefined;
  const team = async () => (settings ??= await alertSettings());
  // Read once; an unreadable webhook (its key dropped from ENCRYPTION_KEYS) means no Slack, never a stuck outbox.
  let slack: Promise<SlackTarget | null> | undefined;
  const slackTarget = () =>
    (slack ??= slackWebhook().catch((error) => {
      console.error(`notification: Slack webhook unreadable (${errorName(error)})`);
      return null;
    }));
  // While the mail server waits to be confirmed, so does the mail, without using up its tries; Slack goes on. After a day
  // an alert is no news any more.
  const waits = await smtpWaits();
  if (waits) await db.execute(sql`update ${notification} set sent_at = now() where sent_at is null and channel = 'email' and created_at < now() - interval '24 hours'`);
  const open = waits ? sql`channel <> 'email'` : sql`true`;
  const summarized = await sendSummaries(open, members, team, slackTarget, send, post);

  const claimed = await db.execute<Row>(sql`
    update ${notification} set sent_at = now(), attempts = attempts + 1
    where id in (
      select id from ${notification} where sent_at is null and ${open} and (retry_at is null or retry_at <= now())
      order by created_at limit ${BATCH} for update skip locked
    )
    returning id, kind, channel, subject_id, detail, attempts`);
  // Each row on its own: one that throws is put back for another try and never takes the rest of the batch with it.
  for (const row of claimed.rows) {
    let failed = false;
    try {
      const prepared = await prepare(row, await members(), team);
      if (!prepared) continue;
      if (row.channel === "email") failed = await mailAll(prepared.to, prepared.mail, send, row.kind);
      else if (prepared.slack) {
        const target = await slackTarget();
        const error = target && (await post(target.url, prepared.slack(target.locale)));
        if (error) console.error(`notification ${row.kind}: Slack not sent (${error})`);
        failed = error === "slack_unavailable";
      }
    } catch (error) {
      console.error(`notification ${row.kind}: not sent (${errorName(error)})`);
      failed = true;
    }
    if (failed) await rearm([row.id]);
  }
  return summarized + claimed.rows.length;
}

/** Drops delivery ids and sent notifications older than 30 days. */
export async function pruneOld(now = new Date()) {
  const before = new Date(now.getTime() - KEEP_MS);
  await db.delete(zernioDelivery).where(lt(zernioDelivery.receivedAt, before));
  await db.delete(notification).where(lt(notification.sentAt, before));
  await db.delete(oceanInbox).where(lt(oceanInbox.receivedAt, new Date(now.getTime() - 90 * 86_400_000)));
  await db.delete(oceanProposal).where(lt(oceanProposal.expiresAt, new Date(now.getTime() - 90 * 86_400_000)));
}

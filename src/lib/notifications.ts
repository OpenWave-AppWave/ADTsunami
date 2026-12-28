import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { createFormatter, createTranslator } from "next-intl";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { ad, adAccount, adChange, adWriting, appSetting, campaign, campaignChatTurn, lead, type LeadAlertPreference, managerRecommendation, managerRun, memberPreference, metaConnection, NOTIFICATION_CHANNELS, NOTIFICATION_KINDS, notification, notificationPause, oceanInbox, oceanProposal, user, zernioDelivery } from "@/db/schema";
import { ACCESS_ENDED, type ChangeT, isTold, isUnknown, TOLD } from "@/lib/ad-change-text";
import { rowChanges } from "@/lib/ad-edit-words";
import { INSTEAD_OF } from "@/lib/ad-changes";
import { newsBetween, pruneLibrary } from "@/lib/ad-library";
import { libraryNewsMail, libraryNewsSlack } from "@/lib/ad-library-news";
import { db } from "@/lib/db";
import { alertMail, alertSlack } from "@/lib/alert-messages";
import { alertToNotify } from "@/lib/alerts";
import { alertSettings, postToSlack, type SlackTarget, slackWebhook } from "@/lib/lead-alerts";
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
// What waited out an outage must not flood anybody: more lead alerts of one kind than this become a summary, and of the
// rest this many go out a minute.
const WAITED_OVER = 3;
const WAITED_A_ROUND = 5;
const waited = (tries: number) => sql`(attempts > ${tries} or created_at < now() - interval '10 minutes')`;
const DUE = sql`sent_at is null and (retry_at is null or retry_at <= now())`;
// How a row is claimed: it comes back after this if the worker ended before it said how it went.
const CLAIM = sql`retry_at = now() + interval '10 minutes', attempts = attempts + 1`;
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
type Member = { id: string; email: string; locale: Locale; leadAlerts: LeadAlertPreference; alerts: boolean; libraryNews: boolean };
type Row = { id: string; kind: Kind; channel: Channel; subject_id: string; detail: string | null; attempts: number; waited: boolean; waiting_for: string[] | null };
type Team = { includeContact: boolean };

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
  if (kind === "lead_new" && (row.stage !== "new" || row.firstContactAt)) return null;
  // A reminder says that a meeting is coming: after hours of trying it may have begun.
  if (kind === "lead_meeting" && (!row.meetingAt || row.meetingAt < new Date())) return null;
  if (kind === "lead_meeting" && (row.meetingAt?.toISOString() !== detail || row.stage !== "meeting_booked")) return null;
  return row;
}

/**
 * Who gets a lead alert by email. New lead: members with `all`, plus the owner with `mine` — or every `mine`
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
  if (row.kind === "library_news") {
    // Pages let go since, and a mail switched off since, are left out.
    const [from, to] = (row.detail ?? "").split("/").map((time) => new Date(time));
    const mail = row.channel === "email";
    const pages = await newsBetween(from, to, mail ? row.subject_id : null);
    if (!pages.length) return null;
    return {
      to: members.filter((m) => m.id === row.subject_id && m.libraryNews),
      mail: (locale) => libraryNewsMail(pages, translator(locale), base ?? ""),
      slack: (locale) => libraryNewsSlack(pages, translator(locale), base ?? ""),
    };
  }
  if (row.kind === "ad_change") {
    const [c] = await db
      .select({ objectType: adChange.objectType, name: adChange.objectName, field: adChange.field, before: adChange.before, after: adChange.after, currency: adChange.currency, errorCode: adChange.errorCode, account: adAccount.name, member: user.name, insteadOf: INSTEAD_OF })
      .from(adChange)
      .leftJoin(user, eq(user.id, adChange.requestedBy))
      .leftJoin(adAccount, eq(adAccount.id, adChange.adAccountId))
      .where(and(sql`${adChange.id}::text = ${row.subject_id}`, or(eq(adChange.state, "applied"), inArray(adChange.errorCode, [...TOLD]))));
    if (!c) return null;
    const url = new URL("/changes", base).toString();
    const values = (locale: Locale) => {
      const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "changes" }) as unknown as ChangeT;
      const format = createFormatter({ locale, timeZone: TIME_ZONE });
      // What was asked for, and that Meta shows something else or did not answer; the text around it adds the full stop.
      const told = isTold(c.errorCode) ? c.errorCode : null;
      const said = [...(told ? [translator(locale)(`errors.${told}`).replace(/\.$/, "")] : []), ...rowChanges({ t, format, locale }, c)];
      return {
        outcome: isUnknown(c.errorCode) ? "unknown" : c.errorCode === ACCESS_ENDED ? "stopped" : "done",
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
  // Queued before this alert was removed: nobody gets it.
  if (kind === "lead_sla") return null;
  const facts = await leadFacts(kind, row.subject_id, row.detail);
  if (!facts) return null;
  const settings = await team();
  return {
    to: leadRecipients(kind, facts.ownerId, members),
    mail: (locale) => leadAlertMail(kind, facts, render(locale, settings)),
    slack: (locale) => leadAlertSlack(kind, facts, render(locale, settings)),
  };
}

/**
 * How a message went. `failed` is worth another try, `down` as well, but the channel itself does not work now; `waits`: it
 * was not tried, because the team has no mail server or nobody answers for it; `nothing`: there was nothing to send.
 */
type Went = "sent" | "failed" | "down" | "waits" | "nothing";
/** `missed`: the members it did not reach, though it went to others. */
type Delivery = { went: Went; missed?: Set<string> };

/** Sends one mail per member in their language; it went when at least one did. */
async function mailAll(to: Member[], mail: (member: Member) => Mail, send: typeof sendSystemMails, label: string): Promise<Delivery> {
  if (!to.length) return { went: "nothing" };
  // One SMTP connection for every member; a failure to one never stops the others.
  const results = await send(to.map((m) => ({ to: m.email, ...mail(m) })));
  if (typeof results === "string") return { went: "waits" };
  const failed = results.filter(Boolean);
  if (failed.length) console.error(`notification ${label}: ${failed.length} of ${results.length} not sent (${failed[0]})`);
  if (failed.length < results.length) return { went: "sent", missed: new Set(to.filter((_, i) => results[i]).map((m) => m.id)) };
  // Any other error may be about this mail alone.
  return { went: failed[0] === "connection_failed" ? "failed" : "down" };
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : "error");
/** 5 min × `times`, at most an hour. */
const pause = (times: number) => sql`now() + ${Math.min(60, 5 * times)}::int * interval '1 minute'`;

/** The members of `to` that a row still has to reach. */
const stillFor = (row: Row, to: Member[]) => (row.waiting_for ? to.filter((m) => row.waiting_for?.includes(m.id)) : to);

/**
 * Ends claimed rows that went to everybody (`to`: whom each was for), or puts them back. When the channel itself does not
 * work, it pauses as a whole, longer each time; the first message that goes ends that, and everything that waits is due.
 */
async function settle({ went, missed }: Delivery, channel: Channel, rows: (Row & { to?: Member[] })[]) {
  const waitsFor = new Map(rows.map((r) => [r, (r.to ?? []).filter((m) => missed?.has(m.id)).map((m) => m.id)]));
  const back = went === "sent" || went === "nothing" ? rows.filter((r) => waitsFor.get(r)?.length) : rows;
  const done = rows.filter((r) => !back.includes(r));
  if (done.length) await db.update(notification).set({ sentAt: sql`now()` }).where(inArray(notification.id, done.map((r) => r.id)));
  if (went === "sent") await db.delete(notificationPause).where(eq(notificationPause.channel, channel));
  if (went === "down" || went === "waits") {
    const failures = went === "down" ? 1 : 0;
    await db
      .insert(notificationPause)
      .values({ channel, failures, pausedAt: new Date(), pausedUntil: pause(1) })
      .onConflictDoUpdate({
        target: notificationPause.channel,
        set: { failures: sql`${notificationPause.failures} + ${failures}`, pausedAt: new Date(), pausedUntil: failures ? sql`now() + least(5 * (${notificationPause.failures} + 1), 60) * interval '1 minute'` : pause(1) },
      });
    await db.update(notification).set({ retryAt: null }).where(inArray(notification.id, back.map((r) => r.id)));
    return;
  }
  for (const row of back) await db.update(notification).set({ retryAt: pause(row.attempts), ...(went === "sent" && { waitingFor: waitsFor.get(row) }) }).where(eq(notification.id, row.id));
}

/** Whether a channel is left alone now; not after somebody changed the setting it works with. */
async function paused(channel: Channel): Promise<boolean> {
  const { rows } = await db.execute(sql`
    select 1 from ${notificationPause} p where p.channel = ${channel} and p.paused_until > now()
      and not exists (select 1 from ${appSetting} s where s.name = ${channel === "email" ? "system_smtp" : "slack"} and s.updated_at > p.paused_at)`);
  return rows.length > 0;
}

type Round = { members: () => Promise<Member[]>; team: () => Promise<Team>; slackTarget: () => Promise<SlackTarget | null>; send: typeof sendSystemMails; post: typeof postSlack };

/** Posts to the team's webhook; without one there is nothing to send. */
async function slackAll(round: Round, text: (locale: Locale) => string, label: string): Promise<Delivery> {
  const target = await round.slackTarget();
  if (!target) return { went: "nothing" };
  const error = await postToSlack(target, text(target.locale), round.post);
  if (error) console.error(`notification ${label}: Slack not sent (${error})`);
  // An address Slack refuses is no better later.
  return { went: error === "slack_unavailable" ? "down" : error ? "nothing" : "sent" };
}

/**
 * Many lead alerts of one kind due on one channel are claimed together and sent as one summary: more than 20, or more
 * than 3 when some have waited. It counts only those that are still true, for each member those they would have got.
 */
async function sendSummary(kind: LeadAlertKind, channel: Channel, round: Round): Promise<{ claimed: number; went: Went }> {
  const { rows } = await db.execute<Row>(sql`
    with pending as (select id, ${waited(0)} as waited from ${notification} where ${DUE} and kind = ${kind} and channel = ${channel} for update skip locked)
    update ${notification} set ${CLAIM}
    where id in (select id from pending) and (select count(*) > ${SUMMARY_OVER} or (count(*) > ${WAITED_OVER} and bool_or(waited)) from pending)
    returning id, subject_id, detail, attempts, waiting_for`);
  if (!rows.length) return { claimed: 0, went: "nothing" };
  let delivery: Delivery = { went: "nothing" };
  const claimed: (Row & { to?: Member[] })[] = rows;
  try {
    let count = 0;
    const forMember = new Map<Member, number>();
    for (const row of claimed) {
      const facts = await leadFacts(kind, row.subject_id, row.detail);
      if (!facts) continue;
      count++;
      row.to = stillFor(row, leadRecipients(kind, facts.ownerId, await round.members()));
      for (const m of row.to) forMember.set(m, (forMember.get(m) ?? 0) + 1);
    }
    const base = { baseUrl: process.env.BETTER_AUTH_URL ?? "" };
    const t = (locale: Locale) => createTranslator({ locale, messages: MESSAGES[locale], namespace: "notifications.lead" });
    if (channel === "email") delivery = await mailAll([...forMember.keys()], (m) => batchMail(kind, forMember.get(m) ?? 0, { ...base, t: t(m.locale) }), round.send, `${kind} summary`);
    else if (count) delivery = await slackAll(round, (locale) => batchSlack(kind, count, { ...base, t: t(locale) }), `${kind} summary`);
  } catch (error) {
    console.error(`notification ${kind} summary: not sent (${errorName(error)})`);
    delivery = { went: "failed" };
  }
  await settle(delivery, channel, claimed);
  return { claimed: rows.length, went: delivery.went };
}

/** One due row, those tried least first, so that one that never goes through holds up nobody; `fresh`: only one that has not waited. */
async function claimRow(channel: Channel, fresh: boolean): Promise<Row | undefined> {
  const { rows } = await db.execute<Row>(sql`
    update ${notification} set ${CLAIM}
    where id = (
      select id from ${notification} where ${DUE} and channel = ${channel} ${fresh ? sql`and not ${waited(0)}` : sql``}
      order by attempts, created_at limit 1 for update skip locked
    )
    returning id, kind, channel, subject_id, detail, attempts, waiting_for, ${waited(1)} as waited`);
  return rows[0];
}

/** Each row on its own: one that throws is put back for another try and never takes the rest with it. */
async function sendRow(row: Row & { to?: Member[] }, round: Round): Promise<Delivery> {
  try {
    const prepared = await prepare(row, await round.members(), round.team);
    if (!prepared) return { went: "nothing" };
    row.to = stillFor(row, prepared.to);
    if (row.channel === "email") return await mailAll(row.to, (m) => prepared.mail(m.locale), round.send, row.kind);
    return prepared.slack ? await slackAll(round, prepared.slack, row.kind) : { went: "nothing" };
  } catch (error) {
    console.error(`notification ${row.kind}: not sent (${errorName(error)})`);
    return { went: "failed" };
  }
}

/**
 * Sends the outbox, channel by channel: lead summaries first, then up to 20 pending rows. Email rows go to their
 * recipients in their language (team events: every active member; lead alerts: by each member's preference), Slack rows
 * to the team's webhook. What fails is tried again for 24 hours (news of followed Pages for a week), only for the members it did not reach; a channel that is
 * down is left alone for a while (`settle`). Failures are logged by code only. Returns the rows claimed.
 */
export async function sendPendingNotifications(send = sendSystemMails, post = postSlack): Promise<number> {
  let roster: Member[] | undefined;
  const members = async () =>
    (roster ??= (
      await db
        .select({ id: user.id, email: user.email, locale: user.locale, leadAlerts: memberPreference.leadAlerts, alerts: memberPreference.alerts, libraryNews: memberPreference.libraryNews })
        .from(user)
        .leftJoin(memberPreference, eq(memberPreference.userId, user.id))
        .where(isNull(user.deactivatedAt))
    ).map((m) => ({ id: m.id, email: m.email, locale: isLocale(m.locale) ? m.locale : "en", leadAlerts: m.leadAlerts ?? "mine", alerts: m.alerts ?? true, libraryNews: m.libraryNews ?? true })));
  let settings: Team | undefined;
  const team = async () => (settings ??= await alertSettings());
  // Read once; an unreadable webhook (its key dropped from ENCRYPTION_KEYS) means no Slack, never a stuck outbox.
  let slack: Promise<SlackTarget | null> | undefined;
  const slackTarget = () =>
    (slack ??= slackWebhook().catch((error) => {
      console.error(`notification: Slack webhook unreadable (${errorName(error)})`);
      return null;
    }));
  const round: Round = { members, team, slackTarget, send, post };
  // After a day an alert is no news any more, whatever held it back; what competitors did is told only once, so it waits a week.
  const { rowCount } = await db.execute(sql`update ${notification} set sent_at = now() where sent_at is null and created_at < now() - case when kind = 'library_news' then interval '7 days' else interval '24 hours' end`);
  if (rowCount) console.error(`notification: ${rowCount} given up`);
  let claimed = 0;
  for (const channel of NOTIFICATION_CHANNELS) {
    // While the mail server waits to be confirmed, so does the mail; Slack goes on.
    if ((channel === "email" && (await smtpWaits())) || (await paused(channel))) continue;
    let down = false;
    for (const kind of LEAD_ALERT_KINDS) {
      if (down) break;
      const summary = await sendSummary(kind, channel, round);
      claimed += summary.claimed;
      down = summary.went === "down" || summary.went === "waits";
    }
    let old = 0;
    for (let i = 0; i < BATCH && !down; i++) {
      const row = await claimRow(channel, old >= WAITED_A_ROUND);
      if (!row) break;
      claimed++;
      if (row.waited) old++;
      const delivery = await sendRow(row, round);
      await settle(delivery, channel, [row]);
      down = delivery.went === "down" || delivery.went === "waits";
    }
  }
  return claimed;
}

/**
 * Drops what nothing reads any more: delivery ids, sent notifications and proposals of the plan that a newer one replaced
 * after 30 days, plan runs after 90, and 7 days after a run of the AI for a new ad what it had
 * written so far; chats about campaigns 12 months after their last question; ads of others as long as `pruneLibrary` says. Texts of a run that stopped stay until a member goes on with them: they are nowhere else.
 */
export async function pruneOld(now = new Date()) {
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const before = new Date(now.getTime() - KEEP_MS);
  const yearAgo = daysAgo(365).toISOString();
  await db.delete(managerRecommendation).where(and(inArray(managerRecommendation.status, ["superseded", "expired"]), lt(managerRecommendation.createdAt, before)));
  await db.delete(managerRun).where(lt(managerRun.createdAt, daysAgo(90)));
  await db.update(adWriting).set({ parts: {} }).where(and(lt(adWriting.finishedAt, daysAgo(7)), sql`${adWriting.parts} <> '{}'`, or(eq(adWriting.kind, "details"), isNotNull(adWriting.versionId))));
  await db.execute(sql`delete from ${campaignChatTurn} t where t.created_at < ${yearAgo} and not exists (select 1 from ${campaignChatTurn} n where n.chat_id = t.chat_id and n.created_at >= ${yearAgo})`);
  await db.delete(zernioDelivery).where(lt(zernioDelivery.receivedAt, before));
  await db.delete(notification).where(lt(notification.sentAt, before));
  await db.delete(oceanInbox).where(lt(oceanInbox.receivedAt, daysAgo(90)));
  // Nobody can decide on one since 034.
  await db.update(oceanProposal).set({ state: "expired", decidedAt: now, errorCode: "removed" }).where(eq(oceanProposal.state, "pending"));
  await db.delete(oceanProposal).where(lt(oceanProposal.expiresAt, daysAgo(90)));
  await pruneLibrary(now);
}

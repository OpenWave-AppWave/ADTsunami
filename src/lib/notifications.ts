import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { createTranslator } from "next-intl";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { adAccount, metaConnection, NOTIFICATION_KINDS, notification, user, zernioDelivery } from "@/db/schema";
import { db } from "@/lib/db";
import { isLocale, type Locale } from "@/lib/locale";
import { sendSystemMails, type SystemMessage } from "@/lib/system-mail";
import type { Tx } from "@/lib/team";

type Kind = (typeof NOTIFICATION_KINDS)[number];
const MESSAGES = { pl, en } as const;
const BATCH = 20;
const KEEP_MS = 30 * 24 * 60 * 60_000;
const KNOWN_REASONS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]);

/** Records a transition to email about; call inside the transaction that made the transition, so it is sent once. */
export async function queueNotification(tx: Tx, kind: Kind, subjectId: string, detail: string | null = null) {
  await tx.insert(notification).values({ kind, subjectId, detail });
}

type Mail = Omit<SystemMessage, "to">;

/** The mail for one claimed row in one language, or null when its subject is no longer in that state. */
async function compose(row: { kind: Kind; subjectId: string }, locale: Locale): Promise<Mail | null> {
  const t = createTranslator({ locale, messages: MESSAGES[locale] });
  const base = process.env.BETTER_AUTH_URL;
  // Names come from Meta or Zernio: one line in the subject, escaped in HTML by systemMailHtml.
  const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 120);
  if (row.kind === "connection_broken") {
    const [c] = await db
      .select({ label: metaConnection.label, problem: metaConnection.problem })
      .from(metaConnection)
      .where(and(eq(metaConnection.id, row.subjectId), eq(metaConnection.status, "needs_reconnect")));
    if (!c) return null;
    const url = new URL("/integrations", base).toString();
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
  }
  const [a] = await db
    .select({ name: adAccount.name, disableReason: adAccount.disableReason })
    .from(adAccount)
    .where(and(eq(adAccount.id, row.subjectId), eq(adAccount.status, 2), eq(adAccount.tracked, true)));
  if (!a) return null;
  const url = new URL(`/accounts/${row.subjectId}`, base).toString();
  const reason = t(`accounts.disableReason.${KNOWN_REASONS.has(a.disableReason) ? a.disableReason : "other"}` as "accounts.disableReason.other");
  const values = { name: oneLine(a.name), id: row.subjectId, reason, url };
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
}

/**
 * Claims up to 20 pending rows (two workers never claim the same row) and emails every member active now, each in
 * their language. One attempt per row: failures are logged, never retried in a loop. Returns the rows claimed.
 */
export async function sendPendingNotifications(send = sendSystemMails): Promise<number> {
  const claimed = await db.execute<{ id: string; kind: Kind; subject_id: string }>(sql`
    update ${notification} set sent_at = now()
    where id in (select id from ${notification} where sent_at is null order by created_at limit ${BATCH} for update skip locked)
    returning id, kind, subject_id`);
  if (!claimed.rows.length) return 0;
  const members = await db.select({ email: user.email, locale: user.locale }).from(user).where(isNull(user.deactivatedAt));
  for (const row of claimed.rows) {
    const mails = new Map<Locale, Mail | null>();
    const messages: SystemMessage[] = [];
    for (const member of members) {
      const locale: Locale = isLocale(member.locale) ? member.locale : "en";
      if (!mails.has(locale)) mails.set(locale, await compose({ kind: row.kind, subjectId: row.subject_id }, locale));
      const mail = mails.get(locale);
      // No longer true (reconnected, re-enabled): nothing to send.
      if (!mail) break;
      messages.push({ to: member.email, ...mail });
    }
    if (messages.length < members.length) continue;
    // One SMTP connection for every member; a failure to one never stops the others.
    const results = await send(messages);
    if (results === "not_configured") continue;
    const failed = results.filter(Boolean);
    if (failed.length) console.error(`notification ${row.kind}: ${failed.length} of ${results.length} not sent (${failed[0]})`);
  }
  return claimed.rows.length;
}

/** Drops delivery ids and sent notifications older than 30 days. */
export async function pruneOld(now = new Date()) {
  const before = new Date(now.getTime() - KEEP_MS);
  await db.delete(zernioDelivery).where(lt(zernioDelivery.receivedAt, before));
  await db.delete(notification).where(lt(notification.sentAt, before));
}

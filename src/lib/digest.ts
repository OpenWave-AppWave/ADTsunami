import { and, desc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { createFormatter, createTranslator } from "next-intl";
import { z } from "zod";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { accountEvent, ad, adAccount, adChange, adMedia, appSetting, digestSent, managerRecommendation, user } from "@/db/schema";
import { openAlerts } from "@/lib/alerts";
import { otherObjective } from "@/lib/counted";
import { db } from "@/lib/db";
import { type DigestAd, type DigestCurrency, type DigestData, type DigestManager, digestMail, type DigestMessage, type DigestRender, digestSlack } from "@/lib/digest-mail";
import { leadKnowledge } from "@/lib/lead-access";
import { readSetting, slackWebhook, writeSetting } from "@/lib/lead-alerts";
import { uncontactedCount } from "@/lib/leads";
import { isLocale, type Locale } from "@/lib/locale";
import { DEFAULT_TEAM_TIME_ZONE, type DigestKind, digestDue, digestPeriod, isTimeZone } from "@/lib/report-period";
import { postSlack } from "@/lib/slack";
import { type BreakdownRow, breakdown, type Period, periodTotals, statsScopes } from "@/lib/stats";
import { type InlineImage, sendSystemMails, smtpWaits } from "@/lib/system-mail";
import type { Result } from "@/lib/team";

// Email digests and the weekly Slack summary (feature 010), sent by the worker in the team's time zone.

const MESSAGES = { pl, en } as const;
const RETRY_MIN = 10;
const RETRY_MAX_MIN = 60;
// Thumbnails larger than this stay out of the email.
const MAX_IMAGE = 300 * 1024;
const TOP = 3;

// ---- Team settings

const timeZoneStored = z.object({ timeZone: z.string() });
const summaryStored = z.object({ enabled: z.boolean(), sentWeek: z.string().nullable(), retryAt: z.string().optional() });

/** The team time zone digests follow (default Europe/Warsaw) and whether the weekly summary goes to Slack (default off). */
export async function reportSettings() {
  const [zone, summary] = await Promise.all([readSetting("team_time_zone", timeZoneStored), readSetting("slack_summary", summaryStored)]);
  return { timeZone: zone && isTimeZone(zone.timeZone) ? zone.timeZone : DEFAULT_TEAM_TIME_ZONE, slackWeekly: summary?.enabled ?? false };
}

const settingsInput = z.object({ timeZone: z.string().max(64).refine(isTimeZone), slackWeekly: z.boolean() });

export async function saveReportSettings(memberId: string, input: unknown): Promise<Result> {
  const parsed = settingsInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const { timeZone, slackWeekly } = parsed.data;
  await db.transaction(async (tx) => {
    // The week already posted stays, so turning the summary off and on does not post it twice.
    const [current] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "slack_summary")).for("update");
    const sentWeek = current ? (summaryStored.safeParse(JSON.parse(current.value)).data?.sentWeek ?? null) : null;
    await writeSetting(tx, "team_time_zone", { timeZone }, memberId);
    await writeSetting(tx, "slack_summary", { enabled: slackWeekly, sentWeek }, memberId);
    await tx.insert(accountEvent).values({ type: "team_reports_saved", actorId: memberId, detail: `${timeZone} · Slack ${slackWeekly ? "on" : "off"}` });
  });
  return { ok: true };
}

// ---- What a digest says

const cpl = (r: BreakdownRow) => (r.leads ? r.spend / r.leads : Number.POSITIVE_INFINITY);

/**
 * Best ads: the lowest cost per lead among ads with at least one lead. Ads to look at: spend of at least twice the
 * average cost per lead, highest cost per lead first (no lead counts as the highest); without any lead in the period,
 * the ads that spent most.
 */
export function rankAds(rows: BreakdownRow[], spend: number, leads: number) {
  const best = rows.filter((r) => r.leads > 0).sort((a, b) => cpl(a) - cpl(b) || b.leads - a.leads).slice(0, TOP);
  const floor = leads ? (2 * spend) / leads : 0;
  const worst = rows
    .filter((r) => r.spend > 0 && r.spend >= floor && !best.includes(r))
    .sort((a, b) => cpl(b) - cpl(a) || b.spend - a.spend)
    .slice(0, TOP);
  return { best, worst };
}

/** The best and worst of the ads that are for leads of forms and whose leads we know: the others (`unsure` among them) are judged by nothing a digest shows. */
async function rankLeadAds(rows: BreakdownRow[], total: { spend: number; leads: number }, unsure: string[]) {
  const unjudged = rows.length
    ? await db
        .select({ id: ad.id })
        .from(ad)
        .where(and(inArray(ad.id, rows.map((r) => r.key)), or(sql`exists (select 1 from campaign g where g.id = ${ad.campaignId} and ${otherObjective("g")})`, unsure.length ? inArray(ad.id, unsure) : undefined)))
    : [];
  const others = new Set(unjudged.map((a) => a.id));
  const left = rows.filter((r) => others.has(r.key)).reduce((sum, r) => ({ spend: sum.spend - r.spend, leads: sum.leads - r.leads }), total);
  return rankAds(rows.filter((r) => !others.has(r.key)), left.spend, left.leads);
}

/** Thumbnails of ads for inline images: the lead ad's thumbnail, else the first creative image (feature 008). */
async function thumbnails(ids: string[]): Promise<Map<string, InlineImage>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: ad.id, thumbnail: ad.thumbnail, thumbnailType: ad.thumbnailType, media: adMedia.bytes, mediaType: adMedia.type })
    .from(ad)
    .leftJoin(adMedia, and(eq(adMedia.adId, ad.id), eq(adMedia.position, 0)))
    .where(inArray(ad.id, ids));
  const images = new Map<string, InlineImage>();
  for (const r of rows) {
    const [content, type] = r.thumbnail && r.thumbnail.length <= MAX_IMAGE ? [r.thumbnail, r.thumbnailType] : [r.media, r.mediaType];
    if (content && content.length <= MAX_IMAGE && type?.startsWith("image/")) images.set(r.id, { cid: `ad-${r.id}@adtsunami`, content, contentType: type });
  }
  return images;
}

/** The figures of a digest period per currency of the tracked accounts (like the stats panel), open alerts, uncontacted leads. */
export async function digestData(kind: DigestKind, period: Period, previous: Period, timeZone = DEFAULT_TEAM_TIME_ZONE): Promise<DigestData> {
  const { currencies, accounts } = await statsScopes();
  const leads = await leadKnowledge(accounts.map((a) => a.id), period);
  const unsure = [...leads.values()].flatMap((k) => k.unsure);
  const blocks: (Omit<DigestCurrency, "best" | "worst"> & { best: BreakdownRow[]; worst: BreakdownRow[] })[] = [];
  for (const { currency } of currencies) {
    const scope = { kind: "currency", currency } as const;
    const [now, before, rows] = await Promise.all([periodTotals(scope, period, false), periodTotals(scope, previous, false), breakdown("ad", scope, period)]);
    if (!now.spend && !now.leads && !before.spend && !before.leads) continue;
    blocks.push({ currency, now, before, ...(await rankLeadAds(rows, now, unsure)) });
  }
  const images = await thumbnails(blocks.flatMap((b) => [...b.best, ...b.worst].map((r) => r.key)));
  const ads = (rows: BreakdownRow[]): DigestAd[] => rows.map((r) => ({ id: r.key, name: r.name, spend: r.spend, leads: r.leads, image: images.get(r.key) ?? null }));
  const [alerts, uncontacted, manager] = await Promise.all([openAlerts(5), uncontactedCount(), managerDigest(period, timeZone)]);
  return {
    kind,
    period,
    currencies: blocks.map((b) => ({ ...b, best: ads(b.best), worst: ads(b.worst) })),
    alerts: { count: alerts.count, top: alerts.rows },
    uncontacted,
    manager,
    leadsUnread: accounts.flatMap((a) => leads.get(a.id)?.unread ? [{ account: a.name, ads: leads.get(a.id)?.unread?.ads ?? 0 }] : []),
  };
}

/** Feature 019: open recommendations per tracked account by kind, and the autopilot's applied changes in the period. */
export async function managerDigest(period: Period, timeZone: string): Promise<DigestManager> {
  const [open, changes] = await Promise.all([
    db
      .select({ name: adAccount.name, kind: managerRecommendation.kind, n: sql<number>`count(*)::int` })
      .from(managerRecommendation)
      .innerJoin(adAccount, and(eq(adAccount.id, managerRecommendation.adAccountId), eq(adAccount.tracked, true)))
      .where(eq(managerRecommendation.status, "open"))
      .groupBy(adAccount.name, managerRecommendation.kind)
      .orderBy(adAccount.name),
    db
      .select({ account: sql<string>`coalesce(${adAccount.name}, ${adChange.adAccountId})`, name: adChange.objectName, field: adChange.field, before: adChange.before, after: adChange.after, currency: adChange.currency })
      .from(adChange)
      .leftJoin(adAccount, eq(adAccount.id, adChange.adAccountId))
      .where(
        and(
          eq(adChange.actor, "autopilot"),
          eq(adChange.state, "applied"),
          sql`(${adChange.appliedAt} at time zone 'UTC' at time zone ${timeZone})::date between ${period.since} and ${period.until}`,
        ),
      )
      // The latest 50, newest first.
      .orderBy(desc(adChange.appliedAt))
      .limit(50),
  ]);
  const accounts = new Map<string, DigestManager["accounts"][number]>();
  for (const r of open) {
    const a = accounts.get(r.name) ?? { name: r.name, counts: {} };
    a.counts[r.kind] = r.n;
    accounts.set(r.name, a);
  }
  return { accounts: [...accounts.values()], autopilot: changes };
}

// ---- Sending

type Recipient = { id: string; email: string; locale: Locale };

const render = (locale: Locale, timeZone: string): DigestRender => ({
  t: createTranslator({ locale, messages: MESSAGES[locale] }),
  format: createFormatter({ locale, timeZone }),
  baseUrl: process.env.BETTER_AUTH_URL ?? "",
});

/**
 * Claims the period for active members matching `where` (alias `u` = user, `p` = member_preference): new rows, or
 * unsent ones whose last attempt is 10 minutes old, then 20 … at most an hour, for as long as the digest is due. Two workers never claim the same member.
 */
async function claim(key: string, now: Date, where: SQL): Promise<Recipient[]> {
  const claimed = await db.execute<{ user_id: string }>(sql`
    insert into digest_sent (user_id, period_key, attempted_at)
    select u.id, ${key}, ${now.toISOString()} from "user" u left join member_preference p on p.user_id = u.id
    where u.deactivated_at is null and ${where}
    on conflict (user_id, period_key) do update set attempts = digest_sent.attempts + 1, attempted_at = excluded.attempted_at
      where digest_sent.sent_at is null and digest_sent.attempted_at < ${now.toISOString()}::timestamp - least(digest_sent.attempts * ${RETRY_MIN}, ${RETRY_MAX_MIN}) * interval '1 minute'
    returning user_id`);
  const ids = claimed.rows.map((r) => r.user_id);
  if (!ids.length) return [];
  const members = await db.select({ id: user.id, email: user.email, locale: user.locale }).from(user).where(and(inArray(user.id, ids), isNull(user.deactivatedAt)));
  return members.map((m) => ({ id: m.id, email: m.email, locale: isLocale(m.locale) ? m.locale : "en" }));
}

/** One email per member in their language over one SMTP connection; marks those sent. Failures are logged by code only. */
async function deliver(key: string, recipients: Recipient[], data: DigestData, timeZone: string, send: typeof sendSystemMails): Promise<number> {
  const mails = new Map<Locale, DigestMessage>();
  const messages = recipients.map((m) => {
    if (!mails.has(m.locale)) mails.set(m.locale, digestMail(data, render(m.locale, timeZone)));
    return { to: m.email, ...(mails.get(m.locale) as DigestMessage) };
  });
  const results = await send(messages);
  if (typeof results === "string") return 0;
  const sent = recipients.filter((_, i) => results[i] === null).map((m) => m.id);
  const failed = results.filter(Boolean);
  if (failed.length) console.error(`digest ${key}: ${failed.length} of ${results.length} not sent (${failed[0]})`);
  if (sent.length) await db.update(digestSent).set({ sentAt: new Date() }).where(and(eq(digestSent.periodKey, key), inArray(digestSent.userId, sent)));
  return sent.length;
}

/** Claims a try of this week's Slack summary, while it is on and not sent; the next one is 10 minutes later. */
async function claimSlackWeek(key: string, now: Date): Promise<boolean> {
  const next = new Date(now.getTime() + RETRY_MIN * 60_000).toISOString();
  const claimed = await db.execute(sql`
    update app_setting set value = jsonb_set(value::jsonb, '{retryAt}', to_jsonb(${next}::text))::text
    where name = 'slack_summary' and (value::jsonb ->> 'enabled')::boolean and (value::jsonb ->> 'sentWeek') is distinct from ${key}
      and coalesce((value::jsonb ->> 'retryAt')::timestamptz <= ${now.toISOString()}::timestamptz, true)
    returning name`);
  return claimed.rows.length > 0;
}

const slackWeekSent = (key: string) => db.execute(sql`update app_setting set value = (jsonb_set(value::jsonb, '{sentWeek}', to_jsonb(${key}::text)) - 'retryAt')::text where name = 'slack_summary'`);

/**
 * One worker tick: from 08:00 in the team time zone, the daily digest (yesterday) to members who chose daily, and on
 * Mondays the weekly digest (last Monday–Sunday) to members who chose weekly (the default), each once per period; on
 * Mondays also the Slack summary when the team turned it on. Returns the emails sent.
 */
export async function sendDueDigests(now = new Date(), send = sendSystemMails, post = postSlack): Promise<number> {
  const { timeZone, slackWeekly } = await reportSettings();
  // Not claimed while the mail server waits to be confirmed: they go out after that, the same day.
  const waits = await smtpWaits();
  let sent = 0;
  for (const kind of ["daily", "weekly"] as const) {
    if (!digestDue(kind, now, timeZone)) continue;
    const { key, period, previous } = digestPeriod(kind, now, timeZone);
    let data: DigestData | undefined;
    const recipients = waits ? [] : await claim(key, now, sql`coalesce(p.digest, 'weekly') = ${kind}`);
    if (recipients.length) sent += await deliver(key, recipients, (data = await digestData(kind, period, previous, timeZone)), timeZone, send);
    if (kind !== "weekly" || !slackWeekly) continue;
    const slack = await slackWebhook();
    if (!slack || !(await claimSlackWeek(key, now))) continue;
    const error = await post(slack.url, digestSlack(data ?? (await digestData(kind, period, previous, timeZone)), render(slack.locale, timeZone)));
    if (error) console.error(`digest ${key}: Slack summary not sent (${error})`);
    // An address Slack refuses is no better in 10 minutes.
    if (error !== "slack_unavailable") await slackWeekSent(key);
  }
  return sent;
}

/**
 * Sends one member the digest of the last complete period now, whatever the hour and their preference (operators and
 * e2e, through the CLI); still once per member and period.
 */
export async function sendDigestNow(email: string, kind: DigestKind, now = new Date(), send = sendSystemMails): Promise<"sent" | "already_sent" | "not_found" | "not_sent"> {
  const [member] = await db.select({ id: user.id }).from(user).where(and(eq(user.email, email.trim().toLowerCase()), isNull(user.deactivatedAt)));
  if (!member) return "not_found";
  const { timeZone } = await reportSettings();
  const { key, period, previous } = digestPeriod(kind, now, timeZone);
  const recipients = await claim(key, now, sql`u.id = ${member.id}`);
  if (!recipients.length) return "already_sent";
  return (await deliver(key, recipients, await digestData(kind, period, previous, timeZone), timeZone, send)) ? "sent" : "not_sent";
}

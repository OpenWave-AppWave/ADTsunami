import type { createTranslator, DateTimeFormatOptions } from "next-intl";
import type pl from "../../messages/pl.json";
import { alertFigures, type AlertFacts, type NumberFormat } from "@/lib/alert-messages";
import type { AdChangeField } from "@/db/schema";
import { type ChangeT, changeValue } from "@/lib/ad-change-text";
import type { Kind as ManagerKind } from "@/lib/manager/engine";
import type { DigestKind } from "@/lib/report-period";
import { slackEscape } from "@/lib/slack";
import { delta, type Period, ratios } from "@/lib/stats";
import type { InlineImage } from "@/lib/system-mail";
import type { MailSection, SystemMailContent } from "@/lib/system-mail-html";

/** One period's figures of one currency (stats totals). */
export type DigestFigures = { whole: boolean; spend: number; leads: number; meetings: number; qualified: number; won: number; wonValued: number; revenue: number; impressions: number; clicks: number };
export type DigestAd = { id: string; name: string; spend: number; leads: number; image: InlineImage | null };
export type DigestCurrency = { currency: string; now: DigestFigures; before: DigestFigures; best: DigestAd[]; worst: DigestAd[] };
/**
 * What a digest reports: per currency (never summed across currencies), open alerts and uncontacted leads. It holds no
 * personal data: counts, ad and account names only.
 */
export type DigestData = { kind: DigestKind; period: Period; currencies: DigestCurrency[]; alerts: { count: number; top: AlertFacts[] }; uncontacted: number; manager: DigestManager; /** Accounts with ads whose leads are not known, by name: these are neither the best nor the worst. */ leadsUnread: { account: string; ads: number }[] };
/** Feature 019: open recommendations per account (counts by kind) and the autopilot's changes in the period. */
export type DigestManager = {
  accounts: { name: string; counts: Partial<Record<ManagerKind, number>> }[];
  autopilot: { account: string; name: string; field: AdChangeField; before: string; after: string; currency: string | null }[];
};

type T = ReturnType<typeof createTranslator<typeof pl>>;
export type DigestRender = { t: T; format: NumberFormat & { dateTimeRange: (start: Date, end: Date, options?: DateTimeFormatOptions) => string }; baseUrl: string };

// Names come from Meta or Zernio: one short line each.
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 120);

/** The rows of one currency: each figure with its change against the period before. */
function figures(c: DigestCurrency, r: DigestRender) {
  const { t, format } = r;
  const money = (v: number | null) => (v === null ? "—" : format.number(v, { style: "currency", currency: c.currency }));
  const count = (v: number) => format.number(v);
  const change = (now: number | null, before: number | null) => {
    const d = delta(now, before);
    return d === null ? "—" : d === "new" ? t("notifications.digest.changeNew") : format.number(d, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 });
  };
  const now = ratios(c.now);
  const before = ratios(c.before);
  const rows = [
    { label: t("notifications.digest.metrics.spend"), value: money(c.now.spend), note: change(c.now.spend, c.before.spend) },
    { label: t("notifications.digest.metrics.leads"), value: count(c.now.leads), note: change(c.now.leads, c.before.leads) },
    { label: t("notifications.digest.metrics.cpl"), value: money(now.cpl), note: change(now.cpl, before.cpl) },
    { label: t("notifications.digest.metrics.meetings"), value: count(c.now.meetings), note: change(c.now.meetings, c.before.meetings) },
    { label: t("notifications.digest.metrics.costPerMeeting"), value: money(now.costPerMeeting), note: change(now.costPerMeeting, before.costPerMeeting) },
    { label: t("notifications.digest.metrics.qualified"), value: count(c.now.qualified), note: change(c.now.qualified, c.before.qualified) },
    { label: t("notifications.digest.metrics.costPerQualified"), value: money(now.costPerQualified), note: change(now.costPerQualified, before.costPerQualified) },
    { label: t("notifications.digest.metrics.won"), value: count(c.now.won), note: change(c.now.won, c.before.won) },
  ];
  // Revenue only once the team enters deal values.
  if (c.now.wonValued || c.before.wonValued) rows.push({ label: t("notifications.digest.metrics.revenue"), value: money(c.now.revenue), note: change(c.now.revenue, c.before.revenue) });
  const ad = (a: DigestAd) => ({
    title: oneLine(a.name),
    detail: t("notifications.digest.adLine", { cpl: money(a.leads ? a.spend / a.leads : null), leads: a.leads, spend: money(a.spend) }),
    image: a.image?.cid,
  });
  return { rows, best: c.best.map(ad), worst: c.worst.map(ad) };
}

const range = (p: Period, r: DigestRender) =>
  r.format.dateTimeRange(new Date(`${p.since}T12:00:00Z`), new Date(`${p.until}T12:00:00Z`), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** The digest email (HTML with ad thumbnails inline, and plain text) in the member's language. */
export type DigestMessage = { subject: string; text: string; html: SystemMailContent; images: InlineImage[] };

export function digestMail(d: DigestData, r: DigestRender): DigestMessage {
  const { t } = r;
  const period = range(d.period, r);
  const url = new URL("/", r.baseUrl).toString();
  const subject = t(d.kind === "daily" ? "notifications.digest.subjectDaily" : "notifications.digest.subjectWeekly", { range: period });
  const intro = d.currencies.length ? t("notifications.digest.intro", { range: period }) : t("notifications.digest.noData");
  const sections: MailSection[] = [];
  const text: string[] = [intro, ""];
  for (const c of d.currencies) {
    const f = figures(c, r);
    sections.push({ title: t("notifications.digest.currency", { currency: c.currency }), rows: f.rows });
    text.push(t("notifications.digest.currency", { currency: c.currency }), ...f.rows.map((row) => `${row.label}: ${row.value} (${row.note})`), "");
    for (const [key, items] of [["best", f.best], ["worst", f.worst]] as const) {
      if (!items.length) continue;
      const title = t(`notifications.digest.${key}`, { currency: c.currency });
      sections.push({ title, items });
      text.push(title, ...items.map((i) => `- ${i.title}: ${i.detail}`), "");
    }
  }
  const alertLines = d.alerts.top.map((a) => {
    const { value, threshold } = alertFigures(a, r.format, (v) => t("alerts.times", { value: v }));
    return t("notifications.digest.alertLine", { rule: t(`alerts.kinds.${a.kind}.name`), subject: oneLine(a.subjectName), value, threshold });
  });
  const alertsTitle = t("notifications.digest.alerts", { count: d.alerts.count });
  sections.push({ title: alertsTitle, lines: alertLines });
  text.push(alertsTitle, ...alertLines.map((l) => `- ${l}`), "");
  const leadLines = [t("notifications.digest.uncontacted", { count: d.uncontacted }), ...d.leadsUnread.map((a) => t("notifications.digest.leadsUnread", { account: oneLine(a.account), count: a.ads }))];
  sections.push({ title: t("notifications.digest.leadsTitle"), lines: leadLines });
  text.push(...leadLines, "");
  const manager = managerLines(d.manager, r);
  if (manager.length) {
    const title = t("notifications.digest.managerTitle");
    sections.push({ title, lines: manager });
    text.push(title, ...manager.map((l) => `- ${l}`), `${t("notifications.digest.managerLink")}: ${new URL("/manager", r.baseUrl).toString()}`, "");
  }
  text.push(`${t("notifications.digest.button")}: ${url}`);
  const images = d.currencies.flatMap((c) => [...c.best, ...c.worst]).flatMap((a) => (a.image ? [a.image] : []));
  return {
    subject,
    text: text.join("\n"),
    html: { preheader: t("notifications.digest.preheader"), heading: subject, paragraphs: [intro], sections, button: { label: t("notifications.digest.button"), url }, footer: t("notifications.digest.footer") },
    images: [...new Map(images.map((i) => [i.cid, i])).values()],
  };
}

/** One line per account with open recommendations, then one per autopilot change. */
function managerLines(m: DigestManager, r: DigestRender): string[] {
  const { t, format } = r;
  const accounts = m.accounts.map((a) =>
    t("notifications.digest.managerLine", {
      account: oneLine(a.name),
      items: (Object.entries(a.counts) as [ManagerKind, number][]).map(([kind, n]) => `${n} × ${t(`manager.kinds.${kind}.short`)}`).join(", "),
    }),
  );
  const changeT: ChangeT = (key, values) => (t as unknown as ChangeT)(`changes.${key}`, values);
  const changes = m.autopilot.map((c) =>
    t("notifications.digest.autopilotLine", {
      account: oneLine(c.account),
      name: oneLine(c.name),
      before: changeValue(changeT, format, c.field, c.before, c.currency),
      after: changeValue(changeT, format, c.field, c.after, c.currency),
    }),
  );
  return [...accounts, ...changes];
}

/** The weekly Slack summary: the same figures, shortly (mrkdwn, names escaped). */
export function digestSlack(d: DigestData, r: DigestRender): string {
  const { t } = r;
  const lines = [`*${slackEscape(t("notifications.digest.slackTitle", { range: range(d.period, r) }))}*`];
  for (const c of d.currencies) {
    const f = figures(c, r);
    lines.push(`*${slackEscape(c.currency)}*: ${f.rows.map((row) => slackEscape(`${row.label} ${row.value} (${row.note})`)).join(" · ")}`);
  }
  if (!d.currencies.length) lines.push(slackEscape(t("notifications.digest.noData")));
  lines.push(slackEscape(t("notifications.digest.alerts", { count: d.alerts.count })), slackEscape(t("notifications.digest.uncontacted", { count: d.uncontacted })), ...d.leadsUnread.map((a) => slackEscape(t("notifications.digest.leadsUnread", { account: oneLine(a.account), count: a.ads }))));
  lines.push(`<${new URL("/", r.baseUrl).toString()}|${slackEscape(t("notifications.digest.button"))}>`);
  return lines.join("\n");
}

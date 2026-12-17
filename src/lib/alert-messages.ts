import type { createTranslator, NumberFormatOptions } from "next-intl";
import type pl from "../../messages/pl.json";
import type { AlertKind, AlertSubjectType } from "@/db/schema";
import { slackEscape } from "@/lib/slack";
import type { SystemMailContent } from "@/lib/system-mail-html";

/** What the messages need from next-intl's formatter (`createFormatter`, `getFormatter`, `useFormatter`). */
export type NumberFormat = { number: (value: number, options?: NumberFormatOptions) => string };
type T = ReturnType<typeof createTranslator<typeof pl>>;

/** One alert as members read it: the subject's name (from Meta), its currency and the last figures. */
export type AlertFacts = { kind: AlertKind; subjectType: AlertSubjectType; subjectName: string; currency: string; value: number; threshold: number; windowDays: number };

/** The alert's value and threshold as text: money in the account currency, × for frequency, % of a spend cap. */
export function alertFigures(f: Pick<AlertFacts, "kind" | "subjectType" | "currency" | "value" | "threshold">, format: NumberFormat, times: (value: string) => string) {
  const show = (v: number) => {
    if (f.kind === "frequency_above") return times(format.number(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    if (f.kind === "budget_ending" && f.subjectType === "account") return format.number(v / 100, { style: "percent", maximumFractionDigits: 1 });
    return format.number(v, { style: "currency", currency: f.currency });
  };
  return { value: show(f.value), threshold: show(f.threshold) };
}

// Names come from Meta or Zernio: one short line each (subjects must never break).
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 120);

function parts(f: AlertFacts, t: T, format: NumberFormat, baseUrl: string) {
  const { value, threshold } = alertFigures(f, format, (v) => t("alerts.times", { value: v }));
  const subject = oneLine(f.subjectName);
  const key = f.kind === "budget_ending" ? (`budget_ending_${f.subjectType}` as const) : f.kind;
  return {
    subject: t("notifications.alert.subject", { rule: t(`alerts.kinds.${f.kind}.name`), subject }),
    heading: t("notifications.alert.heading"),
    intro: t(`notifications.alert.${key}`, { subject, value, threshold, window: t("notifications.alert.window", { days: f.windowDays }) }),
    url: new URL("/alerts", baseUrl).toString(),
  };
}

/** The email about an opened alert (no personal data: names of accounts and campaigns, figures). */
export function alertMail(f: AlertFacts, t: T, format: NumberFormat, baseUrl: string): { subject: string; text: string; html: SystemMailContent } {
  const p = parts(f, t, format, baseUrl);
  const button = t("notifications.alert.button");
  return {
    subject: p.subject,
    text: [p.intro, "", `${button}: ${p.url}`].join("\n"),
    html: { preheader: p.intro, heading: p.heading, paragraphs: [p.intro], button: { label: button, url: p.url }, footer: t("notifications.alert.footer") },
  };
}

/** The Slack message about an opened alert (mrkdwn, names escaped). */
export function alertSlack(f: AlertFacts, t: T, format: NumberFormat, baseUrl: string): string {
  const p = parts(f, t, format, baseUrl);
  return [`*${slackEscape(p.subject)}*`, slackEscape(p.intro), `<${p.url}|${slackEscape(t("notifications.alert.button"))}>`].join("\n");
}

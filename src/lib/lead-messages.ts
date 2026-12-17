import type { createTranslator } from "next-intl";
import type pl from "../../messages/pl.json";
import { slackEscape } from "@/lib/slack";
import type { SystemMailContent } from "@/lib/system-mail-html";

export const LEAD_ALERT_KINDS = ["lead_new", "lead_follow_up", "lead_sla", "lead_meeting"] as const;
export type LeadAlertKind = (typeof LEAD_ALERT_KINDS)[number];

/** What an alert says about a lead; the contact fields are used only when the team turned them on. */
export type LeadFacts = {
  id: string;
  formName: string | null;
  campaignName: string | null;
  adName: string | null;
  organic: boolean;
  createdTime: Date;
  ownerName: string | null;
  followUpAt: Date | null;
  meetingAt: Date | null;
  fullName: string | null;
  email: string | null;
  phone: string | null;
};

type T = ReturnType<typeof createTranslator<typeof pl, "notifications.lead">>;
export type Render = { t: T; when: (date: Date) => string; baseUrl: string; includeContact: boolean; slaMinutes: number };
export type LeadMail = { subject: string; text: string; html: SystemMailContent };

// Names come from Meta or Zernio: one short line each (subjects must never break).
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 120);
const KEYS = { lead_new: "new", lead_follow_up: "followUp", lead_sla: "sla", lead_meeting: "meeting" } as const;

function parts(kind: LeadAlertKind, f: LeadFacts, r: Render) {
  const { t } = r;
  const form = oneLine(f.formName ?? t("unknownForm"));
  const key = KEYS[kind];
  const at = kind === "lead_meeting" ? f.meetingAt : f.followUpAt;
  const values = { form, date: at ? r.when(at) : "", minutes: r.slaMinutes };
  const lines = [
    t("form", { value: form }),
    ...(f.organic ? [t("organic")] : [t("campaign", { value: oneLine(f.campaignName ?? "—") }), t("ad", { value: oneLine(f.adName ?? "—") })]),
    t("received", { value: r.when(f.createdTime) }),
    t("owner", { value: f.ownerName ? oneLine(f.ownerName) : t("nobody") }),
    ...(r.includeContact
      ? [t("name", { value: oneLine(f.fullName ?? "—") }), t("email", { value: oneLine(f.email ?? "—") }), t("phone", { value: oneLine(f.phone ?? "—") })]
      : []),
  ];
  return {
    subject: t(`${key}.subject`, values),
    heading: t(`${key}.heading`),
    intro: t(`${key}.intro`, values),
    lines,
    url: new URL(`/leads/${f.id}`, r.baseUrl).toString(),
  };
}

/** The email about one lead; the subject carries the form name only (no personal data). */
export function leadAlertMail(kind: LeadAlertKind, f: LeadFacts, r: Render): LeadMail {
  const p = parts(kind, f, r);
  return {
    subject: p.subject,
    text: [p.intro, "", ...p.lines, "", `${r.t("button")}: ${p.url}`].join("\n"),
    html: { preheader: p.intro, heading: p.heading, paragraphs: [p.intro, ...p.lines], button: { label: r.t("button"), url: p.url }, footer: r.t("footer") },
  };
}

/** The Slack message about one lead (mrkdwn, names escaped). */
export function leadAlertSlack(kind: LeadAlertKind, f: LeadFacts, r: Render): string {
  const p = parts(kind, f, r);
  return [`*${slackEscape(p.heading)}*`, slackEscape(p.intro), ...p.lines.map(slackEscape), `<${p.url}|${slackEscape(r.t("button"))}>`].join("\n");
}

const BATCH_KEYS = { lead_new: "batch", lead_sla: "batchSla", lead_follow_up: "batchFollowUp", lead_meeting: "batchMeeting" } as const;
const BATCH_URLS = { lead_new: "/leads?view=uncontacted", lead_sla: "/leads?view=uncontacted", lead_follow_up: "/leads?view=today", lead_meeting: "/leads?view=meetings&when=upcoming" } as const;
type Batch = Pick<Render, "t" | "baseUrl" | "slaMinutes">;

function batchParts(kind: LeadAlertKind, count: number, r: Batch) {
  const values = { count, minutes: r.slaMinutes };
  return {
    subject: r.t(`${BATCH_KEYS[kind]}.subject`, values),
    intro: r.t(`${BATCH_KEYS[kind]}.intro`, values),
    url: new URL(BATCH_URLS[kind], r.baseUrl).toString(),
  };
}

/** One summary instead of many messages when more than 20 alerts of one kind wait at once. */
export function batchMail(kind: LeadAlertKind, count: number, r: Batch): LeadMail {
  const { subject, intro, url } = batchParts(kind, count, r);
  return {
    subject,
    text: [intro, "", `${r.t("batch.button")}: ${url}`].join("\n"),
    html: { preheader: intro, heading: subject, paragraphs: [intro], button: { label: r.t("batch.button"), url }, footer: r.t("footer") },
  };
}

export function batchSlack(kind: LeadAlertKind, count: number, r: Batch): string {
  const { subject, intro, url } = batchParts(kind, count, r);
  return [`*${slackEscape(subject)}*`, slackEscape(intro), `<${url}|${slackEscape(r.t("batch.button"))}>`].join("\n");
}

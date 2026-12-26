import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { MailOff } from "@/components/mail-off";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { changeNotificationsOn } from "@/lib/ad-changes";
import { scoreRules } from "@/lib/ad-scores";
import { reportSettings } from "@/lib/digest";
import { leadSettings } from "@/lib/lead-alerts";
import { leadOwners } from "@/lib/leads";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { AlertsForm, ChangeNotificationsForm, ReportsForm, RoutingForm, ScoringForm, SlackSection } from "./lead-settings-forms";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("leadSettings"))("title") };
}

export default async function LeadSettingsPage() {
  await requireMember();
  const [settings, reports, rules, members, changes, mail, t] = await Promise.all([leadSettings(), reportSettings(), scoreRules(), leadOwners(), changeNotificationsOn(), smtpStatus(), getTranslations("leadSettings")]);
  const active = new Set(members.map((m) => m.id));
  // Never saved: everyone active is in the rotation.
  const selected = settings.routing.memberIds?.filter((id) => active.has(id)) ?? members.map((m) => m.id);

  return (
    <div className="grid max-w-3xl gap-10">
      <PageHeader title={t("title")} description={t("description")} />
      <Section id="routing" title={t("routing.title")} intro={t("routing.intro")}>
        <RoutingForm enabled={settings.routing.enabled} members={members} selected={selected} />
      </Section>
      <Section id="alerts" title={t("alerts.title")} intro={t("alerts.intro")}>
        {mail === null && <MailOff />}
        <AlertsForm slaMinutes={settings.alerts.slaMinutes} includeContact={settings.alerts.includeContact} meetingReminderMinutes={settings.alerts.meetingReminderMinutes} />
      </Section>
      <Section id="slack" title={t("slack.title")} intro={t("slack.intro")}>
        <SlackSection saved={settings.slack} />
      </Section>
      <Section id="reports" title={t("reports.title")} intro={t("reports.intro")}>
        {mail === null && <MailOff />}
        <ReportsForm timeZone={reports.timeZone} slackWeekly={reports.slackWeekly} timeZones={Intl.supportedValuesOf("timeZone")} />
      </Section>
      <Section id="ad-scoring" title={t("scoring.title")} intro={t("scoring.intro")}>
        <ScoringForm rules={rules} />
      </Section>
      <Section id="campaign-changes" title={t("changes.title")} intro={t("changes.intro")}>
        <ChangeNotificationsForm enabled={changes} />
      </Section>
    </div>
  );
}

/** One setting group: a plain Panel (no box), its heading the region's name and anchor (`/settings/leads#slack`). */
function Section({ id, title, intro, children }: { id: string; title: string; intro: string; children: ReactNode }) {
  return (
    <Panel variant="plain" id={id} aria-labelledby={`${id}-title`} title={<span id={`${id}-title`}>{title}</span>} className="scroll-mt-20" bodyClassName="grid gap-5">
      <p className="max-w-prose text-sm text-text-secondary">{intro}</p>
      {children}
    </Panel>
  );
}

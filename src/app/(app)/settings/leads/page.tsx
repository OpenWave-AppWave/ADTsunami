import { BellRing, CalendarClock, History, MessageSquare, Shuffle, Trophy } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { changeNotificationsOn } from "@/lib/ad-changes";
import { scoreRules } from "@/lib/ad-scores";
import { reportSettings } from "@/lib/digest";
import { leadSettings } from "@/lib/lead-alerts";
import { leadOwners } from "@/lib/leads";
import { requireMember } from "@/lib/session";
import { AlertsForm, ChangeNotificationsForm, ReportsForm, RoutingForm, ScoringForm, SlackSection } from "./lead-settings-forms";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("leadSettings"))("title") };
}

export default async function LeadSettingsPage() {
  await requireMember();
  const [settings, reports, rules, members, changes, t] = await Promise.all([leadSettings(), reportSettings(), scoreRules(), leadOwners(), changeNotificationsOn(), getTranslations("leadSettings")]);
  const active = new Set(members.map((m) => m.id));
  // Never saved: everyone active is in the rotation.
  const selected = settings.routing.memberIds?.filter((id) => active.has(id)) ?? members.map((m) => m.id);

  return (
    <div className="grid max-w-3xl gap-6">
      <PageHeader title={t("title")} description={t("description")} />
      <Section id="routing" icon={<Shuffle aria-hidden className="size-6 text-text-secondary" />} title={t("routing.title")} intro={t("routing.intro")}>
        <RoutingForm enabled={settings.routing.enabled} members={members} selected={selected} />
      </Section>
      <Section id="alerts" icon={<BellRing aria-hidden className="size-6 text-text-secondary" />} title={t("alerts.title")} intro={t("alerts.intro")}>
        <AlertsForm slaMinutes={settings.alerts.slaMinutes} includeContact={settings.alerts.includeContact} meetingReminderMinutes={settings.alerts.meetingReminderMinutes} />
      </Section>
      <Section id="slack" icon={<MessageSquare aria-hidden className="size-6 text-text-secondary" />} title={t("slack.title")} intro={t("slack.intro")}>
        <SlackSection saved={settings.slack} />
      </Section>
      <Section id="reports" icon={<CalendarClock aria-hidden className="size-6 text-text-secondary" />} title={t("reports.title")} intro={t("reports.intro")}>
        <ReportsForm timeZone={reports.timeZone} slackWeekly={reports.slackWeekly} timeZones={Intl.supportedValuesOf("timeZone")} />
      </Section>
      <Section id="ad-scoring" icon={<Trophy aria-hidden className="size-6 text-text-secondary" />} title={t("scoring.title")} intro={t("scoring.intro")}>
        <ScoringForm rules={rules} />
      </Section>
      <Section id="campaign-changes" icon={<History aria-hidden className="size-6 text-text-secondary" />} title={t("changes.title")} intro={t("changes.intro")}>
        <ChangeNotificationsForm enabled={changes} />
      </Section>
    </div>
  );
}

function Section({ id, icon, title, intro, children }: { id: string; icon: ReactNode; title: string; intro: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="glass-dense grid scroll-mt-6 gap-4 rounded-lg p-5">
      <div className="grid gap-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {icon}
          <h2 id={`${id}-title`} className="text-base font-semibold">
            {title}
          </h2>
        </div>
        <p className="text-sm text-text-secondary">{intro}</p>
      </div>
      {children}
    </section>
  );
}

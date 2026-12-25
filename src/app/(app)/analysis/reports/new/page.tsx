import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { parseAnalysisFilters } from "@/lib/ad-analysis";
import { syncWindow } from "@/lib/ads-sync";
import { isLocale } from "@/lib/locale";
import { requireMember } from "@/lib/session";
import { statsScopes } from "@/lib/stats";
import { accountOf, AnalysisFrame, AnalysisTabs } from "../../frame";
import { ReportForm } from "../report-form";
import { formOptions } from "../view";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("reports"))("newTitle") };
}

/** A new PDF report, with the account and the period of the analysis taken over (feature 028). */
export default async function NewReportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireMember();
  const [params, { accounts }, t, locale] = await Promise.all([searchParams, statsScopes(), getTranslations("reports"), getLocale()]);
  const account = accountOf(accounts, params.account);
  // It says which accounts there are, or how to connect one.
  if (!account) return <AnalysisFrame accounts={accounts} account={null} tab="overview" keep={["period", "since", "until"]} />;
  const f = parseAnalysisFilters({ ...params, period: params.period ?? "last_month" }, syncWindow(account.timeZone).until, null);
  return (
    <div className="grid max-w-work grid-cols-1 gap-5">
      <PageHeader title={t("newTitle")} description={t("newIntro")} />
      <AnalysisTabs tab="reports" />
      <div className="surface-panel max-w-3xl p-4 @xl/main:p-5">
        <ReportForm {...formOptions(accounts)} initial={{ account: account.id, period: f.preset, ...f.period, template: "client", locale: isLocale(locale) ? locale : "pl" }} />
      </div>
    </div>
  );
}

import { getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";
import { buttonVariants } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import type { StatsScopes } from "@/lib/stats";
import { detailsHref, overviewHref } from "./links";

type Accounts = StatsScopes["accounts"];

/** The account the address names, the one that spent most without one, and null when it names one that is not tracked. */
export const accountOf = (accounts: Accounts, param: string | string[] | undefined) => (param === undefined ? accounts[0] : accounts.find((a) => a.id === param)) ?? null;

/** The parts of the analysis: the overview, the details and the PDF reports (feature 028). */
export async function AnalysisTabs({ tab, account, period }: { tab: "overview" | "details" | "reports"; account?: string; period?: URLSearchParams }) {
  const t = await getTranslations("analysis.tabs");
  const tabs = { overview: account ? overviewHref(account, period) : "/analysis", details: account ? detailsHref(account, period) : "/analysis/details", reports: "/analysis/reports" };
  return <SectionTabs label={t("label")} current={tabs[tab]} tabs={(["overview", "details", "reports"] as const).map((key) => ({ href: tabs[key], label: t(key) }))} />;
}

/** The header of the first two tabs of the analysis (feature 027): the ad account, what else a tab lets one pick, and the tabs. */
export async function AnalysisFrame({ accounts, account, tab, period, keep, controls, children }: { accounts: Accounts; account: Accounts[number] | null; tab: "overview" | "details"; period?: URLSearchParams; keep: string[]; controls?: ReactNode; children?: ReactNode }) {
  const [t, campaigns] = await Promise.all([getTranslations("analysis"), getTranslations("campaigns.empty")]);
  return (
    <div className="group/live grid grid-cols-1 gap-5">
      <PageHeader
        title={t("title")}
        actions={
          accounts.length > 0 && (
            <LiveFilterForm aria-label={t("filters")} keep={keep} className="flex max-w-full flex-wrap items-end gap-2 max-sm:w-full">
              <Select name="account" aria-label={t("account")} defaultValue={account?.id ?? ""} allValue={accounts[0].id} placeholder={t("account")} options={accounts.map((a) => ({ value: a.id, label: a.name }))} className="w-64 max-w-full min-w-0 max-sm:flex-1" />
              {controls}
            </LiveFilterForm>
          )
        }
      />
      <AnalysisTabs tab={tab} account={account?.id} period={period} />
      {account ? (
        children
      ) : (
        <EmptyState
          title={accounts.length ? t("unknownAccount.title") : campaigns("noAccountsTitle")}
          description={accounts.length ? t("unknownAccount.body") : campaigns("noAccountsBody")}
          action={
            <Link href="/accounts" className={buttonVariants({ variant: accounts.length ? "secondary" : "default" })}>
              {accounts.length ? t("unknownAccount.action") : campaigns("noAccountsAction")}
            </Link>
          }
        />
      )}
    </div>
  );
}

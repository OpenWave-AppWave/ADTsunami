import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { aiTextStatus, DEFAULT_MODELS, MODEL_SUGGESTIONS } from "@/lib/ai-text";
import { withoutQueryValues } from "@/lib/db";
import { briefOfBuild } from "@/lib/manager/builder";
import { offerFor } from "@/lib/manager/offer";
import { managerAccounts } from "@/lib/manager/view";
import { autopilotAllowed, managerRules, teamAutopilot } from "@/lib/manager/settings";
import { requireMember } from "@/lib/session";
import { OfferTab } from "./offer-tab";
import { PlanTab } from "./plan-tab";
import { SettingsTab } from "./settings-tab";
import { TestsTab } from "./tests-tab";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("manager"))("title") };
}

const TABS = ["plan", "tests", "offer", "settings"] as const;
type SearchParams = Record<string, string | string[] | undefined>;

/** Where the former builder tab leads (feature 024): its draft as a new ad, or a new ad with the account and its offer. */
async function newAd(account: string, build: string) {
  const brief = build && (await briefOfBuild(build));
  if (brief) return `/generator/${brief}`;
  const offer = account && (await offerFor(account));
  return `/generator/new?${new URLSearchParams({ ...(account && { account }), ...(offer && { offer: offer.id }) })}`;
}

/** The AI campaign manager (feature 019): the daily plan, the test log, the offer audit and the settings. */
export default async function ManagerPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requireMember();
  const params = await searchParams;
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
  if (one("tab") === "builder") redirect(await withoutQueryValues(newAd(one("account"), one("build"))));
  const tab = TABS.find((t) => t === one("tab")) ?? "plan";
  const [t, all] = await Promise.all([getTranslations("manager"), withoutQueryValues(managerAccounts())]);
  const header = <PageHeader title={t("title")} description={t("description")} />;
  if (!all.length) {
    return (
      <div className="grid gap-10">
        {header}
        <EmptyState
          title={t("noAccounts.title")}
          description={t("noAccounts.body")}
          action={
            <Link href="/accounts" className={buttonVariants()}>
              {t("noAccounts.action")}
            </Link>
          }
        />
      </div>
    );
  }
  const accountId = all.some((a) => a.id === one("account")) ? one("account") : null;
  const accounts = accountId ? all.filter((a) => a.id === accountId) : all;
  const href = (name: string) => `/manager?${new URLSearchParams({ ...(name !== "plan" && { tab: name }), ...(accountId && { account: accountId }) })}`;

  return (
    <div className="group/live grid max-w-work gap-10">
      <div className="grid gap-5">
        {header}
        {all.length > 1 && (
          <LiveFilterForm aria-label={t("filters.label")} keep={["tab"]} className="grid w-full max-w-xs min-w-0 gap-1.5 sm:w-72">
            <Label htmlFor="manager-account">{t("filters.account")}</Label>
            <Select
              id="manager-account"
              name="account"
              defaultValue={accountId ?? ""}
              markActive
              options={[{ value: "", label: t("filters.allAccounts") }, ...all.map((a) => ({ value: a.id, label: a.name }))]}
            />
          </LiveFilterForm>
        )}
        <SectionTabs label={t("tabs.label")} current={href(tab)} tabs={TABS.map((name) => ({ href: href(name), label: t(`tabs.${name}`) }))} />
      </div>
      <div className="grid gap-10 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        {tab === "plan" && <PlanTab accounts={accounts} allowed={await autopilotAllowed()} />}
        {tab === "tests" && <TestsTab accounts={accounts} variable={one("variable")} preselect={accountId ?? one("account")} />}
        {tab === "offer" && <OfferTab accounts={accounts} scope={one("scope") || accountId} />}
        {tab === "settings" && (
          <SettingsTab
            accounts={accounts}
            team={await teamAutopilot()}
            rules={await managerRules()}
            ai={{ ...(await aiTextStatus()), defaults: DEFAULT_MODELS, suggestions: MODEL_SUGGESTIONS }}
          />
        )}
      </div>
    </div>
  );
}

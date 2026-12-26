import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { accountDetail } from "@/lib/ad-accounts";
import { parseAnalysisFilters } from "@/lib/ad-analysis";
import { accessFor } from "@/lib/ad-changes";
import { syncWindow } from "@/lib/ads-sync";
import { requireMember } from "@/lib/session";
import { statsScopes } from "@/lib/stats";
import { accountOf, AnalysisFrame } from "../frame";
import { periodQuery } from "../links";
import { Analysis } from "./analysis";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("analysis");
  return { title: `${t("title")}: ${t("tabs.details")}` };
}

/** One ad account's ads, ad sets and campaigns under every filter (feature 020), the second tab of the analysis. */
export default async function AnalysisDetailsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireMember();
  const [params, { accounts }] = await Promise.all([searchParams, statsScopes()]);
  const account = accountOf(accounts, params.account);
  const [access, detail] = account ? await Promise.all([accessFor(account.id), accountDetail(account.id)]) : [null, null];
  const period = account ? periodQuery(parseAnalysisFilters(params, syncWindow(account.timeZone).until, null)) : undefined;
  return (
    // Another account has other campaigns and ad sets, so those two filters are left behind.
    <AnalysisFrame accounts={accounts} account={account} tab="details" period={period} keep={["period", "since", "until", "level", "status", "format", "leads", "minSpend", "maxCpl", "lane", "tired", "q", "sort", "dir", "view"]}>
      {account && access && <Analysis account={account} params={params} access={access} storedSince={detail?.storedSince ?? null} syncedAt={detail?.lastSyncedAt ?? null} />}
    </AnalysisFrame>
  );
}

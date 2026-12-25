import type { AnalysisFilters } from "@/lib/ad-analysis";

/** Where the parts of the analysis (feature 027) are, for one ad account and a query of its filters. */
const link = (path: string) => (account: string, query?: URLSearchParams | string) => {
  const next = new URLSearchParams(query);
  next.delete("account");
  return `${path}?${new URLSearchParams([["account", account], ...next])}`;
};
export const overviewHref = link("/analysis");
export const detailsHref = link("/analysis/details");
export const newReportHref = link("/analysis/reports/new");

/** The period alone: always said, because the two tabs start with different ones. */
export function periodQuery({ preset, period }: Pick<AnalysisFilters, "preset" | "period">) {
  return new URLSearchParams({ period: preset, ...(preset === "custom" && period) });
}

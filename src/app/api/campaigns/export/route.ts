import { memberForRead, unauthorized } from "@/lib/api-auth";
import { scoreRules } from "@/lib/ad-scores";
import { adsTree, EXPORT_MAX, parseTreeFilters } from "@/lib/ads-tree";
import { syncWindow } from "@/lib/ads-sync";
import { csvRow } from "@/lib/csv";
import { withoutQueryValues } from "@/lib/db";
import { metaAmountToMajor } from "@/lib/meta-currency";
import { knownPeriod, periodLevels, readPeriod } from "@/lib/period-figures";
import { allow } from "@/lib/rate-limit";
import { statsScopes } from "@/lib/stats";

// The columns there were before keep their place, so a sheet built on them still works.
const HEADER = [
  "level", "id", "name", "campaign", "ad_set", "state", "daily_budget", "lifetime_budget", "currency", "since", "until", "spend", "impressions", "clicks", "ctr", "results", "result_type", "leads", "cpl", "qualified", "verdict",
  "cpm", "cpc", "link_clicks", "link_ctr", "cost_per_link_click", "landing_page_views", "cost_per_landing_page_view", "hook_rate", "hold_rate", "cost_per_result", "cost_per_qualified", "won", "cost_per_won",
  "spend_before", "leads_before", "cpl_before", "format", "max_cpl",
  "reach", "frequency", "outbound_clicks", "unique_outbound_clicks", "unique_outbound_ctr", "cost_per_unique_outbound_click", "purchases", "purchase_value", "roas_meta", "revenue", "roas_leads",
];

/** Every row of the campaigns view as it is filtered now, not only its page, as CSV: session required, 10 per member per hour, UTF-8 with BOM. */
export async function GET(request: Request) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const account = (await statsScopes()).accounts.find((a) => a.id === params.account);
  if (!account) return new Response("Not found", { status: 404 });
  if (!allow(`campaigns-export:${member.id}`, 10, 3_600_000)) return new Response("Too many exports. Try again in an hour.", { status: 429, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const f = { ...parseTreeFilters(params, syncWindow(account.timeZone).until), page: 1, view: "table" as const };
  const { since, until } = f.period;
  // What Meta does not tell in time stays empty: the file never waits longer nor fails for it.
  const levels = periodLevels(f, false);
  await readPeriod(member.id, account.id, f.period, levels);
  const { rows, total } = await withoutQueryValues(Promise.all([scoreRules(), knownPeriod(account.id, f.period, levels)]).then(([rules, period]) => adsTree(account, f, rules, EXPORT_MAX, period)));
  // A file that lacks rows without saying so would be read as whole.
  if (total > EXPORT_MAX) return new Response(`This view has ${total} rows and a file holds ${EXPORT_MAX}. Narrow it down with a campaign, a state or a search.`, { status: 413, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const body = rows.map((r) => {
    const budget = r.budget && metaAmountToMajor(BigInt(r.budget.units), account.currency);
    return csvRow([
      f.level, r.id, r.name, f.level === "campaign" ? null : r.campaign?.name, f.level === "ad" ? r.adset?.name : null, r.delivery,
      r.budget?.field === "daily_budget" ? budget : null, r.budget?.field === "lifetime_budget" ? budget : null, account.currency, since, until,
      r.spend, r.impressions, r.clicks, r.ctr, r.results, r.resultType, r.leads, r.cpl, r.qualified, r.verdict.lane,
      r.cpm, r.cpc, r.linkClicks, r.linkCtr, r.costPerLinkClick, r.landingPageViews, r.costPerLandingPageView, r.hookRate, r.holdRate, r.costPerResult, r.costPerQualified, r.won, r.cac,
      r.before?.spend, r.before?.leads, r.before?.cpl, r.format, r.maxCpl,
      r.reach, r.frequency, r.outboundClicks, r.uniqueOutboundClicks, r.uniqueOutboundCtr, r.costPerUniqueOutboundClick, r.purchases, r.purchaseValue, r.roasMeta, r.revenue, r.roasLeads,
    ]);
  });
  return new Response(`\uFEFF${csvRow(HEADER)}${body.join("")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${f.level}s-${account.id}-${since}-${until}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

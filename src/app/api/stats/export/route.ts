import { sortBreakdown } from "@/app/(app)/stats/view";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { csvRow } from "@/lib/csv";
import { allow } from "@/lib/rate-limit";
import { breakdown, parseStatsParams, scopeFigures, scopePeriod } from "@/lib/stats";

const HEADER = ["level", "key", "name", "campaign", "ads", "currency", "spend", "impressions", "clicks", "ctr", "cpc", "cpm", "leads", "cpl", "meetings", "meeting_rate", "cost_per_meeting", "qualified", "cost_per_qualified", "won", "cac", "revenue", "roas"];

/** The breakdown of the current statistics view as CSV (FR-008): session required, 10 per member per hour, UTF-8 with BOM. */
export async function GET(request: Request) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  if (!allow(`stats-export:${member.id}`, 10, 3_600_000)) return new Response("Too many exports. Try again in an hour.", { status: 429, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const { scopes, scope, period, level, sort, dir } = await parseStatsParams(Object.fromEntries(new URL(request.url).searchParams));
  const currency = scope?.kind === "account" ? (scopes.accounts.find((a) => a.id === scope.id)?.currency ?? "") : (scope?.currency ?? "");
  // At most 200 rows (FR-005): one chunk, no paging needed.
  const rows = scope ? sortBreakdown(await breakdown(level, await scopeFigures(await scopePeriod(scope, period), { before: false })), sort, dir).rows : [];
  const body = rows.map((r) =>
    csvRow([level, r.key, r.name, r.campaignName, r.ads, currency, r.spend, r.impressions, r.clicks, r.ctr, r.cpc, r.cpm, r.leads, r.cpl, r.meetings, r.meetingRate, r.costPerMeeting, r.qualified, r.costPerQualified, r.won, r.cac, r.revenue, r.roas]),
  );
  return new Response(`\uFEFF${csvRow(HEADER)}${body.join("")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="stats-${level}-${period.since}-${period.until}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

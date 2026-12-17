import { warsawToday } from "@/app/(app)/stats/view";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { compareObject, sideFigures, sideReach } from "@/lib/compare";
import { compareCsvRows, parseCompareParams } from "@/lib/compare-view";
import { csvRow } from "@/lib/csv";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";

/** The comparison as CSV (feature 016): one row per key number with A, B, the change and the significance; 20 per member per hour. */
export async function GET(request: Request) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  if (!allow(`compare-export:${member.id}`, 20, 3_600_000)) return new Response("Too many exports. Try again in an hour.", { status: 429, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const view = parseCompareParams(Object.fromEntries(new URL(request.url).searchParams), warsawToday());
  const [a, b] = await withoutQueryValues(Promise.all([view.a ? compareObject(view.kind, view.a) : null, view.b ? compareObject(view.kind, view.b) : null]));
  if (!a || !b) return new Response("Pick two objects to compare.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const [fa, fb, ra, rb] = await Promise.all([
    withoutQueryValues(sideFigures(a, view.aPeriod)),
    withoutQueryValues(sideFigures(b, view.bPeriod)),
    sideReach(a, view.aPeriod, member.id),
    sideReach(b, view.bPeriod, member.id),
  ]);
  const side = (o: typeof a, totals: typeof fa.totals, reach: number | null, period: typeof view.period) => ({ name: o.name, account: o.accountName, currency: o.currency, period, totals: { ...totals, reach } });
  const rows = compareCsvRows(side(a, fa.totals, ra, view.aPeriod), side(b, fb.totals, rb, view.bPeriod), view.perDay);
  return new Response(`\uFEFF${rows.map(csvRow).join("")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="porownanie-${view.kind}-${a.id}-${b.id}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

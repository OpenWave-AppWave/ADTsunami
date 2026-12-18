import { getFormatter, getTranslations } from "next-intl/server";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const W = 600;
const H = 160;

/** Daily spend (bars) and leads (line) on their own scales, drawn without a chart package; the same data as a table (US4). */
export async function TrendChart({ days, currency }: { days: { day: string; spend: number; leads: number }[]; currency: string }) {
  const [t, format] = await Promise.all([getTranslations("stats.trend"), getFormatter()]);
  const money = (v: number) => format.number(v, { style: "currency", currency });
  const date = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const n = days.length;
  const bw = W / n;
  const maxSpend = Math.max(0, ...days.map((d) => d.spend));
  const maxLeads = Math.max(0, ...days.map((d) => d.leads));
  const y = (leads: number) => H - (maxLeads > 0 ? (leads / maxLeads) * H : 0);
  // One day has no line to draw between points: it spans the width instead.
  const points = n === 1 ? `0,${y(days[0].leads)} ${W},${y(days[0].leads)}` : days.map((d, i) => `${(i + 0.5) * bw},${y(d.leads)}`).join(" ");

  return (
    <section aria-labelledby="stats-trend-title" className="glass-dense grid content-start gap-3 rounded-lg p-5">
      <h2 id="stats-trend-title" className="text-base font-semibold">
        {t("title")}
      </h2>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm bg-chart-2" />
          {t("spend")} <span className="tabular-nums">{t("max", { value: money(maxSpend) })}</span>
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-0.5 w-3 rounded-full bg-chart-1" />
          {t("leads")} <span className="tabular-nums">{t("max", { value: format.number(maxLeads) })}</span>
        </li>
      </ul>
      <div className="grid gap-1">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden className="h-40 w-full overflow-visible">
          <defs>
            <linearGradient id="stats-spend-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" style={{ stopColor: "var(--chart-2)" }} />
              <stop offset="1" style={{ stopColor: "var(--chart-2)", stopOpacity: 0.35 }} />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((f) => (
            <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} className="stroke-border" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          ))}
          {days.map((d, i) => {
            const h = maxSpend > 0 ? (d.spend / maxSpend) * H : 0;
            return (
              <g key={d.day} className="group">
                <title>{`${date(d.day)}: ${money(d.spend)} · ${t("leadsCount", { count: d.leads })}`}</title>
                <rect x={i * bw} y={0} width={bw} height={H} className="fill-transparent group-hover:fill-accent" />
                <rect
                  x={i * bw + bw * 0.15}
                  y={H - h}
                  width={bw * 0.7}
                  height={h}
                  fill="url(#stats-spend-fill)"
                  className="origin-bottom animate-tide-rise [transform-box:fill-box]"
                  style={{ animationDelay: `${Math.round((i * 360) / n)}ms` }}
                />
              </g>
            );
          })}
          <line x1={0} x2={W} y1={H} y2={H} className="stroke-border" vectorEffect="non-scaling-stroke" />
          <polyline points={points} fill="none" className="pointer-events-none stroke-chart-1" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <div aria-hidden className="flex justify-between text-xs text-muted-foreground tabular-nums">
          <span>{date(days[0].day)}</span>
          {n > 1 && <span>{date(days[n - 1].day)}</span>}
        </div>
      </div>
      <details>
        <summary className="w-fit cursor-pointer rounded-md text-sm font-medium text-text-secondary hover:text-foreground">{t("showTable")}</summary>
        <Table containerClassName="mt-2 max-h-80">
          <TableCaption className="caption-top mt-0 mb-2 text-left text-xs">{t("caption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("day")}</TableHead>
              <TableHead className="text-right">{t("spend")}</TableHead>
              <TableHead className="text-right">{t("leads")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {days.map((d) => (
              <TableRow key={d.day}>
                <TableCell>
                  <span className="block max-w-[min(16rem,100cqw_-_11rem)] truncate">{date(d.day)}</span>
                </TableCell>
                <TableCell className="text-right">{money(d.spend)}</TableCell>
                <TableCell className="text-right">{format.number(d.leads)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </details>
    </section>
  );
}

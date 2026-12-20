import { getFormatter, getTranslations } from "next-intl/server";
import { Panel } from "@/components/panel";
import { TrendChart as DayChart } from "@/components/trend-chart";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { warsawToday } from "./view";

/**
 * Daily spend and leads (US4) as two charts on the same day axis, one scale each (small multiples, not a dual axis),
 * and the same data as a table.
 */
export async function TrendChart({ days, currency }: { days: { day: string; spend: number; leads: number }[]; currency: string }) {
  const [t, format] = await Promise.all([getTranslations("stats.trend"), getFormatter()]);
  const money = (v: number) => format.number(v, { style: "currency", currency });
  const at = (iso: string) => new Date(`${iso}T00:00:00Z`);
  const date = (iso: string) => format.dateTime(at(iso), { dateStyle: "medium", timeZone: "UTC" });
  const short = (iso: string) => format.dateTime(at(iso), { day: "numeric", month: "short", timeZone: "UTC" });
  const last = days.length - 1;
  const todayIndex = days[last]?.day === warsawToday() ? last : undefined;

  return (
    <Panel variant="plain" aria-labelledby="stats-trend-title" title={<span id="stats-trend-title">{t("title")}</span>} bodyClassName="grid gap-8">
      <div className="grid gap-2">
        <h3 className="text-xs text-muted-foreground">
          {t("spend")} <span className="tabular-nums">{t("max", { value: money(Math.max(0, ...days.map((d) => d.spend))) })}</span>
        </h3>
        <DayChart points={days.map((d) => ({ label: short(d.day), value: d.spend }))} label={t("spend")} currency={currency} todayIndex={todayIndex} />
      </div>
      <div className="grid gap-2">
        <h3 className="text-xs text-muted-foreground">
          {t("leads")} <span className="tabular-nums">{t("max", { value: format.number(Math.max(0, ...days.map((d) => d.leads))) })}</span>
        </h3>
        <DayChart points={days.map((d) => ({ label: short(d.day), value: d.leads }))} label={t("leads")} todayIndex={todayIndex} />
      </div>
      <details>
        <summary className="w-fit cursor-pointer text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">{t("showTable")}</summary>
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
                <TableCell className="text-right tabular-nums">{money(d.spend)}</TableCell>
                <TableCell className="text-right tabular-nums">{format.number(d.leads)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </details>
    </Panel>
  );
}

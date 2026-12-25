import { getFormatter, getTranslations } from "next-intl/server";
import { cn } from "cn";
import { DayBars } from "@/components/day-bars";
import { Panel } from "@/components/panel";
import { warsawToday } from "./view";

/**
 * Daily spend and leads (US4) as two bar charts on the same days, one scale each (small multiples, not a dual axis).
 * Each chart reads out a day by pointer or keyboard and opens its numbers as a table. The charts' names differ from the
 * KPI tiles' ("Spend"), so the page has no two groups with one name.
 */
export async function TrendChart({ days, currency, beside = false }: { days: { day: string; spend: number; leads: number }[]; currency: string; /** The two next to each other where there is room. */ beside?: boolean }) {
  const [t, format] = await Promise.all([getTranslations("stats.trend"), getFormatter()]);
  const short = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });
  const last = days.length - 1;
  const todayIndex = days[last]?.day === warsawToday() ? last : undefined;

  return (
    <Panel variant="plain" aria-labelledby="stats-trend-title" title={<span id="stats-trend-title">{t("title")}</span>} bodyClassName={cn("grid gap-x-8 gap-y-10", beside && "@3xl/main:grid-cols-2")}>
      <div className="grid gap-2">
        <h3 className="text-xs font-medium text-text-secondary">{t("spend")}</h3>
        <DayBars points={days.map((d) => ({ label: short(d.day), value: d.spend }))} label={t("spendChart")} currency={currency} todayIndex={todayIndex} />
      </div>
      <div className="grid gap-2">
        <h3 className="text-xs font-medium text-text-secondary">{t("leads")}</h3>
        <DayBars points={days.map((d) => ({ label: short(d.day), value: d.leads }))} label={t("leadsChart")} todayIndex={todayIndex} />
      </div>
    </Panel>
  );
}

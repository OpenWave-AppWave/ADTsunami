import { getFormatter, getTranslations } from "next-intl/server";
import { cn } from "cn";
import { DayBars } from "@/components/day-bars";
import { Panel } from "@/components/panel";
import { evened, lackingDays, weekly } from "@/lib/trend-weeks";
import { warsawToday } from "./view";

/**
 * Spend and leads per day, or per week of a long period (`trend-weeks.ts`), (US4) as two bar charts on the same days, one scale each (small multiples, not a dual axis).
 * Each chart reads out a day by pointer or keyboard and opens its numbers as a table. The charts' names differ from the
 * KPI tiles' ("Spend"), so the page has no two groups with one name.
 */
export async function TrendChart({ days, currency, today = warsawToday(), beside = false }: { /** Only days that were read (`readDays`). */ days: { day: string; spend: number; leads: number }[]; currency: string; /** Where the ads are. */ today?: string; /** The two next to each other where there is room. */ beside?: boolean }) {
  const [t, all, format] = await Promise.all([getTranslations("stats.trend"), getTranslations(), getFormatter()]);
  const short = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" });
  const lacking = lackingDays(days.length);
  const unit = weekly(days.length) ? "week" : "day";
  const points = (of: "spend" | "leads") => evened(days.map((d) => ({ label: short(d.day), value: d[of] })));
  const last = days.length - 1;
  const todayIndex = days[last]?.day === today ? lacking + last : undefined;
  // The axis' top label stands a line above the plot: the total over it needs room.
  const chart = "grid gap-2 [&>figure>p:first-child]:mb-4";

  return (
    <Panel variant="plain" aria-labelledby="stats-trend-title" title={<span id="stats-trend-title">{t("title", { unit })}</span>} description={lacking > 0 && all("report.trend.shortFirst")} bodyClassName={cn("grid gap-x-8 gap-y-10", beside && "@3xl/main:grid-cols-2")}>
      <div className={chart}>
        <h3 className="text-xs font-medium text-text-secondary">{t("spend")}</h3>
        <DayBars points={points("spend")} label={t("spendChart", { unit })} currency={currency} todayIndex={todayIndex} />
      </div>
      <div className={chart}>
        <h3 className="text-xs font-medium text-text-secondary">{t("leads")}</h3>
        <DayBars points={points("leads")} label={t("leadsChart", { unit })} todayIndex={todayIndex} />
      </div>
    </Panel>
  );
}

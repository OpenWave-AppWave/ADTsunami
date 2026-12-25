"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { isExplained, needsPeriod, type Stat, STAT_GROUPS, STAT_KEYS, STAT_SETS, STATS, type StatSet, STATS_COOKIE, statsCookie } from "@/lib/tree-stats";
import { setCookie } from "@/lib/use-cookie";
import { chip } from "../accounts/[id]/analysis-parts";

/** Which statistics the table and the cards show: four ready sets, or one by one. Remembered in this browser. */
export function StatsPicker({ picked }: { picked: Stat[] }) {
  const t = useTranslations("campaigns");
  const id = useId();
  const router = useRouter();
  const pick = (stats: readonly Stat[]) => {
    setCookie(STATS_COOKIE, statsCookie(STAT_KEYS.filter((key) => stats.includes(key))));
    // The page reads these from Meta only when one is shown: it has not brought them yet.
    if (needsPeriod(stats) && !needsPeriod(picked)) router.refresh();
  };
  const isSet = (set: readonly Stat[]) => set.length === picked.length && set.every((key) => picked.includes(key));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="secondary">
          {t("stats.open")}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={t("stats.open")} className="grid w-[min(44rem,calc(100vw-2rem))] gap-5 p-4">
        <div role="group" aria-label={t("stats.sets.label")} className="flex flex-wrap items-center gap-x-2 gap-y-3">
          <span aria-hidden className="me-1 text-xs text-muted-foreground">
            {t("stats.sets.label")}
          </span>
          {(Object.keys(STAT_SETS) as StatSet[]).map((set) => (
            <button key={set} type="button" aria-pressed={isSet(STAT_SETS[set])} onClick={() => pick(STAT_SETS[set])} className={chip(isSet(STAT_SETS[set]))}>
              {t(`stats.sets.${set}`)}
            </button>
          ))}
        </div>
        <div className="gap-x-8 sm:columns-2">
          {STAT_GROUPS.map((group) => (
            <fieldset key={group} className="mb-5 break-inside-avoid">
              <legend className="mb-1 text-xs font-medium text-text-secondary">{t(`stats.groups.${group}`)}</legend>
              {STAT_KEYS.filter((key) => STATS[key][0] === group).map((key) => (
                <div key={key} className="relative">
                  <label className="flex min-h-8 cursor-pointer items-start gap-2.5 py-1.5 text-sm pointer-coarse:min-h-11 pointer-coarse:py-3">
                    <Checkbox
                      className="mt-0.5"
                      checked={picked.includes(key)}
                      onChange={(e) => pick(e.target.checked ? [...picked, key] : picked.filter((k) => k !== key))}
                      aria-describedby={isExplained(key) ? `${id}-${key}` : undefined}
                    />
                    {t(`columns.${key}`)}
                  </label>
                  {isExplained(key) && (
                    <p id={`${id}-${key}`} className="-mt-1 pb-1 pl-6.5 text-xs text-muted-foreground">
                      {t(`stats.help.${key}`)}
                    </p>
                  )}
                </div>
              ))}
            </fieldset>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "cn";
import { AdImage } from "@/components/ad-parts";
import { FigureValue } from "@/components/figure";
import { Checkbox } from "@/components/ui/checkbox";
import type { FigureKey } from "@/lib/tree-stats";
import { LaneBadge } from "../analysis/analysis-parts";
import { Budget, DeliveryBadge, isOff, type ItemProps, type ListRow, MainChange, parentsOf, RowMenu, RowVersusTarget, StatList, StatusSwitch, switchable, useFigure } from "./row-parts";

const MAIN = ["spend", "leads", "cpl"] as const;

/** One campaign, ad set or ad as a card: what it looks like, its switch, the main figures, then the picked statistics. */
export function CampaignCard({ stats, phone, ...props }: ItemProps & { stats: FigureKey[]; /** Those of them a phone shows. */ phone: FigureKey[] }) {
  const { row, level, currency, target, scope, changeable, selected, onSelect } = props;
  const t = useTranslations("campaigns");
  const all = useTranslations("adAccount.analysis");
  const figure = useFigure(currency);
  const rest = stats.filter((key) => !(MAIN as readonly FigureKey[]).includes(key));
  const main = (key: (typeof MAIN)[number], more?: ReactNode) => (
    <div className="grid min-w-0 content-start gap-0.5">
      <dt className="text-xs text-text-secondary">{t(`columns.${key}`)}</dt>
      <dd className="figure text-2xl whitespace-nowrap">
        <FigureValue value={figure(key, row)} />
      </dd>
      {(row.change?.[key] != null || more) && (
        <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <MainChange of={row} figure={key} />
          {more}
        </dd>
      )}
    </div>
  );
  return (
    <li className="surface-panel relative grid min-w-0 content-start">
      {selected && <span aria-hidden className="absolute inset-y-0 left-0 z-(--z-sticky) w-0.5 bg-foreground" />}
      {level === "ad" ? (
        // The name under it is the same link, for keys and screen readers.
        <Link href={row.href} tabIndex={-1} aria-hidden className="block">
          <AdImage adId={row.id} image={row.image} alt="" className="aspect-square w-full rounded-none" />
        </Link>
      ) : (
        <Creatives of={row} />
      )}
      <div className="@container grid min-w-0 content-start gap-4 p-4">
        <div className="grid gap-2">
          <div className="flex items-start gap-2">
            {changeable && (
              <label className="-my-2.5 -ml-3 flex size-10 shrink-0 cursor-pointer items-center justify-center">
                <Checkbox aria-label={all("results.select", { name: row.name })} checked={selected} onChange={(e) => onSelect(e.target.checked)} />
              </label>
            )}
            <div className={cn("grid min-w-0 flex-1 gap-0.5", changeable && "-ml-2")}>
              <Link href={row.href} className="line-clamp-2 text-sm font-medium break-words underline-offset-4 hover:underline">
                {row.name}
              </Link>
              {parentsOf(row, scope).map((name) => (
                <span key={name} className="truncate text-xs text-muted-foreground">
                  {name}
                </span>
              ))}
            </div>
            <span className="-my-1 -mr-2">
              <RowMenu {...props} />
            </span>
          </div>
          <div className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
            <span className="flex items-center gap-2">
              <StatusSwitch {...props} />
              {switchable(row, changeable) && <span aria-hidden>{t(row.on ? "on" : "off", { level })}</span>}
            </span>
            {level === "ad" ? row.format && <span className="text-text-secondary">{all(`filters.formats.${row.format}`)}</span> : <Budget {...props} />}
            <DeliveryBadge delivery={row.delivery} level={level} />
          </div>
        </div>
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-3">
          {main("spend")}
          {main("leads")}
          {main("cpl", <RowVersusTarget row={row} target={target} />)}
          <div className="grid min-w-0 content-start justify-items-start gap-1.5">
            <dt className="text-xs text-text-secondary">{t("columns.verdict")}</dt>
            <dd>
              <LaneBadge verdict={row.verdict} off={isOff(row)} />
            </dd>
          </div>
        </dl>
        {rest.length > 0 && <StatList of={row} stats={rest} phone={phone} level={level} currency={currency} className="@sm:grid-cols-2" />}
      </div>
    </li>
  );
}

/** The ads a campaign or an ad set spent most on, side by side; as wide whether there are four or one. */
function Creatives({ of }: { of: ListRow }) {
  const t = useTranslations("campaigns.creatives");
  if (!of.creatives.length) return <p className="px-4 pt-4 text-xs text-muted-foreground">{t("none")}</p>;
  return (
    <ul aria-label={t("label")} className="grid grid-cols-4 gap-2 px-4 pt-4">
      {of.creatives.map((ad) => (
        <li key={ad.id}>
          <AdImage adId={ad.id} image={ad.image} alt={ad.name} className="aspect-square w-full" />
        </li>
      ))}
    </ul>
  );
}

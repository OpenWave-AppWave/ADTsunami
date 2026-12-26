"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { ReactElement, ReactNode } from "react";
import { cn } from "cn";
import { AdImage } from "@/components/ad-parts";
import { Checkbox } from "@/components/ui/checkbox";
import { hitClass } from "@/components/ui/control";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
// Types only: the server modules stay out of the browser bundle.
import type { Tree, TreeFilters } from "@/lib/ads-tree";
import { type FigureKey, isExplained, onPhone, type Stat } from "@/lib/tree-stats";
import { LaneBadge } from "../analysis/analysis-parts";
import { Budget, DeliveryBadge, isOff, type ItemProps, type ListContext, type ListRow, MainChange, MaxCpl, parentsOf, RowMenu, RowVersusTarget, StatList, StatusSwitch, useFigure, useResultType } from "./row-parts";
import { stickyActionCell, stickyActionHead, stickyNameCell } from "./sticky-actions";

type Sort = TreeFilters["sort"];
type Props = ListContext & {
  rows: ListRow[];
  item: (row: ListRow, draw: (props: ItemProps) => ReactNode) => ReactNode;
  total: number;
  listed: Tree["listed"];
  picked: Stat[];
  sort: Sort;
  dir: TreeFilters["dir"];
  sortHref: (key: Sort, dir: TreeFilters["dir"]) => string;
  selection: { all: boolean; some: boolean; toggleAll: (on: boolean) => void };
};

// Under 42rem of table these columns fold into lines under the name.
const wide = "hidden @2xl:table-cell";
const number = cn(wide, "text-right");

/**
 * The list as a table: each row with its switch, budget, picked statistics and a menu, under a line with the totals of
 * everything listed. Nothing is written from a row: the switch, the budget and the menu open the 014 dialog, and the
 * switch follows the new data.
 */
export function CampaignTable({ rows, item, total, listed, picked, sort, dir, sortHref, selection, ...context }: Props) {
  const t = useTranslations("campaigns");
  const analysis = useTranslations("adAccount.analysis");
  const figure = useFigure(context.currency);
  const { level, changeable } = context;

  const explained = (key: Stat, word: ReactElement) =>
    isExplained(key) ? (
      <Tooltip>
        <TooltipTrigger asChild>{word}</TooltipTrigger>
        <TooltipContent>{t(`stats.help.${key}`)}</TooltipContent>
      </Tooltip>
    ) : (
      word
    );
  const head = (key: Sort, className?: string) => {
    const active = sort === key;
    const Icon = dir === "asc" ? ArrowUp : ArrowDown;
    const link = (
      <Link
        href={sortHref(key, active ? (dir === "asc" ? "desc" : "asc") : key === "name" ? "asc" : "desc")}
        replace
        scroll={false}
        className={cn(hitClass, "inline-flex items-center gap-1 hover:text-foreground", active && "text-foreground")}
      >
        {t(`columns.${key}`)}
        {active && <Icon aria-hidden className="size-3" />}
      </Link>
    );
    return (
      <TableHead key={key} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined} className={className}>
        {key === "name" || key === "budget" ? link : explained(key, link)}
      </TableHead>
    );
  };

  return (
    <Table aria-label={t(`levels.${level}`)} containerClassName="max-h-[75dvh]">
      <TableHeader>
        <TableRow>
          {changeable && (
            <TableHead className="w-10">
              <label className={tick}>
                <Checkbox aria-label={t("selection.all")} checked={selection.all} indeterminate={selection.some && !selection.all} onChange={(e) => selection.toggleAll(e.target.checked)} />
              </label>
            </TableHead>
          )}
          <TableHead className="w-px">{t("columns.state")}</TableHead>
          {head("name", stickyNameCell)}
          {level !== "ad" && head("budget", number)}
          {picked.map((key) =>
            key === "verdict" ? (
              <TableHead key={key} className={wide}>
                {explained(
                  key,
                  <button type="button" className={cn(hitClass, "min-h-0 cursor-default")}>
                    {t("columns.verdict")}
                  </button>,
                )}
              </TableHead>
            ) : (
              head(key, number)
            ),
          )}
          <TableHead className={cn(stickyActionHead, "w-px")}>
            <span className="sr-only">{t("columns.actions")}</span>
          </TableHead>
        </TableRow>
        {listed && (
          <TableRow className="bg-muted">
            {changeable && <TableCell />}
            <TableCell />
            <TableCell className={cn(stickyNameCell, "@md:bg-muted")}>
              <span className="grid">
                <span className="font-medium">{t("listed")}</span>
                <span className="text-xs text-muted-foreground">{analysis("levelWord", { level, count: total })}</span>
                <span className="flex flex-wrap gap-x-3 text-xs @2xl:hidden">
                  {(["spend", "leads", "cpl"] as const).map((key) => (
                    <span key={key}>
                      {t(`columns.${key}`)} <span className="figure font-medium whitespace-nowrap">{figure(key, listed)}</span>
                    </span>
                  ))}
                </span>
              </span>
            </TableCell>
            {level !== "ad" && <TableCell className={wide} />}
            {picked.map((key) => (
              <TableCell key={key} className={cn(number, "font-medium")}>
                {key !== "verdict" && figure(key, listed)}
              </TableCell>
            ))}
            <TableCell className={cn(stickyActionHead, "bg-muted")} />
          </TableRow>
        )}
      </TableHeader>
      <TableBody>{rows.map((row) => item(row, (props) => <Row {...props} picked={picked} />))}</TableBody>
    </Table>
  );
}

// A 16 px box in a 40 px label that fills the cell, so the whole cell ticks it.
const tick = "-mx-3 -my-1.5 flex h-10 w-10 cursor-pointer items-center justify-center";

function Row({ picked, ...props }: ItemProps & { picked: Stat[] }) {
  const { row, level, currency, target, scope, changeable, selected, onSelect } = props;
  const analysis = useTranslations("adAccount.analysis");
  const figure = useFigure(currency);
  const resultType = useResultType();

  // What a number needs beside it: the change, the target, what was counted.
  const under = (key: FigureKey) => {
    if (key === "spend") return <MainChange of={row} figure="spend" quiet />;
    if (key === "cpl") return (row.maxCpl ?? target) ? <RowVersusTarget row={row} target={target} /> : <MainChange of={row} figure="cpl" quiet />;
    return key === "results" && row.results !== null && <span className="text-xs text-muted-foreground">{resultType(row.resultType)}</span>;
  };
  return (
    <TableRow data-state={selected ? "selected" : undefined}>
      {changeable && (
        <TableCell>
          <label className={tick}>
            <Checkbox aria-label={analysis("results.select", { name: row.name })} checked={selected} onChange={(e) => onSelect(e.target.checked)} />
          </label>
        </TableCell>
      )}
      <TableCell>
        <StatusSwitch {...props} />
      </TableCell>
      <TableCell className={stickyNameCell}>
        {/* On a phone the name gets what the tick, the switch and the menu leave. */}
        <div className="flex w-[min(20rem,100cqw_-_11.5rem)] items-start gap-3 whitespace-normal @2xl:w-52 @5xl:w-64">
          {level === "ad" && (
            <div className="hidden shrink-0 @2xl:block">
              <AdImage small adId={row.id} image={row.image} alt="" className="size-10 rounded-xs shadow-[inset_0_0_0_1px_var(--border)]" />
            </div>
          )}
          <div className="grid min-w-0 flex-1 justify-items-start gap-0.5">
            <Link href={row.href} className="line-clamp-2 max-w-full font-medium break-words underline-offset-4 hover:underline">
              {row.name}
            </Link>
            {parentsOf(row, scope).map((name) => (
              <span key={name} className="max-w-full truncate text-xs text-muted-foreground">
                {name}
              </span>
            ))}
            {level !== "ad" && <span className="text-xs text-muted-foreground">{analysis("levelWord", { level: level === "campaign" ? "adset" : "ad", count: row.children })}</span>}
            <DeliveryBadge delivery={row.delivery} level={level} />
            <div className="grid w-full justify-items-start gap-1 text-xs @2xl:hidden">
              {level !== "ad" && <Budget {...props} />}
              {picked.includes("verdict") && <LaneBadge verdict={row.verdict} off={isOff(row)} />}
              <StatList of={row} stats={onPhone(picked.filter((key): key is FigureKey => key !== "verdict"), picked)} level={level} currency={currency} target={target} />
            </div>
          </div>
        </div>
      </TableCell>
      {level !== "ad" && (
        <TableCell className={number}>
          <Budget {...props} />
        </TableCell>
      )}
      {picked.map((key) =>
        key === "verdict" ? (
          <TableCell key={key} className={wide}>
            <LaneBadge verdict={row.verdict} off={isOff(row)} />
          </TableCell>
        ) : (
          <TableCell key={key} className={number}>
            <span className="grid justify-items-end">
              {key === "maxCpl" ? <MaxCpl {...props} /> : figure(key, row)}
              {under(key)}
            </span>
          </TableCell>
        ),
      )}
      <TableCell className={stickyActionCell}>
        <RowMenu {...props} />
      </TableCell>
    </TableRow>
  );
}

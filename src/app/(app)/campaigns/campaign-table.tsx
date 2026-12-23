"use client";

import { ArrowDown, ArrowUp, Ellipsis } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { cn } from "cn";
import { AdImage } from "@/components/ad-parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { hitClass } from "@/components/ui/control";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { money as budgetMoney } from "@/lib/ad-change-text";
// Types only: the server modules stay out of the browser bundle.
import type { Delivery, TreeFilters, TreeLevel, TreeRow } from "@/lib/ads-tree";
import { LaneBadge } from "../accounts/[id]/analysis-parts";
import { BulkStatus } from "./bulk-status";
import { ChangeControls, type ChangeMode, type ShowChange } from "./change-controls";
import { stickyActionCell, stickyActionHead, stickyNameCell } from "./sticky-actions";
import { VersusTarget } from "./versus-target";

type Sort = TreeFilters["sort"];
type Props = {
  accountId: string;
  currency: string;
  level: TreeLevel;
  /** `href`: what the name opens (the ad sets of a campaign, the ads of an ad set, the ad's page). */
  rows: (TreeRow & { href: string })[];
  target: number | null;
  sort: Sort;
  dir: "asc" | "desc";
  sortHrefs: Record<Sort, string>;
  /** Members may change this account's objects: switches, budgets and the selection. */
  changeable: boolean;
  maxBulk: number;
  /** The open campaign or ad set already names the parent, so the rows do not repeat it. */
  scope: { campaign: boolean; adset: boolean };
};

// What the switch alone does not say.
const DELIVERY_TONE: Partial<Record<Delivery, "neutral" | "info" | "danger" | "warning">> = {
  parent_off: "neutral",
  review: "info",
  rejected: "danger",
  issues: "warning",
  archived: "neutral",
  deleted: "neutral",
  unknown: "neutral",
};
// Under 42rem of table these columns fold into lines under the name.
const wide = "hidden @2xl:table-cell";
// The verdict matters more than the click rate where both do not fit.
const widest = "hidden @5xl:table-cell";

/**
 * The campaigns, ad sets or ads of an account (feature 022): each with its switch, budget, results and a menu. Nothing
 * is written from a row: the switch, the budget and the menu open the 014 dialog, and the switch follows the new data.
 */
export function CampaignTable({ accountId, currency, level, rows, target, sort, dir, sortHrefs, changeable, maxBulk, scope }: Props) {
  const t = useTranslations("campaigns");
  const change = useTranslations("changes.controls");
  const bulk = useTranslations("adAccount.analysis.results");
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const picked = rows.filter((r) => selected.has(r.id));
  const all = picked.length === rows.length;
  const toggle = (id: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const changed = () => {
    setSelected(new Set());
    router.refresh();
  };

  const head = (key: Sort, className?: string) => {
    const active = sort === key;
    const Icon = dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <TableHead aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined} className={className}>
        <Link href={sortHrefs[key]} replace scroll={false} className={cn(hitClass, "inline-flex items-center gap-1 hover:text-foreground", active && "text-foreground")}>
          {t(`columns.${key}`)}
          {active && <Icon aria-hidden className="size-3" />}
        </Link>
      </TableHead>
    );
  };

  return (
    <div className="grid min-w-0 gap-3">
      <Table aria-label={t(`levels.${level}`)} containerClassName="max-h-[75dvh]">
        <TableHeader>
          <TableRow>
            {changeable && (
              <TableHead className="w-10">
                <label className={tick}>
                  <Checkbox
                    aria-label={t("selection.all")}
                    checked={all}
                    indeterminate={picked.length > 0 && !all}
                    onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                  />
                </label>
              </TableHead>
            )}
            <TableHead className="w-px">{t("columns.state")}</TableHead>
            {head("name", stickyNameCell)}
            {level !== "ad" && head("budget", cn(wide, "text-right"))}
            {head("spend", cn(wide, "text-right"))}
            {head("leads", cn(wide, "text-right"))}
            {head("cpl", cn(wide, "text-right"))}
            {head("results", cn(wide, "text-right"))}
            {head("ctr", cn(widest, "text-right"))}
            <TableHead className={wide}>{t("columns.verdict")}</TableHead>
            <TableHead className={cn(stickyActionHead, "w-px")}>
              <span className="sr-only">{t("columns.actions")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <ChangeControls
              key={row.id}
              type={level}
              id={row.id}
              name={row.name}
              currency={currency}
              status={row.on === null ? null : row.on ? "active" : "paused"}
              budget={row.budget}
            >
              {(show) => (
                <Row
                  row={row}
                  level={level}
                  currency={currency}
                  target={target}
                  scope={scope}
                  changeable={changeable}
                  selected={selected.has(row.id)}
                  onSelect={(on) => toggle(row.id, on)}
                  show={show}
                />
              )}
            </ChangeControls>
          ))}
        </TableBody>
      </Table>

      {changeable && picked.length > 0 && (
        // A float over the rows: the float fill and the strong rule, no shadow (DESIGN.md §7).
        <div role="region" aria-label={t("selection.label")} className="surface-float sticky bottom-4 z-20 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 text-sm">
          <span className="figure font-medium">{t("selection.count", { count: picked.length })}</span>
          {picked.length > maxBulk && <span className="text-warning">{t("selection.tooMany", { max: maxBulk })}</span>}
          <span className="ms-auto flex flex-wrap gap-2">
            <Button type="button" variant="ghost" onClick={() => setSelected(new Set())}>
              {bulk("clearSelection")}
            </Button>
            {(["active", "paused"] as const).map((after) => (
              <BulkStatus
                key={after}
                accountId={accountId}
                type={level}
                after={after}
                ids={picked.map((r) => r.id)}
                label={change(after === "paused" ? "pause" : "resume")}
                variant="secondary"
                disabled={picked.length > maxBulk}
                onChanged={changed}
              />
            ))}
          </span>
        </div>
      )}
    </div>
  );
}

// A 16 px box in a 40 px label that fills the cell, so the whole cell ticks it.
const tick = "-mx-3 -my-1.5 flex h-10 w-10 cursor-pointer items-center justify-center";

function Row({
  row,
  level,
  currency,
  target,
  scope,
  changeable,
  selected,
  onSelect,
  show,
}: Pick<Props, "level" | "currency" | "target" | "scope" | "changeable"> & { row: Props["rows"][number]; selected: boolean; onSelect: (on: boolean) => void; show: ShowChange }) {
  const t = useTranslations("campaigns");
  const page = useTranslations("campaignPage");
  const change = useTranslations("changes.controls");
  const select = useTranslations("adAccount.analysis.results");
  const all = useTranslations();
  const format = useFormatter();

  const money = (value: number) => format.number(value, { style: "currency", currency });
  const switchable = changeable && row.on !== null;
  const tone = DELIVERY_TONE[row.delivery];
  const parents = [!scope.campaign && !scope.adset && row.campaign?.name, !scope.adset && row.adset?.name].filter(Boolean);
  const typeKey = row.resultType && `adAccount.resultTypes.${row.resultType.replace(/[^a-z0-9_]/gi, "_")}`;
  const resultType = typeKey && (all.has(typeKey) ? all(typeKey) : row.resultType);
  const budgetText = row.budget
    ? page(row.budget.field === "daily_budget" ? "daily" : "lifetime", { amount: budgetMoney(format, row.budget.units, currency) })
    : t(level === "campaign" ? "budget.inAdsets" : "budget.inCampaign");
  const budget =
    row.budget && switchable ? (
      <button type="button" aria-haspopup="dialog" onClick={(e) => show("budget", e.currentTarget)} className={cn(hitClass, "min-h-6 underline decoration-text-decor underline-offset-4 hover:decoration-current")}>
        {budgetText}
        <span className="sr-only">
          , {change("budget")}: {row.name}
        </span>
      </button>
    ) : (
      <span className="text-text-secondary">{budgetText}</span>
    );
  const results = row.results === null ? "—" : format.number(row.results, { maximumFractionDigits: 2 });
  const ctr = row.ctr === null ? "—" : format.number(row.ctr, { style: "percent", maximumFractionDigits: 2 });
  const cpl = row.cpl === null ? "—" : money(row.cpl);
  const versus = <VersusTarget cpl={row.cpl} target={target} muted={row.verdict.lane === "unknown"} />;

  return (
    <TableRow data-state={selected ? "selected" : undefined}>
      {changeable && (
        <TableCell>
          <label className={tick}>
            <Checkbox aria-label={select("select", { name: row.name })} checked={selected} onChange={(e) => onSelect(e.target.checked)} />
          </label>
        </TableCell>
      )}
      <TableCell>
        {switchable ? (
          <button
            type="button"
            role="switch"
            aria-checked={row.on === true}
            aria-label={t("switch", { name: row.name })}
            onClick={(e) => show("status", e.currentTarget)}
            className={cn(hitClass, "group/switch flex h-6 w-7 items-center")}
          >
            {/* The design system's Switch drawn on a button: an <input> would flip before the change is confirmed. */}
            <span
              aria-hidden
              className={cn(
                "flex h-4 w-7 items-center rounded-sm px-[3px]",
                row.on ? "bg-foreground" : "bg-field shadow-[inset_0_0_0_1px_var(--input)] group-hover/switch:shadow-[inset_0_0_0_1px_var(--foreground)]",
              )}
            >
              <span className={cn("size-2.5 transition-transform duration-(--duration-swap) ease-(--ease-out)", row.on ? "translate-x-3 bg-background" : "shadow-[inset_0_0_0_1px_var(--input)]")} />
            </span>
          </button>
        ) : (
          <span className="text-text-secondary">{row.on === null ? "—" : t(row.on ? "on" : "off", { level })}</span>
        )}
      </TableCell>
      <TableCell className={stickyNameCell}>
        {/* On a phone the name gets what the tick, the switch and the menu leave. */}
        <div className="flex w-[min(20rem,100cqw_-_11.5rem)] items-start gap-3 whitespace-normal @2xl:w-52 @5xl:w-64">
          {level === "ad" && (
            <div className="hidden shrink-0 @2xl:block">
              <AdImage adId={row.id} image={row.image} alt="" className="size-10 rounded-xs shadow-[inset_0_0_0_1px_var(--border)]" />
            </div>
          )}
          <div className="grid min-w-0 flex-1 justify-items-start gap-0.5">
            <Link href={row.href} className="line-clamp-2 max-w-full font-medium break-words underline-offset-4 hover:underline">
              {row.name}
            </Link>
            {parents.map((name) => (
              <span key={name as string} className="max-w-full truncate text-xs text-muted-foreground">
                {name}
              </span>
            ))}
            {level !== "ad" && <span className="text-xs text-muted-foreground">{all("adAccount.analysis.levelWord", { level: level === "campaign" ? "adset" : "ad", count: row.children })}</span>}
            {tone && (
              <Badge variant={tone} className="h-auto min-h-5 max-w-full whitespace-normal">
                {t(`delivery.${row.delivery as "review"}`, { level })}
              </Badge>
            )}
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs text-text-secondary @2xl:hidden">
              <Line label={t("columns.spend")} value={money(row.spend)} strong />
              <Line label={t("columns.cpl")} value={cpl} strong />
              {versus}
              {level !== "ad" && budget}
              <Line label={t("columns.leads")} value={format.number(row.leads)} />
              <Line label={t("columns.results")} value={resultType && row.results !== null ? `${results} (${resultType})` : results} />
              <LaneBadge lane={row.verdict.lane} />
            </div>
          </div>
        </div>
      </TableCell>
      {level !== "ad" && <TableCell className={cn(wide, "text-right")}>{budget}</TableCell>}
      <TableCell className={cn(wide, "text-right")}>{money(row.spend)}</TableCell>
      <TableCell className={cn(wide, "text-right")}>{format.number(row.leads)}</TableCell>
      <TableCell className={cn(wide, "text-right")}>
        <span className="grid justify-items-end">
          {cpl}
          {versus}
        </span>
      </TableCell>
      <TableCell className={cn(wide, "text-right")}>
        <span className="grid justify-items-end">
          {results}
          {resultType && row.results !== null && <span className="text-xs text-muted-foreground">{resultType}</span>}
        </span>
      </TableCell>
      <TableCell className={cn(widest, "text-right")}>{ctr}</TableCell>
      <TableCell className={wide}>
        <LaneBadge lane={row.verdict.lane} />
      </TableCell>
      <TableCell className={stickyActionCell}>
        <RowMenu row={row} level={level} switchable={switchable} show={show} />
      </TableCell>
    </TableRow>
  );
}

function Line({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <span>
      {label} <span className={cn("figure whitespace-nowrap", strong && "font-medium text-foreground")}>{value}</span>
    </span>
  );
}

function RowMenu({ row, level, switchable, show }: { row: TreeRow; level: TreeLevel; switchable: boolean; show: ShowChange }) {
  const t = useTranslations("campaigns.actions");
  const page = useTranslations("campaignPage");
  const change = useTranslations("changes.controls");
  const trigger = useRef<HTMLButtonElement>(null);
  // The dialog opens once the menu is gone, so the two never fight over the focus, which later returns to this button.
  const next = useRef<ChangeMode | null>(null);
  const label = t("menu", { name: row.name });
  return (
    <DropdownMenu>
      <Tooltip>
        {/* Focus that returns here after the menu or the dialog closes is not a request for the hint. */}
        <TooltipTrigger asChild onFocus={(e) => !e.currentTarget.matches(":focus-visible") && e.preventDefault()}>
          <DropdownMenuTrigger asChild>
            <Button ref={trigger} type="button" variant="ghost" size="icon-sm" aria-label={label}>
              <Ellipsis aria-hidden />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          const mode = next.current;
          if (!mode) return;
          next.current = null;
          e.preventDefault();
          show(mode, trigger.current);
        }}
      >
        {level !== "adset" && (
          <DropdownMenuItem asChild>
            <Link href={level === "ad" ? `/ads/${row.id}` : `/campaigns/${row.id}`}>{t("details")}</Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <Link href={`/compare?kind=${level}&a=${row.id}`}>{page("compareWith")}</Link>
        </DropdownMenuItem>
        {switchable && row.budget && <DropdownMenuItem onSelect={() => void (next.current = "budget")}>{change("budget")}</DropdownMenuItem>}
        {switchable && <DropdownMenuItem onSelect={() => void (next.current = "status")}>{change(row.on ? "pause" : "resume")}</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

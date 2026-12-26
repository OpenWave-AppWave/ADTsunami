"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
// Types only: the server modules stay out of the browser bundle.
import type { AnalysisLevel, AnalysisRow, SortKey } from "@/lib/ad-analysis";
import { useRows } from "@/lib/use-rows";
import { BulkStatus } from "../../campaigns/bulk-status";
import { ChangeControls } from "../../campaigns/change-controls";
import { actionLabelsFrom, stickyActionCell, stickyActionHead, stickyNameCell } from "../../campaigns/sticky-actions";
import { LaneBadge, standsStill } from "../analysis-parts";

type Props = {
  accountId: string;
  level: AnalysisLevel;
  currency: string;
  rows: AnalysisRow[];
  sort: SortKey;
  dir: "asc" | "desc";
  /** Where each column's header button leads (the page sorts on the server). */
  sortHrefs: Record<SortKey, string>;
  /** Ads of an account members may change: a checkbox and Pause / Resume per row. */
  changeable: boolean;
  /** At most this many ads in one bulk pause. */
  maxBulk: number;
};

type Format = "money" | "count" | "percent";
// FR-102, in this order; amounts that need a reported figure show "—" without it.
const COLUMNS: [Exclude<SortKey, "name">, Format][] = [
  ["spend", "money"],
  ["impressions", "count"],
  ["cpm", "money"],
  ["linkClicks", "count"],
  ["linkCtr", "percent"],
  ["ctr", "percent"],
  ["costPerLinkClick", "money"],
  ["landingPageViews", "count"],
  ["costPerLandingPageView", "money"],
  ["hookRate", "percent"],
  ["holdRate", "percent"],
  ["results", "count"],
  ["leads", "count"],
  ["cpl", "money"],
  ["qualified", "count"],
  ["costPerQualified", "money"],
  ["won", "count"],
  ["cac", "money"],
];
// Costs judged against the floor: faded and labelled while the row has too little data.
const JUDGED: SortKey[] = ["cpl", "costPerQualified", "cac"];

/**
 * The analysis table (FR-102, FR-110, FR-111): sortable headers (`aria-sort` on the sorted one, a button inside each),
 * row pause / resume, and for ads a selection with a bulk bar whose "Pause selected" reads every ad live and confirms
 * them in one dialog, each change still its own 014 change.
 */
export function AnalysisTable({ accountId, level, currency, rows, sort, dir, sortHrefs, changeable, maxBulk }: Props) {
  const t = useTranslations("adAccount.analysis.results");
  const status = useTranslations("ads.status");
  const campaignStatus = useTranslations("adAccount.campaignStatus");
  const format = useFormatter();
  const router = useRouter();
  const [, navigate] = useTransition();
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const drawn = useRows(rows);

  const shown = rows.filter((r) => selected.has(r.key));
  const allSelected = rows.length > 0 && shown.length === rows.length;
  const toggle = (key: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const cell = (value: number | string | null, kind: Format) => {
    if (value === null || typeof value === "string") return value ?? "—";
    if (kind === "money") return format.number(value, { style: "currency", currency });
    if (kind === "percent") return format.number(value, { style: "percent", maximumFractionDigits: 2 });
    return format.number(value, { maximumFractionDigits: 2 });
  };
  const head = (key: SortKey, label: string, className?: string) => {
    const active = sort === key;
    const Icon = dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <TableHead key={key} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined} className={className}>
        <button
          type="button"
          onClick={() => navigate(() => router.replace(sortHrefs[key], { scroll: false }))}
          className={cn("inline-flex items-center gap-1 hover:text-foreground", active && "text-foreground")}
        >
          {label}
          {active && <Icon aria-hidden className="size-3" />}
        </button>
      </TableHead>
    );
  };
  const href = (key: string) => (level === "ad" ? `/ads/${key}` : level === "campaign" ? `/campaigns/${key}` : null);
  const statusText = (value: string | null) => (value === null ? null : level === "ad" ? status(status.has(value) ? value : "other") : campaignStatus.has(value) ? campaignStatus(value) : value);
  // A 16 px box in a 40 px label that fills the cell, so the whole cell ticks it.
  const tick = "-mx-3 -my-1.5 flex h-10 w-10 cursor-pointer items-center justify-center";

  return (
    <div className="grid gap-3">
      <Table aria-label={t("tableLabel", { level })} containerClassName="max-h-[75dvh]">
        <TableHeader>
          <TableRow>
            {changeable && (
              <TableHead className="w-10">
                <label className={tick}>
                  <Checkbox
                    aria-label={t("selectAll")}
                    checked={allSelected}
                    indeterminate={shown.length > 0 && !allSelected}
                    onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.key)) : new Set())}
                  />
                </label>
              </TableHead>
            )}
            {head("name", t("columns.name"), stickyNameCell)}
            <TableHead>{t("columns.verdict")}</TableHead>
            {level !== "adset" && <TableHead>{t("columns.status")}</TableHead>}
            {COLUMNS.map(([key]) => head(key, t(`columns.${key}`), "text-right [&>button]:justify-end"))}
            {changeable && (
              <TableHead className={stickyActionHead}>
                <span className="sr-only">{t("columns.actions")}</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {drawn.map((r) => {
            const link = href(r.key);
            const under = r.verdict.lane === "unknown";
            return (
              <TableRow key={r.key} data-state={selected.has(r.key) ? "selected" : undefined}>
                {changeable && (
                  <TableCell>
                    <label className={tick}>
                      <Checkbox aria-label={t("select", { name: r.name })} checked={selected.has(r.key)} onChange={(e) => toggle(r.key, e.target.checked)} />
                    </label>
                  </TableCell>
                )}
                <TableCell className={stickyNameCell}>
                  <span className="grid w-[min(14rem,40cqw)]">
                    {link ? (
                      <Link href={link} className="truncate font-medium underline-offset-4 hover:underline">
                        {r.name}
                      </Link>
                    ) : (
                      <span className="truncate font-medium">{r.name}</span>
                    )}
                    {r.parent && <span className="truncate text-xs text-muted-foreground">{r.parent}</span>}
                  </span>
                </TableCell>
                <TableCell>
                  <LaneBadge verdict={r.verdict} off={standsStill(r.status)} />
                </TableCell>
                {level !== "adset" && <TableCell className="text-xs text-text-secondary">{statusText(r.status) ?? "—"}</TableCell>}
                {COLUMNS.map(([key, kind]) => {
                  const faded = under && JUDGED.includes(key) && r[key] !== null;
                  return (
                    <TableCell key={key} className={cn("text-right tabular-nums", faded && "text-muted-foreground")}>
                      {cell(r[key], kind)}
                      {faded && <span className="sr-only">, {t("underFloor")}</span>}
                    </TableCell>
                  );
                })}
                {changeable && (
                  <TableCell className={stickyActionCell}>
                    <span className={`flex justify-end ${actionLabelsFrom.never}`}>
                      <ChangeControls type="ad" id={r.key} name={r.name} currency={currency} status={r.status === "active" || r.status === "paused" ? r.status : null} budget={null} />
                    </span>
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      {changeable && shown.length > 0 && (
        // A float over the rows: the float fill and the strong rule, no shadow (DESIGN.md §7).
        <div role="region" aria-label={t("selectionLabel")} className="surface-float sticky bottom-4 z-20 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 text-sm">
          <span className="figure font-medium">{t("selected", { count: shown.length })}</span>
          {shown.length > maxBulk && <span className="text-warning">{t("tooMany", { max: maxBulk })}</span>}
          <span className="ms-auto flex flex-wrap gap-2">
            <Button type="button" variant="ghost" onClick={() => setSelected(new Set())}>
              {t("clearSelection")}
            </Button>
            <BulkStatus
              accountId={accountId}
              type="ad"
              after="paused"
              ids={shown.map((r) => r.key)}
              label={t("pauseSelected")}
              disabled={shown.length > maxBulk}
              onChanged={() => {
                setSelected(new Set());
                router.refresh();
              }}
            />
          </span>
        </div>
      )}
    </div>
  );
}

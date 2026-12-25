"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { cn } from "cn";
import { SegmentedControl } from "@/components/segmented-control";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
// Types only: the server modules stay out of the browser bundle.
import type { Tree, TreeFilters } from "@/lib/ads-tree";
import { type FigureKey, needsWhole, parseStats, STATS_COOKIE, TREE_VIEWS, type TreeView, VIEW_COOKIE } from "@/lib/tree-stats";
import { setCookie, useCookie } from "@/lib/use-cookie";
import { BulkStatus } from "./bulk-status";
import { CampaignCard } from "./campaign-card";
import { CampaignTable } from "./campaign-table";
import { ChangeControls } from "./change-controls";
import type { ItemProps, ListContext, ListRow } from "./row-parts";
import { StatsPicker } from "./stats-picker";

type Sort = TreeFilters["sort"];
type Dir = TreeFilters["dir"];
type Props = ListContext & {
  rows: ListRow[];
  total: number;
  listed: Tree["listed"];
  /** Every day of the period was read. */
  whole: boolean;
  sort: Sort;
  dir: Dir;
  view: TreeView;
  /** The remembered statistics as the server read them. */
  stats: string | undefined;
  maxBulk: number;
};

/** This address with something changed in the query, from the first page on; null leaves it out. */
function change(here: string, values: Record<string, string | null>) {
  const [path, query] = here.split("?");
  const next = new URLSearchParams(query);
  next.delete("page");
  for (const [key, value] of Object.entries(values)) {
    if (value === null) next.delete(key);
    else next.set(key, value);
  }
  return `${path}?${next}`;
}

/**
 * The campaigns, ad sets or ads of an account (feature 022) as a table or as cards, with the statistics the member
 * picked, their order, and the selection for pausing or resuming several at once.
 */
export function CampaignList({ rows, total, listed, whole, sort, dir, view, stats, maxBulk, ...context }: Props) {
  const t = useTranslations("campaigns");
  const controls = useTranslations("changes.controls");
  const results = useTranslations("adAccount.analysis.results");
  const router = useRouter();
  const [pending, navigate] = useTransition();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const picked = parseStats(useCookie(STATS_COOKIE, stats));
  const { level, here, changeable, accountId, currency } = context;

  const chosen = rows.filter((r) => selected.has(r.id));
  const selection = {
    all: chosen.length === rows.length,
    some: chosen.length > 0,
    toggleAll: (on: boolean) => setSelected(on ? new Set(rows.map((r) => r.id)) : new Set()),
  };
  const toggle = (id: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const go = (href: string) => navigate(() => router.replace(href, { scroll: false }));
  const sortHref = (key: Sort, next: Dir) => change(here, { sort: key === "spend" ? null : key, dir: next === "asc" ? "asc" : null });
  const figures = picked.filter((key): key is FigureKey => key !== "verdict");
  const sorts: Sort[] = [...new Set<Sort>(["name", ...(level === "ad" ? [] : ["budget" as const]), "spend", ...figures, sort])];
  const DirIcon = dir === "asc" ? ArrowUp : ArrowDown;

  const item = (row: ListRow, draw: (props: ItemProps) => React.ReactNode) => (
    <ChangeControls key={row.id} type={level} id={row.id} name={row.name} currency={currency} status={row.on === null ? null : row.on ? "active" : "paused"} budget={row.budget}>
      {(show) => draw({ ...context, row, show, selected: selected.has(row.id), onSelect: (on) => toggle(row.id, on) })}
    </ChangeControls>
  );

  return (
    <div data-pending={pending ? "" : undefined} className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
        <StatsPicker picked={picked} />
        {/* A table wide enough to show its headers sorts by them. */}
        <div className={cn("flex min-w-0 items-center gap-1", view === "table" && "@3xl/main:hidden")}>
          <div className="w-52 min-w-0">
            <Select aria-label={t("sort.label")} value={sort} onValueChange={(key) => go(sortHref(key as Sort, key === "name" ? "asc" : "desc"))} options={sorts.map((key) => ({ value: key, label: t(`columns.${key}`) }))} />
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="icon" aria-label={t(`sort.${dir}`)} onClick={() => go(sortHref(sort, dir === "asc" ? "desc" : "asc"))}>
                <DirIcon aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t(`sort.${dir}`)}</TooltipContent>
          </Tooltip>
        </div>
        {view === "cards" && changeable && (
          <label className="flex min-h-8 cursor-pointer items-center gap-2 text-sm">
            <Checkbox checked={selection.all} indeterminate={selection.some && !selection.all} onChange={(e) => selection.toggleAll(e.target.checked)} />
            {t("selection.all")}
          </label>
        )}
        <SegmentedControl
          label={results("view")}
          value={view}
          items={TREE_VIEWS.map((value) => ({ value, label: results(value) }))}
          onValueChange={(next) => {
            setCookie(VIEW_COOKIE, next);
            go(change(here, { view: next === "cards" ? next : null }));
          }}
          className="ms-auto"
        />
      </div>

      {!whole && needsWhole([...picked, sort]) && (
        <p className="max-w-prose text-sm text-text-secondary">
          {t.rich("partial", {
            link: (chunks) => (
              <Link href={`/accounts/${accountId}#backfill-title`} className="underline underline-offset-4 hover:text-foreground">
                {chunks}
              </Link>
            ),
          })}
        </p>
      )}

      {view === "cards" ? (
        <ul aria-label={t(`levels.${level}`)} className="grid grid-cols-1 gap-5 @xl/main:grid-cols-2 @4xl/main:grid-cols-3 @7xl/main:grid-cols-4">
          {rows.map((row) => item(row, (props) => <CampaignCard {...props} stats={figures} />))}
        </ul>
      ) : (
        <CampaignTable rows={rows} item={item} total={total} listed={listed} picked={picked} sort={sort} dir={dir} sortHref={sortHref} selection={selection} {...context} />
      )}

      {changeable && chosen.length > 0 && (
        // A float over the rows: the float fill and the strong rule, no shadow (DESIGN.md §7).
        <div role="region" aria-label={t("selection.label")} className="surface-float sticky bottom-4 z-20 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 text-sm">
          <span className="figure font-medium">{t("selection.count", { count: chosen.length })}</span>
          {chosen.length > maxBulk && <span className="text-warning">{t("selection.tooMany", { max: maxBulk })}</span>}
          <span className="ms-auto flex flex-wrap gap-2">
            <Button type="button" variant="ghost" onClick={() => setSelected(new Set())}>
              {results("clearSelection")}
            </Button>
            {(["active", "paused"] as const).map((after) => (
              <BulkStatus
                key={after}
                accountId={accountId}
                type={level}
                after={after}
                ids={chosen.map((r) => r.id)}
                label={controls(after === "paused" ? "pause" : "resume")}
                variant="secondary"
                disabled={chosen.length > maxBulk}
                onChanged={() => {
                  setSelected(new Set());
                  router.refresh();
                }}
              />
            ))}
          </span>
        </div>
      )}
    </div>
  );
}

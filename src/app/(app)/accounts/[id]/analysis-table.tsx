"use client";

import { ArrowDown, ArrowUp, Pause, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { cn } from "cn";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
// Types only: the server modules stay out of the browser bundle.
import type { AnalysisLevel, AnalysisRow, SortKey } from "@/lib/ad-analysis";
import type { BulkPreviewAd } from "@/lib/ad-changes";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { ChangeControls } from "../../campaigns/change-controls";
import { actionLabelsFrom, stickyActionCell, stickyActionHead } from "../../campaigns/sticky-actions";
import { LaneBadge } from "./analysis-parts";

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
          className={cn("inline-flex items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50", active && "font-semibold text-foreground")}
        >
          {label}
          {active && <Icon aria-hidden className="size-3" />}
        </button>
      </TableHead>
    );
  };
  const href = (key: string) => (level === "ad" ? `/ads/${key}` : level === "campaign" ? `/campaigns/${key}` : null);
  const statusText = (value: string | null) => (value === null ? null : level === "ad" ? status(status.has(value) ? value : "other") : campaignStatus.has(value) ? campaignStatus(value) : value);
  const sticky = "@md:sticky @md:left-0 @md:z-[1] @md:bg-dense-solid";

  return (
    <div className="grid gap-3">
      <Table aria-label={t("tableLabel", { level })} containerClassName="max-h-[75dvh]">
        <TableHeader>
          <TableRow>
            {changeable && (
              <TableHead className="w-10">
                <input
                  type="checkbox"
                  aria-label={t("selectAll")}
                  className="size-4 accent-[var(--brand-ink)]"
                  checked={allSelected}
                  onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.key)) : new Set())}
                />
              </TableHead>
            )}
            {head("name", t("columns.name"), sticky)}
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
          {rows.map((r) => {
            const link = href(r.key);
            const under = r.verdict.lane === "unknown";
            return (
              <TableRow key={r.key} data-state={selected.has(r.key) ? "selected" : undefined}>
                {changeable && (
                  <TableCell>
                    <input type="checkbox" aria-label={t("select", { name: r.name })} className="size-4 accent-[var(--brand-ink)]" checked={selected.has(r.key)} onChange={(e) => toggle(r.key, e.target.checked)} />
                  </TableCell>
                )}
                <TableCell className={sticky}>
                  <span className="grid w-[min(14rem,40cqw)]">
                    {link ? (
                      <Link href={link} className="truncate font-medium hover:underline">
                        {r.name}
                      </Link>
                    ) : (
                      <span className="truncate font-medium">{r.name}</span>
                    )}
                    {r.parent && <span className="truncate text-xs text-muted-foreground">{r.parent}</span>}
                  </span>
                </TableCell>
                <TableCell>
                  <LaneBadge lane={r.verdict.lane} />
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
        <div role="region" aria-label={t("selectionLabel")} className="glass-float sticky bottom-4 z-20 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-4 py-2 text-sm">
          <span className="font-medium tabular-nums">{t("selected", { count: shown.length })}</span>
          {shown.length > maxBulk && <span className="text-warning">{t("tooMany", { max: maxBulk })}</span>}
          <span className="ms-auto flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
              <X aria-hidden />
              {t("clearSelection")}
            </Button>
            <BulkPause
              accountId={accountId}
              ads={shown.map((r) => r.key)}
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

type Outcome = { id: string; outcome: { ok: true } | { ok: false; error: string } };

/** "Pause selected" and its one confirmation: every ad read live now, active ones listed to pause, the rest left out and said so. */
function BulkPause({ accountId, ads, disabled, onChanged }: { accountId: string; ads: string[]; disabled: boolean; onChanged: () => void }) {
  const t = useTranslations("adAccount.analysis.bulk");
  const label = useTranslations("adAccount.analysis.results");
  const common = useTranslations("common");
  const status = useTranslations("ads.status");
  const errorText = useErrorText("adAccount.analysis.bulk");
  const toast = useToast();
  const [preview, setPreview] = useState<BulkPreviewAd[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Outcome[] | null>(null);
  const [loading, startLoading] = useLongTask();
  const [pending, startPending] = useLongTask();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);

  const start = () => {
    setOpen(true);
    setPreview(null);
    setResults(null);
    setError(null);
    setCount(ads.length);
    startLoading(async () => {
      const result = await runLong("previewBulkPause", accountId, ads);
      if (result.ok) setPreview(result.ads);
      else setError(errorText(result.error));
    });
  };
  const close = () => {
    setOpen(false);
    if (results?.some((r) => r.outcome.ok)) onChanged();
  };

  const active = preview?.filter((a) => a.status === "active" && a.key) ?? [];
  const paused = preview?.filter((a) => a.status === "paused") ?? [];
  const other = preview?.filter((a) => a.status === "other") ?? [];
  const unreadable = preview?.filter((a) => a.error) ?? [];
  const names = new Map(preview?.map((a) => [a.id, a.name]));

  const confirm = () =>
    startPending(async () => {
      const result = await runLong("applyBulkPause", active.map((a) => ({ key: a.key as string, id: a.id })));
      if (!result.ok) return setError(errorText(result.error));
      setResults(result.results);
      const done = result.results.filter((r) => r.outcome.ok).length;
      if (done === result.results.length) toast({ title: t("done", { count: done }) });
      else toast({ title: t("partial", { paused: done, count: result.results.length }), variant: "error" });
    });

  const group = (title: string, list: BulkPreviewAd[], line: (a: BulkPreviewAd) => string | null) =>
    list.length > 0 && (
      <div className="grid gap-1">
        <h3 className="text-sm font-medium">{title}</h3>
        <ul className="grid gap-1 text-sm">
          {list.map((a) => (
            <li key={a.id} className="flex min-w-0 flex-wrap justify-between gap-x-3">
              <span className="min-w-0 break-words">{a.name}</span>
              {line(a) && <span className="text-text-secondary tabular-nums">{line(a)}</span>}
            </li>
          ))}
        </ul>
      </div>
    );

  return (
    <>
    <Button type="button" size="sm" disabled={disabled} onClick={start}>
      <Pause aria-hidden />
      {label("pauseSelected")}
    </Button>
    <AlertDialog open={open} onOpenChange={(next) => !next && !pending && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title", { count })}</AlertDialogTitle>
          <AlertDialogDescription>{loading ? t("reading") : results ? t("resultsIntro") : t("description")}</AlertDialogDescription>
        </AlertDialogHeader>
        {loading && (
          <p role="status" className="sr-only">
            {t("reading")}
          </p>
        )}
        <div className="grid max-h-[50dvh] gap-4 overflow-y-auto">
          {results ? (
            <ul aria-label={t("results")} className="grid gap-1 text-sm">
              {results.map((r) => (
                <li key={r.id} className="flex min-w-0 flex-wrap justify-between gap-x-3">
                  <span className="min-w-0 break-words">{names.get(r.id) ?? r.id}</span>
                  <span className={r.outcome.ok ? "text-success" : "text-destructive"}>{r.outcome.ok ? t("paused") : errorText(r.outcome.error)}</span>
                </li>
              ))}
            </ul>
          ) : (
            preview && (
              <>
                {group(t("toPause"), active, () => t("now", { status: status("active") }))}
                {group(t("alreadyPaused"), paused, () => null)}
                {group(t("notChangeable"), other, () => null)}
                {group(t("unreadable"), unreadable, (a) => errorText(a.error as string))}
                {active.length === 0 && <p className="text-sm text-text-secondary">{t("nothing")}</p>}
              </>
            )
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel type="button" disabled={pending}>
            {results || !active.length ? t("close") : common("cancel")}
          </AlertDialogCancel>
          {!results && active.length > 0 && (
            <Button type="button" pending={pending} onClick={confirm}>
              {t("confirm", { count: active.length })}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}

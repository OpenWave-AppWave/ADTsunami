"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import type { BreakdownSegment } from "@/db/schema";
import { SegmentedControl } from "@/components/segmented-control";
import { TideProgress } from "@/components/tide-progress";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DEFAULT_SCORE_RULES, type ScoreRules } from "@/lib/ad-score-rules";
import { judgeSegments, unchanged } from "@/lib/ad-verdict";
import type { BreakdownLevel } from "@/lib/ads-types";
import { useErrorText } from "@/lib/error-text";
import { DIMENSIONS, type Dimension, MIXED } from "@/lib/meta-insights";

type State = { status: "loading" } | { status: "ready"; segments: BreakdownSegment[]; resultType: string | null; fetchedAt: string } | { status: "failed"; error: string };

type Props = {
  account: string; level: BreakdownLevel; object: string | null; since: string; until: string; currency: string; /** What is split over which days (the ad page's own text by default). */ intro?: string;
  /** Read once it comes into view, with each cost against the average of all by the team's rules; null: the same, not judged. */
  judge?: ScoreRules | null;
};

/**
 * Meta's figures of one object split by placement, age or gender (feature 020). Nothing is read until the member asks, or with `judge` comes to it;
 * each dimension is read once per visit (the server keeps answers 6 hours). Leads from the CRM cannot be split.
 */
export function BreakdownPanel({ account, level, object, since, until, currency, intro, judge }: Props) {
  const t = useTranslations("ads.breakdown");
  const all = useTranslations();
  const errorText = useErrorText("ads.breakdown");
  const format = useFormatter();
  const [dimension, setDimension] = useState<Dimension | null>(null);
  const [states, setStates] = useState<Partial<Record<Dimension, State>>>({});

  const read = async (next: Dimension): Promise<State> => {
    let state: State = { status: "failed", error: "network" };
    try {
      const response = await fetch(`/api/breakdowns?${new URLSearchParams({ account, level, dimension: next, since, until, ...(object && { object }) })}`);
      const body = await response.json();
      state = body.ok ? { status: "ready", segments: body.segments, resultType: body.resultType, fetchedAt: body.fetchedAt } : { status: "failed", error: body.error ?? `http_${response.status}` };
    } catch {
      // Network failure: shown as failed; the dimension can be pressed again.
    }
    return state;
  };
  const load = async (next: Dimension) => {
    setDimension(next);
    if (states[next] && states[next].status !== "failed") return;
    setStates((s) => ({ ...s, [next]: { status: "loading" } }));
    const state = await read(next);
    setStates((s) => ({ ...s, [next]: state }));
  };
  const start = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (judge === undefined || !start.current) return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void load("placement");
    });
    seen.observe(start.current);
    return () => seen.disconnect();
    // Once: the observed part is gone after the first read, and another object or period is another panel (its key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!dimension) {
    return (
      <div ref={start} className="grid justify-items-start gap-2">
        <p className="max-w-prose text-sm text-text-secondary">{intro ?? t("intro")}</p>
        <Button type="button" variant="secondary" onClick={() => void load("placement")}>
          {t("show")}
        </Button>
      </div>
    );
  }

  const state = states[dimension];
  const money = (value: number) => format.number(value, { style: "currency", currency });
  const count = (value: number | null) => (value === null ? "—" : format.number(value, { maximumFractionDigits: 2 }));
  const ratio = (a: number | null, b: number, show: (v: number) => string) => (a === null || b <= 0 ? "—" : show(a / b));
  const percent = (v: number) => format.number(v, { style: "percent", maximumFractionDigits: 2 });
  const label = (key: string) => {
    const known = (group: string, value: string) => (t.has(`${group}.${value}`) ? t(`${group}.${value}`) : value.replaceAll("_", " "));
    if (dimension === "placement") {
      // The platform steps back in tone instead of a middot between the two words ("Facebook Feed").
      const [platform, position] = key.split(":");
      return (
        <>
          <span className="text-text-secondary">{known("platforms", platform)}</span> {known("positions", position)}
        </>
      );
    }
    return known(dimension === "age" ? "ages" : "genders", key);
  };
  const mixed = state?.status === "ready" && state.resultType === MIXED;
  const judged = mixed ? null : judge;
  const resultType = state?.status === "ready" && state.resultType ? `adAccount.resultTypes.${state.resultType.replace(/[^a-z0-9_]/gi, "_")}` : null;

  return (
    <div className="grid gap-3">
      <SegmentedControl label={t("dimension")} value={dimension} onValueChange={(d) => void load(d as Dimension)} items={DIMENSIONS.map((d) => ({ value: d, label: t(`dimensions.${d}`) }))} />
      {/* Meta splits the figures while the member waits: the swell, no denominator; quick (cached) answers never show it. */}
      <TideProgress active={state?.status === "loading"} label={t("loading")} expect={t("loadingExpect")} className="max-w-md" />
      {state?.status === "ready" &&
        (state.segments.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("empty")}</p>
        ) : (
          <Table aria-label={t("tableLabel", { dimension: t(`dimensions.${dimension}`) })}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.segment")}</TableHead>
                <TableHead className="text-right">{t("columns.spend")}</TableHead>
                <TableHead className={cn("text-right", judge ? "hidden @3xl:table-cell" : "hidden @lg:table-cell")}>{t("columns.impressions")}</TableHead>
                <TableHead className={cn("text-right", judge ? "hidden @3xl:table-cell" : "hidden @md:table-cell")}>{t("columns.linkClicks")}</TableHead>
                <TableHead className={cn("text-right", judge ? "hidden @3xl:table-cell" : "hidden @xl:table-cell")}>{t("columns.linkCtr")}</TableHead>
                <TableHead className="text-right">{t("columns.results")}</TableHead>
                <TableHead className="hidden text-right @sm:table-cell">{t("columns.costPerResult")}</TableHead>
                {judged && <TableHead className="text-right">{t("columns.versus")}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {judgeSegments(state.segments, judge ?? DEFAULT_SCORE_RULES).map((s) => (
                <TableRow key={s.key}>
                  <TableCell className="font-medium">{label(s.key)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(s.spend)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", judge ? "hidden @3xl:table-cell" : "hidden @lg:table-cell")}>{count(s.impressions)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", judge ? "hidden @3xl:table-cell" : "hidden @md:table-cell")}>{count(s.linkClicks)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", judge ? "hidden @3xl:table-cell" : "hidden @xl:table-cell")}>{ratio(s.linkClicks, s.impressions, percent)}</TableCell>
                  <TableCell className="text-right tabular-nums">{count(s.results)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @sm:table-cell">{ratio(s.spend, s.results ?? 0, money)}</TableCell>
                  {judged && (
                    <TableCell className={cn("text-right tabular-nums", s.lane === "scale" ? "text-success" : s.lane === "stop" ? "text-destructive" : "text-muted-foreground")}>
                      {s.unnamed ? "—" : s.lane === "unknown" ? t("notEnough") : s.change === null ? (s.spend > 0 && !s.results ? t("noResults") : "—") : t("versus", { direction: unchanged(s.change) ? "same" : s.change > 0 ? "over" : "under", change: format.number(Math.abs(s.change), { style: "percent", maximumFractionDigits: Math.abs(s.change) < 0.01 ? 1 : 0 }) })}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ))}
      {mixed && <p className="max-w-prose text-sm text-text-secondary">{all("compare.kpi.resultKinds")}</p>}
      {/* What went wrong, then the one next step. */}
      {state?.status === "failed" && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p role="status" className="text-sm text-destructive">
            {errorText(state.error)}
          </p>
          <Button type="button" variant="secondary" size="sm" onClick={() => void load(dimension)}>
            {t("retry")}
          </Button>
        </div>
      )}
      <p className="max-w-prose text-xs text-muted-foreground">
        {t("crmNote")}
        {resultType && all.has(resultType) && ` ${t("resultType", { type: all(resultType) })}`}
        {state?.status === "ready" && ` ${t("fetchedAt", { time: format.dateTime(new Date(state.fetchedAt), { dateStyle: "medium", timeStyle: "short" }) })}`}
      </p>
    </div>
  );
}

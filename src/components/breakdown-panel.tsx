"use client";

import { ChartPie } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { cn } from "cn";
import type { BreakdownSegment } from "@/db/schema";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { BreakdownLevel } from "@/lib/ads-types";
import { useErrorText } from "@/lib/error-text";
import { DIMENSIONS, type Dimension } from "@/lib/meta-insights";

type State = { status: "loading" } | { status: "ready"; segments: BreakdownSegment[]; resultType: string | null; fetchedAt: string } | { status: "failed"; error: string };

type Props = { account: string; level: BreakdownLevel; object: string | null; since: string; until: string; currency: string; /** What is split over which days (the ad page's own text by default). */ intro?: string };

/**
 * Meta's figures of one object split by placement, age or gender (feature 020). Nothing is read until the member asks;
 * each dimension is read once per visit (the server keeps answers 6 hours). Leads from the CRM cannot be split.
 */
export function BreakdownPanel({ account, level, object, since, until, currency, intro }: Props) {
  const t = useTranslations("ads.breakdown");
  const all = useTranslations();
  const errorText = useErrorText("ads.breakdown");
  const format = useFormatter();
  const [dimension, setDimension] = useState<Dimension | null>(null);
  const [states, setStates] = useState<Partial<Record<Dimension, State>>>({});

  const load = async (next: Dimension) => {
    setDimension(next);
    if (states[next] && states[next].status !== "failed") return;
    setStates((s) => ({ ...s, [next]: { status: "loading" } }));
    let state: State = { status: "failed", error: "network" };
    try {
      const response = await fetch(`/api/breakdowns?${new URLSearchParams({ account, level, dimension: next, since, until, ...(object && { object }) })}`);
      const body = await response.json();
      state = body.ok ? { status: "ready", segments: body.segments, resultType: body.resultType, fetchedAt: body.fetchedAt } : { status: "failed", error: body.error ?? `http_${response.status}` };
    } catch {
      // Network failure: shown as failed; the dimension can be pressed again.
    }
    setStates((s) => ({ ...s, [next]: state }));
  };

  if (!dimension) {
    return (
      <div className="grid justify-items-start gap-2">
        <p className="max-w-prose text-sm text-text-secondary">{intro ?? t("intro")}</p>
        <Button type="button" variant="outline" onClick={() => void load("placement")}>
          <ChartPie aria-hidden />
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
      const [platform, position] = key.split(":");
      return `${known("platforms", platform)} · ${known("positions", position)}`;
    }
    return known(dimension === "age" ? "ages" : "genders", key);
  };
  const resultType = state?.status === "ready" && state.resultType ? `adAccount.resultTypes.${state.resultType.replace(/[^a-z0-9_]/gi, "_")}` : null;

  return (
    <div className="grid gap-3">
      <div role="group" aria-label={t("dimension")} className="flex flex-wrap gap-1.5">
        {DIMENSIONS.map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={d === dimension}
            onClick={() => void load(d)}
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-medium outline-none transition-colors duration-120 focus-visible:ring-[3px] focus-visible:ring-ring/50",
              d === dimension ? "border-brand-ink bg-accent font-semibold text-foreground" : "border-border text-text-secondary hover:bg-accent hover:text-foreground",
            )}
          >
            {t(`dimensions.${d}`)}
          </button>
        ))}
      </div>
      {state?.status === "ready" ? (
        state.segments.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("empty")}</p>
        ) : (
          <Table aria-label={t("tableLabel", { dimension: t(`dimensions.${dimension}`) })}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.segment")}</TableHead>
                <TableHead className="text-right">{t("columns.spend")}</TableHead>
                <TableHead className="hidden text-right @lg:table-cell">{t("columns.impressions")}</TableHead>
                <TableHead className="hidden text-right @md:table-cell">{t("columns.linkClicks")}</TableHead>
                <TableHead className="hidden text-right @xl:table-cell">{t("columns.linkCtr")}</TableHead>
                <TableHead className="text-right">{t("columns.results")}</TableHead>
                <TableHead className="hidden text-right @sm:table-cell">{t("columns.costPerResult")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {state.segments.map((s) => (
                <TableRow key={s.key}>
                  <TableCell className="font-medium">{label(s.key)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(s.spend)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @lg:table-cell">{count(s.impressions)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @md:table-cell">{count(s.linkClicks)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @xl:table-cell">{ratio(s.linkClicks, s.impressions, percent)}</TableCell>
                  <TableCell className="text-right tabular-nums">{count(s.results)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @sm:table-cell">{ratio(s.spend, s.results ?? 0, money)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className={cn("text-sm", state?.status === "failed" ? "text-destructive" : "text-text-secondary")}>
            {state?.status === "failed" ? errorText(state.error) : t("loading")}
          </p>
          {state?.status === "failed" && (
            <Button type="button" variant="link" size="sm" onClick={() => void load(dimension)}>
              {t("retry")}
            </Button>
          )}
        </div>
      )}
      <p className="max-w-prose text-xs text-text-secondary">
        {t("crmNote")}
        {resultType && all.has(resultType) && ` ${t("resultType", { type: all(resultType) })}`}
        {state?.status === "ready" && ` ${t("fetchedAt", { time: format.dateTime(new Date(state.fetchedAt), { dateStyle: "medium", timeStyle: "short" }) })}`}
      </p>
    </div>
  );
}

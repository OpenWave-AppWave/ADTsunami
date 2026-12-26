import { getFormatter, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { AdImage } from "@/components/ad-parts";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Thumb } from "@/components/thumb";
import { sniffImage } from "@/lib/image-metadata";
import { currencyDigits, MAX_ROWS, type ShownReport } from "@/lib/report/data";
import { DIMENSIONS, type Frozen } from "@/lib/report/figures";
import { segmentLabel } from "@/lib/report/segment-label";

/** The lists of a report as its reader gets them, so that whoever approves it has read every name and figure in it. */
export async function ReportLists({ shown, frozen }: { shown: ShownReport; frozen: Frozen }) {
  const [t, all, format] = await Promise.all([getTranslations("reports.preview"), getTranslations(), getFormatter()]);
  const { currency } = shown.account;
  const digits = currencyDigits(currency);
  const team = shown.template === "team" ? shown : null;
  const count = (v: number | null) => (v === null ? "—" : format.number(v, { maximumFractionDigits: 2 }));
  const money = (v: number | null) => (v === null ? "—" : format.number(v, { style: "currency", currency }));
  const amount = (v: number | null) => (v === null ? "—" : format.number(v, { minimumFractionDigits: digits, maximumFractionDigits: digits }));
  const name = (v: string) => v || all("report.unnamed");
  const known = (path: string) => (all.has(path as "report.unknown") ? all(path as "report.unknown") : null);
  const list = <T,>(label: string, rows: T[], most: number, heads: string[], cells: (row: T) => ReactNode[]) => (
    <>
      <Table aria-label={label} containerClassName="glass-dense max-h-[32rem]">
        <TableHeader>
          <TableRow>
            {heads.map((head, i) => (
              <TableHead key={head} className={i ? "text-right" : undefined}>
                {head}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.slice(0, most).map((row, r) => (
            <TableRow key={r}>
              {cells(row).map((cell, i) => (
                <TableCell key={i} className={i ? "text-right tabular-nums" : "w-full min-w-40 whitespace-normal [overflow-wrap:anywhere]"}>
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {rows.length > most && <p className="text-xs text-muted-foreground">{all("report.more", { count: rows.length - most })}</p>}
    </>
  );
  const part = (title: string, content: ReactNode) => (
    <section aria-label={title} className="grid gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {content}
    </section>
  );
  const ads = (title: string, rows: ShownReport["bestAds"], of: { id: string; image: "media" | "thumbnail" | null }[]) =>
    rows.length > 0 &&
    part(
      title,
      <ul className="glass-dense divide-y divide-border">
        {rows.slice(0, MAX_ROWS.ads).map((ad, i) => (
          <li key={i} className="flex min-w-0 items-start gap-3 p-3 text-sm">
            <span className="size-16 shrink-0">
              {frozen.pictures ? (
                <Thumb size="fill" sources={ad.picture ? [`data:${sniffImage(Buffer.from(ad.picture))};base64,${Buffer.from(ad.picture).toString("base64")}`] : []} alt="" emptyLabel={all("ads.preview.noMedia")} />
              ) : (
                <AdImage small adId={of[i].id} image={of[i].image} alt="" />
              )}
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5 [overflow-wrap:anywhere]">
              <span className="font-medium">{name(ad.name)}</span>
              {ad.campaign && <span className="text-text-secondary">{ad.campaign}</span>}
              <span className="text-xs text-muted-foreground tabular-nums">{t("adFigures", { spend: money(ad.spend), leads: count(ad.leads), cpl: money(ad.cpl) })}</span>
            </span>
          </li>
        ))}
      </ul>,
    );
  const word = (key: "leads" | "qualified" | "won" | "results") => all(`report.columns.${key}`);
  const cost = (key: "spend" | "cpl" | "maxCpl" | "costPerResult") => all(`report.columns.${key}`, { currency });
  return (
    <>
      {part(
        all("report.sections.campaigns"),
        shown.campaigns.length === 0 ? (
          <p className="text-sm text-text-secondary">{all("report.noCampaigns")}</p>
        ) : (
          list(all("report.sections.campaigns"), team ? team.campaigns : shown.campaigns.map((c) => ({ ...c, maxCpl: null, verdict: null })), MAX_ROWS.campaigns, [all("report.columns.campaign"), cost("spend"), word("leads"), cost("cpl"), word("qualified"), word("won"), ...(team ? [cost("maxCpl"), all("report.columns.verdict")] : [])], (c) => [
            name(c.name),
            amount(c.spend),
            count(c.leads),
            c.otherGoal ? all("report.otherGoal") : amount(c.cpl),
            count(c.qualified),
            count(c.won),
            ...(team ? [amount(c.maxCpl), c.verdict ? all(`adAccount.analysis.lanes.${c.verdict}`) : "—"] : []),
          ])
        ),
      )}
      {ads(all("report.sections.bestAds"), shown.bestAds, frozen.panel.bestAds)}
      {team && ads(all("report.sections.weakestAds"), team.weakestAds, frozen.panel.weakestAds)}
      {part(
        all("report.sections.segments"),
        <div className="grid gap-4">
          {DIMENSIONS.map((dimension) => {
            const rows = shown.segments[dimension];
            const title = all(`ads.breakdown.dimensions.${dimension}`);
            if (rows?.length === 0) return null;
            return (
              <div key={dimension} className="grid gap-2">
                {shown.resultsMixed.includes(dimension) && <p className="max-w-prose text-sm text-text-secondary">{all("compare.kpi.resultKinds")}</p>}
                {rows ? (
                  list(title, rows, MAX_ROWS.segments, [title, cost("spend"), word("results"), cost("costPerResult")], (s) => [segmentLabel(dimension, s.key, known, name), amount(s.spend), count(s.results), s.enough ? amount(s.costPerResult) : all("report.notEnough")])
                ) : (
                  <p className="text-sm text-text-secondary">{all("report.segmentsUnread", { dimension: title })}</p>
                )}
              </div>
            );
          })}
        </div>,
      )}
      {team && <p className="max-w-prose text-sm text-text-secondary">{t("contentsTeam", { attention: team.attention.length })}</p>}
    </>
  );
}

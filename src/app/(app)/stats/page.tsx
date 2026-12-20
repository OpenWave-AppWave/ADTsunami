import { ArrowDown, ArrowUp } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { type ReactNode, Suspense } from "react";
import { cn } from "cn";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { DeltaChange, type DeltaWords } from "@/components/delta-change";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { DateField } from "@/components/date-field";
import { Figure, FigureRow } from "@/components/figure";
import { Gauge } from "@/components/gauge";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { SectionTabs } from "@/components/section-tabs";
import { buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { accountReach } from "@/lib/ads-sync";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { adsWithPreview } from "@/lib/ad-previews";
import { type AdScoreView, scoresFor } from "@/lib/ad-scores";
import { breakdown, delta, LEVELS, parseStatsParams, type Period, periodTotals, previousPeriod, ratios, scopeParam, showRate, trend } from "@/lib/stats";
import { CompareTicks } from "./compare-ticks";
import { TrendChart } from "./trend-chart";
import { duration, PRESETS, type RatedRow, type SortKey, sortBreakdown, warsawToday } from "./view";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("stats"))("title") };
}

type SearchParams = Record<string, string | string[] | undefined>;

export default async function StatsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { user } = await requireMember();
  const params = await searchParams;
  const today = warsawToday();
  const [view, t, format] = await Promise.all([parseStatsParams(params, today), getTranslations("stats"), getFormatter()]);
  const { scopes, scope, period, level, includeOrganic, dir } = view;

  if (!scope) {
    return (
      <div className="grid gap-6">
        <PageHeader title={t("title")} description={t("description")} />
        <EmptyState
          title={t("empty.title")}
          description={t("empty.body")}
          action={
            <Link href="/accounts" className={buttonVariants()}>
              {t("empty.action")}
            </Link>
          }
        />
      </div>
    );
  }

  const previous = previousPeriod(period);
  const [current, before, rows, days] = await Promise.all([
    periodTotals(scope, period, includeOrganic),
    periodTotals(scope, previous, includeOrganic),
    breakdown(level, scope, period),
    trend(scope, period),
  ]);
  const { key: sort, rows: sorted } = sortBreakdown(rows, view.sort, dir);
  // Ad and creative rows open the ad page (a creative: its first ad), for ads the team has.
  const previewable = level === "ad" || level === "creative" ? await adsWithPreview(rows.flatMap((r) => (r.adId ? [r.adId] : []))) : new Set<string>();
  // Ad rows carry the ad's winner, loser and fatigue badges (feature 012).
  const scores = level === "ad" ? await scoresFor(rows.map((r) => r.key)) : new Map<string, AdScoreView>();
  const currency = scope.kind === "account" ? (scopes.accounts.find((a) => a.id === scope.id)?.currency ?? "") : scope.currency;

  // Only what the page applied travels on: tabs, sort links and the export repeat the validated view.
  const preset = (PRESETS as readonly string[]).includes(view.preset) ? view.preset : "30d";
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
  const rangeInvalid = preset === "custom" && Boolean(one("since") || one("until")) && (one("since") !== period.since || one("until") !== period.until);
  const query = new URLSearchParams({ scope: scopeParam(scope), period: preset });
  if (preset === "custom") {
    query.set("since", period.since);
    query.set("until", period.until);
  }
  if (includeOrganic) query.set("organic", "1");
  if (level !== "campaign") query.set("level", level);
  if (sort !== "spend") query.set("sort", sort);
  if (dir === "asc") query.set("dir", "asc");
  const href = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(change)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    return `/stats?${next}`;
  };

  const money = (v: number | null) => (v === null ? "—" : format.number(v, { style: "currency", currency }));
  const count = (v: number) => format.number(v);
  const percent = (v: number | null) => (v === null ? "—" : format.number(v, { style: "percent", maximumFractionDigits: 2 }));
  const roas = (v: number | null) => (v === null ? "—" : t("roasValue", { value: format.number(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }));
  const day = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const range = (p: Period) => `${day(p.since)} – ${day(p.until)}`;
  const share = (part: number, whole: number) => (whole > 0 ? format.number(part / whole, { style: "percent", maximumFractionDigits: 1 }) : "—");

  const now = ratios(current);
  const then = ratios(before);
  const words: DeltaWords = (key, values) => t(`delta.${key}`, values);
  // A previous period with no data: one sentence under the figures instead of "no data" under each of them.
  const compared = before.spend > 0 || before.impressions > 0 || before.leads > 0;
  const tiles: { key: string; value: string; change: ReactNode; note?: string }[] = [
    { key: "spend", value: money(current.spend), change: <DeltaChange d={delta(current.spend, before.spend)} better={null} words={words} format={format} /> },
    { key: "impressions", value: count(current.impressions), change: <DeltaChange d={delta(current.impressions, before.impressions)} better="up" words={words} format={format} /> },
    { key: "cpm", value: money(now.cpm), change: <DeltaChange d={delta(now.cpm, then.cpm)} better="down" words={words} format={format} /> },
    { key: "ctr", value: percent(now.ctr), change: <DeltaChange d={delta(now.ctr, then.ctr)} better="up" words={words} format={format} /> },
    { key: "cpc", value: money(now.cpc), change: <DeltaChange d={delta(now.cpc, then.cpc)} better="down" words={words} format={format} /> },
    { key: "leads", value: count(current.leads), change: <DeltaChange d={delta(current.leads, before.leads)} better="up" words={words} format={format} /> },
    { key: "cpl", value: money(now.cpl), change: <DeltaChange d={delta(now.cpl, then.cpl)} better="down" words={words} format={format} /> },
    { key: "meetings", value: count(current.meetings), change: <DeltaChange d={delta(current.meetings, before.meetings)} better="up" words={words} format={format} /> },
    { key: "meetingRate", value: percent(now.meetingRate), change: <DeltaChange d={delta(now.meetingRate, then.meetingRate)} better="up" words={words} format={format} /> },
    { key: "costPerMeeting", value: money(now.costPerMeeting), change: <DeltaChange d={delta(now.costPerMeeting, then.costPerMeeting)} better="down" words={words} format={format} /> },
    { key: "showRate", value: percent(showRate(current)), change: <DeltaChange d={delta(showRate(current), showRate(before))} better="up" words={words} format={format} /> },
    { key: "qualified", value: count(current.qualified), change: <DeltaChange d={delta(current.qualified, before.qualified)} better="up" words={words} format={format} /> },
    { key: "costPerQualified", value: money(now.costPerQualified), change: <DeltaChange d={delta(now.costPerQualified, then.costPerQualified)} better="down" words={words} format={format} /> },
    { key: "won", value: count(current.won), change: <DeltaChange d={delta(current.won, before.won)} better="up" words={words} format={format} /> },
    { key: "cac", value: money(now.cac), change: <DeltaChange d={delta(now.cac, then.cac)} better="down" words={words} format={format} /> },
    {
      key: "revenue",
      value: money(current.revenue),
      change: <DeltaChange d={delta(current.revenue, before.revenue)} better="up" words={words} format={format} />,
      note: current.otherCurrencyValues > 0 ? t("otherCurrency", { count: current.otherCurrencyValues }) : undefined,
    },
    { key: "roas", value: roas(now.roas), change: <DeltaChange d={delta(now.roas, then.roas)} better="up" words={words} format={format} /> },
    { key: "averageDeal", value: money(now.averageDeal), change: <DeltaChange d={delta(now.averageDeal, then.averageDeal)} better="up" words={words} format={format} /> },
    { key: "medianFirstContact", value: duration(current.medianFirstContactS, format), change: <DeltaChange d={delta(current.medianFirstContactS, before.medianFirstContactS)} better="down" words={words} format={format} /> },
    { key: "medianToWon", value: duration(current.medianToWonS, format), change: <DeltaChange d={delta(current.medianToWonS, before.medianToWonS)} better="down" words={words} format={format} /> },
  ];

  const steps = [
    ["leads", current.leads],
    ["contacted", current.contacted],
    ["meetings", current.meetings],
    ["qualified", current.qualified],
    ["inCrm", current.inCrm],
    ["won", current.won],
  ] as const;

  const label = (key: SortKey) => t(`breakdown.columns.${key}`);
  // `hide`: below which table width a column steps aside (spend always shows, CPL from a phone's width up; the sorted column always shows).
  const columns: { key: SortKey; cell: (r: RatedRow) => string; hide?: string }[] = [
    { key: "spend", cell: (r) => money(r.spend) },
    { key: "impressions", cell: (r) => count(r.impressions), hide: "hidden @3xl:table-cell" },
    { key: "clicks", cell: (r) => count(r.clicks), hide: "hidden @md:table-cell" },
    { key: "ctr", cell: (r) => percent(r.ctr), hide: "hidden @xl:table-cell" },
    { key: "cpc", cell: (r) => money(r.cpc), hide: "hidden @4xl:table-cell" },
    { key: "cpm", cell: (r) => money(r.cpm), hide: "hidden @4xl:table-cell" },
    { key: "leads", cell: (r) => count(r.leads), hide: "hidden @sm:table-cell" },
    { key: "cpl", cell: (r) => money(r.cpl), hide: "hidden @min-[19rem]:table-cell" },
    { key: "meetings", cell: (r) => count(r.meetings), hide: "hidden @3xl:table-cell" },
    { key: "costPerMeeting", cell: (r) => money(r.costPerMeeting), hide: "hidden @5xl:table-cell" },
    { key: "qualified", cell: (r) => count(r.qualified), hide: "hidden @3xl:table-cell" },
    { key: "costPerQualified", cell: (r) => money(r.costPerQualified), hide: "hidden @5xl:table-cell" },
    { key: "won", cell: (r) => count(r.won), hide: "hidden @4xl:table-cell" },
    { key: "cac", cell: (r) => money(r.cac), hide: "hidden @5xl:table-cell" },
    { key: "revenue", cell: (r) => money(r.revenue), hide: "hidden @5xl:table-cell" },
    { key: "roas", cell: (r) => roas(r.roas), hide: "hidden @5xl:table-cell" },
  ];
  const sortHead = (key: SortKey, className?: string) => {
    const active = sort === key;
    const next = active ? (dir === "asc" ? "desc" : "asc") : key === "name" ? "asc" : "desc";
    const Icon = dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <TableHead key={key} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined} className={className}>
        <Link href={href({ sort: key, dir: next })} scroll={false} className={cn("inline-flex items-center gap-1 hover:text-foreground", active && "text-foreground")}>
          {label(key)}
          {active && <Icon aria-hidden className="size-3" />}
        </Link>
      </TableHead>
    );
  };
  const thumbs = level === "ad" || level === "creative";
  // Rows of these levels can be ticked, two at a time, to compare them (feature 016).
  const ticks = level !== "creative" && sorted.length > 1 ? level : null;

  return (
    <div className="group/live grid gap-10">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <a href={`/api/stats/export?${query}`} download className={buttonVariants({ variant: "secondary" })}>
            {t("export")}
          </a>
        }
      />

      <section aria-label={t("filters.label")} className="grid gap-2">
        <LiveFilterForm keep={["level", "sort", "dir"]} aria-label={t("filters.label")} className="grid items-end gap-3 @xl/main:grid-cols-2 @4xl/main:flex @4xl/main:flex-wrap">
          <div className="grid min-w-0 gap-1.5 @4xl/main:w-72">
            <Label htmlFor="stats-scope">{t("filters.scope")}</Label>
            <Select
              id="stats-scope"
              name="scope"
              defaultValue={query.get("scope") ?? ""}
              groups={[
                { label: t("filters.currencies"), options: scopes.currencies.map((c) => ({ value: `currency:${c.currency}`, label: t("filters.allIn", { currency: c.currency }) })) },
                { label: t("filters.accounts"), options: scopes.accounts.map((a) => ({ value: `account:${a.id}`, label: t("filters.account", { name: a.name, currency: a.currency }) })) },
              ]}
            />
          </div>
          <div className="grid min-w-0 gap-1.5 @4xl/main:w-48">
            <Label htmlFor="stats-period">{t("filters.period")}</Label>
            <Select id="stats-period" name="period" defaultValue={preset} options={PRESETS.map((p) => ({ value: p, label: t(`filters.presets.${p}`) }))} />
          </div>
          {preset === "custom" && (
            <>
              <DateField id="stats-since" name="since" label={t("filters.since")} defaultValue={one("since") || period.since} max={today} invalid={rangeInvalid} describedBy="stats-range-help" className="@4xl/main:w-44" />
              <DateField id="stats-until" name="until" label={t("filters.until")} defaultValue={one("until") || period.until} max={today} invalid={rangeInvalid} describedBy="stats-range-help" className="@4xl/main:w-44" />
            </>
          )}
          <label className="inline-flex h-8 w-fit cursor-pointer items-center gap-2 text-sm">
            <Checkbox name="organic" value="1" defaultChecked={includeOrganic} />
            {t("filters.organic")}
          </label>
        </LiveFilterForm>
        {preset === "custom" && (
          <p id="stats-range-help" className={cn("text-xs", rangeInvalid ? "text-destructive" : "text-muted-foreground")}>
            {rangeInvalid ? t("filters.rangeInvalid") : t("filters.rangeHelp")}
          </p>
        )}
        <p className="text-xs text-text-secondary">{t("periodLabel", { range: range(period), previous: range(previous) })}</p>
      </section>

      <div className="grid gap-10 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        <section aria-label={t("tiles.title")}>
          <FigureRow>
            {tiles.slice(0, 2).map((tile) => (
              <Tile key={tile.key} id={`stats-tile-${tile.key}`} label={t(`tiles.${tile.key}`)} value={tile.value} change={tile.change} note={tile.note} compared={compared} />
            ))}
            {scope.kind === "account" ? (
              <Suspense fallback={<Tile id="stats-tile-reach" label={t("tiles.reach")} value="—" note={t("reach.loading")} />}>
                <ReachTile accountId={scope.id} period={period} memberId={user.id} />
              </Suspense>
            ) : (
              <Tile id="stats-tile-reach" label={t("tiles.reach")} value="—" note={t("reach.accountOnly")} />
            )}
            {tiles.slice(2).map((tile) => (
              <Tile key={tile.key} id={`stats-tile-${tile.key}`} label={t(`tiles.${tile.key}`)} value={tile.value} change={tile.change} note={tile.note} compared={compared} />
            ))}
          </FigureRow>
          {!compared && <p className="mt-1 text-xs text-muted-foreground">{t("noCompare")}</p>}
        </section>

        <div className="grid gap-x-8 gap-y-10 @5xl/main:grid-cols-6">
          <Panel variant="plain" aria-labelledby="stats-funnel-title" title={<span id="stats-funnel-title">{t("funnel.title")}</span>} className="@5xl/main:col-span-2" bodyClassName="grid gap-6">
            <ol aria-label={t("funnel.listLabel")} className="grid">
              {steps.map(([key, n], i) => (
                <li key={key} className="grid gap-1.5 py-2 text-sm">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-text-secondary">{t(`funnel.steps.${key}`)}</span>
                    <span className="tabular-nums">{count(n)}</span>
                  </div>
                  {/* The bar is the share of leads, the same base as "% leadów" under it. */}
                  <Gauge value={n} of={current.leads} />
                  {i > 0 && (
                    <span className="flex flex-wrap gap-x-4 text-xs text-muted-foreground tabular-nums">
                      <span>{t("funnel.overall", { value: share(n, current.leads) })}</span>
                      <span>{t("funnel.step", { value: share(n, steps[i - 1][1]) })}</span>
                    </span>
                  )}
                </li>
              ))}
            </ol>
            <div className="grid gap-2">
              <h3 className="text-xs text-muted-foreground">{t("funnel.exits")}</h3>
              <div className="grid grid-cols-3 gap-3">
                {(["unreachable", "disqualified", "lost"] as const).map((key) => (
                  <Figure key={key} label={t(`funnel.${key}`)} value={count(current[key])} note={share(current[key], current.leads)} className="[&>p:nth-child(2)]:text-xl" />
                ))}
              </div>
            </div>
          </Panel>

          <div className="min-w-0 @5xl/main:col-span-4">
            <TrendChart days={days} currency={currency} />
          </div>
        </div>

        <Panel variant="plain" aria-labelledby="stats-breakdown-title" title={<span id="stats-breakdown-title">{t("breakdown.title")}</span>} bodyClassName="grid gap-3">
          <SectionTabs
            label={t("breakdown.levelsLabel")}
            current={href({ level: level === "campaign" ? null : level })}
            tabs={LEVELS.map((l) => ({ href: href({ level: l === "campaign" ? null : l }), label: t(`breakdown.levels.${l}`) }))}
          />
          {ticks && <CompareTicks kind={ticks} since={period.since} until={period.until} />}
          {sorted.length === 0 ? (
            <EmptyState compact headingLevel={3} title={t("breakdown.empty.title")} description={t("breakdown.empty.body")} />
          ) : (
            <Table containerClassName="max-h-[75dvh]">
              <TableCaption className="caption-bottom text-xs">
                {t("breakdown.caption", { level: t(`breakdown.levels.${level}`), column: label(sort), dir })}
              </TableCaption>
              <TableHeader>
                <TableRow>
                  {ticks && (
                    <TableHead className="w-10">
                      <span className="sr-only">{t("breakdown.compare.column")}</span>
                    </TableHead>
                  )}
                  {thumbs && (
                    <TableHead className="hidden w-11 @md:table-cell">
                      <span className="sr-only">{t("breakdown.thumbnail")}</span>
                    </TableHead>
                  )}
                  {sortHead("name")}
                  {columns.map((c) => sortHead(c.key, cn("text-right", c.key !== sort && c.hide)))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((r) => (
                  <TableRow key={r.key}>
                    {ticks && (
                      <TableCell>
                        <Checkbox form="stats-compare" value={r.key} aria-label={t("breakdown.compare.tick", { name: r.name })} />
                      </TableCell>
                    )}
                    {thumbs && (
                      <TableCell className="hidden @md:table-cell">
                        {r.hasThumbnail && r.adId ? (
                          // The thumbnail route needs the member's session cookie and serves fixed image bytes; next/image adds nothing.
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={`/api/ads/${encodeURIComponent(r.adId)}/thumbnail`}
                            alt={t("breakdown.thumbAlt", { name: r.name })}
                            width={32}
                            height={32}
                            loading="lazy"
                            className="size-8 rounded-xs bg-muted object-cover shadow-[inset_0_0_0_1px_var(--border)]"
                          />
                        ) : (
                          <span aria-hidden className="block size-8 rounded-xs bg-muted shadow-[inset_0_0_0_1px_var(--border)]" />
                        )}
                      </TableCell>
                    )}
                    <TableCell>
                      {/* The cap sits inside the cell (a <td>'s max-width is undefined); on a phone the name gets what spend, CPL and the tick leave. */}
                      <div
                        className={cn(
                          "min-w-0",
                          ticks
                            ? "max-w-[min(16rem,100cqw_-_9.5rem)] @min-[19rem]:max-w-[min(16rem,100cqw_-_14.5rem)]"
                            : "max-w-[min(16rem,100cqw_-_7rem)] @min-[19rem]:max-w-[min(16rem,100cqw_-_12rem)]",
                        )}
                      >
                      {level === "campaign" ? (
                        <Link href={`/leads?campaign=${encodeURIComponent(r.key)}`} className="block truncate font-medium underline-offset-4 hover:underline">
                          {r.name}
                        </Link>
                      ) : r.adId && previewable.has(r.adId) ? (
                        <Link href={`/ads/${encodeURIComponent(r.adId)}`} className="block truncate font-medium hover:underline">
                          {r.name}
                        </Link>
                      ) : (
                        <div className="truncate font-medium">{r.name}</div>
                      )}
                      {(level === "adset" || level === "ad") && r.campaignName && <div className="truncate text-xs text-muted-foreground">{r.campaignName}</div>}
                      {level === "creative" && <div className="text-xs text-muted-foreground">{t("breakdown.ads", { count: r.ads })}</div>}
                      <AdScoreBadges score={scores.get(r.key)} className="mt-1" />
                      </div>
                    </TableCell>
                    {columns.map((c) => (
                      <TableCell key={c.key} className={cn("text-right", c.key !== sort && c.hide)}>
                        {c.cell(r)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Panel>
      </div>
    </div>
  );
}

/** One figure of the statistics: Figure with the change against the previous period and, rarely, a note. */
function Tile({ label, value, change, note, compared = true }: { id?: string; label: string; value: string; change?: ReactNode; note?: string; compared?: boolean }) {
  return (
    <Figure
      label={label}
      value={value === "—" ? null : value}
      note={(change || note) && (
        <>
          {compared && change}
          {note && <p className="text-muted-foreground">{note}</p>}
        </>
      )}
    />
  );
}

/** Reach is read live (FR-006): it streams in behind Suspense and never holds the page; 30 reads per member per hour (SR-002). */
async function ReachTile({ accountId, period, memberId }: { accountId: string; period: Period; memberId: string }) {
  const [t, format] = await Promise.all([getTranslations("stats"), getFormatter()]);
  const limited = !allow(`stats-reach:${memberId}`, 30, 3_600_000);
  // A failed read is shown as unknown: reach is never worth breaking the page for.
  const reach = limited ? null : await accountReach(accountId, period.since, period.until).catch(() => null);
  return <Tile id="stats-tile-reach" label={t("tiles.reach")} value={reach === null ? "—" : format.number(reach)} note={limited ? t("reach.limited") : reach === null ? t("reach.unknown") : undefined} />;
}

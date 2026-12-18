import { ArrowDown, ArrowUp, Download } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { type ReactNode, Suspense } from "react";
import { cn } from "cn";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { DeltaChange, type DeltaWords } from "@/components/delta-change";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
    <div className="group/live grid gap-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <a href={`/api/stats/export?${query}`} download className={buttonVariants({ variant: "secondary" })}>
            <Download aria-hidden />
            {t("export")}
          </a>
        }
      />

      <section aria-label={t("filters.label")} className="glass-dense grid gap-2 rounded-lg p-4">
        <LiveFilterForm keep={["level", "sort", "dir"]} aria-label={t("filters.label")} className="grid items-end gap-3 @xl/main:grid-cols-2 @4xl/main:flex @4xl/main:flex-wrap">
          <div className="grid min-w-0 gap-1.5 @4xl/main:min-w-64">
            <Label htmlFor="stats-scope">{t("filters.scope")}</Label>
            <NativeSelect id="stats-scope" name="scope" defaultValue={query.get("scope") ?? ""}>
              <optgroup label={t("filters.currencies")}>
                {scopes.currencies.map((c) => (
                  <option key={c.currency} value={`currency:${c.currency}`}>
                    {t("filters.allIn", { currency: c.currency })}
                  </option>
                ))}
              </optgroup>
              <optgroup label={t("filters.accounts")}>
                {scopes.accounts.map((a) => (
                  <option key={a.id} value={`account:${a.id}`}>
                    {t("filters.account", { name: a.name, currency: a.currency })}
                  </option>
                ))}
              </optgroup>
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="stats-period">{t("filters.period")}</Label>
            <NativeSelect id="stats-period" name="period" defaultValue={preset}>
              {PRESETS.map((p) => (
                <option key={p} value={p}>
                  {t(`filters.presets.${p}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          {preset === "custom" && (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="stats-since">{t("filters.since")}</Label>
                <Input id="stats-since" type="date" name="since" defaultValue={one("since") || period.since} max={today} aria-invalid={rangeInvalid || undefined} aria-describedby="stats-range-help" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="stats-until">{t("filters.until")}</Label>
                <Input id="stats-until" type="date" name="until" defaultValue={one("until") || period.until} max={today} aria-invalid={rangeInvalid || undefined} aria-describedby="stats-range-help" />
              </div>
            </>
          )}
          <label className="inline-flex h-9 w-fit cursor-pointer items-center gap-2 text-sm font-medium">
            <input type="checkbox" name="organic" value="1" defaultChecked={includeOrganic} className="size-4 accent-[var(--brand-ink)]" />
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

      <div className="grid gap-6 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        <section aria-labelledby="stats-tiles-title" className="grid gap-3">
          <h2 id="stats-tiles-title" className="text-base font-semibold">
            {t("tiles.title")}
          </h2>
          <div className="grid grid-cols-2 gap-3 @2xl/main:grid-cols-3 @5xl/main:grid-cols-6">
            {tiles.slice(0, 2).map((tile) => (
              <Tile key={tile.key} id={`stats-tile-${tile.key}`} label={t(`tiles.${tile.key}`)} value={tile.value} change={tile.change} note={tile.note} />
            ))}
            {scope.kind === "account" ? (
              <Suspense fallback={<Tile id="stats-tile-reach" label={t("tiles.reach")} value="—" note={t("reach.loading")} />}>
                <ReachTile accountId={scope.id} period={period} memberId={user.id} />
              </Suspense>
            ) : (
              <Tile id="stats-tile-reach" label={t("tiles.reach")} value="—" note={t("reach.accountOnly")} />
            )}
            {tiles.slice(2).map((tile) => (
              <Tile key={tile.key} id={`stats-tile-${tile.key}`} label={t(`tiles.${tile.key}`)} value={tile.value} change={tile.change} note={tile.note} />
            ))}
          </div>
        </section>

        <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <section aria-labelledby="stats-funnel-title" className="glass-dense grid content-start gap-4 rounded-lg p-5">
            <h2 id="stats-funnel-title" className="text-base font-semibold">
              {t("funnel.title")}
            </h2>
            <ol aria-label={t("funnel.listLabel")} className="grid gap-3">
              {steps.map(([key, n], i) => (
                <li key={key} className="grid gap-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                    <span className="font-medium">{t(`funnel.steps.${key}`)}</span>
                    <span className="tabular-nums">
                      <span className="font-semibold">{count(n)}</span>
                      {i > 0 && (
                        <span className="text-xs text-text-secondary">
                          {" "}
                          <span className="whitespace-nowrap">{`· ${t("funnel.step", { value: share(n, steps[i - 1][1]) })}`}</span>{" "}
                          <span className="whitespace-nowrap">{`· ${t("funnel.overall", { value: share(n, current.leads) })}`}</span>
                        </span>
                      )}
                    </span>
                  </div>
                  <div aria-hidden className="h-2 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-chart-1" style={{ width: `${current.leads > 0 ? (n / current.leads) * 100 : 0}%` }} />
                  </div>
                </li>
              ))}
            </ol>
            <div className="grid gap-2 border-t border-border pt-3">
              <h3 className="text-sm font-medium text-text-secondary">{t("funnel.exits")}</h3>
              <dl className="grid grid-cols-3 gap-3 text-sm">
                {(["unreachable", "disqualified", "lost"] as const).map((key) => (
                  <div key={key} className="grid gap-0.5">
                    <dt className="text-xs text-muted-foreground">{t(`funnel.${key}`)}</dt>
                    <dd className="tabular-nums">
                      <span className="font-semibold">{count(current[key])}</span>
                      <span className="text-xs text-text-secondary">{` · ${share(current[key], current.leads)}`}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>

          <TrendChart days={days} currency={currency} />
        </div>

        <section aria-labelledby="stats-breakdown-title" className="glass-dense grid gap-3 rounded-lg p-5">
          <h2 id="stats-breakdown-title" className="text-base font-semibold">
            {t("breakdown.title")}
          </h2>
          <nav aria-label={t("breakdown.levelsLabel")}>
            <ul className="flex flex-wrap gap-1 border-b border-border">
              {LEVELS.map((l) => (
                <li key={l}>
                  <Link
                    href={href({ level: l === "campaign" ? null : l })}
                    scroll={false}
                    aria-current={l === level ? "page" : undefined}
                    className={cn(
                      "-mb-px inline-flex h-9 items-center border-b-2 border-transparent px-3 text-sm font-medium text-text-secondary hover:text-foreground",
                      l === level && "border-brand-ink text-foreground",
                    )}
                  >
                    {t(`breakdown.levels.${l}`)}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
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
                        <input
                          type="checkbox"
                          form="stats-compare"
                          value={r.key}
                          aria-label={t("breakdown.compare.tick", { name: r.name })}
                          className="size-4 cursor-pointer accent-[var(--brand-ink)]"
                        />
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
                            className="size-8 rounded-md border border-border bg-muted object-cover"
                          />
                        ) : (
                          <span aria-hidden className="block size-8 rounded-md border border-border bg-muted" />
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
                        <Link href={`/leads?campaign=${encodeURIComponent(r.key)}`} className="block truncate font-medium hover:underline">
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
        </section>
      </div>
    </div>
  );
}

function Tile({ id, label, value, change, note }: { id: string; label: string; value: string; change?: ReactNode; note?: string }) {
  return (
    <div role="group" aria-labelledby={id} className="glass-panel grid min-w-0 content-start gap-1 rounded-lg p-4">
      <p id={id} className="text-xs font-medium break-words text-text-secondary">
        {label}
      </p>
      <p className="text-xl font-semibold tracking-tight break-words tabular-nums">{value}</p>
      {change}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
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

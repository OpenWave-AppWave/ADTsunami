import { ArrowRight, CircleCheck } from "lucide-react";
import type { NumberFormatOptions } from "next-intl";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "cn";
import { AdImage, AdStatusBadge } from "@/components/ad-parts";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { AnimatedNumber } from "@/components/animated-number";
import { AutoRefresh } from "@/components/auto-refresh";
import { DeltaChange, type DeltaWords } from "@/components/delta-change";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { alertFigures } from "@/lib/alert-messages";
import { openAlerts } from "@/lib/alerts";
import { DASHBOARD_PERIODS, dashboardView, parseDashboardPeriod, syncOverview, teamIsAlone } from "@/lib/dashboard";
import { LEAD_AGES, waitingForContact } from "@/lib/leads";
import { requireMember } from "@/lib/session";
import { daysBetween, delta, ratios, scopeParam } from "@/lib/stats";
import { WaitingTime } from "./leads/lead-parts";
import { TrendChart } from "./stats/trend-chart";
import { warsawToday } from "./stats/view";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function HomePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { user } = await requireMember();
  const params = await searchParams;
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);
  const now = new Date();
  const today = warsawToday();
  const { key: period, period: dates, rangeInvalid } = parseDashboardPeriod({ period: one("period"), since: one("since"), until: one("until") }, today);
  const [view, connections, alone, waiting, alerts, t, ts, tl, tAlerts, format] = await Promise.all([
    dashboardView(one("scope"), period, dates, today, now),
    syncOverview(),
    teamIsAlone(),
    waitingForContact(user.id, now),
    openAlerts(5),
    getTranslations("dashboard"),
    getTranslations("stats"),
    getTranslations("leads"),
    getTranslations("alerts"),
    getFormatter(),
  ]);
  const { scopes, scope, figures } = view;
  const header = (actions?: ReactNode) => <PageHeader title={t("greeting", { name: user.name })} description={t("description")} actions={actions} />;
  const invite = alone && (
    <section aria-labelledby="home-invite-title" className="glass-dense grid gap-2 rounded-lg p-5 sm:flex sm:items-center sm:justify-between sm:gap-6">
      <div className="grid gap-1">
        <h2 id="home-invite-title" className="text-base font-semibold">
          {t("invite.title")}
        </h2>
        <p className="text-sm text-text-secondary">{t("invite.body")}</p>
      </div>
      <Link href="/team" className={cn(buttonVariants({ variant: "secondary" }), "w-fit shrink-0")}>
        {t("invite.action")}
      </Link>
    </section>
  );

  // Not set up yet: what is missing and the one step that fixes it.
  const synced = connections.some((c) => c.lastSyncedAt);
  if (!scope || !figures || !synced) {
    const [key, href] = connections.length === 0 ? (["connect", "/integrations"] as const) : !scope ? (["track", "/accounts"] as const) : (["sync", null] as const);
    return (
      <div className="grid gap-6">
        {header()}
        <EmptyState
          title={t(`empty.${key}Title`)}
          description={t(`empty.${key}Body`)}
          action={
            href && (
              <Link href={href} className={buttonVariants()}>
                {t(`empty.${key}Action`)}
              </Link>
            )
          }
        />
        {key === "sync" && <AutoRefresh everyMs={15_000} />}
        {invite}
      </div>
    );
  }

  const { current, before } = figures;
  const currency = scope.kind === "account" ? (scopes.accounts.find((a) => a.id === scope.id)?.currency ?? "") : scope.currency;
  const moneyOptions: NumberFormatOptions = { style: "currency", currency };
  const money = (v: number) => format.number(v, moneyOptions);
  const base = period === "today" ? t("compare.today") : t("compare.previous", { days: daysBetween(dates.since, dates.until) + 1 });
  const words: DeltaWords = (key, values) => (key === "up" || key === "down" ? t(`delta.${key}`, { value: values?.value ?? "", base }) : t(`delta.${key}`));
  const date = (iso: string) => new Date(`${iso}T00:00:00Z`);
  const range =
    dates.since === dates.until
      ? format.dateTime(date(dates.since), { dateStyle: "medium", timeZone: "UTC" })
      : format.dateTimeRange(date(dates.since), date(dates.until), { dateStyle: "medium", timeZone: "UTC" });
  // Statistics has every preset but today, which it shows as a one-day custom range.
  const statsQuery = new URLSearchParams({ scope: scopeParam(scope) });
  if (period === "today" || period === "custom") {
    statsQuery.set("period", "custom");
    statsQuery.set("since", dates.since);
    statsQuery.set("until", dates.until);
  } else statsQuery.set("period", period);

  const rate = ratios(current);
  const rateBefore = ratios(before);
  const tile = (key: string, value: number | null, previous: number | null, better: "up" | "down" | null, options?: NumberFormatOptions, dot?: string) => ({ key, value, change: delta(value, previous), better, options, dot });
  const tiles = [
    tile("spend", current.spend, before.spend, null, moneyOptions, "bg-chart-2"),
    tile("leads", current.leads, before.leads, "up", undefined, "bg-chart-1"),
    tile("cpl", rate.cpl, rateBefore.cpl, "down", moneyOptions),
    tile("meetings", current.meetings, before.meetings, "up"),
    tile("costPerMeeting", rate.costPerMeeting, rateBefore.costPerMeeting, "down", moneyOptions),
    tile("qualified", current.qualified, before.qualified, "up"),
    tile("costPerQualified", rate.costPerQualified, rateBefore.costPerQualified, "down", moneyOptions),
    tile("won", current.won, before.won, "up"),
    tile("cac", rate.cac, rateBefore.cac, "down", moneyOptions),
    // Revenue and ROAS only mean something once won leads carry values.
    ...(current.revenue > 0 || before.revenue > 0 ? [tile("revenue", current.revenue, before.revenue, "up", moneyOptions), tile("roas", rate.roas, rateBefore.roas, "up")] : []),
  ];

  return (
    <div className="group/live grid gap-6">
      {header(
        <Link href={`/stats?${statsQuery}`} className={buttonVariants({ variant: "secondary" })}>
          {t("statsLink")}
        </Link>,
      )}

      <section aria-label={t("filters.label")} className="glass-dense grid gap-3 rounded-lg p-4">
        <LiveFilterForm aria-label={t("filters.label")} className="flex flex-wrap items-end gap-3">
          <div className="grid max-w-sm min-w-0 flex-[1_1_14rem] gap-1.5">
            <Label htmlFor="home-scope">{t("filters.scope")}</Label>
            <NativeSelect id="home-scope" name="scope" defaultValue={scopeParam(scope)}>
              <optgroup label={ts("filters.currencies")}>
                {scopes.currencies.map((c) => (
                  <option key={c.currency} value={`currency:${c.currency}`}>
                    {ts("filters.allIn", { currency: c.currency })}
                  </option>
                ))}
              </optgroup>
              <optgroup label={ts("filters.accounts")}>
                {scopes.accounts.map((a) => (
                  <option key={a.id} value={`account:${a.id}`}>
                    {ts("filters.account", { name: a.name, currency: a.currency })}
                  </option>
                ))}
              </optgroup>
            </NativeSelect>
          </div>
          <div className="grid min-w-0 flex-[0_1_12rem] gap-1.5">
            <Label htmlFor="home-period">{t("filters.periodsLabel")}</Label>
            <NativeSelect id="home-period" name="period" defaultValue={period}>
              {DASHBOARD_PERIODS.map((p) => (
                <option key={p} value={p}>
                  {t(`filters.periods.${p}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          {period === "custom" && (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="home-since">{ts("filters.since")}</Label>
                <Input id="home-since" type="date" name="since" defaultValue={one("since") || dates.since} max={today} aria-invalid={rangeInvalid || undefined} aria-describedby="home-range-help" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="home-until">{ts("filters.until")}</Label>
                <Input id="home-until" type="date" name="until" defaultValue={one("until") || dates.until} max={today} aria-invalid={rangeInvalid || undefined} aria-describedby="home-range-help" />
              </div>
            </>
          )}
        </LiveFilterForm>
        {period === "custom" && (
          <p id="home-range-help" className={cn("text-xs", rangeInvalid ? "text-destructive" : "text-muted-foreground")}>
            {rangeInvalid ? t("filters.rangeInvalid") : ts("filters.rangeHelp")}
          </p>
        )}
        <p className="text-xs text-text-secondary">{t("periodLine", { range, compare: base })}</p>
      </section>

      <div className="grid gap-6 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        <section aria-labelledby="home-tiles-title" className="grid gap-3">
          <h2 id="home-tiles-title" className="text-base font-semibold">
            {t("tiles.title")}
          </h2>
          <div className="grid grid-cols-2 gap-3 @2xl/main:grid-cols-3 @4xl/main:grid-cols-4">
            {tiles.map((x) => (
              <div key={x.key} role="group" aria-labelledby={`home-tile-${x.key}`} className="glass-panel grid content-start gap-1 rounded-lg p-4">
                <p id={`home-tile-${x.key}`} className="inline-flex items-center gap-1.5 text-xs font-medium text-text-secondary">
                  {x.dot && <span aria-hidden className={cn("size-2 rounded-full", x.dot)} />}
                  {ts(`tiles.${x.key}`)}
                </p>
                <p className="text-xl font-semibold tracking-tight @2xl/main:text-3xl">
                  {x.value === null ? "—" : x.key === "roas" ? ts("roasValue", { value: format.number(x.value, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }) : <AnimatedNumber value={x.value} options={x.options} />}
                </p>
                <DeltaChange d={x.change} better={x.better} words={words} format={format} />
              </div>
            ))}
          </div>
        </section>

        <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <TrendChart days={figures.days} currency={currency} />
          <Card id="home-waiting" title={t("waiting.title")} footer={<FooterLink href="/leads?view=uncontacted">{t("waiting.all")}</FooterLink>}>
            <ul aria-label={t("waiting.agesLabel")} className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-2">
              {LEAD_AGES.map((age) => (
                <li key={age}>
                  <Link href={`/leads?view=uncontacted&age=${age}`} className="grid gap-0.5 rounded-md border border-border p-3 hover:bg-accent">
                    <span className={cn("text-xl font-semibold tabular-nums", age === "24h" && waiting.ages[age] > 0 && "text-destructive")}>
                      {format.number(waiting.ages[age])}
                      <span className="sr-only"> {t("waiting.leads", { count: waiting.ages[age] })}</span>
                    </span>
                    <span className="text-xs whitespace-nowrap text-text-secondary">{tl(`ages.${age}`)}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <Link href="/leads?view=today&owner=mine" className="flex items-center justify-between gap-3 rounded-md text-sm hover:underline">
              <span>{t("waiting.followUps")}</span>
              <span className={cn("font-semibold tabular-nums", waiting.overdueFollowUps > 0 && "text-destructive")}>{format.number(waiting.overdueFollowUps)}</span>
            </Link>
            <div className="grid gap-2 border-t border-border pt-3">
              <Link href="/leads?view=meetings&when=upcoming" className="flex items-center justify-between gap-3 rounded-md text-sm hover:underline">
                <span>{t("waiting.meetingsToday")}</span>
                <span className="font-semibold tabular-nums">{format.number(waiting.meetingsToday)}</span>
              </Link>
              {waiting.meetingsToday > 0 && (
                <>
                  <h3 className="text-sm font-medium text-text-secondary">{t("waiting.nextMeetings")}</h3>
                  {waiting.nextMeetings.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("waiting.noMeetings")}</p>
                  ) : (
                    <ol className="grid gap-1.5">
                      {waiting.nextMeetings.map((m) => (
                        <li key={m.id} className="flex items-baseline justify-between gap-3 text-sm">
                          <Link href={`/leads/${m.id}`} className="min-w-0 truncate font-medium hover:underline">
                            {m.formName ?? t("waiting.noForm")}
                          </Link>
                          {m.meetingAt && (
                            <time dateTime={m.meetingAt.toISOString()} className="shrink-0 text-xs text-muted-foreground tabular-nums">
                              {format.dateTime(m.meetingAt, { timeStyle: "short" })}
                            </time>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                </>
              )}
            </div>
            <div className="grid gap-2 border-t border-border pt-3">
              <h3 className="text-sm font-medium text-text-secondary">{t("waiting.oldest")}</h3>
              {waiting.oldest.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("waiting.none")}</p>
              ) : (
                <ol className="grid gap-1.5">
                  {waiting.oldest.map((l) => (
                    <li key={l.id} className="flex items-baseline justify-between gap-3 text-sm">
                      <Link href={`/leads/${l.id}`} className="min-w-0 truncate font-medium hover:underline">
                        {l.formName ?? t("waiting.noForm")}
                      </Link>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        <WaitingTime since={l.createdTime} now={now} />
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </Card>
        </div>

        <Card id="home-ads" title={t("ads.title")} intro={t("ads.rule", { multiple: format.number(figures.rules.minSpendMultiple), leads: figures.rules.minLeads })}>
          {figures.top.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("ads.empty")}</p>
          ) : (
            <div className="grid gap-6 md:grid-cols-2">
              {(["top", "bottom"] as const).map((side) =>
                figures[side].length === 0 ? null : (
                  <div key={side} className="grid content-start gap-3">
                    <h3 id={`home-ads-${side}`} className="text-sm font-medium text-text-secondary">
                      {t(`ads.${side}`)}
                    </h3>
                    <ol aria-labelledby={`home-ads-${side}`} className="grid gap-3">
                      {figures[side].map((r) => (
                        <li key={r.key} className="flex min-w-0 items-start gap-3">
                          <AdImage adId={r.key} image={r.hasThumbnail ? "thumbnail" : null} alt={ts("breakdown.thumbAlt", { name: r.name })} className="size-12 shrink-0 rounded-md border border-border" />
                          <div className="grid min-w-0 flex-1 gap-0.5">
                            {figures.statuses.has(r.key) ? (
                              <Link href={`/ads/${encodeURIComponent(r.key)}`} className="truncate text-sm font-medium hover:underline">
                                {r.name}
                              </Link>
                            ) : (
                              <span className="truncate text-sm font-medium">{r.name}</span>
                            )}
                            {r.campaignName && <span className="truncate text-xs text-muted-foreground">{r.campaignName}</span>}
                            <span className="text-xs text-text-secondary tabular-nums">{t("ads.figures", { leads: r.leads, spend: money(r.spend) })}</span>
                            {(figures.statuses.has(r.key) || figures.scores.has(r.key)) && (
                              <span className="mt-0.5 flex flex-wrap gap-1.5">
                                {figures.statuses.has(r.key) && <AdStatusBadge status={figures.statuses.get(r.key) ?? null} />}
                                <AdScoreBadges score={figures.scores.get(r.key)} className="contents" />
                              </span>
                            )}
                          </div>
                          <span className="shrink-0 text-sm font-semibold whitespace-nowrap tabular-nums">{t("ads.cpl", { value: money(r.cpl) })}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                ),
              )}
            </div>
          )}
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card id="home-alerts" title={t("alerts.title")} footer={<FooterLink href="/alerts">{t("alerts.all", { count: alerts.count })}</FooterLink>}>
            {alerts.rows.length === 0 ? (
              <p className="flex items-start gap-2 text-sm">
                <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                <span>
                  <span className="font-medium">{t("alerts.ok")}</span> <span className="text-text-secondary">{t("alerts.okBody")}</span>
                </span>
              </p>
            ) : (
              <ul className="grid gap-2">
                {alerts.rows.map((a) => {
                  const f = alertFigures(a, format, (value) => tAlerts("times", { value }));
                  const subject = tAlerts(a.subjectType === "account" ? "scope.account" : "scope.campaign", { name: a.subjectName });
                  return (
                    <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
                      <span className="min-w-0">
                        <span className="font-medium">{tAlerts(`kinds.${a.kind}.name`)}</span>
                        {" · "}
                        {a.accountId ? (
                          <Link href={`/accounts/${a.accountId}`} className="underline underline-offset-2">
                            {subject}
                          </Link>
                        ) : (
                          subject
                        )}
                      </span>
                      <span className="tabular-nums">
                        <span className="font-semibold">{f.value}</span> <span className="text-xs text-text-secondary">/ {f.threshold}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card id="home-sync" title={t("sync.title")} footer={<FooterLink href="/accounts">{ts("empty.action")}</FooterLink>}>
            <ul className="grid gap-2">
              {connections.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">{c.label}</span> <span className="text-xs text-muted-foreground">{t(`sync.kinds.${c.kind}`)}</span>
                  </span>
                  {c.status === "needs_reconnect" ? (
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <Badge variant="danger">{t("sync.needsReconnect")}</Badge>
                      <Link href="/integrations" className="text-sm font-medium underline underline-offset-2">
                        {t("sync.reconnect")}
                      </Link>
                    </span>
                  ) : (
                    <span className="text-xs text-text-secondary">{c.lastSyncedAt ? t("sync.last", { time: format.relativeTime(c.lastSyncedAt, now) }) : t("sync.never")}</span>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
      {invite}
    </div>
  );
}

/** One dashboard card on a dense panel: a heading, an optional line on what it shows, its content and a link onwards. */
function Card({ id, title, intro, footer, children }: { id: string; title: string; intro?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="glass-dense grid content-start gap-3 rounded-lg p-5">
      <div className="grid gap-0.5">
        <h2 id={`${id}-title`} className="text-base font-semibold">
          {title}
        </h2>
        {intro && <p className="text-xs text-text-secondary">{intro}</p>}
      </div>
      {children}
      {footer}
    </section>
  );
}

function FooterLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="inline-flex w-fit items-center gap-1 rounded-md text-sm font-medium text-text-secondary hover:text-foreground">
      {children}
      <ArrowRight aria-hidden className="size-3.5" />
    </Link>
  );
}

import type { NumberFormatOptions } from "next-intl";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "cn";
import { AdImage, AdStatusBadge } from "@/components/ad-parts";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { AnimatedNumber } from "@/components/animated-number";
import { AutoRefresh } from "@/components/auto-refresh";
import { DateField } from "@/components/date-field";
import { DayBars } from "@/components/day-bars";
import { DeltaChange, type DeltaWords } from "@/components/delta-change";
import { EmptyState } from "@/components/empty-state";
import { Figure, FigureRow } from "@/components/figure";
import { Funnel } from "@/components/funnel";
import { LiveFilterForm } from "@/components/live-filter-form";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { PeriodNotes } from "@/components/period-notes";
import { StatusLine } from "@/components/status-line";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { alertFigures } from "@/lib/alert-messages";
import { openAlerts } from "@/lib/alerts";
import { DASHBOARD_PERIODS, dashboardView, syncOverview, teamIsAlone } from "@/lib/dashboard";
import { workerState } from "@/lib/health";
import { slackRefusedAt } from "@/lib/lead-alerts";
import { LEAD_AGES, waitingForContact } from "@/lib/leads";
import { requireMember } from "@/lib/session";
import { daysBetween, type Figures, scopeParam } from "@/lib/stats";
import { smtpStatus } from "@/lib/system-mail";
import { STAGE_TONE, WaitingTime } from "./leads/lead-parts";

type SearchParams = Record<string, string | string[] | undefined>;

const linkClass = "text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";
// A ledger row (#53): the label in the support tier, the number in ink; the whole row is the link.
const rowLink = "-mx-2 flex min-h-9 items-baseline justify-between gap-3 px-2 py-1.5 text-sm text-text-secondary hover:bg-accent hover:text-foreground";
// Group overline (DESIGN.md v3 roles): 12/16·500 secondary, so a group heading never reads like the item under it.
const overline = "text-xs font-medium text-text-secondary";

export default async function HomePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { user } = await requireMember();
  const params = await searchParams;
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);
  const now = new Date();
  const [view, connections, alone, mail, waiting, alerts, worker, slackRefused, t, ts, tl, tAlerts, format] = await Promise.all([
    dashboardView({ scope: one("scope"), period: one("period"), since: one("since"), until: one("until") }, now),
    syncOverview(),
    teamIsAlone(),
    smtpStatus(),
    waitingForContact(user.id, now),
    openAlerts(5),
    workerState(now),
    slackRefusedAt(),
    getTranslations("dashboard"),
    getTranslations("stats"),
    getTranslations("leads"),
    getTranslations("alerts"),
    getFormatter(),
  ]);
  const { scopes, scope, today, key: period, period: dates, rangeInvalid, figures } = view;
  const workerSilent = !worker.up && <StatusLine tone="stale" className="max-w-prose" items={[t("workerSilent", { when: worker.at ? format.relativeTime(worker.at, now) : "none" })]} />;
  // After a webhook is taken back at Slack nothing arrives there any more, and nobody in the channel can tell.
  const slackSilent = slackRefused && (
    <StatusLine
      tone="error"
      className="max-w-prose"
      items={[
        <Link key="slack" href="/settings/leads#slack" className={linkClass}>
          {t("slackSilent", { when: format.relativeTime(slackRefused, now) })}
        </Link>,
      ]}
    />
  );
  // Every reset link goes through this server, so the team sees when it stops and, for a week, when it was changed.
  const mailStopped = mail?.trusted === false;
  const mailIsNew = mail && now.getTime() - mail.updatedAt.getTime() < 7 * 86_400_000;
  const mailLink = (text: string) => (
    <Link href="/integrations#mail" className={linkClass}>
      {text}
    </Link>
  );
  const invite = alone && (
    <Panel variant="plain" aria-label={t("invite.title")} title={t("invite.title")} action={<Link href="/team" className={buttonVariants({ variant: "secondary" })}>{t("invite.action")}</Link>}>
      <p className="max-w-prose text-sm text-text-secondary">{t("invite.body")}</p>
    </Panel>
  );

  // Not set up yet: what is missing and the one step that fixes it.
  const synced = connections.some((c) => c.lastSyncedAt);
  if (!scope || !figures || !synced) {
    const [key, href] = connections.length === 0 ? (["connect", "/integrations"] as const) : !scope ? (["track", "/accounts"] as const) : (["sync", null] as const);
    return (
      <div className="grid gap-10">
        <PageHeader title={t("title")} />
        {workerSilent}
        {slackSilent}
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

  const { current, changes, notes } = figures;
  const currency = scope.kind === "account" ? (scopes.accounts.find((a) => a.id === scope.id)?.currency ?? "") : scope.currency;
  const moneyOptions: NumberFormatOptions = { style: "currency", currency };
  const money = (v: number) => format.number(v, moneyOptions);
  const base = dates.since === today ? t("compare.today") : t("compare.previous", { days: daysBetween(dates.since, dates.until) + 1 });
  const words: DeltaWords = (key, values) => (key === "up" || key === "down" ? t(`delta.${key}`, { value: values?.value ?? "", base }) : t(`delta.${key}`));
  const date = (iso: string) => new Date(`${iso}T00:00:00Z`);
  const rangeOf = (since: string, until: string) =>
    since === until ? format.dateTime(date(since), { dateStyle: "medium", timeZone: "UTC" }) : format.dateTimeRange(date(since), date(until), { dateStyle: "medium", timeZone: "UTC" });
  const range = rangeOf(dates.since, dates.until);
  // Statistics has every preset but today, which it shows as a one-day custom range.
  const statsQuery = new URLSearchParams({ scope: scopeParam(scope) });
  if (period === "today" || period === "custom") {
    statsQuery.set("period", "custom");
    statsQuery.set("since", dates.since);
    statsQuery.set("until", dates.until);
  } else statsQuery.set("period", period);

  const figure = (key: keyof Figures & keyof typeof changes, better: "up" | "down" | null, options?: NumberFormatOptions) => ({ key, value: current[key], change: changes[key], better, options });
  const primary = [figure("spend", null, moneyOptions), figure("leads", "up"), figure("cpl", "down", moneyOptions)];
  // The road after the leads: each stage's count and what one of it cost.
  const road = [
    { count: figure("meetings", "up"), cost: figure("costPerMeeting", "down", moneyOptions) },
    { count: figure("qualified", "up"), cost: figure("costPerQualified", "down", moneyOptions) },
    { count: figure("won", "up"), cost: figure("cac", "down", moneyOptions) },
  ];
  // Revenue and ROAS only mean something once won leads carry values.
  const returns = (current.revenue ?? 0) > 0 || changes.revenue !== null ? [figure("revenue", "up", moneyOptions), figure("roas", "up")] : [];
  const secondary = [...road.flatMap((s) => [s.count, s.cost]), ...returns];
  // With nothing to compare against, one sentence under the figures instead of the same note under each.
  const compared = [...primary, ...secondary].some((x) => typeof x.change === "number");
  const show = (x: ReturnType<typeof figure>, size: "md" | "lg", lead?: ReactNode) => (
    <Figure
      key={x.key}
      size={size}
      label={ts(`tiles.${x.key}`)}
      value={x.value === null ? null : x.key === "roas" ? ts("roasValue", { value: format.number(x.value, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }) : <AnimatedNumber value={x.value} options={x.options} />}
      note={
        (lead || compared) && (
          <>
            {lead && <p>{lead}</p>}
            {compared && <DeltaChange d={x.change} better={x.better} words={words} format={format} />}
          </>
        )
      }
    />
  );

  const lastSync = connections.reduce<Date | null>((latest, c) => (c.lastSyncedAt && (!latest || c.lastSyncedAt > latest) ? c.lastSyncedAt : latest), null);
  const broken = connections.some((c) => c.status === "needs_reconnect");
  const firstAge = LEAD_AGES[0];
  const lastDay = figures.days.length - 1;
  // The chart shows at least 14 days, so it may be of a longer period than the figures above it: then its title says which.
  const shownRange = rangeOf(figures.days[0]?.day ?? dates.since, dates.until);
  const trendTitle = t(shownRange === range ? "trend.title" : "trend.label", { range: shownRange });
  const scopeGroups = [
    { label: ts("filters.currencies"), options: scopes.currencies.map((c) => ({ value: `currency:${c.currency}`, label: ts("filters.allIn", { currency: c.currency }) })) },
    { label: ts("filters.accounts"), options: scopes.accounts.map((a) => ({ value: `account:${a.id}`, label: ts("filters.account", { name: a.name, currency: a.currency }) })) },
  ];

  return (
    <div className="group/live grid gap-10">
      <section aria-label={t("filters.label")} className="grid gap-5">
        <PageHeader
          title={t(`filters.periods.${period}`)}
          description={t("periodLine", { range, compare: base })}
          actions={
            <Link href={`/stats?${statsQuery}`} className={buttonVariants({ variant: "secondary" })}>
              {t("statsLink")}
            </Link>
          }
        />
        <LiveFilterForm aria-label={t("filters.label")} className="flex flex-wrap items-end gap-3">
          <div className="grid w-full max-w-xs min-w-0 gap-1.5 sm:w-72">
            <Label htmlFor="home-scope">{t("filters.scope")}</Label>
            <Select id="home-scope" name="scope" defaultValue={scopeParam(scope)} allValue={scopeParam(scope)} groups={scopeGroups} />
          </div>
          <div className="grid w-44 min-w-0 gap-1.5">
            <Label htmlFor="home-period">{t("filters.periodsLabel")}</Label>
            <Select id="home-period" name="period" defaultValue={period} allValue={period} options={DASHBOARD_PERIODS.map((p) => ({ value: p, label: t(`filters.periods.${p}`) }))} />
          </div>
          {period === "custom" && (
            <>
              <DateField id="home-since" name="since" label={ts("filters.since")} defaultValue={one("since") || dates.since} max={today} invalid={rangeInvalid} describedBy="home-range-help" className="w-44" />
              <DateField id="home-until" name="until" label={ts("filters.until")} defaultValue={one("until") || dates.until} max={today} invalid={rangeInvalid} describedBy="home-range-help" className="w-44" />
            </>
          )}
        </LiveFilterForm>
        {period === "custom" && (
          <p id="home-range-help" className={cn("max-w-prose text-xs", rangeInvalid ? "text-destructive" : "text-muted-foreground")}>
            {rangeInvalid ? t("filters.rangeInvalid") : ts("filters.rangeHelp")}
          </p>
        )}
        {workerSilent}
        {slackSilent}
        <StatusLine
          tone={broken || mailStopped ? "error" : "ok"}
          items={[
            mailStopped ? mailLink(t("mail.unconfirmed")) : mailIsNew && mailLink(t("mail.changed", { host: mail.host, name: mail.updatedBy ?? "—" })),
            broken ? t("sync.needsReconnect") : lastSync && t("sync.last", { time: format.relativeTime(lastSync, now) }),
            t.rich("status.meetings", { count: waiting.meetingsToday, b: (chunks) => <b>{chunks}</b> }),
            t.rich("status.waiting", { count: waiting.ages[firstAge], age: tl(`ages.${firstAge}`), b: (chunks) => <b>{chunks}</b> }),
          ]}
        />
      </section>

      <div className="grid gap-10 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        <section aria-label={t("tiles.title")} className="grid gap-10">
          <div className="grid">
            <FigureRow primary className="grid-cols-2 @min-[28rem]/main:grid-cols-3">{primary.map((x) => show(x, "lg"))}</FigureRow>
            <PeriodNotes {...notes} other={current.otherSpend > 0 ? money(current.otherSpend) : null} />
          </div>
          <div className="grid gap-4">
            <h2 className="text-base font-medium">{t("funnel.title")}</h2>
            {/* The lead journey as a funnel in the stage colours; what one step cost stands beside it, not inside it. */}
            <div className="grid gap-x-10 gap-y-8 @4xl/main:grid-cols-[minmax(0,1fr)_16rem]">
              <Funnel
                label={t("funnel.title")}
                emptyNote={t("funnel.empty")}
                stages={[
                  { key: "leads", label: ts("tiles.leads"), count: current.leads, tone: STAGE_TONE.new },
                  ...road.map((s, i) => ({
                    key: s.count.key,
                    label: ts(`tiles.${s.count.key}`),
                    count: s.count.value ?? 0,
                    tone: [STAGE_TONE.meeting_booked, STAGE_TONE.qualified, STAGE_TONE.won][i],
                    note: compared && <DeltaChange d={s.count.change} better={s.count.better} words={words} format={format} />,
                  })),
                ]}
              />
              <section aria-label={t("funnel.costs")} className="grid content-start gap-3">
                <h3 className="text-xs font-medium text-text-secondary">{t("funnel.costs")}</h3>
                <div className="grid gap-6 @lg/main:grid-cols-3 @4xl/main:grid-cols-1">{road.map((s) => show(s.cost, "md", s.cost.value === null && t("funnel.none")))}</div>
              </section>
            </div>
          </div>
          {returns.length > 0 && <FigureRow>{returns.map((x) => show(x, "md"))}</FigureRow>}
        </section>

        <div className="grid gap-x-8 gap-y-10 @5xl/main:grid-cols-6">
          <div className="grid min-w-0 content-start gap-10 @5xl/main:col-span-4">
            {figures.days.length > 0 && (
              <Panel variant="plain" aria-label={trendTitle} title={trendTitle}>
                <DayBars
                  points={figures.days.map((d) => ({ label: format.dateTime(date(d.day), { day: "numeric", month: "short", timeZone: "UTC" }), value: d.spend }))}
                  label={t("trend.label", { range: shownRange })}
                  currency={currency}
                  todayIndex={figures.days[lastDay]?.day === today ? lastDay : undefined}
                />
              </Panel>
            )}

            <Panel variant="plain" aria-label={t("ads.title")} title={t("ads.title")} description={t("ads.rule", { multiple: format.number(figures.rules.minSpendMultiple), leads: figures.rules.minLeads })}>
              {figures.top.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("ads.empty")}</p>
              ) : (
                <div className="grid gap-8 @3xl/main:grid-cols-2">
                  {(["top", "bottom"] as const).map((side) =>
                    figures[side].length === 0 ? null : (
                      <div key={side} className="grid content-start gap-2">
                        <h3 id={`home-ads-${side}`} className="text-xs text-muted-foreground">
                          {t(`ads.${side}`)}
                        </h3>
                        <ol aria-labelledby={`home-ads-${side}`} className="grid gap-4">
                          {figures[side].map((r) => (
                            <li key={r.key} className="flex min-w-0 items-start gap-3">
                              <AdImage small adId={r.key} image={r.hasThumbnail ? "thumbnail" : null} alt={ts("breakdown.thumbAlt", { name: r.name })} className="size-10 shrink-0 rounded-xs shadow-[inset_0_0_0_1px_var(--border)]" />
                              <div className="grid min-w-0 flex-1 gap-0.5">
                                {figures.statuses.has(r.key) ? (
                                  <Link href={`/ads/${encodeURIComponent(r.key)}`} className="truncate text-sm font-medium underline-offset-4 hover:underline">
                                    {r.name}
                                  </Link>
                                ) : (
                                  <span className="truncate text-sm font-medium">{r.name}</span>
                                )}
                                {r.campaignName && <span className="truncate text-xs text-muted-foreground">{r.campaignName}</span>}
                                <span className="text-xs text-text-secondary tabular-nums">{t("ads.figures", { leads: r.leads, spend: money(r.spend) })}</span>
                                {(figures.statuses.has(r.key) || figures.scores.has(r.key)) && (
                                  <span className="mt-1 flex flex-wrap gap-1.5">
                                    {figures.statuses.has(r.key) && <AdStatusBadge status={figures.statuses.get(r.key) ?? null} />}
                                    <AdScoreBadges score={figures.scores.get(r.key)} className="contents" />
                                  </span>
                                )}
                              </div>
                              <span className="figure shrink-0 text-sm whitespace-nowrap">{t("ads.cpl", { value: money(r.cpl) })}</span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    ),
                  )}
                </div>
              )}
            </Panel>
          </div>

          <div className="grid min-w-0 content-start gap-10 @5xl/main:col-span-2">
            <Panel
              variant="plain"
              aria-label={t("waiting.title")}
              title={t("waiting.title")}
              action={
                <Link href="/leads?view=uncontacted" className={linkClass}>
                  {t("waiting.all")}
                </Link>
              }
              bodyClassName="grid gap-6"
            >
              <ul aria-label={t("waiting.agesLabel")} className="grid grid-cols-3 gap-2">
                {LEAD_AGES.map((age) => (
                  <li key={age}>
                    <Link href={`/leads?view=uncontacted&age=${age}`} className="-mx-2 grid gap-0.5 px-2 py-1.5 hover:bg-accent">
                      <span className={cn("figure text-2xl", age === "24h" && waiting.ages[age] > 0 && "text-destructive")}>
                        {format.number(waiting.ages[age])}
                        <span className="sr-only"> {t("waiting.leads", { count: waiting.ages[age] })}</span>
                      </span>
                      <span className="text-xs whitespace-nowrap text-text-secondary">{tl(`ages.${age}`)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="grid">
                <Link href="/leads?view=today&owner=mine" className={rowLink}>
                  <span>{t("waiting.followUps")}</span>
                  <span className={cn("figure text-base text-foreground", waiting.overdueFollowUps > 0 && "text-destructive")}>{format.number(waiting.overdueFollowUps)}</span>
                </Link>
                <Link href="/leads?view=meetings&when=upcoming" className={rowLink}>
                  <span>{t("waiting.meetingsToday")}</span>
                  <span className="figure text-base text-foreground">{format.number(waiting.meetingsToday)}</span>
                </Link>
              </div>
              {waiting.meetingsToday > 0 && (
                <div className="grid gap-2">
                  <h3 className={overline}>{t("waiting.nextMeetings")}</h3>
                  {waiting.nextMeetings.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("waiting.noMeetings")}</p>
                  ) : (
                    <ol className="grid gap-1.5">
                      {waiting.nextMeetings.map((m) => (
                        // Time first: the list is read by when, then who.
                        <li key={m.id} className="grid grid-cols-[3.25rem_minmax(0,1fr)] items-baseline gap-3 text-sm">
                          {m.meetingAt && (
                            <time dateTime={m.meetingAt.toISOString()} className="tabular-nums">
                              {format.dateTime(m.meetingAt, { timeStyle: "short" })}
                            </time>
                          )}
                          <Link href={`/leads/${m.id}`} className="col-start-2 grid min-w-0 underline-offset-4 hover:underline">
                            <span className="truncate">{m.firstName ?? m.formName ?? t("waiting.noForm")}</span>
                            {m.firstName && <span className="truncate text-xs text-text-secondary">{m.formName ?? t("waiting.noForm")}</span>}
                          </Link>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
              {/* Nobody waiting: the counts above already say so (0, 0, 0); no second empty sentence (#53). */}
              {waiting.oldest.length > 0 && (
                <div className="grid gap-2">
                  <h3 className={overline}>{t("waiting.oldest")}</h3>
                  <ol className="grid gap-1.5">
                    {waiting.oldest.map((l) => (
                      <li key={l.id} className="flex items-center justify-between gap-3 text-sm">
                        <Link href={`/leads/${l.id}`} className="grid min-w-0 underline-offset-4 hover:underline">
                          <span className="truncate">{l.firstName ?? l.formName ?? t("waiting.noForm")}</span>
                          {l.firstName && <span className="truncate text-xs text-text-secondary">{l.formName ?? t("waiting.noForm")}</span>}
                        </Link>
                        {/* How long the person waits, as a badge: past a day it is a warning. */}
                        <Badge variant={now.getTime() - l.createdTime.getTime() > 86_400_000 ? "warning" : "neutral"} className="shrink-0 tabular-nums">
                          <WaitingTime since={l.createdTime} now={now} />
                        </Badge>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </Panel>

            <Panel
              variant="plain"
              aria-label={t("alerts.title")}
              title={t("alerts.title")}
              action={
                <Link href="/alerts" className={linkClass}>
                  {t("alerts.all", { count: alerts.count })}
                </Link>
              }
            >
              {alerts.rows.length === 0 ? (
                <p className="text-sm">
                  <span className="font-medium">{t("alerts.ok")}</span> <span className="text-text-secondary">{t("alerts.okBody")}</span>
                </p>
              ) : (
                <ul className="grid gap-3">
                  {alerts.rows.map((a) => {
                    const f = alertFigures(a, format, (value) => tAlerts("times", { value }));
                    const subject = tAlerts(a.subjectType === "account" ? "scope.account" : "scope.campaign", { name: a.subjectName });
                    return (
                      <li key={a.id} className="flex items-baseline justify-between gap-3 text-sm">
                        <span className="grid min-w-0">
                          <span className="font-medium">{tAlerts(`kinds.${a.kind}.name`)}</span>
                          {a.accountId ? (
                            <Link href={`/accounts/${a.accountId}`} className="truncate text-xs text-text-secondary underline underline-offset-2 hover:text-foreground">
                              {subject}
                            </Link>
                          ) : (
                            <span className="truncate text-xs text-text-secondary">{subject}</span>
                          )}
                        </span>
                        <span className="shrink-0 whitespace-nowrap tabular-nums">
                          <span className="font-medium text-destructive">{f.value}</span> <span className="text-xs text-text-secondary">/ {f.threshold}</span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>

            <Panel
              variant="plain"
              aria-label={t("sync.title")}
              title={t("sync.title")}
              action={
                <Link href="/accounts" className={linkClass}>
                  {ts("empty.action")}
                </Link>
              }
            >
              <ul className="grid gap-3">
                {connections.map((c) => (
                  <li key={c.id} className="grid gap-0.5 text-sm">
                    <span className="flex min-w-0 items-baseline justify-between gap-3">
                      <span className="truncate font-medium">{c.label}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{t(`sync.kinds.${c.kind}`)}</span>
                    </span>
                    {c.status === "needs_reconnect" ? (
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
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
            </Panel>
          </div>
        </div>
      </div>
      {invite}
    </div>
  );
}

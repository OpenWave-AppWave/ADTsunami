import { withoutQueryValues } from "@/lib/db";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { DateField } from "@/components/date-field";
import { EmptyState } from "@/components/empty-state";
import { FilterBar } from "@/components/filter-bar";
import { FilterMore } from "@/components/filter-more";
import { LiveFilterForm } from "@/components/live-filter-form";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";
import { SegmentedControl } from "@/components/segmented-control";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LEAD_STAGES } from "@/db/schema";
import { refusedForGood, sendStates } from "@/lib/connect/records";
import { hydrophone, MAX_SENT_AT_ONCE } from "@/lib/connect/send";
import { connectionStatus } from "@/lib/connections";
import { AutoRefresh } from "@/components/auto-refresh";
import { LEAD_AGES, LEAD_VIEWS, leadOwners, LEADS_PAGE_SIZE, listLeads, MEETING_TIMES, meetingOutcomeDue, parseLeadFilters } from "@/lib/leads";
import { requireMember } from "@/lib/session";
import { CountingRowButton, NotCountedBadge } from "./counting";
import { leadFilterOptions } from "./filter-options";
import { LeadName, LeadThumb, StageBadge, WaitingTime } from "./lead-parts";
import { LeadSelection, SelectLead } from "./send-leads";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("leads"))("title") };
}

/** Query names shared by the list and the export (`parseLeadFilters`); `page` only pages the list. */
const FILTER_KEYS = ["view", "age", "when", "stage", "owner", "adAccount", "campaign", "from", "to", "q"] as const;
// Kept when the filter form changes or is cleared: the quick view, its age or meeting time filter and the stage tab.
const KEPT = ["view", "age", "when", "stage"];
/** The filters the form sets, in the form's order: each applied one becomes a chip under it. */
const FORM_KEYS = ["q", "owner", "adAccount", "campaign", "from", "to"] as const;

type SearchParams = Record<string, string | string[] | undefined>;

export default async function LeadsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { user } = await requireMember();
  const params = await searchParams;
  const one = (key: string) => {
    const value = params[key];
    return (Array.isArray(value) ? value[0] : value) ?? "";
  };
  const now = new Date();
  const filters = parseLeadFilters(params, user.id, now);
  // A safe page number: anything else would fail the query and log its parameters (search text).
  const page = Math.min(Math.max(1, Math.floor(Number(one("page"))) || 1), 100_000);
  const [{ rows, total, counts, views }, owners, options, connections, crm, t, format] = await Promise.all([
    withoutQueryValues(listLeads(filters, page)),
    leadOwners(),
    withoutQueryValues(leadFilterOptions()),
    connectionStatus(),
    hydrophone(),
    getTranslations("leads"),
    getFormatter(),
  ]);

  const sends: Awaited<ReturnType<typeof sendStates>> = crm ? await sendStates(rows.map((r) => r.id)) : new Map();

  // Only valid filters travel on: tabs, pages and the export link keep what the list actually applied.
  const query = new URLSearchParams();
  for (const key of FILTER_KEYS) if (one(key)) query.set(key, one(key));
  if (filters.stage === undefined) query.delete("stage");
  if (filters.view === undefined) query.delete("view");
  if (filters.view !== "uncontacted" || !filters.waitingBefore) query.delete("age");
  if (!filters.meetingTime) query.delete("when");
  const href = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(change)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    return next.size ? `/leads?${next}` : "/leads";
  };
  const exportQuery = new URLSearchParams(query);
  const filtered = FILTER_KEYS.some((key) => !KEPT.includes(key) && query.has(key));
  const clearHref = href(Object.fromEntries(FILTER_KEYS.filter((k) => !KEPT.includes(k)).map((k) => [k, null])));
  const view = filters.view ?? "all";
  const all = Object.values(counts).reduce((a, b) => a + b, 0);
  const pages = Math.max(1, Math.ceil(total / LEADS_PAGE_SIZE));

  if (views.all === 0 && !filtered) {
    return (
      <div className="grid gap-5">
        <PageHeader title={t("title")} description={t("description")} />
        {connections.length === 0 ? (
          <EmptyState
            title={t("empty.connectTitle")}
            description={t("empty.connectBody")}
            action={
              <Link href="/integrations" className={buttonVariants()}>
                {t("empty.connectAction")}
              </Link>
            }
          />
        ) : (
          <EmptyState title={t("empty.noneTitle")} description={t("empty.noneBody")} />
        )}
      </div>
    );
  }

  const owner = one("owner");
  const ownerName = (id: string) => (id === "mine" ? t("filters.mine") : id === "nobody" ? t("filters.nobody") : (owners.find((o) => o.id === id)?.name ?? id));
  const day = (iso: string) => {
    const date = new Date(`${iso}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? iso : format.dateTime(date, { dateStyle: "medium", timeZone: "UTC" });
  };
  // The search stays visible in its own field, so only the filters folded behind "Filters" repeat as chips.
  const CHIP_KEYS = FORM_KEYS.filter((key) => key !== "q");
  const chipValue: Record<(typeof CHIP_KEYS)[number], (v: string) => string> = {
    owner: ownerName,
    adAccount: (v) => options.accounts.find((a) => a.id === v)?.name ?? v,
    campaign: (v) => options.campaigns.find((c) => c.id === v)?.name ?? v,
    from: day,
    to: day,
  };
  const chipLabel = { owner: "owner", adAccount: "adAccount", campaign: "campaign", from: "from", to: "to" } as const;
  const chips = CHIP_KEYS.filter((key) => query.has(key)).map((key) => ({
    key,
    // Campaign names can run long: the chip stays one line; the control above shows the whole value.
    label: <span className="max-w-64 truncate">{t("filters.chip", { filter: t(`filters.${chipLabel[key]}`), value: chipValue[key](query.get(key) ?? "") })}</span>,
    removeHref: href({ [key]: null, page: null }),
    removeLabel: t(`filters.${chipLabel[key]}`),
  }));
  const ageValue = !one("age") ? "any" : filters.waitingBefore ? one("age") : "";

  return (
    <div className="group/live grid grid-cols-1 gap-5">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <a href={exportQuery.size ? `/api/leads/export?${exportQuery}` : "/api/leads/export"} download className={buttonVariants({ variant: "secondary" })}>
            {t("export")}
          </a>
        }
      />

      <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
        {/* The counts stay in each view's accessible name, with their unit for screen readers (WCAG 2.5.3). */}
        <SegmentedControl
          label={t("viewsLabel")}
          // The component fades its counts below the contrast small text needs.
          className="[&_span]:opacity-100"
          value={view}
          items={LEAD_VIEWS.map((v) => ({
            value: v,
            label: t(`views.${v}`),
            href: href({ view: v === "all" ? null : v, age: null, when: null, page: null }),
            count: views[v],
            unit: t("tabCountUnit", { count: views[v] }),
          }))}
        />
        {view === "uncontacted" && (
          <div className="flex max-w-full min-w-0 items-center gap-2">
            <span aria-hidden className="shrink-0 text-xs text-muted-foreground">
              {t("agesLabel")}
            </span>
            <SegmentedControl
              label={t("agesLabel")}
              value={ageValue}
              items={(["any", ...LEAD_AGES] as const).map((age) => ({ value: age, label: t(`ages.${age}`), href: href({ age: age === "any" ? null : age, page: null }) }))}
            />
          </div>
        )}
        {view === "meetings" && (
          <SegmentedControl
            label={t("meetingTimes.label")}
            value={filters.meetingTime ?? "any"}
            items={(["any", ...MEETING_TIMES] as const).map((when) => ({ value: when, label: t(`meetingTimes.${when}`), href: href({ when: when === "any" ? null : when, page: null }) }))}
          />
        )}
      </div>

      <SectionTabs
        label={t("stagesLabel")}
        current={href({ stage: filters.stage ?? null, page: null })}
        tabs={[{ stage: null, label: t("all"), count: all }, ...LEAD_STAGES.map((s) => ({ stage: s, label: t(`stages.${s}`), count: counts[s] }))].map((tab) => ({
          href: href({ stage: tab.stage, page: null }),
          label: tab.label,
          count: tab.count,
        }))}
      />

      <FilterBar chips={chips} clearHref={clearHref}>
        <LiveFilterForm keep={KEPT} aria-label={t("filters.label")} className="flex flex-wrap items-end gap-3">
          {/* An input draws 4 px inside its hit area: pulled in, it lines up with the selects beside it. */}
          <div className="-mb-1 grid min-w-0 flex-1 basis-40 gap-0.5 @md/main:w-64 @md/main:flex-none">
            <Label htmlFor="leads-q">{t("filters.search")}</Label>
            <Input id="leads-q" type="search" name="q" defaultValue={one("q")} maxLength={200} aria-describedby="leads-q-help" />
            <span id="leads-q-help" className="sr-only">
              {t("filters.searchHelp")}
            </span>
          </div>
          {/* On a phone the rest folds behind "Filtry (n)", so the list starts on the first screen. */}
          <FilterMore active={[owner, one("adAccount"), one("campaign"), one("from"), one("to")].filter(Boolean).length}>
          <div className="grid w-full min-w-0 gap-1.5 @md/main:w-48">
            <Label htmlFor="leads-owner">{t("filters.owner")}</Label>
            <Select
              id="leads-owner"
              name="owner"
              defaultValue={owner}
              markActive
              groups={[
                {
                  options: [
                    { value: "", label: t("filters.anyOwner") },
                    { value: "mine", label: t("filters.mine") },
                    { value: "nobody", label: t("filters.nobody") },
                  ],
                },
                ...(owners.length ? [{ label: t("filters.members"), options: owners.map((o) => ({ value: o.id, label: o.name })) }] : []),
              ]}
            />
          </div>
          <div className="grid w-full min-w-0 gap-1.5 @md/main:w-60">
            <Label htmlFor="leads-account">{t("filters.adAccount")}</Label>
            <Combobox
              id="leads-account"
              name="adAccount"
              defaultValue={one("adAccount")}
              markActive
              options={[{ value: "", label: t("filters.anyAdAccount") }, ...options.accounts.map((a) => ({ value: a.id, label: a.name }))]}
            />
          </div>
          <div className="grid w-full min-w-0 gap-1.5 @md/main:w-60">
            <Label htmlFor="leads-campaign">{t("filters.campaign")}</Label>
            <Combobox
              id="leads-campaign"
              name="campaign"
              defaultValue={one("campaign")}
              markActive
              options={[{ value: "", label: t("filters.anyCampaign") }, ...options.campaigns.map((c) => ({ value: c.id, label: c.name ?? c.id }))]}
            />
          </div>
          <DateField id="leads-from" name="from" label={t("filters.from")} defaultValue={one("from")} className="w-full @md/main:w-56" />
          <DateField id="leads-to" name="to" label={t("filters.to")} defaultValue={one("to")} className="w-full @md/main:w-56" />
          </FilterMore>
        </LiveFilterForm>
      </FilterBar>

      <section aria-labelledby="leads-title" className="grid min-w-0 gap-3 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        <h2 id="leads-title" className="sr-only">
          {t("table.label")}
        </h2>
        {rows.length === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            className="px-0"
            title={t("empty.noMatchTitle")}
            description={t("empty.noMatchBody")}
            action={
              filtered && (
                <Link href={clearHref} scroll={false} className={buttonVariants({ variant: "secondary" })}>
                  {t("filters.clear")}
                </Link>
              )
            }
          />
        ) : (
          <LeadSelection key={query.toString() + page} max={MAX_SENT_AT_ONCE}>
          {[...sends.values()].some((s) => s.state === "sending") && <AutoRefresh everyMs={3000} />}
          <Table containerClassName="max-h-[75dvh]" aria-label={t("table.label")}>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <span className="sr-only">{t("send.selectColumn")}</span>
                </TableHead>
                <TableHead className="hidden w-14 @md:table-cell">
                  <span className="sr-only">{t("table.thumbnail")}</span>
                </TableHead>
                <TableHead>{t("table.name")}</TableHead>
                <TableHead className="hidden @xl:table-cell">{t("table.contact")}</TableHead>
                <TableHead className="hidden @4xl:table-cell">{t("table.source")}</TableHead>
                <TableHead>{t("table.stage")}</TableHead>
                <TableHead className="hidden @5xl:table-cell">{t("table.crm")}</TableHead>
                <TableHead className="hidden @3xl:table-cell">{t("table.owner")}</TableHead>
                <TableHead className="hidden @2xl:table-cell">{t("table.created")}</TableHead>
                <TableHead className="hidden w-12 @2xl:table-cell">
                  <span className="sr-only">{t("counting.title")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} className="relative">
                  <TableCell className="w-10">
                    <SelectLead
                      id={row.id}
                      name={row.fullName ?? row.email ?? t("send.noName")}
                      excluded={row.excludedAt !== null}
                      sendable={crm !== null && !row.erased && !refusedForGood(sends.get(row.id)) && sends.get(row.id)?.state !== "sent" && sends.get(row.id)?.state !== "sending"}
                    />
                  </TableCell>
                  <TableCell className="hidden w-14 min-w-14 @md:table-cell">
                    <LeadThumb adId={row.adId} adName={row.adName} hasThumbnail={row.hasThumbnail} organic={row.organic} size={40} />
                  </TableCell>
                  <TableCell>
                    {/* The link covers the whole row; the row's controls stand above it. */}
                    <Link
                      href={`/leads/${row.id}`}
                      className={cn(
                        "block max-w-[min(9rem,100cqw_-_12rem)] truncate font-medium underline-offset-4 after:absolute after:inset-0 hover:underline",
                        (row.erased || row.excludedAt || (!row.fullName && row.contentMissing)) && "font-normal text-text-secondary",
                      )}
                    >
                      <LeadName lead={row} />
                    </Link>
                    {/* Width caps sit inside the cell (a <td>'s max-width is undefined in CSS); cqw: on a phone the name gets what the stage column leaves. */}
                    {row.formName && <div className="max-w-[min(9rem,100cqw_-_12rem)] truncate text-xs text-muted-foreground">{row.formName}</div>}
                  </TableCell>
                  <TableCell className="hidden text-text-secondary @xl:table-cell">
                    {row.email || row.phone ? (
                      <>
                        {row.email && <div className="max-w-36 truncate">{row.email}</div>}
                        {row.phone && <div className="max-w-36 truncate text-xs text-muted-foreground">{row.phone}</div>}
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden @4xl:table-cell">
                    {row.organic ? (
                      <span className="text-text-secondary">{t("organic")}</span>
                    ) : (
                      <>
                        <div className="max-w-36 truncate">{row.campaignName ?? row.campaignId ?? "—"}</div>
                        <div className="max-w-36 truncate text-xs text-muted-foreground">{row.adName ?? row.adId}</div>
                      </>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="grid justify-items-start gap-1">
                      <StageBadge stage={row.stage} />
                      {row.excludedAt && <NotCountedBadge />}
                      {row.stage === "new" && !row.firstContactAt && !row.erased && !row.excludedAt && (
                        <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                          <WaitingTime since={row.createdTime} now={now} />
                        </span>
                      )}
                      {row.meetingAt && (view === "meetings" || row.stage === "meeting_booked") && (
                        <time dateTime={row.meetingAt.toISOString()} className="text-xs whitespace-nowrap text-text-secondary tabular-nums">
                          {t("meetingAt", { time: format.dateTime(row.meetingAt, { dateStyle: "medium", timeStyle: "short" }) })}
                        </time>
                      )}
                      {sends.get(row.id)?.state === "sending" && <Badge variant="neutral">{t("send.sending")}</Badge>}
                      {sends.get(row.id)?.state === "failed" && <Badge variant="warning">{t("send.failed")}</Badge>}
                      {sends.get(row.id)?.state !== "sent" && meetingOutcomeDue(row, now) && <Badge variant="warning">{t("meetingOutcome")}</Badge>}
                      {row.followUpAt && !row.excludedAt &&
                        (row.followUpAt <= now ? (
                          <Badge variant="warning">{t("followUpOverdue")}</Badge>
                        ) : (
                          filters.followUpBefore &&
                          row.followUpAt < filters.followUpBefore && (
                            <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{t("followUpToday", { time: format.dateTime(row.followUpAt, { timeStyle: "short" }) })}</span>
                          )
                        ))}
                      {row.value !== null && row.currency && (
                        <span className="text-xs whitespace-nowrap text-text-secondary tabular-nums">{format.number(Number(row.value), { style: "currency", currency: row.currency })}</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="hidden @5xl:table-cell">
                    {row.inCrm ? (
                      <Badge variant="success">{t("inCrm")}</Badge>
                    ) : (
                      <span className="text-muted-foreground">
                        <span aria-hidden>—</span>
                        <span className="sr-only">{t("notInCrm")}</span>
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="hidden @3xl:table-cell">
                    <div className="max-w-36 truncate">{row.ownerName ?? <span className="text-muted-foreground">{t("nobody")}</span>}</div>
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap text-text-secondary @2xl:table-cell">
                    <time dateTime={row.createdTime.toISOString()}>{format.relativeTime(row.createdTime, now)}</time>
                  </TableCell>
                  <TableCell className="hidden w-12 @2xl:table-cell">
                    <CountingRowButton id={row.id} name={row.fullName ?? row.email ?? t("send.noName")} excluded={row.excludedAt !== null} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </LeadSelection>
        )}

        <nav aria-label={t("pagination.label")} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm text-text-secondary">
          <p className="flex flex-wrap gap-x-4 tabular-nums">
            <span>{t("pagination.total", { count: total })}</span>
            {pages > 1 && <span>{t("pagination.status", { page: Math.min(page, pages), pages })}</span>}
          </p>
          {pages > 1 && (
            <div className="flex gap-2">
              {page > 1 ? (
                <Link href={href({ page: Math.min(page - 1, pages) === 1 ? null : String(Math.min(page - 1, pages)) })} rel="prev" className={buttonVariants({ variant: "secondary", size: "sm" })}>
                  {t("pagination.previous")}
                </Link>
              ) : (
                <Button type="button" variant="secondary" size="sm" disabled>
                  {t("pagination.previous")}
                </Button>
              )}
              {page < pages ? (
                <Link href={href({ page: String(page + 1) })} rel="next" className={buttonVariants({ variant: "secondary", size: "sm" })}>
                  {t("pagination.next")}
                </Link>
              ) : (
                <Button type="button" variant="secondary" size="sm" disabled>
                  {t("pagination.next")}
                </Button>
              )}
            </div>
          )}
        </nav>
      </section>
    </div>
  );
}

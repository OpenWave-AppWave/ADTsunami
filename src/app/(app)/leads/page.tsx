import { withoutQueryValues } from "@/lib/db";
import { Download } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LEAD_STAGES } from "@/db/schema";
import { connectionStatus } from "@/lib/connections";
import { LEAD_AGES, LEAD_VIEWS, leadOwners, LEADS_PAGE_SIZE, listLeads, MEETING_TIMES, meetingOutcomeDue, parseLeadFilters } from "@/lib/leads";
import { requireMember } from "@/lib/session";
import { leadFilterOptions } from "./filter-options";
import { LeadName, LeadThumb, StageBadge, WaitingTime } from "./lead-parts";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("leads"))("title") };
}

/** Query names shared by the list and the export (`parseLeadFilters`); `page` only pages the list. */
const FILTER_KEYS = ["view", "age", "when", "stage", "owner", "adAccount", "campaign", "from", "to", "q"] as const;
// Kept when the filter form changes or is cleared: the quick view, its age or meeting time filter and the stage tab.
const KEPT = ["view", "age", "when", "stage"];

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
  const [{ rows, total, counts, views }, owners, options, connections, t, format] = await Promise.all([
    withoutQueryValues(listLeads(filters, page)),
    leadOwners(),
    withoutQueryValues(leadFilterOptions()),
    connectionStatus(),
    getTranslations("leads"),
    getFormatter(),
  ]);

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
  const view = filters.view ?? "all";
  const all = Object.values(counts).reduce((a, b) => a + b, 0);
  const pages = Math.max(1, Math.ceil(total / LEADS_PAGE_SIZE));

  if (views.all === 0 && !filtered) {
    return (
      <div className="grid gap-6">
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

  const tabs = [{ stage: null, label: t("all"), count: all }, ...LEAD_STAGES.map((s) => ({ stage: s, label: t(`stages.${s}`), count: counts[s] }))];
  const owner = one("owner");

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <a href={exportQuery.size ? `/api/leads/export?${exportQuery}` : "/api/leads/export"} download className={buttonVariants({ variant: "secondary" })}>
            <Download aria-hidden />
            {t("export")}
          </a>
        }
      />

      <nav aria-label={t("viewsLabel")} className="grid grid-cols-1 gap-3">
        {/* Inline-size containment would collapse a fit-content box, so the scroll box wraps the pill row. */}
        <div className="overflow-x-auto contain-inline-size">
        <ul className="flex w-fit flex-nowrap gap-1 rounded-lg bg-muted p-1">
          {LEAD_VIEWS.map((v) => (
            <li key={v} className="shrink-0">
              <Link
                href={href({ view: v === "all" ? null : v, age: null, when: null, page: null })}
                aria-current={view === v ? "page" : undefined}
                className={cn(
                  "relative inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset font-medium text-text-secondary hover:text-foreground",
                  view === v && "bg-background text-foreground shadow-sm",
                )}
              >
                {t(`views.${v}`)}
                <span className="rounded-full bg-background/60 px-1.5 text-xs tabular-nums">
                  {format.number(views[v])}
                  <span className="sr-only"> {t("tabCountUnit", { count: views[v] })}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        </div>
        {view === "uncontacted" && (
          <ul aria-label={t("agesLabel")} className="flex flex-wrap items-center gap-1">
            {([null, ...LEAD_AGES] as const).map((age) => {
              const active = (one("age") || null) === age && (age === null || Boolean(filters.waitingBefore));
              return (
                <li key={age ?? "any"}>
                  <Link
                    href={href({ age, page: null })}
                    aria-current={active ? "page" : undefined}
                    className={cn(buttonVariants({ variant: active ? "secondary" : "ghost", size: "sm" }), active && "text-foreground")}
                  >
                    {t(`ages.${age ?? "any"}`)}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {view === "meetings" && (
          <ul aria-label={t("meetingTimes.label")} className="flex flex-wrap items-center gap-1">
            {([null, ...MEETING_TIMES] as const).map((when) => {
              const active = (filters.meetingTime ?? null) === when;
              return (
                <li key={when ?? "any"}>
                  <Link
                    href={href({ when, page: null })}
                    aria-current={active ? "page" : undefined}
                    className={cn(buttonVariants({ variant: active ? "secondary" : "ghost", size: "sm" }), active && "text-foreground")}
                  >
                    {t(`meetingTimes.${when ?? "any"}`)}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </nav>

      <nav aria-label={t("stagesLabel")}>
        <ul className="flex flex-nowrap gap-1 overflow-x-auto border-b border-border contain-inline-size">
          {tabs.map((tab) => {
            const active = (filters.stage ?? null) === tab.stage;
            return (
              <li key={tab.stage ?? "all"} className="shrink-0">
                <Link
                  href={href({ stage: tab.stage, page: null })}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative -mb-px inline-flex h-9 items-center gap-1.5 border-b-2 border-transparent px-3 text-sm font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset text-text-secondary hover:text-foreground",
                    active && "border-brand-ink text-foreground",
                  )}
                >
                  {tab.label}
                  {/* The visible label and count stay in the accessible name (WCAG 2.5.3); the unit is for screen readers. */}
                  <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-text-secondary">
                    {format.number(tab.count)}
                    <span className="sr-only"> {t("tabCountUnit", { count: tab.count })}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <section aria-labelledby="leads-title" className="group/live glass-dense grid grid-cols-1 gap-4 rounded-lg p-5">
        <h2 id="leads-title" className="sr-only">
          {t("table.label")}
        </h2>
        <LiveFilterForm keep={KEPT} aria-label={t("filters.label")} className="grid items-end gap-3 @md/main:grid-cols-2 @3xl/main:grid-cols-3 @5xl/main:grid-cols-[minmax(12rem,1.5fr)_repeat(3,minmax(0,1fr))_minmax(9rem,auto)_minmax(9rem,auto)] *:min-w-0">
          <div className="grid gap-1.5">
            <Label htmlFor="leads-q">{t("filters.search")}</Label>
            <Input id="leads-q" type="search" name="q" defaultValue={one("q")} maxLength={200} aria-describedby="leads-q-help" />
            <span id="leads-q-help" className="sr-only">
              {t("filters.searchHelp")}
            </span>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="leads-owner">{t("filters.owner")}</Label>
            <NativeSelect id="leads-owner" name="owner" defaultValue={owner} className={cn(owner && "border-brand-ink")}>
              <option value="">{t("filters.anyOwner")}</option>
              <option value="mine">{t("filters.mine")}</option>
              <option value="nobody">{t("filters.nobody")}</option>
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="leads-account">{t("filters.adAccount")}</Label>
            <NativeSelect id="leads-account" name="adAccount" defaultValue={one("adAccount")} className={cn(one("adAccount") && "border-brand-ink")}>
              <option value="">{t("filters.anyAdAccount")}</option>
              {options.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="leads-campaign">{t("filters.campaign")}</Label>
            <NativeSelect id="leads-campaign" name="campaign" defaultValue={one("campaign")} className={cn(one("campaign") && "border-brand-ink")}>
              <option value="">{t("filters.anyCampaign")}</option>
              {options.campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name ?? c.id}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="leads-from">{t("filters.from")}</Label>
            <Input id="leads-from" type="date" name="from" defaultValue={one("from")} className={cn(one("from") && "border-brand-ink")} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="leads-to">{t("filters.to")}</Label>
            <Input id="leads-to" type="date" name="to" defaultValue={one("to")} className={cn(one("to") && "border-brand-ink")} />
          </div>
        </LiveFilterForm>
        {filtered && (
          <div>
            <Link href={href(Object.fromEntries(FILTER_KEYS.filter((k) => !KEPT.includes(k)).map((k) => [k, null])))} className={buttonVariants({ variant: "ghost", size: "sm" })}>
              {t("filters.clear")}
            </Link>
          </div>
        )}

        <div className="min-w-0 transition-opacity group-has-[[data-pending]]/live:opacity-60">
          {rows.length === 0 ? (
            <EmptyState compact headingLevel={3} title={t("empty.noMatchTitle")} description={t("empty.noMatchBody")} />
          ) : (
            <Table containerClassName="max-h-[75dvh]" aria-label={t("table.label")}>
              <TableHeader>
                <TableRow>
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
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id} className="relative">
                    <TableCell className="hidden w-14 min-w-14 @md:table-cell">
                      <LeadThumb adId={row.adId} adName={row.adName} hasThumbnail={row.hasThumbnail} organic={row.organic} size={40} />
                    </TableCell>
                    <TableCell>
                      {/* The link covers the whole row; the row's other cells hold no controls. */}
                      <Link
                        href={`/leads/${row.id}`}
                        className={cn("block max-w-[min(9rem,100cqw_-_12rem)] truncate font-medium after:absolute after:inset-0 hover:underline", (row.erased || (!row.fullName && row.contentMissing)) && "text-text-secondary italic")}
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
                        "—"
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
                      <div className="grid justify-items-start gap-0.5">
                        <StageBadge stage={row.stage} />
                        {row.stage === "new" && !row.firstContactAt && !row.erased && <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums"><WaitingTime since={row.createdTime} now={now} /></span>}
                        {row.meetingAt && (view === "meetings" || row.stage === "meeting_booked") && (
                          <time dateTime={row.meetingAt.toISOString()} className="text-xs whitespace-nowrap text-text-secondary">
                            {t("meetingAt", { time: format.dateTime(row.meetingAt, { dateStyle: "medium", timeStyle: "short" }) })}
                          </time>
                        )}
                        {meetingOutcomeDue(row, now) && <Badge variant="warning">{t("meetingOutcome")}</Badge>}
                        {row.followUpAt &&
                          (row.followUpAt <= now ? (
                            <Badge variant="warning">{t("followUpOverdue")}</Badge>
                          ) : (
                            filters.followUpBefore &&
                            row.followUpAt < filters.followUpBefore && (
                              <span className="text-xs whitespace-nowrap text-muted-foreground">{t("followUpToday", { time: format.dateTime(row.followUpAt, { timeStyle: "short" }) })}</span>
                            )
                          ))}
                        {row.value !== null && row.currency && (
                          <span className="text-xs text-muted-foreground tabular-nums">{format.number(Number(row.value), { style: "currency", currency: row.currency })}</span>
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
                      <time dateTime={row.createdTime.toISOString()} title={format.dateTime(row.createdTime, { dateStyle: "medium", timeStyle: "short" })}>
                        {format.relativeTime(row.createdTime, now)}
                      </time>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>

        <nav aria-label={t("pagination.label")} className="flex flex-wrap items-center justify-between gap-3 text-sm text-text-secondary">
          <span>
            {t("pagination.total", { count: total })}
            {pages > 1 && ` · ${t("pagination.status", { page: Math.min(page, pages), pages })}`}
          </span>
          {pages > 1 && (
            <div className="flex gap-2">
              {page > 1 ? (
                <Link href={href({ page: Math.min(page - 1, pages) === 1 ? null : String(Math.min(page - 1, pages)) })} rel="prev" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  {t("pagination.previous")}
                </Link>
              ) : (
                <span aria-disabled="true" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "pointer-events-none opacity-50")}>
                  {t("pagination.previous")}
                </span>
              )}
              {page < pages ? (
                <Link href={href({ page: String(page + 1) })} rel="next" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  {t("pagination.next")}
                </Link>
              ) : (
                <span aria-disabled="true" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "pointer-events-none opacity-50")}>
                  {t("pagination.next")}
                </span>
              )}
            </div>
          )}
        </nav>
      </section>
    </div>
  );
}

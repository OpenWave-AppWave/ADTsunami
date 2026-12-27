import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, isNull, lt, or, type SQL, sql, type SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { ad, adAccount, appConnection, campaign, CONTACT_KINDS, type ContactKind, erasureRequest, externalRef, lead, type LeadAnswer, LEAD_STAGES, leadEvent, leadRecording, oceanInbox, oceanProposal, type LeadStage, type ORIGIN_KINDS, piiToken, piiTokenRef, user } from "@/db/schema";
import { db, foldedLike } from "@/lib/db";
import { removeRecordingFiles } from "@/lib/recordings";
import { toStorable } from "@/lib/storable";
import { queueErasures } from "@/lib/connect/erasure-out";
import { hmacsOf } from "@/lib/connect/people";
import { queueOceanEvents } from "@/lib/jobs";
import { addDays } from "@/lib/report-period";
import { derivedKeys } from "@/lib/secrets";
import { actorIsActive, type Result, type Tx } from "@/lib/team";

export const LEADS_PAGE_SIZE = 50;
export const EXPORT_MAX_ROWS = 50_000;
const MAX_NOTE = 5000;

export const LEAD_VIEWS = ["all", "mine", "uncontacted", "today", "meetings", "excluded"] as const;
export type LeadView = (typeof LEAD_VIEWS)[number];
const AGES = { "5m": 5 * 60_000, "1h": 3_600_000, "24h": 86_400_000 } as const;
export const LEAD_AGES = Object.keys(AGES) as (keyof typeof AGES)[];
// The Meetings view (feature 017): upcoming meetings and those of the last 30 days.
export const MEETING_TIMES = ["upcoming", "past"] as const;
export type MeetingTime = (typeof MEETING_TIMES)[number];
const MEETINGS_PAST_MS = 30 * 86_400_000;
// After the meeting plus this, a lead still in Meeting booked asks whether it took place.
const MEETING_OUTCOME_MS = 2 * 3_600_000;

/** Whether the lead page and the lists ask "did the meeting take place?" (feature 017): never changes the stage itself. */
export function meetingOutcomeDue(l: { stage: LeadStage; meetingAt: Date | null; excludedAt?: Date | null }, now = new Date()) {
  return !l.excludedAt && l.stage === "meeting_booked" && l.meetingAt !== null && now.getTime() >= l.meetingAt.getTime() + MEETING_OUTCOME_MS;
}

/**
 * Filters of the leads list and the export (FR-009). `ownerId`: a member id or "nobody". Dates: [from, to). Quick views
 * (feature 009): `mine` (owner `memberId`), `uncontacted` (New, never contacted, optionally `waitingBefore`), `today`
 * (follow-up before `followUpBefore`, the end of today); feature 017: `meetings` (a meeting from 30 days ago on, `now` the
 * boundary of `meetingTime`: upcoming or past); `excluded`: taken out of the statistics.
 */
export type LeadFilters = {
  stage?: LeadStage;
  ownerId?: string;
  adAccountId?: string;
  campaignId?: string;
  from?: Date;
  to?: Date;
  q?: string;
  view?: Exclude<LeadView, "all">;
  memberId?: string;
  waitingBefore?: Date;
  followUpBefore?: Date;
  now?: Date;
  meetingTime?: MeetingTime;
  /** Changed at or after (`lead.updated_at`), for API clients. */
  updatedSince?: Date;
  /** Whole values only (AI clients): a part of one would let a client rebuild it letter by letter. */
  exact?: { name?: string; email?: string; phone?: string };
};

// Years before 2000 are ignored like other invalid values (Postgres has no year 0).
const day = z.iso.date().refine((d) => d >= "2000");
const filterParams = z.object({
  stage: z.enum(LEAD_STAGES).optional().catch(undefined),
  owner: z.string().max(100).optional().catch(undefined),
  adAccount: z.string().regex(/^\d{1,32}$/).optional().catch(undefined),
  campaign: z.string().regex(/^\d{1,32}$/).optional().catch(undefined),
  from: day.optional().catch(undefined),
  to: day.optional().catch(undefined),
  q: z.string().trim().max(200).optional().catch(undefined),
  view: z.enum(LEAD_VIEWS).optional().catch(undefined),
  age: z.enum(LEAD_AGES as [keyof typeof AGES]).optional().catch(undefined),
  when: z.enum(MEETING_TIMES).optional().catch(undefined),
});

/** When a day (YYYY-MM-DD) begins in the app's time zone (Europe/Warsaw, as `src/i18n/request.ts`). */
function startOfDay(day: string): Date {
  const utc = new Date(`${day}T00:00:00Z`);
  // Warsaw is UTC+1 or +2: midnight there is 22:00 or 23:00 UTC the day before.
  const offset = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Warsaw", hour: "numeric", hourCycle: "h23" }).format(utc));
  return new Date(utc.getTime() - offset * 3_600_000);
}

/** The start of tomorrow in the app's time zone. */
export const endOfToday = (now = new Date()): Date => startOfDay(addDays(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(now), 1));

/**
 * The filters from a query string (the list page and the export use the same names): stage, owner (`mine`, `nobody` or
 * a member id), adAccount, campaign, from and to (YYYY-MM-DD, both inclusive, days in Warsaw as the list shows them), q. Invalid values are ignored.
 */
export function parseLeadFilters(params: URLSearchParams | Record<string, string | string[] | undefined>, memberId: string, now = new Date()): LeadFilters {
  const raw = params instanceof URLSearchParams ? Object.fromEntries(params) : Object.fromEntries(Object.entries(params).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const p = filterParams.parse(raw);
  return {
    stage: p.stage,
    ownerId: p.owner === "mine" ? memberId : p.owner || undefined,
    adAccountId: p.adAccount,
    campaignId: p.campaign,
    from: p.from ? startOfDay(p.from) : undefined,
    to: p.to ? startOfDay(addDays(p.to, 1)) : undefined,
    q: p.q || undefined,
    view: p.view === "all" ? undefined : p.view,
    memberId,
    waitingBefore: p.view === "uncontacted" && p.age ? new Date(now.getTime() - AGES[p.age]) : undefined,
    followUpBefore: endOfToday(now),
    now,
    meetingTime: p.view === "meetings" ? p.when : undefined,
  };
}

// A paid lead whose ad is not resolved yet may belong to an ad account this deployment does not reach (FR-002):
// it stays hidden until the worker resolves its ad (within a minute) and keeps or drops it.
/** Leads known to be of the team's ad accounts: the only ones anybody sees. */
export const resolved = sql`(${lead.organic} or ${lead.adAccountId} is not null)`;

// A lead taken out of the statistics asks for no contact either.
const uncontacted = sql`(${lead.stage} = 'new' and ${lead.firstContactAt} is null and ${lead.excludedAt} is null)`;

/** The condition of a quick view (feature 009). */
function viewWhere(f: LeadFilters, view: LeadFilters["view"]): SQL | undefined {
  if (view === "mine") return eq(lead.ownerId, f.memberId ?? "");
  if (view === "uncontacted") return and(uncontacted, f.waitingBefore ? lt(lead.createdTime, f.waitingBefore) : undefined);
  if (view === "today") return and(lt(lead.followUpAt, f.followUpBefore ?? endOfToday()), isNull(lead.excludedAt));
  if (view === "excluded") return isNotNull(lead.excludedAt);
  if (view === "meetings") {
    const now = f.now ?? new Date();
    if (f.meetingTime === "upcoming") return gte(lead.meetingAt, now);
    if (f.meetingTime === "past") return and(lt(lead.meetingAt, now), gte(lead.meetingAt, new Date(now.getTime() - MEETINGS_PAST_MS)));
    return gte(lead.meetingAt, new Date(now.getTime() - MEETINGS_PAST_MS));
  }
  return undefined;
}

function leadWhere(f: LeadFilters, withStage = true, withView = true): SQL | undefined {
  const like = f.q ? `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  return and(
    resolved,
    withView ? viewWhere(f, f.view) : undefined,
    withStage && f.stage ? eq(lead.stage, f.stage) : undefined,
    f.ownerId === "nobody" ? isNull(lead.ownerId) : f.ownerId ? eq(lead.ownerId, f.ownerId) : undefined,
    f.adAccountId ? eq(lead.adAccountId, f.adAccountId) : undefined,
    f.campaignId ? eq(lead.campaignId, f.campaignId) : undefined,
    f.from ? gte(lead.createdTime, f.from) : undefined,
    f.to ? lt(lead.createdTime, f.to) : undefined,
    f.updatedSince ? gte(lead.updatedAt, f.updatedSince) : undefined,
    f.exact?.name ? sql`lower(trim(regexp_replace(${lead.fullName}, '[\\s\\u00a0\\u2000-\\u200a\\u202f\\u3000]+', ' ', 'g'))) = ${f.exact.name.trim().replace(/\s+/g, " ").toLowerCase()}` : undefined,
    f.exact?.email ? sql`lower(trim(${lead.email})) = ${f.exact.email.trim().toLowerCase()}` : undefined,
    f.exact?.phone && !/\d{6}/.test(f.exact.phone.replace(/\D/g, "")) ? sql`false` : undefined,
    f.exact?.phone ? sql`regexp_replace(regexp_replace(${lead.phone}, '\\D', '', 'g'), '^(00)?(48(?=\\d{9}$))?', '') = ${f.exact.phone.replace(/\D/g, "").replace(/^(00)?(48(?=\d{9}$))?/, "")}` : undefined,
    like && f.q ? or(foldedLike(lead.fullName, f.q), ilike(lead.email, like), ilike(lead.phone, like), sql`${lead.answers}::text ilike ${like}`) : undefined,
  );
}

const owner = alias(user, "owner");
const listColumns = {
  id: lead.id,
  createdTime: lead.createdTime,
  fullName: lead.fullName,
  email: lead.email,
  phone: lead.phone,
  stage: lead.stage,
  ownerId: lead.ownerId,
  ownerName: owner.name,
  inCrm: lead.inCrm,
  value: lead.value,
  currency: lead.currency,
  organic: lead.organic,
  platform: lead.platform,
  erased: sql<boolean>`${lead.erasedAt} is not null`,
  contentMissing: lead.contentMissing,
  formName: lead.formName,
  adId: lead.adId,
  adName: ad.name,
  adsetName: ad.adsetName,
  campaignId: lead.campaignId,
  campaignName: sql<string | null>`coalesce(${campaign.name}, ${ad.campaignName})`,
  adAccountId: lead.adAccountId,
  firstContactAt: lead.firstContactAt,
  followUpAt: lead.followUpAt,
  meetingAt: lead.meetingAt,
  excludedAt: lead.excludedAt,
  // The bytes stay in the database: the list only needs to know whether the thumbnail route has an image.
  hasThumbnail: sql<boolean>`${ad.thumbnail} is not null`,
};
/** One row of the leads list; personal fields are null once the lead is erased. */
export type LeadRow = {
  id: string;
  createdTime: Date;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  stage: LeadStage;
  ownerId: string | null;
  ownerName: string | null;
  inCrm: boolean;
  value: string | null;
  currency: string | null;
  organic: boolean;
  platform: string | null;
  erased: boolean;
  contentMissing: boolean;
  formName: string | null;
  adId: string | null;
  adName: string | null;
  adsetName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adAccountId: string | null;
  firstContactAt: Date | null;
  followUpAt: Date | null;
  meetingAt: Date | null;
  /** Taken out of the statistics. */
  excludedAt: Date | null;
  hasThumbnail: boolean;
};

export type ViewCounts = Record<LeadView, number>;

/** Newest first; the Meetings view lists upcoming meetings soonest first, then past ones latest first. */
function listOrder(f: LeadFilters): SQL[] {
  if (f.view !== "meetings") return [desc(lead.createdTime), desc(lead.id)];
  // gte binds the instant through the column (UTC); a bare Date would go out in the process's time zone.
  const upcoming = gte(lead.meetingAt, f.now ?? new Date());
  return [sql`${upcoming} desc`, sql`case when ${upcoming} then ${lead.meetingAt} end asc`, desc(lead.meetingAt), desc(lead.id)];
}

/**
 * One page (50) of leads, newest first (Meetings: by meeting time), the total under the filters, the count per stage and per quick view (other
 * filters applied, except the stage tab; the age filter counts in its own view).
 */
export async function listLeads(filters: LeadFilters, page = 1): Promise<{ rows: LeadRow[]; total: number; counts: Record<LeadStage, number>; views: ViewCounts }> {
  const offset = (Math.min(Math.max(1, Math.floor(page) || 1), 100_000) - 1) * LEADS_PAGE_SIZE;
  // The Meetings count covers upcoming and past, whichever of them the list shows.
  const viewCount = (view: LeadFilters["view"]) => sql<number>`(count(*) filter (where ${viewWhere({ ...filters, meetingTime: undefined }, view) ?? sql`true`}))::int`;
  const [rows, grouped, [views]] = await Promise.all([
    db
      .select(listColumns)
      .from(lead)
      .leftJoin(ad, eq(ad.id, lead.adId))
      .leftJoin(campaign, eq(campaign.id, lead.campaignId))
      .leftJoin(owner, eq(owner.id, lead.ownerId))
      .where(leadWhere(filters))
      .orderBy(...listOrder(filters))
      .limit(LEADS_PAGE_SIZE)
      .offset(offset),
    db.select({ stage: lead.stage, n: count() }).from(lead).where(leadWhere(filters, false)).groupBy(lead.stage),
    db
      .select({ all: viewCount(undefined), mine: viewCount("mine"), uncontacted: viewCount("uncontacted"), today: viewCount("today"), meetings: viewCount("meetings"), excluded: viewCount("excluded") })
      .from(lead)
      .where(leadWhere(filters, false, false)),
  ]);
  const counts = Object.fromEntries(LEAD_STAGES.map((s) => [s, 0])) as Record<LeadStage, number>;
  for (const g of grouped) counts[g.stage] = g.n;
  const total = filters.stage ? counts[filters.stage] : Object.values(counts).reduce((a, b) => a + b, 0);
  return { rows, total, counts, views };
}

/** New leads, for the navigation badge (FR-014). */
export async function newLeadCount(): Promise<number> {
  const [row] = await db.select({ n: count() }).from(lead).where(and(eq(lead.stage, "new"), isNull(lead.excludedAt), resolved));
  return row.n;
}

/** Leads in the "Not contacted" view (feature 009), for the digest. */
export async function uncontactedCount(): Promise<number> {
  const [row] = await db.select({ n: count() }).from(lead).where(and(resolved, uncontacted));
  return row.n;
}

/**
 * The home page's "Waiting for contact" card (feature 011): uncontacted leads by how long they wait (the leads list's
 * age filters), the member's follow-ups already due, and the 5 leads waiting longest; feature 017: today's booked
 * meetings and the next 3 of them. A row carries the lead's first name only (never the surname or contact data), so a
 * person is recognised on the home page without it listing personal details.
 */
export async function waitingForContact(memberId: string, now = new Date()) {
  const firstName = (name: SQLWrapper) => sql<string | null>`substring(${name} from '^[[:space:]\u00a0]*([^[:space:]\u00a0]+)')`;
  // Picked first, named after: Postgres would take the first name of every waiting lead apart before it sorts them.
  const longest = db
    .select({ id: lead.id, fullName: lead.fullName, formName: lead.formName, createdTime: lead.createdTime })
    .from(lead)
    .where(and(resolved, uncontacted))
    .orderBy(asc(lead.createdTime), asc(lead.id))
    .limit(5)
    .as("longest");
  const older = (age: keyof typeof AGES) => sql<number>`(count(*) filter (where ${lt(lead.createdTime, new Date(now.getTime() - AGES[age]))}))::int`;
  const tomorrow = endOfToday(now);
  // Days are 23 to 25 hours long: 30 hours before the end of today is always yesterday.
  const today = and(resolved, isNull(lead.excludedAt), eq(lead.stage, "meeting_booked"), gte(lead.meetingAt, endOfToday(new Date(tomorrow.getTime() - 30 * 3_600_000))), lt(lead.meetingAt, tomorrow));
  const [[ages], [followUps], oldest, [meetings], nextMeetings] = await Promise.all([
    db.select({ "5m": older("5m"), "1h": older("1h"), "24h": older("24h") }).from(lead).where(and(resolved, uncontacted)),
    db.select({ n: count() }).from(lead).where(and(eq(lead.ownerId, memberId), lt(lead.followUpAt, now), isNull(lead.excludedAt))),
    db.select({ id: longest.id, firstName: firstName(longest.fullName), formName: longest.formName, createdTime: longest.createdTime }).from(longest).orderBy(asc(longest.createdTime), asc(longest.id)),
    db.select({ n: count() }).from(lead).where(today),
    db
      .select({ id: lead.id, firstName: firstName(lead.fullName), formName: lead.formName, meetingAt: lead.meetingAt })
      .from(lead)
      .where(and(today, gte(lead.meetingAt, now)))
      .orderBy(asc(lead.meetingAt), asc(lead.id))
      .limit(3),
  ]);
  return { ages, overdueFollowUps: followUps.n, oldest, meetingsToday: meetings.n, nextMeetings };
}

/** Members a lead can be given to (active ones). */
export async function leadOwners() {
  return db.select({ id: user.id, name: user.name }).from(user).where(isNull(user.deactivatedAt)).orderBy(user.name);
}

const actor = alias(user, "actor");
const fromUser = alias(user, "from_user");
const toUser = alias(user, "to_user");

/** One history entry; `body` is the note or contact text (null once the lead is erased). */
export type LeadHistoryEntry = {
  id: string;
  type: (typeof leadEvent.$inferSelect)["type"];
  // Null for the system (automatic assignment) and for removed members.
  actorId: string | null;
  actorName: string | null;
  // Set instead of the actor when an API key, a connected app or an AI client made the change.
  originKind: Origin["kind"] | null;
  originName: string | null;
  fromValue: string | null;
  toValue: string | null;
  fromName: string | null;
  toName: string | null;
  contactKind: ContactKind | null;
  body: string | null;
  createdAt: Date;
};
export type LeadDetail = {
  lead: typeof lead.$inferSelect;
  owner: { id: string; name: string | null } | null;
  ad: { id: string; name: string | null; adsetName: string | null; campaignName: string | null; hasThumbnail: boolean; fetched: boolean } | null;
  adAccount: { id: string; name: string; currency: string } | null;
  history: LeadHistoryEntry[];
};

/** A lead with its ad (no image bytes), owner, ad account currency (Won default) and history, oldest first; or null. */
export async function leadDetail(id: string): Promise<LeadDetail | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await db
    .select({
      lead,
      ownerName: owner.name,
      ad: { id: ad.id, name: ad.name, adsetName: ad.adsetName, campaignName: sql<string | null>`coalesce(${campaign.name}, ${ad.campaignName})`, hasThumbnail: sql<boolean>`${ad.thumbnail} is not null`, fetched: sql<boolean>`${ad.fetchedAt} is not null` },
      adAccount: { id: adAccount.id, name: adAccount.name, currency: adAccount.currency },
    })
    .from(lead)
    .leftJoin(ad, eq(ad.id, lead.adId))
    .leftJoin(campaign, eq(campaign.id, lead.campaignId))
    .leftJoin(adAccount, eq(adAccount.id, lead.adAccountId))
    .leftJoin(owner, eq(owner.id, lead.ownerId))
    .where(and(eq(lead.id, id), resolved));
  if (!row) return null;
  const history = await db
    .select({
      id: leadEvent.id,
      type: leadEvent.type,
      actorId: leadEvent.actorId,
      actorName: actor.name,
      originKind: leadEvent.originKind,
      originName: leadEvent.originName,
      fromValue: leadEvent.fromValue,
      toValue: leadEvent.toValue,
      // Owner changes store member ids; their names are shown.
      fromName: fromUser.name,
      toName: toUser.name,
      contactKind: leadEvent.contactKind,
      body: leadEvent.body,
      createdAt: leadEvent.createdAt,
    })
    .from(leadEvent)
    .leftJoin(actor, eq(actor.id, leadEvent.actorId))
    .leftJoin(fromUser, and(eq(leadEvent.type, "owner"), eq(fromUser.id, leadEvent.fromValue)))
    .leftJoin(toUser, and(eq(leadEvent.type, "owner"), eq(toUser.id, leadEvent.toValue)))
    .where(eq(leadEvent.leadId, id))
    .orderBy(asc(leadEvent.createdAt), asc(leadEvent.id));
  return { lead: row.lead, owner: row.lead.ownerId ? { id: row.lead.ownerId, name: row.ownerName } : null, ad: row.ad?.id ? row.ad : null, adAccount: row.adAccount?.id ? row.adAccount : null, history };
}

/** A change that comes from outside: the API key, connection or AI client, never the member who set it up. */
export type Origin = { kind: (typeof ORIGIN_KINDS)[number]; id: string; name: string };
/** Who changes a lead: a member's id, or an origin. */
export type Actor = string | Origin;
/** `db`, or the caller's transaction to make the change a part of it. */
type Conn = Pick<Tx, "transaction">;

const by = (who: Actor) => (typeof who === "string" ? { actorId: who } : { originKind: who.kind, originId: who.id, originName: who.name });
/** The lead to change; an origin finds only leads known to be ours, as the list shows them. */
const target = (id: string, who: Actor) => and(eq(lead.id, id), typeof who === "string" ? undefined : resolved);

/** Whether this lead's stage and value are kept in Hydrophone now: it was sent there and the apps are still connected. */
export const managedElsewhere = (leadId: SQL | typeof lead.id | string) =>
  sql<boolean>`exists (select 1 from ${externalRef} join ${appConnection} on ${appConnection.id} = ${externalRef.connectionId} where ${externalRef.localType} = 'lead' and ${externalRef.localId} = ${leadId} and ${externalRef.remoteType} = 'deal' and ${externalRef.erasedAt} is null and ${appConnection.state} = 'active')`;
const isManaged = async (tx: Tx, id: string) => (await tx.select({ managed: managedElsewhere(id) }).from(sql`(select 1) one`))[0].managed;

const CONTACTED_OR_BEYOND: readonly LeadStage[] = ["contacted", "meeting_booked", "qualified", "won", "no_show", "lost"];
const CLOSED: readonly LeadStage[] = ["won", "lost", "disqualified", "unreachable"];
const CRM_STAGES: readonly LeadStage[] = ["qualified", "won"];

const money = z
  .union([z.string().trim(), z.number().transform(String)])
  .refine((v) => /^\d{1,13}(\.\d{1,2})?$/.test(v))
  .transform((v) => {
    const [whole, cents = ""] = v.split(".");
    return `${BigInt(whole)}.${cents.padEnd(2, "0")}`;
  });
/** A CRM link (http or https only, SR-004) or a plain id without a scheme. */
const crmRef = z
  .string()
  .trim()
  .max(500)
  // No control characters: they could hide a scheme ("java\tscript:") from the check below.
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v))
  .transform((v) => toStorable(v, 500))
  .refine((v) => {
    if (!/^[a-z][a-z0-9+.-]*:|^\/\//i.test(v)) return true;
    try {
      return ["http:", "https:"].includes(new URL(v).protocol);
    } catch {
      return false;
    }
  });

const leadChange = z
  .object({
    stage: z.enum(LEAD_STAGES).optional(),
    ownerId: z.string().max(100).nullable().optional(),
    inCrm: z.boolean().optional(),
    crmRef: crmRef.nullable().optional(),
    value: money.nullable().optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
    meetingAt: z.iso
      .datetime()
      .transform((v) => new Date(v))
      .nullable()
      .optional(),
  })
  .strict();
/**
 * What a member changes on a lead at once; omitted fields stay. `value`: a decimal ≥ 0 with up to 2 places. `meetingAt`
 * (ISO): the meeting's time, required when the lead moves to Meeting booked.
 */
export type LeadChange = z.input<typeof leadChange>;

type LeadRecord = typeof lead.$inferSelect;
type Values = Partial<typeof lead.$inferInsert>;

/** Stage change columns: the stage and the first time each milestone was reached (set once, FR-006). */
function stageValues(current: LeadRecord, stage: LeadStage, now: Date): Values {
  return {
    stage,
    firstContactAt: current.firstContactAt ?? (CONTACTED_OR_BEYOND.includes(stage) ? now : null),
    meetingBookedAt: current.meetingBookedAt ?? (stage === "meeting_booked" ? now : null),
    noShowAt: current.noShowAt ?? (stage === "no_show" ? now : null),
    qualifiedAt: current.qualifiedAt ?? (stage === "qualified" || stage === "won" ? now : null),
    wonAt: current.wonAt ?? (stage === "won" ? now : null),
    closedAt: current.closedAt ?? (CLOSED.includes(stage) ? now : null),
  };
}

const moneyText = (value: string | null, currency: string | null) => (value === null ? null : `${value} ${currency ?? ""}`.trim());

// A meeting a few minutes in the past is allowed (the form was open a while); nothing beyond a year.
const MEETING_PAST_MS = 10 * 60_000;
const MEETING_FUTURE_MS = 366 * 86_400_000;

/**
 * Changes stage, owner, In CRM (+ link), value (+ currency) and the meeting time of a lead in one step, validated on the
 * server (SR-007, FR-005), with a history row per change (FR-008). `version` is the one the member saw: a lead changed
 * meanwhile is refused with `changed`. A new meeting time re-arms its reminder (feature 017).
 */
export async function updateLead(id: string, who: Actor, version: number, change: LeadChange, conn: Conn = db): Promise<Result<{ version: number }>> {
  const parsed = leadChange.safeParse(change);
  if (!parsed.success || !z.uuid().safeParse(id).success) return { ok: false, error: "invalid" };
  const c = parsed.data;
  return conn.transaction(async (tx) => {
    const [current] = await tx.select().from(lead).where(target(id, who)).for("update");
    if (!current) return { ok: false, error: "not_found" };
    if (current.version !== version) return { ok: false, error: "changed" };
    const now = new Date();
    const values: Values = {};
    const events: (typeof leadEvent.$inferInsert)[] = [];
    const event = (type: (typeof leadEvent.$inferInsert)["type"], fromValue: string | null, toValue: string | null) => events.push({ leadId: id, type, ...by(who), fromValue, toValue, createdAt: now });

    const stage = c.stage ?? current.stage;
    const meetingAt = c.meetingAt === undefined ? current.meetingAt : c.meetingAt;
    // Hydrophone tells the stage of its deal, not when the meeting is.
    if (stage === "meeting_booked" && stage !== current.stage && !c.meetingAt && (typeof who === "string" || who.kind !== "connection")) return { ok: false, error: "meeting_required" };
    if (c.meetingAt && (c.meetingAt.getTime() < now.getTime() - MEETING_PAST_MS || c.meetingAt.getTime() > now.getTime() + MEETING_FUTURE_MS)) return { ok: false, error: "meeting_invalid" };

    if (stage !== current.stage) {
      Object.assign(values, stageValues(current, stage, now));
      event("stage", current.stage, stage);
      // A closed lead needs no next contact.
      if (CLOSED.includes(stage) && current.followUpAt) {
        Object.assign(values, { followUpAt: null, followUpNotifiedAt: null });
        event("follow_up", current.followUpAt.toISOString(), null);
      }
    }

    if ((meetingAt?.getTime() ?? null) !== (current.meetingAt?.getTime() ?? null)) {
      Object.assign(values, { meetingAt, meetingRemindedAt: null });
      event("meeting", current.meetingAt?.toISOString() ?? null, meetingAt?.toISOString() ?? null);
    }

    if (c.ownerId !== undefined && c.ownerId !== current.ownerId) {
      if (c.ownerId) {
        const [member] = await tx.select({ id: user.id }).from(user).where(and(eq(user.id, c.ownerId), isNull(user.deactivatedAt)));
        if (!member) return { ok: false, error: "owner_inactive" };
      }
      values.ownerId = c.ownerId;
      event("owner", current.ownerId, c.ownerId);
    }

    const value = c.value === undefined ? current.value : c.value;
    const currency = c.currency === undefined ? current.currency : c.currency;
    if ((value === null) !== (currency === null)) return { ok: false, error: "value_invalid" };
    if (stage === "won" && value === null) return { ok: false, error: "won_value_required" };
    if (value !== current.value || currency !== current.currency) {
      Object.assign(values, { value, currency });
      event("value", moneyText(current.value, current.currency), moneyText(value, currency));
    }

    const inCrm = c.inCrm ?? current.inCrm;
    const ref = c.crmRef === undefined ? current.crmRef : c.crmRef || null;
    if (c.inCrm && !current.inCrm && !CRM_STAGES.includes(stage) && (typeof who === "string" || who.kind !== "connection")) return { ok: false, error: "crm_needs_qualified" };
    if (c.crmRef && current.erasedAt) return { ok: false, error: "erased" };
    if (inCrm !== current.inCrm || (inCrm ? ref : null) !== current.crmRef) {
      // The link is personal data of the lead: the history only says whether it is in the CRM.
      Object.assign(values, { inCrm, inCrmAt: inCrm ? (current.inCrmAt ?? now) : null, crmRef: inCrm ? ref : null });
      event("crm", String(current.inCrm), String(inCrm));
    }

    if (!events.length) return { ok: true, version: current.version };
    // Hydrophone decides on the stage, the value and the CRM link of a lead it got; only the connection brings changes.
    const kept = events.some((e) => e.type === "stage" || e.type === "value" || e.type === "crm");
    if (kept && !(typeof who !== "string" && who.kind === "connection") && (await isManaged(tx, id))) return { ok: false, error: "managed_elsewhere" };
    await tx.update(lead).set({ ...values, version: current.version + 1 }).where(eq(lead.id, id));
    await tx.insert(leadEvent).values(events);
    return { ok: true, version: current.version + 1 };
  });
}

/**
 * Takes leads out of the statistics (a troll, a test) or puts them back, with a history row each. Those already so stay
 * as they are; the answer names the ones it changed, for the undo.
 */
export async function setCounted(ids: string[], counted: boolean, memberId: string): Promise<Result<{ ids: string[] }>> {
  const parsed = z.array(z.uuid()).min(1).max(LEADS_PAGE_SIZE).safeParse(ids);
  if (!parsed.success) return { ok: false, error: "invalid" };
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: lead.id })
      .from(lead)
      .where(and(inArray(lead.id, parsed.data), counted ? isNotNull(lead.excludedAt) : isNull(lead.excludedAt), resolved))
      .orderBy(lead.id)
      .for("update");
    const changed = rows.map((r) => r.id);
    if (changed.length) {
      const now = new Date();
      await tx.update(lead).set({ excludedAt: counted ? null : now, version: sql`${lead.version} + 1` }).where(inArray(lead.id, changed));
      await tx.insert(leadEvent).values(changed.map((id) => ({ leadId: id, type: "counted" as const, actorId: memberId, fromValue: String(!counted), toValue: String(counted), createdAt: now })));
    }
    return { ok: true, ids: changed };
  });
}

/** Adds a note to a lead's history (no version: notes never conflict). */
export async function addNote(id: string, who: Actor, body: string, conn: Conn = db): Promise<Result> {
  const text = toStorable(body.trim(), MAX_NOTE);
  if (!text || !z.uuid().safeParse(id).success) return { ok: false, error: "invalid" };
  // Locked like the erasure, so a note cannot keep its text on a lead erased at the same moment.
  return conn.transaction(async (tx) => {
    const [current] = await tx.select({ erasedAt: lead.erasedAt }).from(lead).where(target(id, who)).for("update");
    if (!current) return { ok: false, error: "not_found" };
    if (current.erasedAt) return { ok: false, error: "erased" };
    await tx.insert(leadEvent).values({ leadId: id, type: "note", ...by(who), body: text });
    // Nothing on the lead itself changes, so the trigger would not notice.
    await tx.update(lead).set({ updatedAt: sql`clock_timestamp()` }).where(eq(lead.id, id));
    return { ok: true };
  });
}

/**
 * Logs a contact (FR-007): sets the first contact time once and moves a New lead to Contacted (FR-006). `key`: the id of
 * its row in the history, so that the same contact sent again is not another one (`again`).
 */
export async function logContact(id: string, who: Actor, kind: ContactKind, note?: string | null, conn: Conn = db, key?: string): Promise<Result<{ version: number; again?: true }>> {
  const text = note ? toStorable(note.trim(), MAX_NOTE) || null : null;
  if (!CONTACT_KINDS.includes(kind) || !z.uuid().safeParse(id).success) return { ok: false, error: "invalid" };
  return conn.transaction(async (tx) => {
    const [current] = await tx.select().from(lead).where(target(id, who)).for("update");
    if (!current) return { ok: false, error: "not_found" };
    if (current.erasedAt && text) return { ok: false, error: "erased" };
    const [logged] = key ? await tx.select({ leadId: leadEvent.leadId }).from(leadEvent).where(eq(leadEvent.id, key)) : [];
    if (logged) return logged.leadId === current.id ? { ok: true, version: current.version, again: true } : { ok: false, error: "invalid" };
    const now = new Date();
    const moves = current.stage === "new" && !(await isManaged(tx, id));
    const values: Values = moves ? stageValues(current, "contacted", now) : { firstContactAt: current.firstContactAt ?? now };
    await tx.update(lead).set({ ...values, version: current.version + 1 }).where(eq(lead.id, id));
    await tx.insert(leadEvent).values([
      { id: key, leadId: id, type: "contact", ...by(who), contactKind: kind, body: text, createdAt: now },
      ...(moves ? [{ leadId: id, type: "stage" as const, ...by(who), fromValue: "new", toValue: "contacted", createdAt: now }] : []),
    ]);
    return { ok: true, version: current.version + 1 };
  });
}

// A follow-up a few minutes in the past is allowed (the form was open a while); nothing beyond 5 years.
const FOLLOW_UP_PAST_MS = 10 * 60_000;
const FOLLOW_UP_FUTURE_MS = 5 * 366 * 86_400_000;

/**
 * Sets or clears the lead's next contact time (feature 009) at the version the member saw. A new time re-arms the
 * reminder; the history keeps both times (ISO).
 */
export async function setFollowUp(id: string, who: Actor, version: number, at: Date | null, conn: Conn = db): Promise<Result<{ version: number }>> {
  if (!z.uuid().safeParse(id).success || (at && Number.isNaN(at.getTime()))) return { ok: false, error: "invalid" };
  const now = new Date();
  if (at && (at.getTime() < now.getTime() - FOLLOW_UP_PAST_MS || at.getTime() > now.getTime() + FOLLOW_UP_FUTURE_MS)) return { ok: false, error: "follow_up_invalid" };
  return conn.transaction(async (tx) => {
    const [current] = await tx.select({ version: lead.version, followUpAt: lead.followUpAt }).from(lead).where(target(id, who)).for("update");
    if (!current) return { ok: false, error: "not_found" };
    if (current.version !== version) return { ok: false, error: "changed" };
    if ((current.followUpAt?.getTime() ?? null) === (at?.getTime() ?? null)) return { ok: true, version: current.version };
    await tx.update(lead).set({ followUpAt: at, followUpNotifiedAt: null, version: current.version + 1 }).where(eq(lead.id, id));
    await tx.insert(leadEvent).values({ leadId: id, type: "follow_up", ...by(who), fromValue: current.followUpAt?.toISOString() ?? null, toValue: at?.toISOString() ?? null, createdAt: now });
    return { ok: true, version: current.version + 1 };
  });
}

/**
 * Erases a lead's personal data in place (FR-011, SR-006): contact data, answers, consents, CRM link, note and contact
 * texts, and call recordings (rows and files, feature 018). Ids, dates, stages, value and source stay for the
 * statistics; a re-import never fills it again.
 */
export async function eraseLead(id: string, memberId: string, requestId?: string): Promise<Result> {
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "invalid" };
  const erased = await db.transaction(async (tx) => {
    const [current] = await tx.select({ id: lead.id, erasedAt: lead.erasedAt, version: lead.version, name: lead.fullName, email: lead.email, phone: lead.phone, answers: lead.answers }).from(lead).where(eq(lead.id, id)).for("update");
    if (!current) return { ok: false as const, error: "not_found" };
    // The answer to another app's question counts only with the erasure, and only the first answer.
    if (requestId && !(await answerErasure(tx, requestId, "erased", memberId))) return { ok: false as const, error: "not_found" };
    if (current.erasedAt) return { ok: true as const, recordings: [] };
    await tx
      .update(lead)
      .set({ fullName: null, email: null, phone: null, answers: [], consents: null, crmRef: null, erasedAt: new Date(), version: current.version + 1 })
      .where(eq(lead.id, id));
    await tx.update(leadEvent).set({ body: null }).where(eq(leadEvent.leadId, id));
    await tx.insert(leadEvent).values({ leadId: id, type: "erased", actorId: memberId });
    // Fingerprints of API requests about this lead: a short note could be guessed from one.
    await tx.delete(oceanInbox).where(sql`lower(${oceanInbox.result}->>'leadId') = ${id.toLowerCase()}`);
    await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(eq(oceanProposal.subjectId, id)).orderBy(oceanProposal.id).for("update");
    await tx.delete(oceanProposal).where(eq(oceanProposal.subjectId, id));
    // The link and what Hydrophone said about the deal; the ids stay as an empty trace.
    await tx.update(externalRef).set({ url: null, status: null }).where(and(eq(externalRef.localType, "lead"), eq(externalRef.localId, id)));
    await tx.delete(piiToken).where(inArray(piiToken.token, tx.select({ token: piiTokenRef.token }).from(piiTokenRef).where(eq(piiTokenRef.subject, id))));
    // The same data in a text about someone else had a token of its own.
    await tx.delete(piiToken).where(inArray(piiToken.valueHmac, derivedKeys("pii_token").flatMap((key) => hmacsOf(current, key))));
    const recordings = await tx.delete(leadRecording).where(eq(leadRecording.leadId, id)).returning({ id: leadRecording.id });
    await queueErasures(tx, { leadId: id });
    return { ok: true as const, recordings: recordings.map((r) => r.id) };
  });
  if (!erased.ok) return erased;
  // After the commit: a failed erasure keeps its files, and whoever is writing one finds the row gone (`stillThere`). A file left behind here is removed by the daily sweep.
  await removeRecordingFiles(erased.recordings);
  await queueOceanEvents();
  return { ok: true };
}

const answerErasure = async (tx: Tx, requestId: string, decision: "erased" | "kept", memberId: string) =>
  (await actorIsActive(tx, memberId)) &&
  (await tx.update(erasureRequest).set({ decision, decidedAt: new Date(), decidedById: memberId }).where(and(eq(erasureRequest.id, requestId), isNull(erasureRequest.decidedAt))).returning({ id: erasureRequest.id })).length > 0;

/** A member's answer to "erased in another app": erase the lead's data here too, or keep it. */
export async function decideErasure(memberId: string, requestId: string, erase: boolean): Promise<Result> {
  if (!z.uuid().safeParse(requestId).success) return { ok: false, error: "invalid" };
  if (!erase) return db.transaction(async (tx) => ((await answerErasure(tx, requestId, "kept", memberId)) ? { ok: true } : { ok: false, error: "not_found" }));
  const [request] = await db.select({ leadId: erasureRequest.leadId }).from(erasureRequest).where(eq(erasureRequest.id, requestId));
  return request ? eraseLead(request.leadId, memberId, requestId) : { ok: false, error: "not_found" };
}

// A lead can carry 50 answers of 2,000 characters: small batches keep the export's memory bounded.
const EXPORT_BATCH = 200;

export type ExportLeadRow = LeadRow & {
  version: number;
  updatedAt: Date;
  adsetId: string | null;
  crmRef: string | null;
  answers: LeadAnswer[];
  firstContactAt: Date | null;
  meetingBookedAt: Date | null;
  noShowAt: Date | null;
  qualifiedAt: Date | null;
  wonAt: Date | null;
  closedAt: Date | null;
  formId: string | null;
  metaLeadId: string;
};

export type LeadPosition = { createdTime: Date; id: string };

/** The next `limit` filtered leads after a position, newest first (the CSV export and the API). */
export async function leadsAfter(filters: LeadFilters, after: LeadPosition | null, limit: number): Promise<ExportLeadRow[]> {
  return db
    .select({
      ...listColumns,
      version: lead.version,
      updatedAt: lead.updatedAt,
      adsetId: lead.adsetId,
      crmRef: lead.crmRef,
      answers: lead.answers,
      firstContactAt: lead.firstContactAt,
      meetingBookedAt: lead.meetingBookedAt,
      noShowAt: lead.noShowAt,
      qualifiedAt: lead.qualifiedAt,
      wonAt: lead.wonAt,
      closedAt: lead.closedAt,
      formId: lead.formId,
      metaLeadId: lead.metaLeadId,
    })
    .from(lead)
    .leftJoin(ad, eq(ad.id, lead.adId))
    .leftJoin(campaign, eq(campaign.id, lead.campaignId))
    .leftJoin(owner, eq(owner.id, lead.ownerId))
    .where(and(leadWhere(filters), after ? sql`(${lead.createdTime}, ${lead.id}) < (${sql.param(after.createdTime, lead.createdTime)}, ${after.id})` : undefined))
    .orderBy(desc(lead.createdTime), desc(lead.id))
    .limit(limit);
}

/** The filtered leads for the CSV export, newest first, in batches (at most 50,000 rows, FR-010). */
export async function* exportLeadRows(filters: LeadFilters): AsyncGenerator<ExportLeadRow[]> {
  let after: LeadPosition | null = null;
  for (let sent = 0; sent < EXPORT_MAX_ROWS; ) {
    const batch: ExportLeadRow[] = await leadsAfter(filters, after, Math.min(EXPORT_BATCH, EXPORT_MAX_ROWS - sent));
    if (!batch.length) return;
    yield batch;
    sent += batch.length;
    const last = batch[batch.length - 1];
    after = { createdTime: last.createdTime, id: last.id };
  }
}

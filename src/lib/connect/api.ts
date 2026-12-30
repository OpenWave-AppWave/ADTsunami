import { z } from "zod";
import { AD_CHANGE_ACTORS, AD_CHANGE_FIELDS, AD_CHANGE_OBJECTS, AD_CHANGE_STATES, CONTACT_KINDS, LEAD_EVENT_TYPES, LEAD_STAGES, ORIGIN_KINDS } from "@/db/schema";
import { accountDetail, listAccounts } from "@/lib/ad-accounts";
import { adAnalysis, ANALYSIS_LEVELS, parseAnalysisFilters, ROW_LIMIT } from "@/lib/ad-analysis";
import { changeHistory, type HistoryRow } from "@/lib/ad-changes";
import { UNKNOWN_OUTCOMES } from "@/lib/ad-change-text";
import { recordedChanges } from "@/lib/ad-edit-text";
import { scoreRules } from "@/lib/ad-scores";
import { LANES } from "@/lib/ad-verdict";
import { openAlerts } from "@/lib/alerts";
import { withoutQueryValues } from "@/lib/db";
import { addNote, type ExportLeadRow, leadDetail, type LeadFilters, leadsAfter, logContact, type Origin, setFollowUp, updateLead } from "@/lib/leads";
import { fromMinor, minorDigits } from "@/lib/ocean/contract";
import { createApi, decodeCursor, defineRoute, encodeCursor, piiField, type Principal } from "@/lib/ocean/rest";
import { allow, secondsLeft } from "@/lib/rate-limit";
import { localTime } from "@/lib/report-period";
import { breakdown, daysBetween, LEVELS, presetPeriod, type Scope, scopeFigures, scopePeriod, scopeToday, statsScopes, trend } from "@/lib/stats";
import { atomically, type Failure, once } from "./inbox";
import { keyStillWorks, authenticateKey } from "./keys";

// `/api/v1`: what a member sees in the panel, for the team's own tools. Reads our database only and changes leads only
// (constitution IV): `imports.test.ts` keeps ad account writes, settings, members and secrets out of this folder.

const PER_MINUTE = 120;
const PAGE = 50;

// ---- Shapes

const at = z.iso.datetime();
// Postgres has no year 0: dates before 2000 are refused like any other broken filter.
const since2000 = at.refine((value) => value >= "2000");
const minor = z.number().int().nullable();
const named = z.object({ id: z.string(), name: z.string().nullable() }).nullable();
const limit = z.coerce.number().int().min(1).max(100).default(PAGE);
const cursor = z.string().max(500).optional();
const nextCursor = z.string().nullable();
const metaId = z.string().regex(/^\d{1,32}$/);
const flag = z.enum(["true", "false"]).optional();
const range = { since: z.iso.date().optional(), until: z.iso.date().optional() };
const scopeQuery = { adAccountId: metaId.optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional(), ...range };

const iso = (date: Date) => date.toISOString();
const isoOrNull = (date: Date | null) => date?.toISOString() ?? null;
/** An amount in the currency's smallest unit; averages are rounded to it. Null when it is beyond what JSON can carry. */
export function toMinorUnits(value: number | string | null, currency: string | null) {
  const places = currency === null ? null : minorDigits(currency);
  if (value === null || places === null) return null;
  const units = Math.round(Number(value) * 10 ** places);
  return Number.isSafeInteger(units) ? units : null;
}

const PLACES_LISTED = 50;
/**
 * The two sides of a change as they leave the app: an edit as the settings that changed, never Meta's whole targeting
 * spec (custom audiences, everything the form does not show) that its row keeps; a copy without its list of ids, an
 * archived form without our note of its Page.
 */
function changeSides({ objectType, field, before, after }: Pick<HistoryRow, "objectType" | "field" | "before" | "after">) {
  if (field === "copy" || (field === "delete" && objectType === "form")) return { before: "", after };
  if (field !== "edit") return { before, after };
  const changes = recordedChanges(before, after);
  const side = (which: "before" | "after") =>
    JSON.stringify(
      Object.fromEntries(
        changes.map((c) => {
          if (c.field !== "places") return [c.field, c[which]];
          const names = c[which].map((p) => (p.radius === null ? p.name : `${p.name} (+${p.radius} km)`));
          return [c.field, names.length > PLACES_LISTED ? [...names.slice(0, PLACES_LISTED), `and ${names.length - PLACES_LISTED} more`] : names];
        }),
      ),
    );
  return { before: side("before"), after: side("after") };
}

const fail = (status: Failure["status"], code: string, message: string): Failure => ({ ok: false, status, code, message });
const NOT_FOUND = fail(404, "not_found", "No such record");
const BAD_CURSOR = fail(400, "invalid_cursor", "This cursor is not valid");
const REFUSED: Record<string, string> = {
  invalid: "A value is not valid",
  meeting_required: "The stage meeting_booked needs meetingAt",
  meeting_invalid: "meetingAt must be within the next year",
  won_value_required: "The stage won needs valueMinor and currency",
  value_invalid: "Send valueMinor and currency together, with at most 2 decimal places",
  follow_up_invalid: "followUpAt must be in the future, within 5 years",
  erased: "This person's data was erased",
  managed_elsewhere: "Hydrophone keeps this lead's stage and value: change them there",
};
/** The answer for an error of a lead function. */
function refused(error: string): Failure {
  if (error === "not_found") return NOT_FOUND;
  if (error === "changed") return fail(409, "version_conflict", "The lead changed meanwhile: read it again");
  return fail(422, error, REFUSED[error] ?? "Refused");
}

/** The asked period, the last 30 days by default (`today`: where the scope is), or null when it is not one (statistics cover up to 366 days). */
export function periodOf(q: { since?: string; until?: string }, today: string) {
  if (!q.since && !q.until) return presetPeriod("30d", today);
  if (!q.since || !q.until || q.since < "2000-01-01" || q.since > q.until || daysBetween(q.since, q.until) >= 366) return null;
  return { since: q.since, until: q.until };
}
const BAD_PERIOD = fail(400, "invalid_query", "Send since and until together, up to 366 days");

/** One tracked ad account, or every tracked one in a currency (amounts in different currencies are never added up), with the period and the accounts its figures are of. */
async function viewOf(q: { adAccountId?: string; currency?: string; since?: string; until?: string }) {
  if (Boolean(q.adAccountId) === Boolean(q.currency)) return fail(400, "invalid_query", "Send either adAccountId or currency");
  const scopes = await statsScopes();
  const account = scopes.accounts.find((a) => a.id === q.adAccountId);
  const currency = account?.currency ?? scopes.currencies.find((c) => c.currency === q.currency)?.currency;
  if (!currency) return NOT_FOUND;
  const scope: Scope = account ? { kind: "account", id: account.id } : { kind: "currency", currency };
  const period = periodOf(q, scopeToday(scopes, scope));
  if (!period) return BAD_PERIOD;
  const sp = await scopePeriod(scope, period);
  const withDays = sp.missing.map(({ id, name, gap }) => ({ id, name, missing: gap }));
  return { sp, currency, complete: sp.missing.length === 0, incompleteAdAccounts: withDays };
}
/** False: days of an ad account are missing, because they were never read (`start`) or its sync stopped (`end`). The figures are of the other accounts; without any other there is no cost, and spend is only what was read. */
const complete = z.boolean();
const incompleteAdAccounts = z.array(z.object({ id: z.string(), name: z.string(), missing: z.enum(["start", "end"]) }));

const leadFields = {
  id: z.string(),
  version: z.number().int(),
  createdAt: at,
  updatedAt: at,
  stage: z.enum(LEAD_STAGES),
  valueMinor: minor,
  currency: z.string().nullable(),
  organic: z.boolean(),
  platform: z.string().nullable(),
  adAccountId: z.string().nullable(),
  form: named,
  campaign: named,
  adset: named,
  ad: named,
  owner: z.object({ id: z.string(), name: piiField(z.string().nullable()) }).nullable(),
  inCrm: z.boolean(),
  firstContactAt: at.nullable(),
  followUpAt: at.nullable(),
  meetingAt: at.nullable(),
  meetingBookedAt: at.nullable(),
  noShowAt: at.nullable(),
  qualifiedAt: at.nullable(),
  wonAt: at.nullable(),
  closedAt: at.nullable(),
  /** The person's data was deleted; the lead stays for the statistics. */
  erased: z.boolean(),
  /** A member took the lead out of the statistics (a troll, a test): no figure here counts it. */
  excludedFromStats: z.boolean(),
  name: piiField(z.string().nullable()),
  email: piiField(z.string().nullable()),
  phone: piiField(z.string().nullable()),
  crmRef: piiField(z.string().nullable()),
};
/** `key`: Meta's name of the field. A question that is only the words of a long key may have been cut there. */
const answers = piiField(z.array(z.object({ key: z.string(), question: z.string(), answer: z.string() })));

type LeadView = Pick<
  ExportLeadRow,
  "id" | "version" | "createdTime" | "updatedAt" | "stage" | "value" | "currency" | "organic" | "platform" | "adAccountId" | "formId" | "formName" | "campaignId" | "adsetId" | "adId" | "ownerId" | "inCrm" | "firstContactAt" | "followUpAt" | "meetingAt" | "meetingBookedAt" | "noShowAt" | "qualifiedAt" | "wonAt" | "closedAt" | "excludedAt" | "fullName" | "email" | "phone" | "crmRef"
> & { campaignName: string | null; adsetName: string | null; adName: string | null; ownerName: string | null; erased: boolean };

const withName = (id: string | null, name: string | null) => (id ? { id, name } : null);
const leadView = (l: LeadView) => ({
  id: l.id,
  version: l.version,
  createdAt: iso(l.createdTime),
  updatedAt: iso(l.updatedAt),
  stage: l.stage,
  valueMinor: toMinorUnits(l.value, l.currency),
  currency: l.currency,
  organic: l.organic,
  platform: l.platform,
  adAccountId: l.adAccountId,
  form: withName(l.formId, l.formName),
  campaign: withName(l.campaignId, l.campaignName),
  adset: withName(l.adsetId, l.adsetName),
  ad: withName(l.adId, l.adName),
  owner: withName(l.ownerId, l.ownerName),
  inCrm: l.inCrm,
  firstContactAt: isoOrNull(l.firstContactAt),
  followUpAt: isoOrNull(l.followUpAt),
  meetingAt: isoOrNull(l.meetingAt),
  meetingBookedAt: isoOrNull(l.meetingBookedAt),
  noShowAt: isoOrNull(l.noShowAt),
  qualifiedAt: isoOrNull(l.qualifiedAt),
  wonAt: isoOrNull(l.wonAt),
  closedAt: isoOrNull(l.closedAt),
  erased: l.erased,
  excludedFromStats: l.excludedAt !== null,
  name: l.fullName,
  email: l.email,
  phone: l.phone,
  crmRef: l.crmRef,
});

const origin = (key: Principal): Origin => ({ kind: "api_key", id: key.id, name: key.name });
// Lower case, as Postgres writes it: an erasure looks for what was stored under the id.
const leadId = z.object({ id: z.uuid().toLowerCase() });
const revoked = { ok: false, status: 409, code: "key_revoked", message: "This API key was revoked" } as const;

export const leadQuery = z.object({ stage: z.enum(LEAD_STAGES).optional(), adAccountId: metaId.optional(), campaignId: metaId.optional(), createdFrom: since2000.optional(), createdTo: since2000.optional(), updatedSince: since2000.optional(), cursor, limit });

/** One page of leads; `exact` finds a person by a whole value (AI clients only: the API would confirm guesses). */
export async function leadList(query: z.output<typeof leadQuery>, exact?: LeadFilters["exact"]) {
  const position = query.cursor ? decodeCursor(query.cursor, z.object({ createdTime: since2000, id: z.uuid() })) : null;
  if (query.cursor && !position) return BAD_CURSOR;
  const date = (value?: string) => (value ? new Date(value) : undefined);
  const rows = await leadsAfter(
    { stage: query.stage, adAccountId: query.adAccountId, campaignId: query.campaignId, from: date(query.createdFrom), to: date(query.createdTo), updatedSince: date(query.updatedSince), exact },
    position && { createdTime: new Date(position.createdTime), id: position.id },
    query.limit + 1,
  );
  const items = rows.slice(0, query.limit);
  const last = items[items.length - 1];
  return { ok: true as const, value: { items: items.map(leadView), nextCursor: rows.length > items.length ? encodeCursor({ createdTime: iso(last.createdTime), id: last.id }) : null } };
}

// ---- Routes

export const routes = [
  defineRoute({
    method: "GET",
    path: "/ad-accounts",
    scope: "read",
    summary: "Ad accounts",
    response: z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), currency: z.string(), timeZone: z.string(), tracked: z.boolean(), lastSyncedAt: at.nullable() })) }),
    run: async () => ({ ok: true, value: { items: (await listAccounts()).map((a) => ({ ...a, lastSyncedAt: isoOrNull(a.lastSyncedAt) })) } }),
  }),
  defineRoute({
    method: "GET",
    path: "/stats",
    scope: "read",
    summary:
      "Totals of a period: spend, leads, sales. Leads count on the day they came in, whatever happened to them later. Costs and roas are those of leads from forms: they leave out otherGoalsSpendMinor, what went to something else, and organic leads. With complete false, incompleteAdAccounts have days missing: the figures leave them out, or, without any other account, costs and roas are null and spend is only what was read",
    query: z.object({ ...scopeQuery, includeOrganic: flag }),
    response: z.object({
      since: z.string(),
      until: z.string(),
      currency: z.string(),
      complete,
      incompleteAdAccounts,
      spendMinor: minor,
      otherGoalsSpendMinor: minor,
      revenueMinor: minor,
      impressions: z.number(),
      clicks: z.number(),
      leads: z.number(),
      contacted: z.number(),
      meetings: z.number(),
      noShows: z.number(),
      qualified: z.number(),
      won: z.number(),
      lost: z.number(),
      disqualified: z.number(),
      unreachable: z.number(),
      costPerLeadMinor: minor,
      costPerMeetingMinor: minor,
      costPerQualifiedMinor: minor,
      customerCostMinor: minor,
      averageDealMinor: minor,
      roas: z.number().nullable(),
      ctr: z.number().nullable(),
      showRate: z.number().nullable(),
      medianFirstContactSeconds: z.number().nullable(),
      medianToWonSeconds: z.number().nullable(),
    }),
    run: async ({ query }) => {
      const found = await viewOf(query);
      if ("ok" in found) return found;
      const { figures: t } = await scopeFigures(found.sp, { before: false, organic: query.includeOrganic === "true", waits: true });
      const money = (value: number | null) => toMinorUnits(value, found.currency);
      return {
        ok: true,
        value: {
          ...t,
          ...found.sp.period,
          currency: found.currency,
          complete: found.complete,
          incompleteAdAccounts: found.incompleteAdAccounts,
          spendMinor: money(t.spend),
          otherGoalsSpendMinor: money(t.otherSpend),
          revenueMinor: money(t.revenue),
          costPerLeadMinor: money(t.cpl),
          costPerMeetingMinor: money(t.costPerMeeting),
          costPerQualifiedMinor: money(t.costPerQualified),
          customerCostMinor: money(t.cac),
          averageDealMinor: money(t.averageDeal),
          medianFirstContactSeconds: t.medianFirstContactS,
          medianToWonSeconds: t.medianToWonS,
        },
      };
    },
  }),
  defineRoute({
    method: "GET",
    path: "/stats/trend",
    scope: "read",
    summary: "Spend and leads per day, without incompleteAdAccounts; spendMinor is null on a day that was not read",
    query: z.object(scopeQuery),
    response: z.object({ currency: z.string(), complete, incompleteAdAccounts, items: z.array(z.object({ day: z.string(), spendMinor: minor, leads: z.number() })) }),
    run: async ({ query }) => {
      const found = await viewOf(query);
      if ("ok" in found) return found;
      const days = await trend(found.sp);
      return { ok: true, value: { currency: found.currency, complete: found.complete, incompleteAdAccounts: found.incompleteAdAccounts, items: days.map((d) => ({ day: d.day, spendMinor: toMinorUnits(d.spend, found.currency), leads: d.leads })) } };
    },
  }),
  defineRoute({
    method: "GET",
    path: "/stats/breakdown",
    scope: "read",
    summary: "Results by campaign, ad set, ad or creative: the 200 with the highest spend. costPerLeadMinor is null for what is not for leads of forms, and while days are missing (complete false)",
    query: z.object({ ...scopeQuery, level: z.enum(LEVELS).default("campaign") }),
    response: z.object({
      currency: z.string(),
      complete,
      incompleteAdAccounts,
      items: z.array(
        z.object({ id: z.string(), name: z.string(), campaignName: z.string().nullable(), ads: z.number(), spendMinor: minor, costPerLeadMinor: minor, revenueMinor: minor, impressions: z.number(), clicks: z.number(), leads: z.number(), meetings: z.number(), qualified: z.number(), won: z.number() }),
      ),
    }),
    run: async ({ query }) => {
      const found = await viewOf(query);
      if ("ok" in found) return found;
      const rows = await breakdown(query.level, await scopeFigures(found.sp, { before: false }));
      return { ok: true, value: { currency: found.currency, complete: found.complete, incompleteAdAccounts: found.incompleteAdAccounts, items: rows.map((r) => ({ ...r, id: r.key, spendMinor: toMinorUnits(r.spend, found.currency), costPerLeadMinor: toMinorUnits(r.bought.leads ? r.bought.spend / r.bought.leads : null, found.currency), revenueMinor: toMinorUnits(r.revenue, found.currency) })) } };
    },
  }),
  defineRoute({
    method: "GET",
    path: "/ad-accounts/{id}/analysis",
    scope: "read",
    summary: "Ads, ad sets or campaigns of an account with the verdict of the team's rules: the 200 with the highest spend",
    params: z.object({ id: metaId }),
    query: z.object({ ...range, level: z.enum(ANALYSIS_LEVELS).default("ad"), lane: z.enum(LANES).optional() }),
    response: z.object({
      since: z.string(),
      until: z.string(),
      currency: z.string(),
      complete,
      basis: z.object({ kind: z.enum(["campaign", "target", "average"]), costPerLeadMinor: minor }),
      total: z.number(),
      items: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          parentName: z.string().nullable(),
          status: z.string().nullable(),
          format: z.string().nullable(),
          lane: z.enum(LANES),
          reasons: z.array(z.string()),
          maxCostPerLeadMinor: minor,
          spendMinor: minor,
          costPerLeadMinor: minor,
          costPerQualifiedMinor: minor,
          customerCostMinor: minor,
          impressions: z.number(),
          clicks: z.number(),
          leads: z.number(),
          qualified: z.number(),
          won: z.number(),
          ctr: z.number().nullable(),
          hookRate: z.number().nullable(),
          holdRate: z.number().nullable(),
          outboundClicks: z.number().nullable(),
          purchases: z.number().nullable(),
          purchaseValueMinor: minor,
          roasMeta: z.number().nullable(),
          revenueMinor: minor,
          roasLeads: z.number().nullable(),
        }),
      ),
    }),
    run: async ({ params, query }) => {
      const account = await accountDetail(params.id);
      if (!account) return NOT_FOUND;
      const { since, until, level, lane } = query;
      const custom = since || until ? { period: "custom", since, until } : {};
      const filters = parseAnalysisFilters({ ...custom, level, lane }, localTime(new Date(), account.timeZone).date, null);
      if (filters.rangeInvalid) return fail(400, "invalid_query", "Send since and until together, not after today and within the stored 37 months");
      const { basis, gap, rows } = await adAnalysis(account, filters, await scoreRules());
      const money = (value: number | null) => toMinorUnits(value, account.currency);
      return {
        ok: true,
        value: {
          ...filters.period,
          currency: account.currency,
          complete: gap === null,
          basis: { kind: basis.kind, costPerLeadMinor: money(basis.cpl) },
          total: rows.length,
          items: rows.slice(0, ROW_LIMIT).map((r) => ({
            ...r,
            id: r.key,
            parentName: r.parent,
            lane: r.verdict.lane,
            reasons: r.verdict.reasons.map((reason) => reason.kind),
            maxCostPerLeadMinor: money(r.maxCpl),
            spendMinor: money(r.spend),
            costPerLeadMinor: money(r.cpl),
            costPerQualifiedMinor: money(r.costPerQualified),
            customerCostMinor: money(r.cac),
            purchaseValueMinor: money(r.purchaseValue),
            revenueMinor: money(r.revenue),
          })),
        },
      };
    },
  }),
  defineRoute({
    method: "GET",
    path: "/alerts",
    scope: "read",
    summary: "Open alerts, newest first (up to 200). Value and threshold are in the unit of the rule: an amount in currency, a frequency or a percentage",
    response: z.object({
      total: z.number(),
      items: z.array(z.object({ id: z.string(), kind: z.string(), subjectType: z.string(), subjectId: z.string(), subjectName: z.string(), adAccountId: z.string().nullable(), currency: z.string(), value: z.number(), threshold: z.number(), windowDays: z.number(), openedAt: at, snoozedUntil: at.nullable() })),
    }),
    run: async () => {
      const { rows, count } = await openAlerts();
      return { ok: true, value: { total: count, items: rows.map((r) => ({ ...r, adAccountId: r.accountId, openedAt: iso(r.openedAt), snoozedUntil: isoOrNull(r.snoozedUntil) })) } };
    },
  }),
  defineRoute({
    method: "GET",
    path: "/changes",
    scope: "read",
    summary: "Changes ADTsunami made in ad accounts, newest first. Budgets are in the currency's smallest unit at Meta; for an edit, before and after are JSON texts with the settings that changed; for a copy, after is its name",
    query: z.object({ adAccountId: metaId.optional(), objectType: z.enum(AD_CHANGE_OBJECTS).optional(), objectId: metaId.optional(), cursor, limit }),
    response: z.object({
      items: z.array(
        z.object({
          id: z.string(),
          requestedAt: at,
          adAccountId: z.string(),
          objectType: z.enum(AD_CHANGE_OBJECTS),
          objectId: z.string(),
          objectName: z.string(),
          field: z.enum(AD_CHANGE_FIELDS),
          before: z.string(),
          after: z.string(),
          currency: z.string().nullable(),
          state: z.enum(AD_CHANGE_STATES),
          errorCode: z.string().nullable().describe(`Why it failed. With one of these nobody knows whether the change was made: ${UNKNOWN_OUTCOMES.join(", ")}.`),
          actor: z.enum(AD_CHANGE_ACTORS),
          memberName: piiField(z.string().nullable()),
        }),
      ),
      nextCursor,
    }),
    run: async ({ query }) => {
      const position = query.cursor ? decodeCursor(query.cursor, leadId) : null;
      if (query.cursor && !position) return BAD_CURSOR;
      const rows = await changeHistory({ accountId: query.adAccountId, objectType: query.objectType, objectId: query.objectId, after: position?.id }, query.limit + 1);
      const items = rows.slice(0, query.limit);
      return { ok: true, value: { items: items.map((r) => ({ ...r, ...changeSides(r), requestedAt: iso(r.requestedAt) })), nextCursor: rows.length > items.length ? encodeCursor({ id: items[items.length - 1].id }) : null } };
    },
  }),
  defineRoute({
    method: "GET",
    path: "/leads",
    scope: "read",
    summary: "Leads, newest first. To follow changes, ask with updatedSince set to a minute before your previous round began, and skip an id and updatedAt you already have",
    query: leadQuery,
    response: z.object({ items: z.array(z.object(leadFields)), nextCursor }),
    run: ({ query }) => leadList(query),
  }),
  defineRoute({
    method: "GET",
    path: "/leads/{id}",
    scope: "read",
    summary: "One lead with its form answers and history, oldest first",
    params: leadId,
    response: z.object({
      ...leadFields,
      answers,
      history: z.array(
        z.object({
          id: z.string(),
          type: z.enum(LEAD_EVENT_TYPES),
          at,
          /** Null: ADTsunami itself. A member's name needs pii:read; an outside author's name is the key's or the app's. */
          author: z.object({ kind: z.enum(["member", ...ORIGIN_KINDS]), id: z.string().nullable(), originName: z.string().nullable(), memberName: piiField(z.string().nullable()) }).nullable(),
          from: z.string().nullable(),
          to: z.string().nullable(),
          contactKind: z.enum(CONTACT_KINDS).nullable(),
          text: piiField(z.string().nullable()),
        }),
      ),
    }),
    run: async ({ params }) => {
      const found = await leadDetail(params.id);
      if (!found) return NOT_FOUND;
      const { lead, ad, owner, history } = found;
      return {
        ok: true,
        value: {
          ...leadView({ ...lead, campaignName: ad?.campaignName ?? null, adsetName: ad?.adsetName ?? null, adName: ad?.name ?? null, ownerName: owner?.name ?? null, erased: lead.erasedAt !== null }),
          answers: lead.answers,
          history: history.map((e) => ({
            id: e.id,
            type: e.type,
            at: iso(e.createdAt),
            author: e.originKind ? { kind: e.originKind, id: null, originName: e.originName, memberName: null } : e.actorId ? { kind: "member" as const, id: e.actorId, originName: null, memberName: e.actorName } : null,
            from: e.fromValue,
            to: e.toValue,
            contactKind: e.contactKind,
            text: e.body,
          })),
        },
      };
    },
  }),
  defineRoute({
    method: "PATCH",
    path: "/leads/{id}",
    scope: "write",
    summary: "Change a lead's stage, value, meeting or follow-up, all of it or nothing. version is the one you read",
    params: leadId,
    body: z.strictObject({
      version: z.number().int().min(1),
      stage: z.enum(LEAD_STAGES).optional(),
      valueMinor: z.number().int().min(0).nullable().optional(),
      currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
      meetingAt: at.nullable().optional(),
      followUpAt: at.nullable().optional(),
    }),
    response: z.object({ id: z.string(), version: z.number() }),
    run: async ({ principal, params, body }) => {
      const { version, stage, valueMinor, currency, meetingAt, followUpAt } = body;
      if ((valueMinor === undefined) !== (currency === undefined) || (valueMinor === null) !== (currency === null)) return refused("value_invalid");
      const value = valueMinor === undefined || valueMinor === null ? valueMinor : fromMinor(valueMinor, currency as string);
      // The column holds 2 decimal places: 1.234 KWD cannot be stored.
      if (valueMinor !== undefined && valueMinor !== null && !/\.\d\d$/.test(value ?? "")) return refused("value_invalid");
      return atomically(async (tx) => {
        if (!(await keyStillWorks(tx, principal.id))) return revoked;
        const changed = await updateLead(params.id, origin(principal), version, { stage, value, currency, meetingAt }, tx);
        if (!changed.ok) return refused(changed.error);
        const planned = followUpAt === undefined ? changed : await setFollowUp(params.id, origin(principal), changed.version, followUpAt === null ? null : new Date(followUpAt), tx);
        return planned.ok ? { ok: true, value: { id: params.id, version: planned.version } } : refused(planned.error);
      });
    },
  }),
  defineRoute({
    method: "POST",
    path: "/leads/{id}/notes",
    scope: "write",
    summary: "Add a note to a lead's history",
    params: leadId,
    body: z.strictObject({ text: z.string().trim().min(1).max(5000) }),
    response: z.object({ leadId: z.string() }),
    run: ({ principal, params, body, idempotencyKey }) =>
      once(principal.id, idempotencyKey as string, "lead.note", [params.id, body], async (tx) => {
        if (!(await keyStillWorks(tx, principal.id))) return revoked;
        const added = await addNote(params.id, origin(principal), body.text, tx);
        return added.ok ? { ok: true, status: 201, value: { leadId: params.id } } : refused(added.error);
      }),
  }),
  defineRoute({
    method: "POST",
    path: "/leads/{id}/contacts",
    scope: "write",
    summary: "Log a contact; a new lead moves to contacted",
    params: leadId,
    body: z.strictObject({ kind: z.enum(CONTACT_KINDS), note: z.string().trim().max(5000).optional() }),
    response: z.object({ leadId: z.string(), version: z.number() }),
    run: ({ principal, params, body, idempotencyKey }) =>
      once(principal.id, idempotencyKey as string, "lead.contact", [params.id, body], async (tx) => {
        if (!(await keyStillWorks(tx, principal.id))) return revoked;
        const logged = await logContact(params.id, origin(principal), body.kind, body.note, tx);
        return logged.ok ? { ok: true, status: 201, value: { leadId: params.id, version: logged.version } } : refused(logged.error);
      }),
  }),
];

export const api = createApi({
  title: "ADTsunami",
  version: "1",
  baseUrl: process.env.BETTER_AUTH_URL ?? "",
  // Database errors carry the query's values (names, notes): they stop here.
  routes: routes.map((route) => ({ ...route, run: (context) => withoutQueryValues(route.run(context)) })),
  authenticate: (request) => withoutQueryValues(authenticateKey(request)),
  limit: ({ id }) => (allow(`api:${id}`, PER_MINUTE, 60_000) ? { ok: true } : { ok: false, retryAfterS: secondsLeft(`api:${id}`) }),
  onError: (route, error) => console.error(`api: ${route} failed (${error instanceof Error ? error.name : "unknown"})`),
});

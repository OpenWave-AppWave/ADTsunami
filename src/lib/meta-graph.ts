import { createHmac } from "node:crypto";
import { z } from "zod";
import type { AdObject } from "@/db/schema";
import { type EditableAd, type EditableObject, type LiveObject, type ObjectSetup, type ObjectTree, parseEditable, parseEditableAd, parseLiveObject, parseSetup, parseTree } from "@/lib/ad-object";
import { type LiveAdset, parseLiveAdset } from "@/lib/ad-join";
import type { Place } from "@/lib/ad-edit-text";
import {
  AD_EDIT_FIELDS,
  AD_FIELDS,
  AD_LIST_FIELDS,
  AD_PREVIEW_FIELDS,
  AD_STATUS_FIELDS,
  ADSET_EDIT_FIELDS,
  ADSET_FIELDS,
  ADSET_LIST_FIELDS,
  ADSET_JOIN_FIELDS,
  ADSET_SETUP_FIELDS,
  ADSET_TREE_FIELDS,
  adsRequest,
  CAMPAIGN_EDIT_FIELDS,
  CAMPAIGN_FIELDS,
  CAMPAIGN_SETUP_FIELDS,
  CAMPAIGN_TREE_FIELDS,
  type HttpResult,
  DSA_FIELDS,
  LOCATION_TYPES,
  MEMBER_TIMEOUT_MS,
  PAGE_CHAT_FIELDS,
  PIXEL_FIELDS,
  type SEARCH_LOCALES,
  VIDEO_FIELDS,
  VIDEO_STATUS_FIELDS,
  waitFor,
} from "@/lib/ads-http";
import { type CreativeRead, graphPreviewHtml, parseGraphCreative, type PreviewFormat, previewSrc } from "@/lib/ad-preview";
import { campaignStatus } from "@/lib/ad-status";
import { type AdAccountInfo, type AdInfo, type AdPixel, type AdList, type AdsetInfo, type Breakdown, type BreakdownLevel, type CampaignDayRow, type CampaignInfo, type Outcome, ownStatus, type ProviderError, type ReachById, type ReachLevel, type VideoState, type Window } from "@/lib/ads-types";
import { type FormStatus, formStatus, LIVE_FORM_FIELDS, type LiveForm, readLiveForm } from "@/lib/lead-form";
import { metaAmountToMajor } from "@/lib/meta-currency";
import { BREAKDOWN_FIELDS, BREAKDOWNS, type Dimension, INSIGHTS_FIELDS, parseBreakdownRows, parseInsightRows } from "@/lib/meta-insights";
import { isTimeZone } from "@/lib/report-period";
import { toStorable } from "@/lib/storable";

export type NativeCredentials = { appId: string; appSecret: string; token: string };
type Options = { timeoutMs?: number; deadline?: number };

/** Proof that the caller knows the app secret (Graph "appsecret_proof"): a stolen token alone is not enough. */
export const appsecretProof = (token: string, appSecret: string) => createHmac("sha256", appSecret).update(token).digest("hex");

const graphError = z.object({ error: z.object({ code: z.number(), error_subcode: z.number().optional(), is_transient: z.boolean().optional() }) });
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80000, 80003, 80004, 80005, 80014]);

const pct = z.number().optional();
const HEADERS = {
  "x-business-use-case-usage": z.record(z.string(), z.array(z.object({ call_count: pct, total_cputime: pct, total_time: pct, estimated_time_to_regain_access: pct }))),
  "x-ad-account-usage": z.object({ acc_id_util_pct: pct, reset_time_duration: pct }),
  "x-app-usage": z.object({ call_count: pct, total_cputime: pct, total_time: pct }),
  "x-fb-ads-insights-throttle": z.object({ app_id_util_pct: pct, acc_id_util_pct: pct }),
};

/** One of Meta's usage headers (JSON in a header), or null when absent or not in the documented shape. */
function usage<K extends keyof typeof HEADERS>(headers: Headers | null, name: K): z.infer<(typeof HEADERS)[K]> | null {
  try {
    const parsed = HEADERS[name].safeParse(JSON.parse(headers?.get(name) ?? "null"));
    // Validated above; TypeScript cannot narrow a union of schemas by the generic key.
    return parsed.success ? (parsed.data as z.infer<(typeof HEADERS)[K]>) : null;
  } catch {
    return null;
  }
}

/** How long Meta asks us to stay away: the larger of the business-use-case and ad-account hints. */
export function rateLimitWait(headers: Headers | null, now = Date.now()): Date {
  const minutes = Object.values(usage(headers, "x-business-use-case-usage") ?? {}).flat().map((e) => e.estimated_time_to_regain_access ?? 0);
  const seconds = usage(headers, "x-ad-account-usage")?.reset_time_duration ?? 0;
  return waitFor(Math.max(0, ...minutes.map((m) => m * 60_000), seconds * 1000), now);
}

/**
 * Usage close to Meta's limits (75 % or more): app-wide pressure pauses the whole connection, account pressure only the
 * account. Values in these headers are percentages.
 */
export function usagePressure(headers: Headers | null): "connection" | "account" | null {
  const app = usage(headers, "x-app-usage");
  const insights = usage(headers, "x-fb-ads-insights-throttle");
  if ([app?.call_count, app?.total_cputime, app?.total_time, insights?.app_id_util_pct].some((v) => (v ?? 0) >= 75)) return "connection";
  const buc = Object.values(usage(headers, "x-business-use-case-usage") ?? {}).flat().flatMap((e) => [e.call_count, e.total_cputime, e.total_time]);
  const account = [usage(headers, "x-ad-account-usage")?.acc_id_util_pct, insights?.acc_id_util_pct, ...buc];
  return account.some((v) => (v ?? 0) >= 75) ? "account" : null;
}

/** Maps a failed Graph call to the app's error kinds. `accountCall`: the request was about one ad account (/act_…). */
export function classifyGraphError(result: HttpResult, accountCall: boolean, now = Date.now()): ProviderError {
  if (!result.ok) return { kind: "transient", code: result.error };
  const parsed = graphError.safeParse(result.body);
  if (!parsed.success) return result.status >= 500 ? { kind: "transient", code: `http_${result.status}` } : { kind: "invalid", code: `http_${result.status}` };
  const { code, error_subcode: sub, is_transient: transient } = parsed.data.error;
  if (code === 190 || code === 102) return { kind: "auth", scope: "connection", code: `meta_${code}` };
  if (code === 10 || (code >= 200 && code <= 299) || (code === 100 && sub === 33 && accountCall)) return { kind: "auth", scope: accountCall ? "account" : "connection", code: `meta_${code}` };
  if (RATE_LIMIT_CODES.has(code)) return { kind: "rate_limited", until: rateLimitWait(result.headers, now) };
  if (code === 1 || code === 2 || transient || result.status >= 500) return { kind: "transient", code: `meta_${code}` };
  return { kind: "invalid", code: sub ? `meta_${code}_${sub}` : `meta_${code}` };
}

const tokenInfo = z.object({
  data: z.object({
    app_id: z.string().optional(),
    is_valid: z.boolean(),
    expires_at: z.number().optional(),
    scopes: z.array(z.string()).optional(),
  }),
});

/** What Meta says about a token, asked with the app's own credentials (app ID and secret). */
export async function debugToken(credentials: NativeCredentials, options: Options = {}): Promise<Outcome<{ appId: string | null; valid: boolean; scopes: string[]; expiresAt: Date | null }>> {
  const result = await adsRequest("meta", "GET", "/debug_token", {
    bearer: `${credentials.appId}|${credentials.appSecret}`,
    query: { input_token: credentials.token },
    timeoutMs: options.timeoutMs,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
  const parsed = tokenInfo.safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const { app_id, is_valid, expires_at, scopes } = parsed.data.data;
  return { ok: true, value: { appId: app_id ?? null, valid: is_valid, scopes: scopes ?? [], expiresAt: expires_at ? new Date(expires_at * 1000) : null } };
}

// No list asks for more than 500 rows at a time.
const openPage = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item).max(500), paging: z.object({ cursors: z.object({ after: z.string().max(500).optional() }).optional(), next: z.string().optional() }).optional() });
// More announced without the way to it is a broken answer: read as the last page, it would make a list look whole.
const page = <T extends z.ZodType>(item: T) => openPage(item).refine((p) => !p.paging?.next || Boolean(p.paging.cursors?.after));

const accountItem = z.object({
  account_id: z.string().regex(/^\d{1,32}$/),
  name: z.string(),
  account_status: z.number().int(),
  disable_reason: z.number().int().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  timezone_name: z.string().max(64),
  amount_spent: z.string().regex(/^\d{1,20}$/).optional(),
  spend_cap: z.string().regex(/^\d{1,20}$/).optional(),
});
const MAX_PAGES = 100;

/** Every ad account the token reaches (cursor paging against the fixed host, never Meta's `next` URL). */
export async function listAdAccounts(credentials: NativeCredentials, options: Options = {}): Promise<Outcome<AdAccountInfo[]>> {
  const accounts: AdAccountInfo[] = [];
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("meta", "GET", "/me/adaccounts", {
      bearer: credentials.token,
      query: {
        fields: "account_id,name,account_status,disable_reason,currency,timezone_name,amount_spent,spend_cap",
        limit: "100",
        appsecret_proof: appsecretProof(credentials.token, credentials.appSecret),
        ...(after && { after }),
      },
      timeoutMs: options.timeoutMs,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
    const parsed = page(accountItem).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    for (const a of parsed.data.data) {
      if (!isTimeZone(a.timezone_name)) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
      accounts.push({
        id: a.account_id,
        name: toStorable(a.name),
        status: a.account_status,
        disableReason: a.disable_reason ?? 0,
        currency: a.currency,
        timeZone: a.timezone_name,
        amountSpentMinor: a.amount_spent === undefined ? null : BigInt(a.amount_spent),
        spendCapMinor: a.spend_cap === undefined ? null : BigInt(a.spend_cap),
      });
    }
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: accounts };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

const offsetAmount = z.string().regex(/^\d{1,20}$/).optional();
const campaignItem = z.object({
  id: z.string().regex(/^\d{1,32}$/),
  name: z.string(),
  objective: z.string().max(100).optional(),
  effective_status: z.string().max(50).optional(),
  daily_budget: offsetAmount,
  lifetime_budget: offsetAmount,
  budget_remaining: offsetAmount,
});
// Meta reports a budget the campaign does not have as "0" (it lives on the ad sets).
const budget = (value: string | undefined, currency: string) => (value === undefined || value === "0" ? null : metaAmountToMajor(BigInt(value), currency));
// Without the filter Meta leaves archived campaigns out; a list that asks for deleted ones is refused.
const CAMPAIGN_EFFECTIVE_STATUSES = JSON.stringify(["ACTIVE", "PAUSED", "ARCHIVED", "IN_PROCESS", "WITH_ISSUES"]);

/** Every object on one edge of an ad account (campaigns, ad sets, ads): the whole list or an error, never part of it. */
async function accountObjects<T extends z.ZodType>(credentials: NativeCredentials, accountId: string, edge: "campaigns" | "adsets" | "ads", fields: string, effectiveStatus: string, item: T, options: Options): Promise<Outcome<z.infer<T>[]>> {
  const found: z.infer<T>[] = [];
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("meta", "GET", `/act_${accountId}/${edge}`, {
      bearer: credentials.token,
      query: {
        fields,
        effective_status: effectiveStatus,
        limit: "500",
        appsecret_proof: appsecretProof(credentials.token, credentials.appSecret),
        ...(after && { after }),
      },
      timeoutMs: options.timeoutMs,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, true) };
    const parsed = page(item).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    found.push(...parsed.data.data);
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: found };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

/**
 * Every campaign of an ad account with its status (`effective_status`) and its own budget (in Meta's offset units of
 * the account `currency`, returned in major units), archived ones included. One no longer listed is deleted.
 */
export async function campaigns(credentials: NativeCredentials, accountId: string, currency: string, options: Options = {}): Promise<Outcome<CampaignInfo[]>> {
  const fields = "id,name,objective,effective_status,daily_budget,lifetime_budget,budget_remaining";
  const listed = await accountObjects(credentials, accountId, "campaigns", fields, CAMPAIGN_EFFECTIVE_STATUSES, campaignItem, options);
  if (!listed.ok) return listed;
  return {
    ok: true,
    value: listed.value.map((c) => ({
      id: c.id,
      name: toStorable(c.name),
      objective: c.objective ?? null,
      status: campaignStatus(c.effective_status),
      dailyBudget: budget(c.daily_budget, currency),
      lifetimeBudget: budget(c.lifetime_budget, currency),
      // Remaining is only meaningful next to a lifetime budget.
      budgetRemaining: c.lifetime_budget && c.lifetime_budget !== "0" && c.budget_remaining !== undefined ? metaAmountToMajor(BigInt(c.budget_remaining), currency) : null,
    })),
  };
}

// Not DELETED: Meta does not return deleted ad sets and ads on these edges. One no longer listed is deleted.
// Each edge takes only the statuses its objects can have.
const ADSET_STATUSES = ["ACTIVE", "PAUSED", "ARCHIVED", "CAMPAIGN_PAUSED", "IN_PROCESS", "WITH_ISSUES"];
const AD_STATUSES = [...ADSET_STATUSES, "ADSET_PAUSED", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO"];
const objectId = z.string().regex(/^\d{1,32}$/);
const objectItem = z.object({ id: objectId, name: z.string(), campaign_id: objectId, status: z.string().max(50).optional(), effective_status: z.string().max(50).optional() });
const adsetItem = objectItem.extend({ daily_budget: offsetAmount, lifetime_budget: offsetAmount });
const listedAdItem = objectItem.extend({ adset_id: objectId });
const objectState = (o: z.infer<typeof objectItem>) => ({ ownStatus: ownStatus(o.status), effectiveStatus: o.effective_status?.toUpperCase() ?? null });

/** Every ad set of an ad account but deleted ones, with its own switch and budget (feature 022). */
export async function adsets(credentials: NativeCredentials, accountId: string, currency: string, options: Options = {}): Promise<Outcome<AdsetInfo[]>> {
  const listed = await accountObjects(credentials, accountId, "adsets", ADSET_LIST_FIELDS, JSON.stringify(ADSET_STATUSES), adsetItem, options);
  if (!listed.ok) return listed;
  return {
    ok: true,
    value: listed.value.map((s) => ({ id: s.id, name: toStorable(s.name), campaignId: s.campaign_id, ...objectState(s), dailyBudget: budget(s.daily_budget, currency), lifetimeBudget: budget(s.lifetime_budget, currency) })),
  };
}

/** Every ad of an ad account but deleted ones, with its own switch (feature 022). */
export async function ads(credentials: NativeCredentials, accountId: string, options: Options = {}): Promise<Outcome<AdList>> {
  const listed = await accountObjects(credentials, accountId, "ads", AD_LIST_FIELDS, JSON.stringify(AD_STATUSES), listedAdItem, options);
  if (!listed.ok) return listed;
  return { ok: true, value: { ads: listed.value.map((a) => ({ id: a.id, name: toStorable(a.name), adsetId: a.adset_id, campaignId: a.campaign_id, ...objectState(a), readAt: null })), complete: true } };
}

// Deleted and archived campaigns and ads are left out of insights unless asked for, and their past results must stay.
const ALL_CAMPAIGN_STATUSES = JSON.stringify([
  { field: "campaign.effective_status", operator: "IN", value: ["ACTIVE", "PAUSED", "DELETED", "ARCHIVED", "IN_PROCESS", "WITH_ISSUES", "CAMPAIGN_PAUSED"] },
  {
    field: "ad.effective_status",
    operator: "IN",
    value: ["ACTIVE", "PAUSED", "DELETED", "ARCHIVED", "IN_PROCESS", "WITH_ISSUES", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO"],
  },
]);

/** Splits a day range into three nearly equal parts (YYYY-MM-DD, inclusive). */
export function splitRange(since: string, until: string): [string, string][] {
  const start = Date.parse(`${since}T00:00:00Z`);
  const days = Math.round((Date.parse(`${until}T00:00:00Z`) - start) / 86_400_000) + 1;
  const day = (offset: number) => new Date(start + offset * 86_400_000).toISOString().slice(0, 10);
  const size = Math.ceil(days / 3);
  const parts: [string, string][] = [];
  for (let from = 0; from < days; from += size) parts.push([day(from), day(Math.min(from + size, days) - 1)]);
  return parts;
}

/** Campaign results per day for an inclusive day range; the whole range or an error, never part of it. */
export async function campaignDays(credentials: NativeCredentials, accountId: string, since: string, until: string, options: Options = {}): Promise<Outcome<Window>> {
  const rows: CampaignDayRow[] = [];
  let pressure: Window["pressure"] = null;
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("meta", "GET", `/act_${accountId}/insights`, {
      bearer: credentials.token,
      query: {
        level: "ad",
        time_increment: "1",
        time_range: JSON.stringify({ since, until }),
        fields: INSIGHTS_FIELDS.join(","),
        filtering: ALL_CAMPAIGN_STATUSES,
        limit: "500",
        appsecret_proof: appsecretProof(credentials.token, credentials.appSecret),
        ...(after && { after }),
      },
      timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
    });
    if (!result.ok || result.status !== 200) {
      const error = graphError.safeParse(result.ok ? result.body : null);
      const tooMuchData = error.success && error.data.error.code === 100 && error.data.error.error_subcode === 1487534;
      const parts = splitRange(since, until);
      // Too much data for one synchronous call: ask for the range in parts (down to single days).
      if (tooMuchData && parts.length > 1) {
        const all: CampaignDayRow[] = [];
        for (const [from, to] of parts) {
          const part = await campaignDays(credentials, accountId, from, to, options);
          if (!part.ok) return part;
          all.push(...part.value.rows);
          pressure = pressure === "connection" ? pressure : (part.value.pressure ?? pressure);
        }
        return { ok: true, value: { rows: all, pressure } };
      }
      return { ok: false, error: classifyGraphError(result, true) };
    }
    const parsed = page(z.unknown()).safeParse(result.body);
    const parsedRows = parsed.success ? parseInsightRows(parsed.data.data) : null;
    if (!parsed.success || !parsedRows) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    rows.push(...parsedRows);
    const signalled = usagePressure(result.headers);
    pressure = pressure === "connection" ? pressure : (signalled ?? pressure);
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: { rows, pressure } };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

// ---- Leads (feature 004): Pages, their lead forms and leads, read with each Page's own token

const GRAPH_ID = z.string().regex(/^\d{1,32}$/);
export type PageToken = { id: string; name: string; token: string | null };

/** The Pages the token manages, with their Page tokens (`pages_show_list`); a Page without a token cannot be read. */
export async function listPages(credentials: NativeCredentials, options: Options = {}): Promise<Outcome<PageToken[]>> {
  const pages: PageToken[] = [];
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("meta", "GET", "/me/accounts", {
      bearer: credentials.token,
      query: { fields: "id,name,access_token", limit: "100", appsecret_proof: appsecretProof(credentials.token, credentials.appSecret), ...(after && { after }) },
      timeoutMs: options.timeoutMs,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
    const parsed = page(z.object({ id: GRAPH_ID, name: z.string().optional(), access_token: z.string().max(2000).optional() })).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    for (const p of parsed.data.data) pages.push({ id: p.id, name: toStorable(p.name ?? p.id), token: p.access_token ?? null });
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: pages };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

/** The Pages an ad account may advertise: the token may manage more, also of clients whose accounts are not tracked. */
export async function promotablePages(credentials: NativeCredentials, accountId: string, options: Options = {}): Promise<Outcome<Set<string>>> {
  const ids = new Set<string>();
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    const result = await adsRequest("meta", "GET", `/act_${accountId}/promote_pages`, {
      bearer: credentials.token,
      query: { fields: "id", limit: "100", appsecret_proof: appsecretProof(credentials.token, credentials.appSecret), ...(after && { after }) },
      timeoutMs: options.timeoutMs,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
    const parsed = page(z.object({ id: GRAPH_ID })).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    for (const { id } of parsed.data.data) ids.add(id);
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: ids };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

/** One row of a Page's lead forms, the same natively and through Zernio, which passes on Meta's. */
export const formItem = z.object({ id: GRAPH_ID, name: z.string().optional(), status: z.string().max(40).optional(), created_time: z.string().max(40).optional() });
/** `created` is null when Meta's time cannot be read. */
export type ListedForm = { id: string; name: string; status?: FormStatus; created?: string | null };
export const listedForm = (f: z.infer<typeof formItem>): ListedForm => {
  const created = Date.parse(f.created_time ?? "");
  return { id: f.id, name: toStorable(f.name || f.id), status: formStatus(f.status), created: Number.isNaN(created) ? null : new Date(created).toISOString() };
};

/** The lead forms of one Page, archived ones too, read with the Page token (the proof is computed with that token). */
export async function leadForms(appSecret: string, pageToken: string, pageId: string, options: Options = {}): Promise<Outcome<ListedForm[]>> {
  const forms: ListedForm[] = [];
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("meta", "GET", `/${pageId}/leadgen_forms`, {
      bearer: pageToken,
      query: { fields: "id,name,status,created_time", limit: "100", appsecret_proof: appsecretProof(pageToken, appSecret), ...(after && { after }) },
      timeoutMs: options.timeoutMs,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
    const parsed = page(formItem).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    forms.push(...parsed.data.data.map(listedForm));
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: forms };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

/** One lead form with everything Meta tells of it (feature 022), read with its Page's token. */
export async function readForm(appSecret: string, pageToken: string, formId: string, options: Options = {}): Promise<Outcome<LiveForm>> {
  const result = await adsRequest("meta", "GET", `/${formId}`, { bearer: pageToken, query: { fields: LIVE_FORM_FIELDS, appsecret_proof: appsecretProof(pageToken, appSecret) }, timeoutMs: options.timeoutMs });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
  const form = readLiveForm(result.body);
  return form ? { ok: true, value: form } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

const LEAD_FIELDS = "id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,field_data,custom_disclaimer_responses,is_organic,platform";
const optionalId = GRAPH_ID.nullable().optional();
const leadItem = z.object({
  id: GRAPH_ID,
  created_time: z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v))),
  ad_id: optionalId,
  ad_name: z.string().nullable().optional(),
  adset_id: optionalId,
  adset_name: z.string().nullable().optional(),
  campaign_id: optionalId,
  campaign_name: z.string().nullable().optional(),
  form_id: optionalId,
  field_data: z.unknown().optional(),
  custom_disclaimer_responses: z.unknown().optional(),
  is_organic: z.boolean().optional(),
  platform: z.string().max(20).nullable().optional(),
});
export type GraphLead = z.infer<typeof leadItem>;

// The leads of one read are held together: 2,000 at most, the rest with the next one.
const LEAD_PAGES = 20;

/** A form's leads created after `since`, up to `until` (unix seconds); `more` when the page limit left some unread, `skipped` how many came in a shape we do not know. */
export async function formLeads(appSecret: string, pageToken: string, formId: string, { since, until }: { since: number; until?: number }, options: Options = {}): Promise<Outcome<{ leads: GraphLead[]; more?: boolean; skipped?: number }>> {
  const leads: GraphLead[] = [];
  let skipped = 0;
  let after: string | undefined;
  for (let n = 0; n < LEAD_PAGES; n++) {
    if (options.deadline && Date.now() > options.deadline && leads.length) break;
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("meta", "GET", `/${formId}/leads`, {
      bearer: pageToken,
      query: {
        fields: LEAD_FIELDS,
        filtering: JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: since }, ...(until ? [{ field: "time_created", operator: "LESS_THAN", value: until + 1 }] : [])]),
        limit: "100",
        appsecret_proof: appsecretProof(pageToken, appSecret),
        ...(after && { after }),
      },
      timeoutMs: options.timeoutMs,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
    const parsed = openPage(z.unknown()).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    // One malformed lead must not hold back the rest of the form.
    for (const item of parsed.data.data) {
      const lead = leadItem.safeParse(item);
      if (lead.success) leads.push(lead.data);
      else skipped++;
    }
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: { leads, ...(parsed.data.paging?.next && { more: true }), ...(skipped && { skipped }) } };
  }
  return { ok: true, value: { leads, more: true, ...(skipped && { skipped }) } };
}

const adItem = z.object({
  id: GRAPH_ID,
  name: z.string().optional(),
  account_id: GRAPH_ID,
  adset_id: optionalId,
  campaign_id: optionalId,
  adset: z.object({ name: z.string().optional() }).optional(),
  campaign: z.object({ name: z.string().optional() }).optional(),
  creative: z.object({ id: optionalId, thumbnail_url: z.string().max(4000).optional(), image_url: z.string().max(4000).optional() }).optional(),
});

/** One ad with its names and creative image (the user token; `account_id` decides whether the lead is ours). */
export async function readAd(credentials: NativeCredentials, adId: string, options: Options = {}): Promise<Outcome<AdInfo>> {
  if (!GRAPH_ID.safeParse(adId).success) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("meta", "GET", `/${adId}`, {
    bearer: credentials.token,
    query: { fields: AD_FIELDS, thumbnail_width: "400", thumbnail_height: "400", appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) },
    timeoutMs: options.timeoutMs,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
  const parsed = adItem.safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const a = parsed.data;
  return {
    ok: true,
    value: {
      id: a.id,
      adAccountId: a.account_id,
      name: a.name ? toStorable(a.name) : null,
      adsetId: a.adset_id ?? null,
      adsetName: a.adset?.name ? toStorable(a.adset.name) : null,
      campaignId: a.campaign_id ?? null,
      campaignName: a.campaign?.name ? toStorable(a.campaign.name) : null,
      creativeId: a.creative?.id ?? null,
      thumbnailUrl: a.creative?.thumbnail_url ?? a.creative?.image_url ?? null,
    },
  };
}

/** What an ad looks like (feature 008): its status, texts, call to action and image addresses. */
export async function readAdCreative(credentials: NativeCredentials, adId: string, options: Options = {}): Promise<Outcome<CreativeRead>> {
  if (!GRAPH_ID.safeParse(adId).success) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("meta", "GET", `/${adId}`, {
    bearer: credentials.token,
    query: { fields: AD_PREVIEW_FIELDS, appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) },
    timeoutMs: options.timeoutMs,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
  const read = parseGraphCreative(result.body);
  return read ? { ok: true, value: read } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** A video's fresh source address (read when a member presses Play; Meta's addresses expire). */
export async function videoSource(credentials: NativeCredentials, videoId: string, options: Options = {}): Promise<Outcome<string | null>> {
  if (!GRAPH_ID.safeParse(videoId).success) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("meta", "GET", `/${videoId}`, {
    bearer: credentials.token,
    query: { fields: VIDEO_FIELDS, appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) },
    timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
  const parsed = z.object({ source: z.string().max(4000).optional() }).safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data.source ?? null } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** Whether Meta finished processing a video in an ad account's library (feature 022). */
export async function videoStatus(credentials: NativeCredentials, videoId: string): Promise<Outcome<VideoState>> {
  const result = await adsRequest("meta", "GET", `/${videoId}`, { bearer: credentials.token, query: { fields: VIDEO_STATUS_FIELDS, appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) } });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
  const parsed = z.object({ status: z.object({ video_status: z.string().max(100) }) }).safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "transient", code: "invalid_response" } };
  const said = parsed.data.status.video_status;
  return { ok: true, value: said === "ready" ? "ready" : said === "error" || said === "expired" ? "error" : "processing" };
}

/** Meta's own preview of an ad in one format: the iframe address (Meta's public embed), or null when Meta has none. */
export async function adPreview(credentials: NativeCredentials, adId: string, format: PreviewFormat, options: Options = {}): Promise<Outcome<string | null>> {
  if (!GRAPH_ID.safeParse(adId).success) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("meta", "GET", `/${adId}/previews`, {
    bearer: credentials.token,
    query: { ad_format: format, appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) },
    timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
  return { ok: true, value: previewSrc(graphPreviewHtml(result.body)) };
}

const OBJECT_FIELDS = { campaign: CAMPAIGN_FIELDS, adset: ADSET_FIELDS, ad: AD_STATUS_FIELDS } as const;

/** One campaign, ad set or ad read now with one of the fixed field sets, as `parse` understands it. */
async function readNode<T>(credentials: NativeCredentials, id: string, fields: string, parse: (body: unknown) => T | null, options: Options): Promise<Outcome<T>> {
  if (!GRAPH_ID.safeParse(id).success) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("meta", "GET", `/${id}`, {
    bearer: credentials.token,
    query: { fields, appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) },
    timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
  const value = parse(result.body);
  return value ? { ok: true, value } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** A campaign (with its ad sets), ad set or ad as Meta has it now: its switch and budgets (feature 014). */
export const readObject = (credentials: NativeCredentials, type: AdObject, id: string, options: Options = {}): Promise<Outcome<LiveObject>> => readNode(credentials, id, OBJECT_FIELDS[type], parseLiveObject, options);

/** How a campaign or an ad set is set up (feature 016, the comparison): reads only. */
export const readSetup = (credentials: NativeCredentials, type: "campaign" | "adset", id: string, options: Options = {}): Promise<Outcome<ObjectSetup>> =>
  readNode(credentials, id, type === "campaign" ? CAMPAIGN_SETUP_FIELDS : ADSET_SETUP_FIELDS, parseSetup, options);

/** An ad set as a new ad that would join it needs it. */
export const readJoinable = (credentials: NativeCredentials, id: string, options: Options = {}): Promise<Outcome<LiveAdset>> => readNode(credentials, id, ADSET_JOIN_FIELDS, parseLiveAdset, options);

/** A campaign or an ad set with the settings a member may edit (feature 022). */
export const readEditable = (credentials: NativeCredentials, type: "campaign" | "adset", id: string, options: Options = {}): Promise<Outcome<EditableObject>> =>
  readNode(credentials, id, type === "campaign" ? CAMPAIGN_EDIT_FIELDS : ADSET_EDIT_FIELDS, parseEditable, options);

/** An ad with its creative as an edit needs it (feature 022). */
export const readEditableAd = (credentials: NativeCredentials, id: string, options: Options = {}): Promise<Outcome<EditableAd>> => readNode(credentials, id, AD_EDIT_FIELDS, parseEditableAd, options);

/** What a campaign or an ad set holds (feature 022: a copy, a removal). */
export const readTree = (credentials: NativeCredentials, type: "campaign" | "adset", id: string, options: Options = {}): Promise<Outcome<ObjectTree>> =>
  readNode(credentials, id, type === "campaign" ? CAMPAIGN_TREE_FIELDS : ADSET_TREE_FIELDS, parseTree, options);

const location = z.object({ key: z.union([z.string().max(64), z.number().int()]), name: z.string(), type: z.enum(["country", "region", "city", "zip"]), country_code: z.string().regex(/^[A-Z]{2}$/).optional(), region: z.string().optional() });

/** Countries, regions, cities and postcodes by name, as Meta's targeting takes them (feature 022). */
export async function searchLocations(credentials: NativeCredentials, q: string, locale: (typeof SEARCH_LOCALES)[number], options: Options = {}): Promise<Outcome<Place[]>> {
  const result = await adsRequest("meta", "GET", "/search", {
    bearer: credentials.token,
    query: { type: "adgeolocation", location_types: LOCATION_TYPES, q, limit: "25", locale, appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) },
    timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, false) };
  const parsed = z.object({ data: z.array(z.unknown()).max(500) }).safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  return {
    ok: true,
    value: parsed.data.data.flatMap((entry) => {
      const found = location.safeParse(entry).data;
      if (!found) return [];
      const key = String(found.key);
      return [{ kind: found.type, key, name: toStorable([found.name, found.type === "city" && found.region].filter(Boolean).join(", ")), country: found.type === "country" ? key : (found.country_code ?? null), radius: null }];
    }),
  };
}

const reachRow = z.object({ campaign_id: GRAPH_ID.optional(), adset_id: GRAPH_ID.optional(), ad_id: GRAPH_ID.optional(), reach: z.string().regex(/^\d{1,18}$/).optional(), impressions: z.string().regex(/^\d{1,18}$/).optional() });

/**
 * Reach and impressions of each campaign (feature 010, frequency alerts), ad set (feature 016, the comparison) or ad
 * (feature 012, fatigue) of an ad account over a whole period.
 */
export async function insightsReach(credentials: NativeCredentials, accountId: string, level: ReachLevel, since: string, until: string, options: Options = {}): Promise<Outcome<ReachById>> {
  const found: ReachById = {};
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("meta", "GET", `/act_${accountId}/insights`, {
      bearer: credentials.token,
      query: {
        level,
        fields: `${level}_id,reach,impressions`,
        time_range: JSON.stringify({ since, until }),
        limit: "500",
        appsecret_proof: appsecretProof(credentials.token, credentials.appSecret),
        ...(after && { after }),
      },
      timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, true) };
    const parsed = page(reachRow).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    for (const r of parsed.data.data) {
      const id = r[`${level}_id`];
      if (id) found[id] = { reach: Number(r.reach ?? 0), impressions: Number(r.impressions ?? 0) };
    }
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: found };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

/**
 * One object's (or the whole account's) figures over a period split by placement, age or gender (feature 020). Deleted
 * and archived ads count, as in the sync. `invalid` when Meta refuses the breakdown.
 */
export async function insightsBreakdown(
  credentials: NativeCredentials,
  accountId: string,
  level: BreakdownLevel,
  objectId: string | null,
  dimension: Dimension,
  since: string,
  until: string,
  options: Options = {},
): Promise<Outcome<Breakdown & Pick<Window, "pressure">>> {
  const rows: unknown[] = [];
  const filtering = [...JSON.parse(ALL_CAMPAIGN_STATUSES), ...(objectId ? [{ field: `${level}.id`, operator: "EQUAL", value: objectId }] : [])];
  let after: string | undefined;
  let pressure: Window["pressure"] = null;
  for (let n = 0; n < MAX_PAGES; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("meta", "GET", `/act_${accountId}/insights`, {
      bearer: credentials.token,
      query: {
        level,
        fields: BREAKDOWN_FIELDS.join(","),
        breakdowns: BREAKDOWNS[dimension],
        time_range: JSON.stringify({ since, until }),
        filtering: JSON.stringify(filtering),
        limit: "500",
        appsecret_proof: appsecretProof(credentials.token, credentials.appSecret),
        ...(after && { after }),
      },
      timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, true) };
    const parsed = page(z.unknown()).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    rows.push(...parsed.data.data);
    pressure = pressure === "connection" ? pressure : (usagePressure(result.headers) ?? pressure);
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) break;
  }
  if (after) return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
  const breakdown = parseBreakdownRows(rows, dimension);
  return breakdown ? { ok: true, value: { ...breakdown, pressure } } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** Reach of an ad account over a whole period (people, not additive over days); null when Meta reports none. */
export async function accountReach(credentials: NativeCredentials, accountId: string, since: string, until: string, options: Options = {}): Promise<Outcome<number | null>> {
  const result = await adsRequest("meta", "GET", `/act_${accountId}/insights`, {
    bearer: credentials.token,
    query: { level: "account", fields: "reach", time_range: JSON.stringify({ since, until }), appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) },
    timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, true) };
  const parsed = z.object({ data: z.array(z.object({ reach: z.string().regex(/^\d{1,18}$/).optional() })) }).safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const reach = parsed.data.data[0]?.reach;
  return { ok: true, value: reach === undefined ? null : Number(reach) };
}

// ---- Publishing (feature 015): reads only; every create goes through adsWrite

export type PublishPage = { id: string; name: string; token: string | null; instagram: { id: string; username: string } | null };

/**
 * The Pages the token manages with their Page tokens and linked Instagram accounts. A token that may not read the
 * Instagram link still lists its Pages (without Instagram).
 */
export async function publishPages(credentials: NativeCredentials, options: Options = {}): Promise<Outcome<PublishPage[]>> {
  const result = await adsRequest("meta", "GET", "/me/accounts", {
    bearer: credentials.token,
    query: { fields: "id,name,access_token,instagram_business_account{id,username}", limit: "100", appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) },
    timeoutMs: options.timeoutMs,
  });
  const parsed =
    result.ok && result.status === 200
      ? page(
          z.object({
            id: GRAPH_ID,
            name: z.string().optional(),
            access_token: z.string().max(2000).optional(),
            instagram_business_account: z.object({ id: GRAPH_ID, username: z.string().max(100).optional() }).optional(),
          }),
        ).safeParse(result.body)
      : null;
  if (!parsed?.success) {
    const pages = await listPages(credentials, options);
    return pages.ok ? { ok: true, value: pages.value.map((p) => ({ ...p, instagram: null })) } : pages;
  }
  return {
    ok: true,
    value: parsed.data.data.map((p) => ({
      id: p.id,
      name: toStorable(p.name ?? p.id),
      token: p.access_token ?? null,
      instagram: p.instagram_business_account ? { id: p.instagram_business_account.id, username: toStorable(p.instagram_business_account.username ?? p.instagram_business_account.id) } : null,
    })),
  };
}

/** The pixels an ad account can count sales by, without the ones Meta calls unavailable. */
export async function adPixels(credentials: NativeCredentials, accountId: string, options: Options = {}): Promise<Outcome<AdPixel[]>> {
  const pixels: AdPixel[] = [];
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    const result = await adsRequest("meta", "GET", `/act_${accountId}/adspixels`, {
      bearer: credentials.token,
      query: { fields: PIXEL_FIELDS, limit: "100", appsecret_proof: appsecretProof(credentials.token, credentials.appSecret), ...(after && { after }) },
      timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, true) };
    const parsed = page(z.object({ id: GRAPH_ID, name: z.string().optional(), last_fired_time: z.string().max(40).nullish(), is_unavailable: z.boolean().nullish() })).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    for (const p of parsed.data.data) if (!p.is_unavailable) pixels.push({ id: p.id, name: toStorable(p.name || p.id), lastFiredAt: p.last_fired_time ?? null });
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: pixels };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

/** Whether an ad account says whom its ads are for and who pays, which Meta requires of every ad set in the EU; it keeps both or neither. */
export async function dsaDefaults(credentials: NativeCredentials, accountId: string): Promise<Outcome<boolean>> {
  const result = await adsRequest("meta", "GET", `/act_${accountId}`, { bearer: credentials.token, query: { fields: DSA_FIELDS, appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) }, timeoutMs: MEMBER_TIMEOUT_MS });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, true) };
  const parsed = z.object({ id: z.literal(`act_${accountId}`), default_dsa_beneficiary: z.string().nullish(), default_dsa_payor: z.string().nullish() }).safeParse(result.body);
  return parsed.success ? { ok: true, value: Boolean(parsed.data.default_dsa_beneficiary && parsed.data.default_dsa_payor) } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** Whether a WhatsApp Business number is linked to a Page, which an ad that opens a chat there needs; read with the Page's token. */
export async function pageWhatsapp(appSecret: string, pageToken: string, pageId: string): Promise<Outcome<boolean>> {
  const result = await adsRequest("meta", "GET", `/${pageId}`, { bearer: pageToken, query: { fields: PAGE_CHAT_FIELDS, appsecret_proof: appsecretProof(pageToken, appSecret) }, timeoutMs: MEMBER_TIMEOUT_MS });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, true) };
  const parsed = z.object({ id: z.literal(pageId), has_whatsapp_business_number: z.boolean().optional() }).safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data.has_whatsapp_business_number === true } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** Meta's rendering of a creative that does not exist yet (`generatepreviews`): the iframe address, or null. */
export async function creativePreview(credentials: NativeCredentials, accountId: string, creative: object, format: PreviewFormat, options: Options = {}): Promise<Outcome<string | null>> {
  const result = await adsRequest("meta", "GET", `/act_${accountId}/generatepreviews`, {
    bearer: credentials.token,
    query: { creative: JSON.stringify(creative), ad_format: format, appsecret_proof: appsecretProof(credentials.token, credentials.appSecret) },
    timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, true) };
  return { ok: true, value: previewSrc(graphPreviewHtml(result.body)) };
}

/** What Meta calls the copy it made (feature 022): the new object's id; null when the answer does not say. */
export function copiedId(body: unknown): string | null {
  const parsed = z.object({ copied_campaign_id: optionalId, copied_adset_id: optionalId, copied_ad_id: optionalId }).safeParse(body).data;
  return parsed?.copied_campaign_id ?? parsed?.copied_adset_id ?? parsed?.copied_ad_id ?? null;
}

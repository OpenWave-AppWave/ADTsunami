import { createHmac } from "node:crypto";
import { z } from "zod";
import { adsRequest, type HttpResult, MEMBER_TIMEOUT_MS, waitFor } from "@/lib/ads-http";
import { campaignStatus } from "@/lib/ad-status";
import type { AdAccountInfo, CampaignDayRow, CampaignInfo, Outcome, ProviderError, Window } from "@/lib/ads-types";
import { INSIGHTS_FIELDS, parseInsightRows } from "@/lib/meta-insights";
import { toStorable } from "@/lib/storable";

export type NativeCredentials = { appId: string; appSecret: string; token: string };
type Options = { timeoutMs?: number; deadline?: number };

/** Proof that the caller knows the app secret (Graph "appsecret_proof"): a stolen token alone is not enough. */
export const appsecretProof = (token: string, appSecret: string) => createHmac("sha256", appSecret).update(token).digest("hex");

const graphError = z.object({ error: z.object({ code: z.number(), error_subcode: z.number().optional(), is_transient: z.boolean().optional() }) });
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80000, 80003, 80004, 80014]);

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

const page = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item), paging: z.object({ cursors: z.object({ after: z.string().max(500).optional() }).optional(), next: z.string().optional() }).optional() });

const accountItem = z.object({
  account_id: z.string().regex(/^\d{1,32}$/),
  name: z.string(),
  account_status: z.number().int(),
  disable_reason: z.number().int().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  timezone_name: z.string().max(64),
  amount_spent: z.string().regex(/^\d{1,20}$/).optional(),
});
const MAX_PAGES = 100;

/** Every ad account the token reaches (cursor paging against the fixed host, never Meta's `next` URL). */
export async function listAdAccounts(credentials: NativeCredentials, options: Options = {}): Promise<Outcome<AdAccountInfo[]>> {
  const accounts: AdAccountInfo[] = [];
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    const result = await adsRequest("meta", "GET", "/me/adaccounts", {
      bearer: credentials.token,
      query: {
        fields: "account_id,name,account_status,disable_reason,currency,timezone_name,amount_spent",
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
      if (!Intl.supportedValuesOf("timeZone").includes(a.timezone_name) && a.timezone_name !== "UTC") return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
      accounts.push({
        id: a.account_id,
        name: toStorable(a.name),
        status: a.account_status,
        disableReason: a.disable_reason ?? 0,
        currency: a.currency,
        timeZone: a.timezone_name,
        amountSpentMinor: a.amount_spent === undefined ? null : BigInt(a.amount_spent),
      });
    }
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: accounts };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

const campaignItem = z.object({ id: z.string().regex(/^\d{1,32}$/), name: z.string(), objective: z.string().max(100).optional(), effective_status: z.string().max(50).optional() });
// Without the filter Meta leaves archived and deleted campaigns out, and their stored status would go stale.
const CAMPAIGN_EFFECTIVE_STATUSES = JSON.stringify(["ACTIVE", "PAUSED", "DELETED", "ARCHIVED", "IN_PROCESS", "WITH_ISSUES"]);

/** Every campaign of an ad account with its status (`effective_status`), archived and deleted ones included. */
export async function campaigns(credentials: NativeCredentials, accountId: string, options: Options = {}): Promise<Outcome<CampaignInfo[]>> {
  const found: CampaignInfo[] = [];
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("meta", "GET", `/act_${accountId}/campaigns`, {
      bearer: credentials.token,
      query: {
        fields: "id,name,objective,effective_status",
        effective_status: CAMPAIGN_EFFECTIVE_STATUSES,
        limit: "500",
        appsecret_proof: appsecretProof(credentials.token, credentials.appSecret),
        ...(after && { after }),
      },
      timeoutMs: options.timeoutMs,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyGraphError(result, true) };
    const parsed = page(campaignItem).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    for (const c of parsed.data.data) found.push({ id: c.id, name: toStorable(c.name), objective: c.objective ?? null, status: campaignStatus(c.effective_status) });
    after = parsed.data.paging?.next ? parsed.data.paging.cursors?.after : undefined;
    if (!after) return { ok: true, value: found };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

// Deleted and archived campaigns are left out of insights unless asked for, and their past results must stay.
const ALL_CAMPAIGN_STATUSES = JSON.stringify([
  { field: "campaign.effective_status", operator: "IN", value: ["ACTIVE", "PAUSED", "DELETED", "ARCHIVED", "IN_PROCESS", "WITH_ISSUES", "CAMPAIGN_PAUSED"] },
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
        level: "campaign",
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

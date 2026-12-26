import { z } from "zod";
import { accountStatus, campaignStatus } from "@/lib/ad-status";
import { type CreativeRead, parseZernioCreative, parseZernioMedia, type PreviewFormat, previewSrc, withZernioMedia, type ZernioMedia, zernioPreviewHtml } from "@/lib/ad-preview";
import type { AdObject, PeriodLevel } from "@/db/schema";
import { type LibraryQuery, type LibraryRow, libraryRow } from "@/lib/ad-library-rows";
import { type LiveAdset, parseLiveAdset } from "@/lib/ad-join";
import type { Place } from "@/lib/ad-edit-text";
import { type EditableAd, endDate, type EditableObject, type LiveObject, type ObjectSetup, type ObjectTree, parseEditable, parseEditableAd, parseLiveObject, parseSetup, parseTree, switchState } from "@/lib/ad-object";
import {
  ADSET_EDIT_FIELDS,
  ADSET_FIELDS,
  ADSET_JOIN_FIELDS,
  ADSET_SETUP_FIELDS,
  ADSET_TREE_FIELDS,
  adsRequest,
  CAMPAIGN_EDIT_FIELDS,
  CAMPAIGN_FIELDS,
  CAMPAIGN_SETUP_FIELDS,
  CAMPAIGN_TREE_FIELDS,
  CREATIVE_EDIT_FIELDS,
  type HttpResult,
  isHostedLoginUrl,
  MEMBER_TIMEOUT_MS,
  type SEARCH_LOCALES,
  waitFor,
  WORKER_TIMEOUT_MS,
} from "@/lib/ads-http";
import { type AdAccountInfo, type AdInfo, type AdPixel, type AdList, type AdsetInfo, type Breakdown, type BreakdownLevel, type CampaignDayRow, type CampaignInfo, type ListedAd, type Outcome, ownStatus, type ProviderError, type PeriodAnswer, type PeriodById, type VideoState, type Window } from "@/lib/ads-types";
import { LIVE_FORM_FIELDS, type LiveForm, readLiveForm } from "@/lib/lead-form";
import { formItem, type ListedForm, listedForm } from "@/lib/meta-graph";
import { addPeriodRows, BREAKDOWN_FIELDS, BREAKDOWNS, type Dimension, INSIGHTS_FIELDS, parseBreakdownRows, parseInsightRows, PERIOD_FIELDS, periodRow } from "@/lib/meta-insights";
import { allow, secondsLeft, used } from "@/lib/rate-limit";
import { isTimeZone } from "@/lib/report-period";
import { providerCode, toStorable } from "@/lib/storable";

type Options = { timeoutMs?: number; deadline?: number };
const ZERNIO_ID = /^[A-Za-z0-9_-]{1,64}$/;

const zernioError = z.object({
  error: z.object({ code: providerCode, param: z.string().max(100).nullable().optional(), details: z.object({ retryAfterSeconds: z.number().optional() }).optional() }),
});

/** Seconds or an HTTP date (Retry-After), a unix time (RateLimit-Reset), or Zernio's own hint, as a clamped pause. */
function retryAfter(result: HttpResult & { ok: true }, hint: number | undefined, now: number): Date {
  const header = result.headers.get("retry-after");
  if (hint !== undefined) return waitFor(hint * 1000, now);
  if (header && /^\d+$/.test(header)) return waitFor(Number(header) * 1000, now);
  if (header && !Number.isNaN(Date.parse(header))) return waitFor(Date.parse(header) - now, now);
  const reset = Number(result.headers.get("ratelimit-reset"));
  return waitFor(reset > 1e9 ? reset * 1000 - now : reset * 1000, now);
}

/** Maps a failed Zernio call to the app's error kinds; codes are Zernio's own, prefixed. */
export function classifyZernioError(result: HttpResult, now = Date.now()): ProviderError {
  if (!result.ok) return { kind: "transient", code: result.error };
  const parsed = zernioError.safeParse(result.body);
  const code = parsed.data?.error.code ?? `http_${result.status}`;
  if (result.status === 429) return { kind: "rate_limited", until: retryAfter(result, parsed.success ? parsed.data.error.details?.retryAfterSeconds : undefined, now) };
  if (code === "invalid_credentials") return { kind: "auth", scope: "connection", code: "zernio_key_refused" };
  if (code === "reconnect_required") return { kind: "auth", scope: "connection", code: "reconnect_required" };
  if (code === "insufficient_permissions") return { kind: "auth", scope: "connection", code: "zernio_key_scope" };
  if (result.status >= 500) return { kind: "transient", code: `zernio_${code}` };
  // A team's free ads allowance that is used up comes as a 403.
  if (result.status === 402 || code === "ads_allowance_exceeded") return { kind: "invalid", code: "zernio_payment_required" };
  // A refused field names itself (Zernio's `param`), so the cause shows next to the generic message.
  const param = parsed.success && parsed.data.error.param ? `_${parsed.data.error.param.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40)}` : "";
  return { kind: "invalid", code: `zernio_${code}${param}`.slice(0, 120) };
}

const verifySchema = z.object({
  key: z.object({ permission: z.string(), scope: z.string(), profileIds: z.array(z.string()).optional(), disabledResourceGroups: z.array(z.string()).optional() }).nullable(),
  workspace: z.object({ id: z.string().max(100) }).nullable(),
  access: z.object({ readOnly: z.boolean().optional(), disabledResourceGroups: z.array(z.string()).optional() }).optional(),
});
type KeyInfo = { workspaceId: string; readWrite: boolean; scope: string; profileIds: string[]; disabledGroups: string[] };

/** The key's workspace and rights (`GET /auth/verify`). */
export async function verifyKey(key: string): Promise<Outcome<KeyInfo>> {
  const result = await adsRequest("zernio", "GET", "/auth/verify", { bearer: key });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = verifySchema.safeParse(result.body);
  if (!parsed.success || !parsed.data.key || !parsed.data.workspace) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const { key: info, workspace, access } = parsed.data;
  return {
    ok: true,
    value: {
      workspaceId: workspace.id,
      readWrite: info.permission === "read-write" && !access?.readOnly,
      scope: info.scope,
      profileIds: info.profileIds ?? [],
      disabledGroups: [...(info.disabledResourceGroups ?? []), ...(access?.disabledResourceGroups ?? [])],
    },
  };
}

/** Why a key cannot run ADTsunami's Zernio connections, or null when it can (for the given profile, if known). */
export function keyProblem(info: KeyInfo, profileId?: string): string | null {
  if (!info.readWrite) return "zernio_key_read_only";
  if (info.disabledGroups.some((g) => g === "accounts" || g === "ads")) return "zernio_key_scope";
  if (info.scope === "profiles" && profileId && !info.profileIds.includes(profileId)) return "zernio_key_scope";
  return null;
}

const profilesSchema = z.object({ data: z.array(z.object({ id: z.string().regex(ZERNIO_ID) })) });
const profileSchema = z.object({ id: z.string().regex(ZERNIO_ID) });

/** This deployment's profile (found by externalId, created once): only its connections are ever listed. */
export async function ensureProfile(key: string, deploymentId: string): Promise<Outcome<string>> {
  const externalId = `adtsunami:${deploymentId}`;
  const found = await adsRequest("zernio", "GET", "/profiles", { bearer: key, query: { externalId, limit: "1" } });
  if (!found.ok || found.status !== 200) return { ok: false, error: classifyZernioError(found) };
  const list = profilesSchema.safeParse(found.body);
  if (!list.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  if (list.data.data[0]) return { ok: true, value: list.data.data[0].id };
  const created = await adsRequest("zernio", "POST", "/profiles", {
    bearer: key,
    body: { name: `ADTsunami ${deploymentId.slice(0, 8)}`, externalId },
    headers: { "Idempotency-Key": `profile-${deploymentId}` },
  });
  if (!created.ok || created.status !== 201) return { ok: false, error: classifyZernioError(created) };
  const profile = profileSchema.safeParse(created.body);
  return profile.success ? { ok: true, value: profile.data.id } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

const connectionSchema = z.object({
  id: z.string().regex(ZERNIO_ID),
  status: z.string(),
  profileId: z.string().optional(),
  accountIds: z.array(z.string().regex(ZERNIO_ID)).optional(),
  authUrl: z.string().max(2000).nullish(),
  error: z.object({ code: z.string().max(100) }).nullable().optional(),
});

/** A further profile of this deployment (Zernio holds one Meta Ads login per profile), created once per suffix. */
export async function createProfile(key: string, deploymentId: string, suffix: string): Promise<Outcome<string>> {
  const created = await adsRequest("zernio", "POST", "/profiles", {
    bearer: key,
    body: { name: `ADTsunami ${deploymentId.slice(0, 8)} ${suffix}`, externalId: `adtsunami:${deploymentId}:${suffix}` },
    headers: { "Idempotency-Key": `profile-${deploymentId}-${suffix}` },
  });
  if (!created.ok || created.status !== 201) return { ok: false, error: classifyZernioError(created) };
  const profile = profileSchema.safeParse(created.body);
  return profile.success ? { ok: true, value: profile.data.id } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/**
 * Starts Zernio's hosted Meta login. business: Facebook Login for Business (a business token, advertiser rights; Meta's
 * dialog picks the assets, and Zernio refuses `hostedSelection` with it). personal: the ordinary Facebook login asking
 * for the ads permissions only, with Zernio's pickers for the Page and then the ad accounts (ad accounts owned by a
 * person, outside any business portfolio; `force` so Zernio always asks for a fresh login instead of reusing the one
 * the profile may still hold). `authUrl` is null when Zernio connected at once, with no login (the profile already
 * holds a working login with the ads permissions).
 */
export async function createConnection(key: string, profileId: string, redirectUrl: string, mode: "business" | "personal" = "business"): Promise<Outcome<{ id: string; authUrl: string | null }>> {
  const login = mode === "business" ? { loginMode: "business", permissionLevel: "advertise" } : { access: "ads_only", hostedSelection: true, pickAdAccounts: true, force: true };
  const result = await adsRequest("zernio", "POST", "/connections", { bearer: key, body: { platform: "metaads", profileId, redirectUrl, ...login } });
  if (!result.ok || (result.status !== 200 && result.status !== 201)) return { ok: false, error: classifyZernioError(result) };
  const parsed = connectionSchema.safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  if (parsed.data.status === "connected" && !parsed.data.authUrl) return { ok: true, value: { id: parsed.data.id, authUrl: null } };
  if (!parsed.data.authUrl || !isHostedLoginUrl(parsed.data.authUrl)) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  return { ok: true, value: { id: parsed.data.id, authUrl: parsed.data.authUrl } };
}

export async function getConnection(key: string, id: string): Promise<Outcome<z.infer<typeof connectionSchema>>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/connections/${id}`, { bearer: key });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = connectionSchema.safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** Disconnects a login at Zernio (`DELETE /accounts/{id}`): a removed connection leaves nothing behind to reuse. */
export async function deleteAccount(key: string, id: string, timeoutMs = MEMBER_TIMEOUT_MS): Promise<Outcome<null>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "DELETE", `/accounts/${id}`, { bearer: key, timeoutMs });
  // Already gone counts as done.
  if (result.ok && (result.status === 200 || result.status === 204 || result.status === 404)) return { ok: true, value: null };
  return { ok: false, error: classifyZernioError(result) };
}

const accountSchema = z.object({ id: z.string(), platform: z.string(), displayName: z.string().max(200).nullish(), username: z.string().max(200).nullish() });

const profileAccountsSchema = z.object({
  data: z.array(z.object({ id: z.string().regex(ZERNIO_ID), platform: z.string(), status: z.string().nullish(), platformUserId: z.string().max(200).nullish(), displayName: z.string().max(200).nullish(), username: z.string().max(200).nullish() })),
});

/** The accounts (logins) Zernio holds on one profile. */
export async function profileAccounts(key: string, profileId: string): Promise<Outcome<z.infer<typeof profileAccountsSchema>["data"]>> {
  if (!ZERNIO_ID.test(profileId)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", "/accounts", { bearer: key, query: { profileId, limit: "50" } });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = profileAccountsSchema.safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data.data } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** A connected account at Zernio and its platform (the ads account of a login is the Meta Ads one). */
export async function getAccount(key: string, id: string): Promise<Outcome<z.infer<typeof accountSchema>>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/accounts/${id}`, { bearer: key });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = accountSchema.safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

const cursorPage = z.object({ nextCursor: z.string().max(2000).nullish(), hasMore: z.boolean().optional() });
// More announced without the way to it is a broken answer: read as the last page, it would make a list look whole.
const pagination = cursorPage.refine((p) => !p.hasMore || Boolean(p.nextCursor)).optional();
/** Where the next page starts; a cursor without a word on whether there is more is followed: better one read too many than a list cut short. */
const nextOf = (p: z.infer<typeof cursorPage> | undefined) => (p?.hasMore === false ? undefined : (p?.nextCursor ?? undefined));

const adAccountsSchema = z.object({
  data: z.array(
    z.object({
      platformAdAccountId: z.string().regex(/^act_\d{1,32}$/),
      name: z.string().nullable(),
      currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
      timezone: z.string().max(64).nullable(),
      status: z.union([z.string().max(50), z.number()]).nullable().optional(),
    }),
  ).max(500),
  pagination,
});

/** Ad accounts of one Zernio connection inside this deployment's profile. Zernio does not report the amount spent. */
export async function listAdAccounts(key: string, profileId: string, accountId: string, options: Options = {}): Promise<Outcome<AdAccountInfo[]>> {
  const accounts: AdAccountInfo[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 50; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("zernio", "GET", "/ad-accounts", {
      bearer: key,
      query: { profileId, connectionId: accountId, platform: "facebook", limit: "100", ...(cursor && { cursor }) },
      timeoutMs: options.timeoutMs,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = adAccountsSchema.safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    for (const a of parsed.data.data) {
      accounts.push({
        id: a.platformAdAccountId.slice(4),
        name: toStorable(a.name ?? a.platformAdAccountId),
        status: accountStatus(a.status),
        disableReason: 0,
        currency: a.currency,
        timeZone: a.timezone && isTimeZone(a.timezone) ? a.timezone : null,
        amountSpentMinor: null,
        spendCapMinor: null,
      });
    }
    cursor = nextOf(parsed.data.pagination);
    if (!cursor) return { ok: true, value: accounts };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

/** One ad account's currency as Zernio reports it now, or null when it reports none (never a guessed default). */
export async function adAccountCurrency(key: string, adAccountId: string, options: Options = {}): Promise<Outcome<string | null>> {
  const result = await adsRequest("zernio", "GET", `/ad-accounts/act_${adAccountId}`, { bearer: key, timeoutMs: options.timeoutMs });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = z.object({ platformAdAccountId: z.literal(`act_${adAccountId}`), currency: z.string().regex(/^[A-Z]{3}$/).nullable() }).safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data.currency } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

const queryPage = z.object({ data: z.array(z.unknown()).max(500), pagination });
// Zernio allows 120 raw queries per hour per ad account; ADTsunami keeps a margin for members' refreshes.
const QUERIES_PER_HOUR = 100;
const queryBudget = (adAccountId: string) => `zernio-query:${adAccountId}`;
/** Raw queries this process made of an ad account in its current hour, and when that ends. */
export const queriesMade = (adAccountId: string) => ({ count: used(queryBudget(adAccountId)), until: new Date(Date.now() + secondsLeft(queryBudget(adAccountId)) * 1000) });

/** Campaign results per day through Zernio's raw Meta query (Meta's rows unchanged, so one parser serves both sources). */
export async function campaignDays(key: string, accountId: string, adAccountId: string, since: string, until: string, options: Options = {}): Promise<Outcome<Window>> {
  const rows: CampaignDayRow[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 100; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    // shortcut: the budget lives in this process (one worker); move it to Postgres if workers scale out.
    if (!allow(queryBudget(adAccountId), QUERIES_PER_HOUR, 3_600_000)) return { ok: false, error: { kind: "rate_limited", until: waitFor(60 * 60_000), local: true } };
    const result = await adsRequest("zernio", "POST", "/metrics/platform-queries/meta-ads", {
      bearer: key,
      body: { accountId, adAccountId: `act_${adAccountId}`, level: "ad", fields: INSIGHTS_FIELDS, fromDate: since, toDate: until, timeIncrement: 1, limit: 500, ...(cursor && { cursor }) },
      timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = queryPage.safeParse(result.body);
    const parsedRows = parsed.success ? parseInsightRows(parsed.data.data) : null;
    if (!parsed.success || !parsedRows) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    rows.push(...parsedRows);
    cursor = nextOf(parsed.data.pagination);
    if (!cursor) return { ok: true, value: { rows, pressure: null } };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

// Zernio reports budgets in whole units (major) of the account currency.
const amount = z.number().nonnegative().max(1e15).nullable().optional();
const metaId = z.string().regex(/^\d{1,32}$/);
const statusWord = z.string().max(50).nullable().optional();
const liveCampaign = z.object({
  platformCampaignId: metaId,
  campaignName: z.string().nullable().optional(),
  platformCampaignStatus: statusWord,
  dailyBudget: amount,
  lifetimeBudget: amount,
  budgetRemaining: amount,
});
// Meta leaves archived ones out unless asked for, and refuses a list that asks for deleted ones (seen in production).
const LIVE_STATUSES = "ACTIVE,PAUSED,IN_PROCESS,WITH_ISSUES,ARCHIVED";

/** Every row of one of an ad account's lists (`limit` rows a page): the whole list or an error, never part of it. */
async function accountRows<T extends z.ZodType>(key: string, adAccountId: string, list: "live-campaigns" | "live-ad-sets" | "ads", query: Record<string, string>, limit: number, maxPages: number, item: T, options: Options): Promise<Outcome<z.infer<T>[]>> {
  const schema = z.object({ data: z.array(item).max(limit), pagination });
  const rows: z.infer<T>[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < maxPages; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("zernio", "GET", `/ad-accounts/act_${adAccountId}/${list}`, {
      bearer: key,
      query: { ...query, limit: String(limit), ...(cursor && { cursor }) },
      timeoutMs: options.timeoutMs,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = schema.safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    rows.push(...parsed.data.data);
    cursor = nextOf(parsed.data.pagination);
    if (!cursor) return { ok: true, value: rows };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

const budget = (value: number | null | undefined) => (value ? value.toFixed(2) : null);

/** Every campaign of an ad account with its status and budget, read live from Meta through Zernio (no objective). */
export async function liveCampaigns(key: string, accountId: string, adAccountId: string, options: Options = {}): Promise<Outcome<CampaignInfo[]>> {
  const listed = await accountRows(key, adAccountId, "live-campaigns", { connectionId: accountId, status: LIVE_STATUSES }, 500, 50, liveCampaign, options);
  if (!listed.ok) return listed;
  const found = new Map<string, CampaignInfo>();
  for (const c of listed.value) {
    const lifetime = budget(c.lifetimeBudget);
    found.set(c.platformCampaignId, {
      id: c.platformCampaignId,
      name: toStorable(c.campaignName ?? c.platformCampaignId),
      objective: null,
      status: campaignStatus(c.platformCampaignStatus),
      dailyBudget: budget(c.dailyBudget),
      lifetimeBudget: lifetime,
      budgetRemaining: lifetime && typeof c.budgetRemaining === "number" ? c.budgetRemaining.toFixed(2) : null,
    });
  }
  return { ok: true, value: [...found.values()] };
}

const liveAdset = z.object({
  platformAdSetId: metaId,
  adSetName: z.string().nullable(),
  platformCampaignId: metaId,
  platformAdSetStatus: statusWord,
  configuredStatus: statusWord,
  dailyBudget: amount,
  lifetimeBudget: amount,
  schedule: z.object({ endDate: z.string().max(40).nullish() }).nullish().catch(undefined),
});
// Without DELETED, as natively: an ad set no longer listed is deleted.
const ADSET_STATUSES = "ACTIVE,PAUSED,IN_PROCESS,WITH_ISSUES,CAMPAIGN_PAUSED,ARCHIVED";

/** Every ad set of an ad account but deleted ones, with its own switch and budget, read live from Meta through Zernio (feature 022). */
export async function liveAdsets(key: string, accountId: string, adAccountId: string, options: Options = {}): Promise<Outcome<AdsetInfo[]>> {
  const listed = await accountRows(key, adAccountId, "live-ad-sets", { connectionId: accountId, status: ADSET_STATUSES }, 500, 50, liveAdset, options);
  if (!listed.ok) return listed;
  return {
    ok: true,
    value: listed.value.map((s) => ({
      id: s.platformAdSetId,
      name: toStorable(s.adSetName ?? s.platformAdSetId),
      campaignId: s.platformCampaignId,
      ownStatus: ownStatus(s.configuredStatus),
      effectiveStatus: s.platformAdSetStatus?.toUpperCase() ?? null,
      dailyBudget: budget(s.dailyBudget),
      lifetimeBudget: budget(s.lifetimeBudget),
      endTime: endDate(s.schedule?.endDate),
    })),
  };
}

const storedAd = z.object({
  name: z.string(),
  status: z.string().max(50),
  platformStatus: statusWord,
  configuredStatus: statusWord,
  platformAdId: metaId.nullable(),
  platformAdSetId: metaId.nullable(),
  platformCampaignId: metaId.nullable(),
  syncedAt: z.iso.datetime({ offset: true }).nullable(),
  updatedAt: z.iso.datetime({ offset: true }),
});

/**
 * Every ad of an ad account as Zernio stores it (feature 022; it has no live list of ads): each with the time Zernio read
 * it. A new ad may not be there yet, and one deleted at Meta stays with the status `cancelled`, so the list is never complete.
 */
export async function storedAds(key: string, accountId: string, adAccountId: string, options: Options = {}): Promise<Outcome<AdList>> {
  const listed = await accountRows(key, adAccountId, "ads", { accountId }, 100, 100, storedAd, options);
  if (!listed.ok) return listed;
  const ads: ListedAd[] = [];
  for (const a of listed.value) {
    // Not at Meta (yet): an ad whose creation there failed or still runs.
    if (!a.platformAdId) continue;
    const deleted = a.status === "cancelled" && ownStatus(a.platformStatus) !== "archived";
    ads.push({
      id: a.platformAdId,
      name: toStorable(a.name),
      adsetId: a.platformAdSetId,
      campaignId: a.platformCampaignId,
      ownStatus: deleted ? "deleted" : ownStatus(a.configuredStatus),
      effectiveStatus: deleted ? "DELETED" : (a.platformStatus?.toUpperCase() ?? null),
      readAt: new Date(a.syncedAt ?? a.updatedAt),
    });
  }
  return { ok: true, value: { ads, complete: false } };
}

// ---- Webhooks (feature 003): ADTsunami's own webhook at Zernio

export const WEBHOOK_EVENTS = [
  "account.disconnected",
  "account.ads.initial_sync_completed",
  "account.ads.sync_failed",
  "account.ads.sync_recovered",
  "ad_account.status_changed",
  "campaign.status_changed",
  "lead.received",
] as const;

const webhookSchema = z.object({
  id: z.string().regex(ZERNIO_ID),
  name: z.string().max(100),
  url: z.string().max(2000),
  isActive: z.boolean(),
  failureCount: z.number().nullable().optional(),
  disabledReason: z.string().max(200).nullable().optional(),
});
export type ZernioWebhook = z.infer<typeof webhookSchema>;

/** Webhook calls refused for rights or plan get their own codes; the rest as any Zernio error. */
function webhookError(result: HttpResult): ProviderError {
  if (result.ok && result.status === 403) {
    const parsed = zernioError.safeParse(result.body);
    const code = parsed.data?.error.code;
    if (code === "insufficient_permissions") return { kind: "invalid", code: "zernio_webhook_forbidden" };
    if (code === "ads_addon_required" || code === "feature_not_available") return { kind: "invalid", code: "zernio_webhook_unavailable" };
  }
  return classifyZernioError(result);
}

const parsedWebhook = (result: HttpResult, status: number): Outcome<ZernioWebhook> => {
  if (!result.ok || result.status !== status) return { ok: false, error: webhookError(result) };
  const parsed = webhookSchema.safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
};

export async function createWebhook(key: string, input: { name: string; url: string; secret: string; profileIds: string[] }, idempotencyKey: string): Promise<Outcome<ZernioWebhook>> {
  const result = await adsRequest("zernio", "POST", "/webhooks", {
    bearer: key,
    body: { name: input.name, url: input.url, secret: input.secret, events: WEBHOOK_EVENTS, profileIds: input.profileIds, isActive: true },
    headers: { "Idempotency-Key": idempotencyKey },
  });
  return parsedWebhook(result, 201);
}

/** The webhook, or null when Zernio does not know it (404). */
export async function getWebhook(key: string, id: string, timeoutMs?: number): Promise<Outcome<ZernioWebhook | null>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/webhooks/${id}`, { bearer: key, timeoutMs });
  if (result.ok && result.status === 404) return { ok: true, value: null };
  return parsedWebhook(result, 200);
}

const webhookListSchema = z.object({ data: z.array(webhookSchema), pagination: cursorPage.optional() });

/** The team's webhooks with this name (a team holds at most 50). */
export async function findWebhooks(key: string, name: string): Promise<Outcome<{ matches: ZernioWebhook[]; total: number }>> {
  const result = await adsRequest("zernio", "GET", "/webhooks", { bearer: key, query: { limit: "100" } });
  if (!result.ok || result.status !== 200) return { ok: false, error: webhookError(result) };
  const parsed = webhookListSchema.safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  return { ok: true, value: { matches: parsed.data.data.filter((w) => w.name === name), total: parsed.data.data.length } };
}

/**
 * Points the webhook at `url`, with ADTsunami's events, limited to this deployment's profiles (an adopted or widened
 * webhook would otherwise deliver other profiles' leads), and turns it back on. The secret is never changed here.
 */
export async function repairWebhook(key: string, id: string, url: string, profileIds: string[]): Promise<Outcome<ZernioWebhook | null>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "PATCH", `/webhooks/${id}`, { bearer: key, body: { url, events: WEBHOOK_EVENTS, profileIds, isActive: true } });
  if (result.ok && result.status === 404) return { ok: true, value: null };
  return parsedWebhook(result, 200);
}

/** Deletes the webhook; one Zernio no longer knows counts as deleted. */
export async function deleteWebhook(key: string, id: string): Promise<Outcome<null>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "DELETE", `/webhooks/${id}`, { bearer: key });
  if (result.ok && (result.status === 200 || result.status === 204 || result.status === 404)) return { ok: true, value: null };
  return { ok: false, error: webhookError(result) };
}

/** The signing secret of a webhook (null when the key may not read it). */
export async function webhookSecret(key: string, id: string): Promise<Outcome<string | null>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/webhooks/${id}/credentials`, { bearer: key });
  if (!result.ok || result.status !== 200) return { ok: false, error: webhookError(result) };
  const parsed = z.object({ secret: z.string().max(500).nullable() }).safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data.secret } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** Asks Zernio to send one signed test event; whether our endpoint accepted it. */
export async function testWebhook(key: string, id: string): Promise<Outcome<boolean>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "POST", `/webhooks/${id}/tests`, { bearer: key, body: {} });
  if (!result.ok || result.status !== 200) return { ok: false, error: webhookError(result) };
  const parsed = z.object({ delivered: z.boolean() }).safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data.delivered } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** Failed deliveries in the last 24 hours (Zernio's default window): the count and whether there are more than 100. */
export async function failedDeliveries(key: string, id: string, timeoutMs?: number): Promise<Outcome<{ count: number; more: boolean }>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/webhooks/${id}/deliveries`, { bearer: key, query: { status: "failed", limit: "100" }, timeoutMs });
  if (!result.ok || result.status !== 200) return { ok: false, error: webhookError(result) };
  const parsed = z.object({ data: z.array(z.unknown()), pagination: z.object({ hasMore: z.boolean().optional() }).optional() }).safeParse(result.body);
  return parsed.success ? { ok: true, value: { count: parsed.data.data.length, more: Boolean(parsed.data.pagination?.hasMore) } } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

// ---- Leads (feature 004)

const idOrNull = z.string().regex(/^\d{1,32}$/).nullable().optional();

/** A Meta lead as Zernio reports it (`GET /leads` and the `lead.received` webhook); content is personal data. */
export const zernioLead = z.object({
  platform: z.string().max(20).nullable().optional(),
  // Another place Meta may name (Messenger) is no reason to lose the lead.
  publisherPlatform: z.enum(["facebook", "instagram"]).nullable().optional().catch(null),
  leadgenId: z.string().regex(/^\d{1,32}$/),
  formId: idOrNull,
  formName: z.string().nullable().optional(),
  accountId: z.string().regex(ZERNIO_ID).nullable().optional(),
  adId: idOrNull,
  adsetId: idOrNull,
  campaignId: idOrNull,
  isOrganic: z.boolean().optional(),
  createdTime: z.string().max(40).nullable().optional(),
  fields: z.unknown().optional(),
  fieldData: z.unknown().optional(),
  consents: z.unknown().optional(),
  contentNotRetained: z.boolean().optional(),
});
export type ZernioLead = z.infer<typeof zernioLead>;

const leadsPage = z.object({
  data: z.array(z.unknown()).max(500),
  pagination: cursorPage.optional(),
  meta: z.object({ source: z.string().max(20).optional() }).nullish(),
});

/**
 * One form's Meta leads created in [since, until] (unix seconds); Zernio's own `until` is exclusive, hence the second more; `more` when the page limit left some unread, `skipped` how many came in a shape we do not know. Zernio answers what it stored, or reads
 * the form live from Meta when it stored nothing in the window (`live`), e.g. leads from before the Page reached Zernio.
 * `pageId` is the Page the form is on; the connection (`accountId`) must have been granted it.
 */
export async function formLeads(
  key: string,
  accountId: string,
  pageId: string,
  formId: string,
  window: { since: number; until?: number },
  options: Options = {},
): Promise<Outcome<{ leads: ZernioLead[]; live: boolean; more?: boolean; skipped?: number }>> {
  if (!ZERNIO_ID.test(accountId) || !/^\d{1,32}$/.test(pageId) || !/^\d{1,32}$/.test(formId)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const leads: ZernioLead[] = [];
  let skipped = 0;
  let live = false;
  let cursor: string | undefined;
  for (let n = 0; n < 20; n++) {
    if (options.deadline && Date.now() > options.deadline && leads.length) break;
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const query = { accountId, pageId, formId, since: String(window.since), ...(window.until && { until: String(window.until + 1) }), limit: "100", ...(cursor && { cursor }) };
    const result = await adsRequest("zernio", "GET", "/leads", { bearer: key, query, timeoutMs: options.timeoutMs });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = leadsPage.safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    live ||= parsed.data.meta?.source === "live";
    for (const item of parsed.data.data) {
      const lead = zernioLead.safeParse(item);
      if (lead.success) leads.push(lead.data);
      else skipped++;
    }
    cursor = nextOf(parsed.data.pagination);
    if (!cursor) return { ok: true, value: { leads, live, ...(parsed.data.pagination?.hasMore && { more: true }), ...(skipped && { skipped }) } };
  }
  return { ok: true, value: { leads, live, more: true, ...(skipped && { skipped }) } };
}

/** Meta leads created in [since, until] (unix seconds); `more` as in formLeads; leads in another shape are skipped. */
export async function listLeads(key: string, { since, until }: { since: number; until?: number }, options: Options = {}): Promise<Outcome<{ leads: ZernioLead[]; more?: boolean; skipped?: number }>> {
  const leads: ZernioLead[] = [];
  let skipped = 0;
  let cursor: string | undefined;
  for (let n = 0; n < 20; n++) {
    if (options.deadline && Date.now() > options.deadline && leads.length) break;
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("zernio", "GET", "/leads", { bearer: key, query: { platform: "meta", since: String(since), ...(until && { until: String(until + 1) }), limit: "100", ...(cursor && { cursor }) }, timeoutMs: options.timeoutMs });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = leadsPage.safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    for (const item of parsed.data.data) {
      const lead = zernioLead.safeParse(item);
      if (lead.success) leads.push(lead.data);
      else skipped++;
    }
    cursor = nextOf(parsed.data.pagination);
    if (!cursor) return { ok: true, value: { leads, ...(parsed.data.pagination?.hasMore && { more: true }), ...(skipped && { skipped }) } };
  }
  return { ok: true, value: { leads, more: true, ...(skipped && { skipped }) } };
}

const adSchema = z.object({
  platformAdId: idOrNull,
  name: z.string().nullable().optional(),
  platformAdAccountId: z.string().regex(/^(act_)?\d{1,32}$/),
  platformAdSetId: idOrNull,
  adSetName: z.string().nullable().optional(),
  platformCampaignId: idOrNull,
  campaignName: z.string().nullable().optional(),
  thumbnailUrl: z.string().max(4000).nullable().optional(),
});

/** One Meta ad by its platform id as Zernio stores it (read from Meta through `accountId` when not stored); null on 404. */
export async function readAd(key: string, adId: string, accountId: string | null, options: Options = {}): Promise<Outcome<AdInfo | null>> {
  if (!/^\d{1,32}$/.test(adId)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/ads/${adId}`, { bearer: key, query: { include: "details", ...(accountId && { accountId }) }, timeoutMs: options.timeoutMs });
  if (result.ok && result.status === 404) return { ok: true, value: null };
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = adSchema.safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const a = parsed.data;
  return {
    ok: true,
    value: {
      id: adId,
      adAccountId: a.platformAdAccountId.replace(/^act_/, ""),
      name: a.name ? toStorable(a.name) : null,
      adsetId: a.platformAdSetId ?? null,
      adsetName: a.adSetName ? toStorable(a.adSetName) : null,
      campaignId: a.platformCampaignId ?? null,
      campaignName: a.campaignName ? toStorable(a.campaignName) : null,
      creativeId: null,
      thumbnailUrl: a.thumbnailUrl ?? null,
    },
  };
}

/** Fresh links to an ad's images and video (Meta's addresses expire: read again before each download or Play). */
export async function adMedia(key: string, adId: string, accountId: string | null, options: Options = {}): Promise<Outcome<ZernioMedia | null>> {
  if (!/^\d{1,32}$/.test(adId)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/ads/${adId}/media`, { bearer: key, query: accountId ? { accountId } : {}, timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS });
  if (result.ok && result.status === 404) return { ok: true, value: null };
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const media = parseZernioMedia(result.body);
  return media ? { ok: true, value: media } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** What an ad looks like (feature 008): texts from the stored details, images and video from the live media links. */
export async function readAdCreative(key: string, adId: string, accountId: string | null, options: Options = {}): Promise<Outcome<CreativeRead | null>> {
  if (!/^\d{1,32}$/.test(adId)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/ads/${adId}`, { bearer: key, query: { include: "details", ...(accountId && { accountId }) }, timeoutMs: options.timeoutMs });
  if (result.ok && result.status === 404) return { ok: true, value: null };
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const read = parseZernioCreative(result.body);
  if (!read) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const media = await adMedia(key, adId, accountId, options);
  if (!media.ok) return media;
  return { ok: true, value: withZernioMedia(read, media.value) };
}

/** Meta's own preview of an ad in one format, rendered through Zernio: the iframe address, or null when there is none. */
export async function adPreview(key: string, adId: string, accountId: string | null, format: PreviewFormat, options: Options = {}): Promise<Outcome<string | null>> {
  if (!/^\d{1,32}$/.test(adId)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/ads/${adId}/previews`, { bearer: key, query: { formats: format, ...(accountId && { accountId }) }, timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS });
  if (result.ok && result.status === 404) return { ok: true, value: null };
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  return { ok: true, value: previewSrc(zernioPreviewHtml(result.body, format)) };
}

const liveStatusSchema = z.object({
  configuredStatus: z.string().max(50).nullable().optional(),
  platformStatus: z.string().max(50).nullable().optional(),
  statusReadAt: z.string().max(40).nullable().optional(),
});

/**
 * A campaign (with its ad sets) or ad set as Meta has it now, read through Zernio's live read of Meta fields (by Meta
 * id, through this login, so Zernio stores it before a change); an ad's own switch from its live status (feature 014).
 */
export async function readObject(key: string, accountId: string, type: AdObject, id: string, options: Options = {}): Promise<Outcome<LiveObject>> {
  if (!/^\d{1,32}$/.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const timeoutMs = options.timeoutMs ?? MEMBER_TIMEOUT_MS;
  if (type === "ad") {
    const result = await adsRequest("zernio", "GET", `/ads/${id}/live-status`, { bearer: key, timeoutMs });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = liveStatusSchema.safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    // Nothing could be read from Meta now: the stored values are not good enough for a change.
    if (!parsed.data.statusReadAt) return { ok: false, error: { kind: "transient", code: "zernio_not_read" } };
    const { configuredStatus, platformStatus } = parsed.data;
    return {
      ok: true,
      value: { id, name: null, accountId: null, campaignId: null, status: switchState(configuredStatus), delivery: platformStatus ?? null, dailyBudget: null, lifetimeBudget: null, budgetRemaining: null, adsets: [] },
    };
  }
  return readFields(key, accountId, type, id, type === "campaign" ? CAMPAIGN_FIELDS : ADSET_FIELDS, parseLiveObject, options);
}

/** One campaign or ad set read now with one of the fixed sets of Meta fields, as `parse` understands it. */
async function readFields<T>(key: string, accountId: string, type: "campaign" | "adset", id: string, fields: string, parse: (body: unknown) => T | null, options: Options): Promise<Outcome<T>> {
  if (!/^\d{1,32}$/.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", type === "campaign" ? `/campaigns/${id}` : `/ad-sets/${id}`, { bearer: key, query: { accountId, fields }, timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = z.object({ platformFields: z.unknown() }).safeParse(result.body);
  const value = parsed.success ? parse(parsed.data.platformFields) : null;
  return value ? { ok: true, value } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** How a campaign or an ad set is set up (feature 016), through Zernio's live read of Meta fields. */
export const readSetup = (key: string, accountId: string, type: "campaign" | "adset", id: string, options: Options = {}): Promise<Outcome<ObjectSetup>> =>
  readFields(key, accountId, type, id, type === "campaign" ? CAMPAIGN_SETUP_FIELDS : ADSET_SETUP_FIELDS, parseSetup, options);

/** An ad set as a new ad that would join it needs it. */
export const readJoinable = (key: string, accountId: string, id: string, options: Options = {}): Promise<Outcome<LiveAdset>> => readFields(key, accountId, "adset", id, ADSET_JOIN_FIELDS, parseLiveAdset, options);

/** A campaign or an ad set with the settings a member may edit (feature 022). */
export const readEditable = (key: string, accountId: string, type: "campaign" | "adset", id: string, options: Options = {}): Promise<Outcome<EditableObject>> =>
  readFields(key, accountId, type, id, type === "campaign" ? CAMPAIGN_EDIT_FIELDS : ADSET_EDIT_FIELDS, parseEditable, options);

const adCreative = z.object({ creative: z.object({ id: metaId.nullable() }) });

/**
 * An ad with its creative as an edit needs it (feature 022): its switch and its creative, in Meta's own shape, are read
 * live; its name is the one Zernio stored last (its own writes at once, others with its sync).
 */
export async function readEditableAd(key: string, accountId: string, id: string, options: Options = {}): Promise<Outcome<EditableAd>> {
  if (!/^\d{1,32}$/.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const timeoutMs = options.timeoutMs ?? MEMBER_TIMEOUT_MS;
  const [live, stored, media] = await Promise.all([
    readObject(key, accountId, "ad", id, options),
    adsRequest("zernio", "GET", `/ads/${id}`, { bearer: key, query: { include: "details", accountId }, timeoutMs }),
    adsRequest("zernio", "GET", `/ads/${id}/media`, { bearer: key, query: { accountId }, timeoutMs }),
  ]);
  if (!live.ok) return live;
  for (const result of [stored, media]) if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const ad = adSchema.safeParse(stored.ok && stored.body);
  const shown = adCreative.safeParse(media.ok && media.body);
  if (!ad.success || !shown.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const { id: creativeId } = shown.data.creative;
  const creative = creativeId ? await adsRequest("zernio", "GET", `/creatives/${creativeId}`, { bearer: key, query: { accountId, fields: CREATIVE_EDIT_FIELDS }, timeoutMs }) : null;
  if (creative && (!creative.ok || creative.status !== 200)) return { ok: false, error: classifyZernioError(creative) };
  const { name, platformAdAccountId, platformCampaignId, campaignName, adSetName } = ad.data;
  const read = parseEditableAd({ id, name: name ?? undefined, campaign: { name: campaignName ?? undefined }, adset: { name: adSetName ?? undefined }, creative: creative?.ok ? { id: creativeId, ...(creative.body as object | null) } : undefined });
  return read ? { ok: true, value: { ...read, accountId: platformAdAccountId.replace(/^act_/, ""), campaignId: platformCampaignId ?? null, status: live.value.status, delivery: live.value.delivery } } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** What a campaign or an ad set holds (feature 022: a copy, a removal). */
export const readTree = (key: string, accountId: string, type: "campaign" | "adset", id: string, options: Options = {}): Promise<Outcome<ObjectTree>> =>
  readFields(key, accountId, type, id, type === "campaign" ? CAMPAIGN_TREE_FIELDS : ADSET_TREE_FIELDS, parseTree, options);

const location = z.object({ id: z.string().min(1).max(64), name: z.string(), type: z.enum(["country", "region", "city", "zip"]), path: z.array(z.string()).optional(), countryCode: z.string().regex(/^[A-Z]{2}$/).nullish() });

/** Countries, regions, cities and postcodes by name, as Meta's targeting takes them, searched through Zernio (feature 022). */
export async function searchLocations(key: string, accountId: string, adAccountId: string, q: string, locale: (typeof SEARCH_LOCALES)[number], options: Options = {}): Promise<Outcome<Place[]>> {
  const result = await adsRequest("zernio", "GET", `/ad-accounts/act_${adAccountId}/targeting/search`, {
    bearer: key,
    query: { connectionId: accountId, dimension: "geo", geoType: "all", q, limit: "25", locale },
    timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = z.object({ results: z.array(z.unknown()).max(500) }).safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  return {
    ok: true,
    // `all` also finds kinds of place the form does not take.
    value: parsed.data.results.flatMap((entry) => {
      const found = location.safeParse(entry).data;
      if (!found) return [];
      // The path runs from the country down: the region is what tells two cities of one name apart.
      const name = [found.name, found.type === "city" && found.path?.at(-2)].filter(Boolean).join(", ");
      return [{ kind: found.type, key: found.id, name: toStorable(name), country: found.type === "country" ? found.id : (found.countryCode ?? null), radius: null }];
    }),
  };
}

const periodPage = z.object({ data: z.array(periodRow).max(500), pagination });

/** What Meta counts over a whole period, of the ad account or of each object of one level, through Zernio's raw Meta query (`insightsReach` of meta-graph.ts). */
export async function insightsReach(key: string, accountId: string, adAccountId: string, level: PeriodLevel, since: string, until: string, options: Options = {}): Promise<Outcome<PeriodAnswer>> {
  const found: PeriodById = {};
  let cursor: string | undefined;
  for (let n = 0; n < 20; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    if (!allow(queryBudget(adAccountId), QUERIES_PER_HOUR, 3_600_000)) return { ok: false, error: { kind: "rate_limited", until: waitFor(60 * 60_000), local: true } };
    const result = await adsRequest("zernio", "POST", "/metrics/platform-queries/meta-ads", {
      bearer: key,
      body: { accountId, adAccountId: `act_${adAccountId}`, level, fields: [...(level === "account" ? [] : [`${level}_id`]), ...PERIOD_FIELDS], fromDate: since, toDate: until, limit: 500, ...(cursor && { cursor }) },
      timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = periodPage.safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    addPeriodRows(found, parsed.data.data, level, adAccountId);
    cursor = nextOf(parsed.data.pagination);
    if (!cursor) return { ok: true, value: { objects: found } };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

/** One object's (or the whole account's) figures split by placement, age or gender (feature 020), through Zernio's raw Meta query. */
export async function insightsBreakdown(
  key: string,
  accountId: string,
  adAccountId: string,
  level: BreakdownLevel,
  objectId: string | null,
  dimension: Dimension,
  since: string,
  until: string,
  options: Options = {},
): Promise<Outcome<Breakdown>> {
  const rows: unknown[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 20; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    if (!allow(queryBudget(adAccountId), QUERIES_PER_HOUR, 3_600_000)) return { ok: false, error: { kind: "rate_limited", until: waitFor(60 * 60_000), local: true } };
    const result = await adsRequest("zernio", "POST", "/metrics/platform-queries/meta-ads", {
      bearer: key,
      body: {
        accountId,
        adAccountId: `act_${adAccountId}`,
        level,
        fields: BREAKDOWN_FIELDS,
        breakdowns: BREAKDOWNS[dimension].split(","),
        ...(objectId && { filtering: [{ field: `${level}.id`, operator: "EQUAL", value: objectId }] }),
        fromDate: since,
        toDate: until,
        limit: 500,
        ...(cursor && { cursor }),
      },
      timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = queryPage.safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    rows.push(...parsed.data.data);
    cursor = nextOf(parsed.data.pagination);
    if (!cursor) {
      const breakdown = parseBreakdownRows(rows, dimension);
      return breakdown ? { ok: true, value: breakdown } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    }
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

// ---- Publishing (feature 015): reads only; every create goes through adsWrite

const identity = z.object({ igUserId: z.string().regex(/^\d{1,32}$/), username: z.string().max(100) });
const identitiesSchema = z.object({
  pages: z.array(z.object({ pageId: z.string().regex(/^\d{1,32}$/), name: z.string(), instagramBusinessAccount: identity.optional(), connectedInstagramAccount: identity.optional() })),
});

/** The Facebook Pages an ad account can run ads as, each with its Instagram account, read live from Meta through Zernio. */
export async function adIdentities(key: string, accountId: string, adAccountId: string, options: Options = {}): Promise<Outcome<{ id: string; name: string; instagram: { id: string; username: string } | null }[]>> {
  if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
  const result = await adsRequest("zernio", "GET", `/ad-accounts/act_${adAccountId}/instagram-identities`, { bearer: key, query: { connectionId: accountId }, timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = identitiesSchema.safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  return {
    ok: true,
    value: parsed.data.pages.map((p) => {
      const ig = p.instagramBusinessAccount ?? p.connectedInstagramAccount;
      return { id: p.pageId, name: toStorable(p.name || p.pageId), instagram: ig ? { id: ig.igUserId, username: toStorable(ig.username || ig.igUserId) } : null };
    }),
  };
}

/** The pixels an ad account can count sales by, read live from Meta through Zernio, without the ones Meta calls unavailable. */
export async function adPixels(key: string, accountId: string, adAccountId: string): Promise<Outcome<AdPixel[]>> {
  // The list of tags takes only Zernio's own id of an ad account.
  const account = await adsRequest("zernio", "GET", `/ad-accounts/act_${adAccountId}`, { bearer: key, timeoutMs: MEMBER_TIMEOUT_MS });
  if (!account.ok || account.status !== 200) return { ok: false, error: classifyZernioError(account) };
  const known = z.object({ id: z.string().regex(ZERNIO_ID), platformAdAccountId: z.literal(`act_${adAccountId}`) }).safeParse(account.body);
  if (!known.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const pixels: AdPixel[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 20; n++) {
    const result = await adsRequest("zernio", "GET", "/tracking/tags", { bearer: key, query: { adAccountId: known.data.id, connectionId: accountId, limit: "100", ...(cursor && { cursor }) }, timeoutMs: MEMBER_TIMEOUT_MS });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = z
      .object({
        data: z.array(z.object({ id: z.string().regex(/^\d{1,32}$/), name: z.string().nullish(), lastFiredAt: z.string().max(40).nullish(), unavailable: z.boolean().nullish() })),
        pagination,
      })
      .safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    for (const t of parsed.data.data) if (!t.unavailable) pixels.push({ id: t.id, name: toStorable(t.name || t.id), lastFiredAt: t.lastFiredAt ?? null });
    cursor = nextOf(parsed.data.pagination);
    if (!cursor) return { ok: true, value: pixels };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

/** Whether an ad account says whom its ads are for and who pays, which Meta requires of every ad set in the EU. */
export async function dsaDefaults(key: string, accountId: string, adAccountId: string): Promise<Outcome<boolean>> {
  const result = await adsRequest("zernio", "GET", `/ad-accounts/act_${adAccountId}/dsa-defaults`, { bearer: key, query: { connectionId: accountId }, timeoutMs: MEMBER_TIMEOUT_MS });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = z.object({ beneficiary: z.string().nullable(), payor: z.string().nullable() }).safeParse(result.body);
  return parsed.success ? { ok: true, value: Boolean(parsed.data.beneficiary && parsed.data.payor) } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** Whether an ad can open a WhatsApp chat with a Page: only when the number linked to it is connected in the Zernio workspace. */
export async function pageWhatsapp(key: string, accountId: string, adAccountId: string, pageId: string): Promise<Outcome<boolean>> {
  const result = await adsRequest("zernio", "GET", `/ad-accounts/act_${adAccountId}/presets`, { bearer: key, query: { connectionId: accountId, pageId }, timeoutMs: MEMBER_TIMEOUT_MS });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = z.object({ data: z.array(z.object({ preset: z.string(), linkedBy: z.string() })) }).safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data.data.some((p) => p.preset === "click_to_whatsapp" && p.linkedBy === "page") } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** The lead forms of one Page, archived ones too, read live through Zernio. */
export async function pageLeadForms(key: string, accountId: string, pageId: string, options: Options = {}): Promise<Outcome<ListedForm[]>> {
  const forms: ListedForm[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 20; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    const result = await adsRequest("zernio", "GET", `/accounts/${accountId}/lead-forms`, { bearer: key, query: { pageId, limit: "100", ...(cursor && { cursor }) }, timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = z.object({ data: z.array(formItem), pagination }).safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    forms.push(...parsed.data.data.map(listedForm));
    cursor = nextOf(parsed.data.pagination);
    if (!cursor) return { ok: true, value: forms };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

/** One lead form with everything Meta tells of it (feature 022), read live through Zernio; a form of another Page is not found. */
export async function readForm(key: string, accountId: string, pageId: string, formId: string, options: Options = {}): Promise<Outcome<LiveForm>> {
  const result = await adsRequest("zernio", "GET", `/lead-forms/${formId}`, { bearer: key, query: { accountId, pageId, fields: LIVE_FORM_FIELDS }, timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const form = readLiveForm(result.body);
  return form ? { ok: true, value: form } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/** Meta's rendering of a creative that does not exist yet, through Zernio (a read sent as POST): the iframe address, or null. */
export async function creativePreview(key: string, accountId: string, adAccountId: string, creativeSpec: object, format: PreviewFormat, options: Options = {}): Promise<Outcome<string | null>> {
  const result = await adsRequest("zernio", "POST", `/ad-accounts/act_${adAccountId}/previews`, {
    bearer: key,
    query: { connectionId: accountId },
    body: { formats: [format], creativeSpec },
    timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  return { ok: true, value: previewSrc(zernioPreviewHtml(result.body, format)) };
}

const jobSchema = z.object({
  status: z.enum(["queued", "running", "succeeded", "failed"]),
  result: z
    .object({
      ads: z.array(z.object({ platformAdId: z.string().regex(/^\d{1,32}$/).nullable() })),
      platformCampaignId: z.string().regex(/^\d{1,32}$/).nullable(),
      platformAdSetId: z.string().regex(/^\d{1,32}$/).nullable(),
    })
    .nullable()
    .optional(),
  errors: z.array(z.object({ code: providerCode, details: z.unknown().optional() })).optional(),
});
export type AdJob = { status: "queued" | "running" | "succeeded" | "failed"; adId: string | null; adsetId: string | null; campaignId: string | null; error: string | null; /** Zernio's own account of a failed job, for `leftNothing` (ad-publish-plan.ts). */ details: unknown };

const copyJobSchema = z.object({
  status: z.enum(["queued", "running", "succeeded", "failed"]),
  result: z.object({ copiedCampaignId: metaId.optional(), copiedAdSetId: metaId.optional(), copiedAdId: metaId.optional() }).nullish(),
  errors: z.array(z.object({ code: z.string().max(100), message: z.string().optional(), details: z.unknown().optional() })).optional(),
});
/** `id`: the copied object; `error`: Zernio's error object of a failed job, as its other answers carry it. */
export type CopyJob = { status: "queued" | "running" | "succeeded" | "failed"; id: string | null; error: { code: string; message?: string; details?: unknown } | null };

/** The job Zernio answers a copy with (feature 022). */
export async function copyJob(key: string, jobId: string, options: Options = {}): Promise<Outcome<CopyJob>> {
  if (!ZERNIO_ID.test(jobId)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/jobs/${jobId}`, { bearer: key, timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = copyJobSchema.safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const { status, result: made, errors } = parsed.data;
  return { ok: true, value: { status, id: made?.copiedCampaignId ?? made?.copiedAdSetId ?? made?.copiedAdId ?? null, error: status === "failed" ? (errors?.[0] ?? { code: "job_failed" }) : null } };
}

const videoState = z.object({ status: z.enum(["processing", "ready", "error"]) });
/** Whether Meta finished processing a video in an ad account's library (feature 022). */
export async function videoStatus(key: string, accountId: string, adAccountId: string, videoId: string): Promise<Outcome<VideoState>> {
  const result = await adsRequest("zernio", "GET", `/ad-accounts/act_${adAccountId}/videos/${videoId}`, { bearer: key, query: { connectionId: accountId } });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const { data } = videoState.safeParse(result.body);
  return data ? { ok: true, value: data.status } : { ok: false, error: { kind: "transient", code: "invalid_response" } };
}

const videoJobSchema = z.object({
  status: z.enum(["queued", "running", "succeeded", "failed"]),
  result: z.object({ platformVideoId: metaId }).nullable().optional(),
});
/** The job that puts a video into an ad account's library: Meta's id of it once it is processed; `error` when it failed. */
export async function videoJob(key: string, jobId: string): Promise<Outcome<{ state: VideoState; id: string | null }>> {
  const result = await adsRequest("zernio", "GET", `/jobs/${jobId}`, { bearer: key });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const { data } = videoJobSchema.safeParse(result.body);
  if (!data) return { ok: false, error: { kind: "transient", code: "invalid_response" } };
  const id = data.result?.platformVideoId ?? null;
  return { ok: true, value: { state: data.status === "failed" ? "error" : data.status === "succeeded" && id ? "ready" : "processing", id } };
}

/** The job Zernio answers an ad create with: running, or the ids of the ad, ad set and campaign, or why it failed. */
export async function adJob(key: string, jobId: string, options: Options = {}): Promise<Outcome<AdJob>> {
  if (!ZERNIO_ID.test(jobId)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/jobs/${jobId}`, { bearer: key, timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = jobSchema.safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const { status, result: made, errors } = parsed.data;
  const error = status === "failed" ? `zernio_${errors?.[0]?.code ?? "job_failed"}`.slice(0, 120) : null;
  return { ok: true, value: { status, adId: made?.ads[0]?.platformAdId ?? null, adsetId: made?.platformAdSetId ?? null, campaignId: made?.platformCampaignId ?? null, error, details: status === "failed" ? (errors?.[0]?.details ?? null) : null } };
}

// ---- Meta's Ad Library (feature 031)

export type LibraryRequest = Pick<LibraryQuery, "country" | "status" | "media" | "language"> & { q?: string; pageIds?: string[]; cursor: string | null };
/** `cut`: part of the list is missing (a row without an id, or more announced without the way to it), so what is not in it may still run. */
export type LibraryPage = { rows: LibraryRow[]; cursor: string | null; cut: boolean };

/**
 * 25 ads of other advertisers, by words or by up to 10 Pages, with links to their pictures. Zernio opens every ad in a
 * browser for them, so an answer takes many seconds. A strange row or part of one is left out, never the page.
 */
export async function searchAdLibrary(key: string, { q, pageIds, country, status, media, language, cursor }: LibraryRequest): Promise<Outcome<LibraryPage>> {
  const result = await adsRequest("zernio", "GET", "/ad-library", {
    bearer: key,
    query: {
      platform: "meta",
      includeMedia: "true",
      limit: "25",
      status: status === "active" ? "ACTIVE" : "INACTIVE",
      countries: country,
      ...(media !== "all" && { mediaType: media === "image" ? "IMAGE" : "VIDEO" }),
      ...(language && { languages: language }),
      ...(pageIds ? { pageIds: pageIds.join(",") } : { q: q ?? "" }),
      ...(cursor && { cursor }),
    },
    timeoutMs: WORKER_TIMEOUT_MS,
  });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = z.object({ data: z.array(z.unknown()).max(500), pagination: cursorPage.optional().catch(undefined) }).safeParse(result.body);
  if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  const { data, pagination: next } = parsed.data;
  const rows = data.flatMap((row) => libraryRow(row) ?? []);
  const following = nextOf(next) ?? null;
  return { ok: true, value: { rows, cursor: following, cut: rows.length < data.length || !next || Boolean(next.hasMore && !following) } };
}

import { z } from "zod";
import { adsRequest, type HttpResult, isHostedLoginUrl, MEMBER_TIMEOUT_MS, waitFor } from "@/lib/ads-http";
import type { AdAccountInfo, CampaignDayRow, Outcome, ProviderError, Window } from "@/lib/ads-types";
import { INSIGHTS_FIELDS, parseInsightRows } from "@/lib/meta-insights";
import { allow } from "@/lib/rate-limit";
import { toStorable } from "@/lib/storable";

type Options = { timeoutMs?: number; deadline?: number };
export const ZERNIO_ID = /^[A-Za-z0-9_-]{1,64}$/;

const zernioError = z.object({
  error: z.object({ code: z.string().max(100), details: z.object({ retryAfterSeconds: z.number().optional() }).optional() }),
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
  const code = parsed.success ? parsed.data.error.code : `http_${result.status}`;
  if (result.status === 429) return { kind: "rate_limited", until: retryAfter(result, parsed.success ? parsed.data.error.details?.retryAfterSeconds : undefined, now) };
  if (code === "invalid_credentials") return { kind: "auth", scope: "connection", code: "zernio_key_refused" };
  if (code === "reconnect_required") return { kind: "auth", scope: "connection", code: "reconnect_required" };
  if (code === "insufficient_permissions") return { kind: "auth", scope: "connection", code: "zernio_key_scope" };
  if (result.status >= 500) return { kind: "transient", code: `zernio_${code}` };
  if (result.status === 402) return { kind: "invalid", code: "zernio_payment_required" };
  return { kind: "invalid", code: `zernio_${code}` };
}

const verifySchema = z.object({
  key: z.object({ permission: z.string(), scope: z.string(), profileIds: z.array(z.string()).optional(), disabledResourceGroups: z.array(z.string()).optional() }).nullable(),
  workspace: z.object({ id: z.string().max(100) }).nullable(),
  access: z.object({ readOnly: z.boolean().optional(), disabledResourceGroups: z.array(z.string()).optional() }).optional(),
});
export type KeyInfo = { workspaceId: string; readWrite: boolean; scope: string; profileIds: string[]; disabledGroups: string[] };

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
  authUrl: z.string().max(2000).optional(),
  error: z.object({ code: z.string().max(100) }).nullable().optional(),
});
export type ZernioConnection = z.infer<typeof connectionSchema>;

/** Starts Zernio's hosted Meta login. Business login (system-user token at Zernio), advertiser rights, Zernio's own picker. */
export async function createConnection(key: string, profileId: string, redirectUrl: string): Promise<Outcome<{ id: string; authUrl: string }>> {
  const result = await adsRequest("zernio", "POST", "/connections", {
    bearer: key,
    body: { platform: "metaads", profileId, redirectUrl, loginMode: "business", permissionLevel: "advertise", hostedSelection: true },
  });
  if (!result.ok || (result.status !== 200 && result.status !== 201)) return { ok: false, error: classifyZernioError(result) };
  const parsed = connectionSchema.safeParse(result.body);
  if (!parsed.success || !parsed.data.authUrl || !isHostedLoginUrl(parsed.data.authUrl)) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
  return { ok: true, value: { id: parsed.data.id, authUrl: parsed.data.authUrl } };
}

export async function getConnection(key: string, id: string): Promise<Outcome<ZernioConnection>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/connections/${id}`, { bearer: key });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = connectionSchema.safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

const accountSchema = z.object({ id: z.string(), platform: z.string(), needsReconnection: z.boolean().optional(), profileId: z.string().optional() });

/** A connected account at Zernio: its platform and whether Zernio needs a new Meta login for it. */
export async function getAccount(key: string, id: string): Promise<Outcome<z.infer<typeof accountSchema>>> {
  if (!ZERNIO_ID.test(id)) return { ok: false, error: { kind: "invalid", code: "invalid_id" } };
  const result = await adsRequest("zernio", "GET", `/accounts/${id}`, { bearer: key });
  if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
  const parsed = accountSchema.safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

const adAccountsSchema = z.object({
  data: z.array(
    z.object({
      platformAdAccountId: z.string().regex(/^act_\d{1,32}$/),
      name: z.string().nullable(),
      currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
      timezone: z.string().max(64).nullable(),
      status: z.union([z.string().max(50), z.number()]).nullable().optional(),
    }),
  ),
  pagination: z.object({ nextCursor: z.string().max(500).nullable().optional(), hasMore: z.boolean().optional() }).optional(),
});

/** Zernio reports account status as text; the app keeps Meta's numbers (1 active, 2 disabled, 3 unsettled, 7 pending, 101 closed). */
function metaStatus(status: string | number | null | undefined): number {
  if (typeof status === "number") return status;
  if (!status || /^active$/i.test(status)) return 1;
  if (/unsettled/i.test(status)) return 3;
  if (/pending/i.test(status)) return 7;
  if (/closed/i.test(status)) return 101;
  return 2;
}

/** Ad accounts of one Zernio connection inside this deployment's profile. Zernio does not report the amount spent. */
export async function listAdAccounts(key: string, profileId: string, accountId: string, options: Options = {}): Promise<Outcome<AdAccountInfo[]>> {
  const accounts: AdAccountInfo[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 50; n++) {
    const result = await adsRequest("zernio", "GET", "/ad-accounts", {
      bearer: key,
      query: { profileId, connectionId: accountId, platform: "facebook", limit: "100", ...(cursor && { cursor }) },
      timeoutMs: options.timeoutMs,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = adAccountsSchema.safeParse(result.body);
    if (!parsed.success) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    for (const a of parsed.data.data) {
      const timeZone = a.timezone && Intl.supportedValuesOf("timeZone").includes(a.timezone) ? a.timezone : "UTC";
      accounts.push({
        id: a.platformAdAccountId.slice(4),
        name: toStorable(a.name ?? a.platformAdAccountId),
        status: metaStatus(a.status),
        disableReason: 0,
        currency: a.currency ?? "USD",
        timeZone,
        amountSpentMinor: null,
      });
    }
    cursor = parsed.data.pagination?.hasMore ? (parsed.data.pagination.nextCursor ?? undefined) : undefined;
    if (!cursor) return { ok: true, value: accounts };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

const queryPage = z.object({ data: z.array(z.unknown()), pagination: z.object({ nextCursor: z.string().max(500).nullable().optional(), hasMore: z.boolean().optional() }).optional() });
// Zernio allows 120 raw queries per hour per ad account; ADTsunami keeps a margin for members' refreshes.
const QUERIES_PER_HOUR = 100;

/** Campaign results per day through Zernio's raw Meta query (Meta's rows unchanged, so one parser serves both sources). */
export async function campaignDays(key: string, accountId: string, adAccountId: string, since: string, until: string, options: Options = {}): Promise<Outcome<Window>> {
  const rows: CampaignDayRow[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 100; n++) {
    if (options.deadline && Date.now() > options.deadline) return { ok: false, error: { kind: "transient", code: "deadline" } };
    // shortcut: the budget lives in this process (one worker); move it to Postgres if workers scale out.
    if (!allow(`zernio-query:${adAccountId}`, QUERIES_PER_HOUR, 3_600_000)) return { ok: false, error: { kind: "rate_limited", until: waitFor(60 * 60_000) } };
    const result = await adsRequest("zernio", "POST", "/metrics/platform-queries/meta-ads", {
      bearer: key,
      body: { accountId, adAccountId: `act_${adAccountId}`, level: "campaign", fields: INSIGHTS_FIELDS, fromDate: since, toDate: until, timeIncrement: 1, limit: 500, ...(cursor && { cursor }) },
      timeoutMs: options.timeoutMs ?? MEMBER_TIMEOUT_MS,
    });
    if (!result.ok || result.status !== 200) return { ok: false, error: classifyZernioError(result) };
    const parsed = queryPage.safeParse(result.body);
    const parsedRows = parsed.success ? parseInsightRows(parsed.data.data) : null;
    if (!parsed.success || !parsedRows) return { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    rows.push(...parsedRows);
    cursor = parsed.data.pagination?.hasMore ? (parsed.data.pagination.nextCursor ?? undefined) : undefined;
    // Zernio's own limits come back as 429 with a wait; its budget above keeps the hourly cap.
    if (!cursor) return { ok: true, value: { rows, pressure: null } };
  }
  return { ok: false, error: { kind: "invalid", code: "too_many_pages" } };
}

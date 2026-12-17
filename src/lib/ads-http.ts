/**
 * The only way ADTsunami talks to Meta and Zernio. Fixed hosts, credentials in the Authorization header, bounded time
 * and size. `adsRequest` sends only the calls on its allow-list (`ROUTES`), checked before anything is sent: reads, and
 * writes that manage ADTsunami's own Zernio profile, logins and webhook; it never changes an ad account. Changes to ad
 * accounts (feature 014: a status between active and paused, a daily or lifetime budget) go only through `adsWrite`,
 * which sends exactly what one confirmed, still pending `ad_change` row says, on its own list (`WRITE_ROUTES`).
 */

import { and, eq, sql } from "drizzle-orm";
import { adChange } from "@/db/schema";
import { PREVIEW_FORMATS } from "@/lib/ad-preview";
import { db } from "@/lib/db";
import { metaAmountToMajor } from "@/lib/meta-currency";

const META_API_VERSION = "v27.0";
const DEFAULT_BASES = { meta: `https://graph.facebook.com/${META_API_VERSION}`, zernio: "https://api.zernio.com/v2" } as const;

export type Service = keyof typeof DEFAULT_BASES;
type Method = "GET" | "POST" | "PATCH" | "DELETE";

/**
 * Test hook (local compose only): META_GRAPH_URL and ZERNIO_API_URL replace the hosts only when both are set and their
 * host is exactly ADS_TEST_HOST. Any other combination is a configuration error, so credentials never go elsewhere.
 */
export function resolveBases(env: Record<string, string | undefined>): Record<Service, string> {
  const { ADS_TEST_HOST: host, META_GRAPH_URL: meta, ZERNIO_API_URL: zernio } = env;
  if (!host && !meta && !zernio) return { ...DEFAULT_BASES };
  if (!host || !meta || !zernio) throw new Error("ADS_TEST_HOST, META_GRAPH_URL and ZERNIO_API_URL must be set together");
  for (const url of [meta, zernio]) {
    if (new URL(url).hostname !== host) throw new Error("META_GRAPH_URL and ZERNIO_API_URL must point at ADS_TEST_HOST");
  }
  return { meta: meta.replace(/\/$/, ""), zernio: zernio.replace(/\/$/, "") };
}

let bases: Record<Service, string> | undefined;
function base(service: Service) {
  if (!bases) {
    bases = resolveBases(process.env);
    if (bases.meta !== DEFAULT_BASES.meta) console.warn(`ADS_TEST_HOST is set (${process.env.ADS_TEST_HOST}): Meta and Zernio calls go to a test server; never use this in production`);
  }
  return bases[service];
}

/** The one ad read (feature 004): only these fields, so the generic `/{id}` path cannot read anything else. */
export const AD_FIELDS = "id,name,account_id,adset_id,campaign_id,adset{name},campaign{name},creative{id,thumbnail_url,image_url}";
/** What an ad looks like (feature 008): status and creative, on the same `/{id}` path. */
export const AD_PREVIEW_FIELDS =
  "id,effective_status,creative{id,title,body,call_to_action_type,image_url,thumbnail_url,video_id,object_story_spec,asset_feed_spec,link_url,instagram_permalink_url}";
/** A video's fresh source address and poster (feature 008), read when a member presses Play. */
export const VIDEO_FIELDS = "source,picture";
/**
 * What a change shows and what is read back after it (feature 014), natively on `/{id}` and through Zernio's live read
 * of Meta fields: a campaign with its ad sets, an ad set, an ad.
 */
const BUDGET_FIELDS = "status,effective_status,daily_budget,lifetime_budget,budget_remaining";
export const CAMPAIGN_FIELDS = `id,name,account_id,${BUDGET_FIELDS},adsets.limit(200){id,name,${BUDGET_FIELDS}}`;
export const ADSET_FIELDS = `id,name,account_id,campaign_id,${BUDGET_FIELDS}`;
export const AD_STATUS_FIELDS = "id,name,account_id,campaign_id,status,effective_status";

/**
 * Every call ADTsunami may make (specs 002 contracts/provider.md, 003 contracts/zernio-webhooks.md, 004 plan). Anything
 * else is refused before it is sent. `fixed`: query parameters that must be present with one of the listed exact values.
 */
const ROUTES: { service: Service; method: Method; path: RegExp; query: readonly string[]; fixed?: Record<string, readonly string[]> }[] = [
  { service: "meta", method: "GET", path: /^\/debug_token$/, query: ["input_token"] },
  { service: "meta", method: "GET", path: /^\/me\/adaccounts$/, query: ["fields", "limit", "after", "appsecret_proof"] },
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}\/insights$/, query: ["fields", "level", "time_increment", "time_range", "filtering", "limit", "after", "appsecret_proof"] },
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}\/campaigns$/, query: ["fields", "effective_status", "limit", "after", "appsecret_proof"] },
  // Leads (feature 004): Pages with their tokens, their lead forms, the forms' leads, and one ad.
  { service: "meta", method: "GET", path: /^\/me\/accounts$/, query: ["fields", "limit", "after", "appsecret_proof"] },
  { service: "meta", method: "GET", path: /^\/\d{1,32}\/leadgen_forms$/, query: ["fields", "limit", "after", "appsecret_proof"] },
  { service: "meta", method: "GET", path: /^\/\d{1,32}\/leads$/, query: ["fields", "filtering", "limit", "after", "appsecret_proof"] },
  {
    service: "meta",
    method: "GET",
    path: /^\/\d{1,32}$/,
    query: ["fields", "thumbnail_width", "thumbnail_height", "appsecret_proof"],
    fixed: { fields: [AD_FIELDS, AD_PREVIEW_FIELDS, VIDEO_FIELDS, CAMPAIGN_FIELDS, ADSET_FIELDS, AD_STATUS_FIELDS] },
  },
  // Ad previews (feature 008): Meta's own rendering of an ad, one format per call.
  { service: "meta", method: "GET", path: /^\/\d{1,32}\/previews$/, query: ["ad_format", "appsecret_proof"], fixed: { ad_format: PREVIEW_FORMATS } },
  { service: "zernio", method: "GET", path: /^\/auth\/verify$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/profiles$/, query: ["externalId", "limit"] },
  { service: "zernio", method: "POST", path: /^\/profiles$/, query: [] },
  { service: "zernio", method: "POST", path: /^\/connections$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/connections\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/accounts\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/ad-accounts$/, query: ["profileId", "connectionId", "platform", "limit", "cursor"] },
  // A query (read) of Meta insights through Zernio; POST because the query is a body.
  { service: "zernio", method: "POST", path: /^\/metrics\/platform-queries\/meta-ads$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/ad-accounts\/act_\d{1,32}\/live-campaigns$/, query: ["connectionId", "status", "limit", "cursor"] },
  { service: "zernio", method: "GET", path: /^\/leads$/, query: ["platform", "since", "limit", "cursor"] },
  { service: "zernio", method: "GET", path: /^\/ads\/\d{1,32}$/, query: ["accountId", "include"], fixed: { include: ["details"] } },
  // Ad previews (feature 008): fresh media links and Meta's preview iframe, read through Zernio.
  { service: "zernio", method: "GET", path: /^\/ads\/\d{1,32}\/media$/, query: ["accountId"] },
  { service: "zernio", method: "GET", path: /^\/ads\/\d{1,32}\/previews$/, query: ["accountId", "formats"], fixed: { formats: PREVIEW_FORMATS } },
  // Campaign control (feature 014): live reads before a change and after it.
  { service: "zernio", method: "GET", path: /^\/campaigns\/\d{1,32}$/, query: ["accountId", "fields"], fixed: { fields: [CAMPAIGN_FIELDS] } },
  { service: "zernio", method: "GET", path: /^\/ad-sets\/\d{1,32}$/, query: ["accountId", "fields"], fixed: { fields: [ADSET_FIELDS] } },
  { service: "zernio", method: "GET", path: /^\/ads\/\d{1,32}\/live-status$/, query: [] },
  // This deployment's own webhook (feature 003).
  { service: "zernio", method: "GET", path: /^\/webhooks$/, query: ["limit", "cursor"] },
  { service: "zernio", method: "POST", path: /^\/webhooks$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  { service: "zernio", method: "PATCH", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  { service: "zernio", method: "DELETE", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}\/credentials$/, query: [] },
  { service: "zernio", method: "POST", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}\/tests$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}\/deliveries$/, query: ["status", "limit"] },
];

export class ForbiddenCall extends Error {}

/** Throws unless the call is on the allow-list; exported for its own test. */
export function assertAllowed(service: Service, method: Method, path: string, query: Record<string, string>) {
  const route = ROUTES.find((r) => r.service === service && r.method === method && r.path.test(path));
  if (!route) throw new ForbiddenCall(`${method} ${service} ${path} is not an allowed call`);
  for (const key of Object.keys(query)) if (!route.query.includes(key)) throw new ForbiddenCall(`query parameter ${key} is not allowed on ${path}`);
  for (const [key, values] of Object.entries(route.fixed ?? {})) if (!values.includes(query[key])) throw new ForbiddenCall(`query parameter ${key} must be fixed on ${path}`);
}

/** The body as text, read chunk by chunk and stopped past `max` bytes (false), or null when the read fails. */
async function readCapped(response: Response, max: number): Promise<string | false | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        return false;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const MEMBER_TIMEOUT_MS = 30_000;
export const WORKER_TIMEOUT_MS = 60_000;
const MAX_BODY = 20 * 1024 * 1024;

export type HttpResult =
  | { ok: true; status: number; body: unknown; headers: Headers }
  | { ok: false; error: "timeout" | "network" | "too_large" };

/** One request. Never logs; callers map failures to codes. `bearer` is the token or API key. */
export async function adsRequest(
  service: Service,
  method: Method,
  path: string,
  { bearer, query = {}, body, timeoutMs = MEMBER_TIMEOUT_MS, headers = {} }: { bearer: string; query?: Record<string, string>; body?: unknown; timeoutMs?: number; headers?: Record<string, string> },
): Promise<HttpResult> {
  assertAllowed(service, method, path, query);
  const url = new URL(base(service) + path);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return send(url, method, bearer, body === undefined ? undefined : { type: "application/json", text: JSON.stringify(body) }, headers, timeoutMs);
}

// ---- Changes to ad accounts (feature 014)

type ChangeRow = Pick<typeof adChange.$inferSelect, "source" | "objectType" | "objectId" | "field" | "after" | "currency" | "idempotencyKey">;
export type WriteRequest = { service: Service; method: Method; path: string; body: Record<string, unknown>; headers: Record<string, string> };

const ZERNIO_OBJECTS = { campaign: "campaigns", adset: "ad-sets", ad: "ads" } as const;

/**
 * The one request a change makes, built from its row only: natively `POST /{id}` with exactly the field and the app
 * secret proof (status in Meta's capitals, budgets in Meta's offset units); through Zernio a `PATCH` of the object with
 * `status` or `budget` (whole units, Zernio's shape) and the dialog's key as `Idempotency-Key`. Exported for its test.
 */
export function writeRequest(change: ChangeRow, appsecretProof = ""): WriteRequest {
  const budget = change.field !== "status";
  if (change.source === "native") {
    return { service: "meta", method: "POST", path: `/${change.objectId}`, body: { [change.field]: budget ? change.after : change.after.toUpperCase(), appsecret_proof: appsecretProof }, headers: {} };
  }
  const body = budget
    ? { budget: { amount: Number(metaAmountToMajor(BigInt(change.after), change.currency ?? "")), type: change.field === "daily_budget" ? "daily" : "lifetime" } }
    : { status: change.after };
  return { service: "zernio", method: "PATCH", path: `/${ZERNIO_OBJECTS[change.objectType]}/${change.objectId}`, body, headers: { "Idempotency-Key": change.idempotencyKey } };
}

type Check = (value: unknown) => boolean;
const metaStatus: Check = (v) => v === "ACTIVE" || v === "PAUSED";
const offsetUnits: Check = (v) => typeof v === "string" && /^[1-9]\d{0,17}$/.test(v);
const proof: Check = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const zernioStatus: Check = (v) => v === "active" || v === "paused";
const zernioBudget: Check = (v) => {
  if (typeof v !== "object" || v === null) return false;
  const { amount, type, ...rest } = v as Record<string, unknown>;
  return Object.keys(rest).length === 0 && typeof amount === "number" && Number.isFinite(amount) && amount > 0 && (type === "daily" || type === "lifetime");
};

/**
 * Every change ADTsunami may make to an ad account, and the exact bodies each may carry (nothing else is ever sent):
 * a status (active or paused) of a campaign, ad set or ad, or the daily or lifetime budget of a campaign or ad set.
 */
const WRITE_ROUTES: { service: Service; method: Method; path: RegExp; bodies: Record<string, Check>[] }[] = [
  {
    service: "meta",
    method: "POST",
    path: /^\/\d{1,32}$/,
    bodies: [
      { status: metaStatus, appsecret_proof: proof },
      { daily_budget: offsetUnits, appsecret_proof: proof },
      { lifetime_budget: offsetUnits, appsecret_proof: proof },
    ],
  },
  { service: "zernio", method: "PATCH", path: /^\/(campaigns|ad-sets)\/\d{1,32}$/, bodies: [{ status: zernioStatus }, { budget: zernioBudget }] },
  { service: "zernio", method: "PATCH", path: /^\/ads\/\d{1,32}$/, bodies: [{ status: zernioStatus }] },
];

/** Throws unless the change request is on `WRITE_ROUTES` with one of its exact bodies; exported for its own test. */
export function assertWriteAllowed({ service, method, path, body }: WriteRequest) {
  const route = WRITE_ROUTES.find((r) => r.service === service && r.method === method && r.path.test(path));
  if (!route) throw new ForbiddenCall(`${method} ${service} ${path} is not an allowed change`);
  const keys = Object.keys(body).sort().join();
  const shape = route.bodies.find((b) => Object.keys(b).sort().join() === keys);
  if (!shape || !Object.entries(shape).every(([key, check]) => check(body[key]))) throw new ForbiddenCall(`the body of ${method} ${service} ${path} is not an allowed change`);
}

// A pending change older than this was interrupted: it is never written any more.
const CONFIRMED_FOR = "5 minutes";

/**
 * Sends the one write of a confirmed change (feature 014): `changeId` must name an `ad_change` row that is still
 * pending and was confirmed in the last 5 minutes; the request is built from that row and checked against
 * `WRITE_ROUTES`. `appsecretProof`: the native connection's proof for `bearer`.
 */
export async function adsWrite(changeId: string, { bearer, appsecretProof }: { bearer: string; appsecretProof?: string }, timeoutMs = MEMBER_TIMEOUT_MS): Promise<HttpResult> {
  const [change] = await db
    .select()
    .from(adChange)
    .where(and(sql`${adChange.id}::text = ${changeId}`, eq(adChange.state, "pending"), sql`${adChange.requestedAt} > now() - ${CONFIRMED_FOR}::interval`));
  if (!change) throw new ForbiddenCall("a change to an ad account needs a confirmed change that is still pending");
  const request = writeRequest(change, appsecretProof);
  assertWriteAllowed(request);
  const form = request.service === "meta";
  const content = form ? { type: "application/x-www-form-urlencoded", text: new URLSearchParams(request.body as Record<string, string>).toString() } : { type: "application/json", text: JSON.stringify(request.body) };
  return send(new URL(base(request.service) + request.path), request.method, bearer, content, request.headers, timeoutMs);
}

async function send(url: URL, method: Method, bearer: string, body: { type: string; text: string } | undefined, headers: Record<string, string>, timeoutMs: number): Promise<HttpResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${bearer}`, Accept: "application/json", ...(body && { "Content-Type": body.type }), ...headers },
      body: body?.text,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, error: error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "network" };
  }
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BODY) return { ok: false, error: "too_large" };
  const text = await readCapped(response, MAX_BODY);
  if (text === null) return { ok: false, error: "network" };
  if (text === false) return { ok: false, error: "too_large" };
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { ok: true, status: response.status, body: parsed, headers: response.headers };
}

const MIN_WAIT_MS = 5 * 60_000;
const MAX_WAIT_MS = 24 * 60 * 60_000;

/** A pause of `ms` from `now`, kept between 5 minutes and 24 hours; NaN becomes 15 minutes. */
export function waitFor(ms: number, now = Date.now()) {
  const safe = Number.isFinite(ms) ? Math.min(Math.max(ms, MIN_WAIT_MS), MAX_WAIT_MS) : 15 * 60_000;
  return new Date(now + safe);
}

const THUMBNAIL_HOSTS = /(^|\.)(fbcdn\.net|facebook\.com)$/;
const THUMBNAIL_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export type ThumbnailType = (typeof THUMBNAIL_TYPES)[number];
export const isThumbnailType = (value: string | null): value is ThumbnailType => THUMBNAIL_TYPES.includes(value as ThumbnailType);
const MAX_THUMBNAIL = 1024 * 1024;
/** Creative images of the ad previews (feature 008) are larger than the 400 px thumbnails. */
export const MAX_MEDIA_IMAGE = 4 * 1024 * 1024;

/** Whether a creative image address may be fetched (SR-005): https on Meta's CDN hosts; with the test hook, that host. */
export function isThumbnailUrl(value: string, env: Record<string, string | undefined> = process.env): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:" && THUMBNAIL_HOSTS.test(url.hostname)) return true;
  return Boolean(env.ADS_TEST_HOST) && url.hostname === env.ADS_TEST_HOST && (url.protocol === "http:" || url.protocol === "https:");
}

/** A creative image from Meta's CDN as bytes (no credentials, no redirects, ≤ `max` (1 MB), image types only), or null. */
export async function fetchThumbnail(value: string, max = MAX_THUMBNAIL, timeoutMs = WORKER_TIMEOUT_MS): Promise<{ bytes: Buffer; type: ThumbnailType } | null> {
  if (!isThumbnailUrl(value)) return null;
  try {
    const response = await fetch(value, { redirect: "error", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: THUMBNAIL_TYPES.join(", ") } });
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? null;
    if (response.status !== 200 || !isThumbnailType(type) || Number(response.headers.get("content-length") ?? 0) > max || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength;
      if (size > max) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk.value);
    }
    return size ? { bytes: Buffer.concat(chunks), type } : null;
  } catch {
    return null;
  }
}

const VIDEO_HOSTS = /(^|\.)(fbcdn\.net|facebook\.com|cdninstagram\.com)$/;
const MAX_VIDEO = 500 * 1024 * 1024;
const VIDEO_IDLE_MS = 60_000;
const REDIRECTS = 3;

/** Whether a video source address may be fetched: https on Meta's video hosts; with the test hook, that host. */
export function isVideoUrl(value: string, env: Record<string, string | undefined> = process.env): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:" && VIDEO_HOSTS.test(url.hostname)) return true;
  return Boolean(env.ADS_TEST_HOST) && url.hostname === env.ADS_TEST_HOST && (url.protocol === "http:" || url.protocol === "https:");
}

/** A byte range as the browser sends it (`bytes=a-b`, `bytes=a-`, `bytes=-n`); anything else is dropped. */
const RANGE = /^bytes=(\d{0,15})-(\d{0,15})$/;

/**
 * Opens a video from Meta's CDN for streaming to the member (feature 008): no credentials or cookies, a forwarded byte
 * range, redirects followed only to the same host list, video types only, at most 500 MB, aborted after 60 s without
 * data. Answers the upstream status (200 or 206), its headers that matter and the body as a stream; null when refused.
 */
export async function openVideo(value: string, range: string | null): Promise<{ status: number; headers: Headers; body: ReadableStream<Uint8Array> } | null> {
  const headers: Record<string, string> = { Accept: "video/*" };
  const wanted = range?.trim() ?? "";
  if (RANGE.test(wanted) && wanted !== "bytes=-") headers.Range = wanted;
  const idle = new AbortController();
  let timer = setTimeout(() => idle.abort(), VIDEO_IDLE_MS);
  let url = value;
  let response: Response | null = null;
  try {
    for (let hop = 0; hop <= REDIRECTS; hop++) {
      if (!isVideoUrl(url)) return null;
      response = await fetch(url, { headers, redirect: "manual", signal: idle.signal, credentials: "omit" });
      const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!location) break;
      await response.body?.cancel();
      url = new URL(location, url).toString();
      response = null;
    }
  } catch {
    clearTimeout(timer);
    return null;
  }
  const type = response?.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
  const length = Number(response?.headers.get("content-length") ?? 0);
  if (!response?.body || (response.status !== 200 && response.status !== 206) || !/^video\/[\w.+-]{1,50}$/.test(type) || length > MAX_VIDEO) {
    clearTimeout(timer);
    await response?.body?.cancel();
    return null;
  }
  const out = new Headers({ "Content-Type": type });
  for (const name of ["content-length", "content-range", "accept-ranges"]) {
    const v = response.headers.get(name);
    if (v && v.length < 200) out.set(name, v);
  }
  const reader = response.body.getReader();
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value: chunk } = await reader.read();
        clearTimeout(timer);
        if (done) return controller.close();
        sent += chunk.byteLength;
        if (sent > MAX_VIDEO) {
          await reader.cancel();
          return controller.error(new Error("video too large"));
        }
        timer = setTimeout(() => idle.abort(), VIDEO_IDLE_MS);
        controller.enqueue(chunk);
      } catch (error) {
        clearTimeout(timer);
        controller.error(error);
      }
    },
    async cancel() {
      clearTimeout(timer);
      await reader.cancel().catch(() => undefined);
    },
  });
  return { status: response.status, headers: out, body };
}

const HOSTED_LOGIN_HOSTS = /(^|\.)(zernio\.com|facebook\.com)$/;

/**
 * A login page a member may be sent to (Zernio's authUrl): https on Zernio's or Facebook's domains; with the test hook,
 * the test host or localhost (the browser in e2e reaches the fake server through a published port).
 */
export function isHostedLoginUrl(value: string, env: Record<string, string | undefined> = process.env): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === "https:" && HOSTED_LOGIN_HOSTS.test(url.hostname)) return true;
  return Boolean(env.ADS_TEST_HOST) && (url.hostname === env.ADS_TEST_HOST || url.hostname === "localhost");
}

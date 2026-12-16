/**
 * The only way ADTsunami talks to Meta and Zernio. Fixed hosts, an allow-list of read calls checked before anything is
 * sent (nothing here changes an ad account: the only writes manage ADTsunami's own Zernio profile, logins and webhook),
 * credentials in the Authorization header, bounded time and size.
 */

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

/** Every call ADTsunami may make (specs 002 contracts/provider.md, 003 contracts/zernio-webhooks.md). Anything else is refused before it is sent. */
const ROUTES: { service: Service; method: Method; path: RegExp; query: readonly string[] }[] = [
  { service: "meta", method: "GET", path: /^\/debug_token$/, query: ["input_token"] },
  { service: "meta", method: "GET", path: /^\/me\/adaccounts$/, query: ["fields", "limit", "after", "appsecret_proof"] },
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}\/insights$/, query: ["fields", "level", "time_increment", "time_range", "filtering", "limit", "after", "appsecret_proof"] },
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}\/campaigns$/, query: ["fields", "effective_status", "limit", "after", "appsecret_proof"] },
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
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${bearer}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, error: error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "network" };
  }
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BODY) return { ok: false, error: "too_large" };
  const text = await response.text().catch(() => null);
  if (text === null) return { ok: false, error: "network" };
  if (text.length > MAX_BODY) return { ok: false, error: "too_large" };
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

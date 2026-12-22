import { createHash } from "node:crypto";

// shortcut: in-memory fixed windows, correct for the single web container; move to Postgres if web scales out.
type Window = { start: number; count: number; windowMs: number };
/** `held` are the windows with a count worth keeping; see `makeRoom`. */
type Pool = { fresh: Map<string, Window>; held: Map<string, Window>; sweptAt: number };

/**
 * The kinds of keys (the part before the first colon) a stranger can make as many of as they like. Each has a pool of its
 * own, so filling one cannot touch another. Everything else is keyed by member or connection and shares `other`.
 */
export const PUBLIC_KINDS = ["signin-fail", "signin-device", "reset-ip", "reset-email", "reset-use", "ocean-pair", "ocean-events", "ocean-files", "zernio-webhook-fail"] as const;
/** Windows one pool holds at most. All pools full take about 25 MB (measured in the test). */
export const MAX_KEYS = 20_000;
const HELD_AT = 3;

const pools = new Map<string, Pool>([...PUBLIC_KINDS, "other"].map((kind) => [kind, { fresh: new Map(), held: new Map(), sweptAt: 0 }]));
const poolOf = (key: string) => pools.get(key.split(":", 1)[0]) ?? (pools.get("other") as Pool);
/** An address somebody typed may be long: every key takes the same room. */
const short = (key: string) => (key.length <= 64 ? key : createHash("sha256").update(key).digest("base64url"));

/**
 * A new key always fits and is always counted. When the pool is full, the oldest window with one or two calls gives way:
 * one with more goes only when nothing else is left, so filling the pool does not clear a count somebody is held by.
 */
function makeRoom(pool: Pool, now: number) {
  if (pool.fresh.size + pool.held.size < MAX_KEYS / 2) return;
  if (now - pool.sweptAt >= 1000) {
    pool.sweptAt = now;
    for (const map of [pool.fresh, pool.held]) for (const [key, w] of map) if (now - w.start >= w.windowMs) map.delete(key);
  }
  if (pool.fresh.size + pool.held.size < MAX_KEYS) return;
  const map = pool.fresh.size ? pool.fresh : pool.held;
  map.delete(map.keys().next().value as string);
}

/** True while `key` has made fewer than `limit` calls in the current window. */
export function allow(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
  const pool = poolOf(key);
  const id = short(key);
  let current = pool.fresh.get(id) ?? pool.held.get(id);
  if (!current || now - current.start >= windowMs) {
    pool.fresh.delete(id);
    pool.held.delete(id);
    makeRoom(pool, now);
    current = { start: now, count: 0, windowMs };
    pool.fresh.set(id, current);
  }
  current.count += 1;
  if (current.count === HELD_AT) {
    pool.fresh.delete(id);
    pool.held.set(id, current);
  }
  return current.count <= limit;
}

const find = (key: string) => poolOf(key).fresh.get(short(key)) ?? poolOf(key).held.get(short(key));

/** Takes one call back: it was counted before anyone knew that it should not be (the right password, given at once). */
export function giveBack(key: string) {
  const current = find(key);
  if (current) current.count = Math.max(0, current.count - 1);
}

/** Calls `key` made in its current window, without counting one. */
export function used(key: string, now = Date.now()) {
  const current = find(key);
  return current && now - current.start < current.windowMs ? current.count : 0;
}

/** Whole seconds until `key`'s current window ends (for Retry-After answers). */
export function secondsLeft(key: string, now = Date.now()) {
  const current = find(key);
  return current ? Math.max(1, Math.ceil((current.start + current.windowMs - now) / 1000)) : 0;
}

/**
 * The visitor's address for rate limits on public actions: the rightmost X-Forwarded-For entry, which the reverse
 * proxy appended (a client can only prepend values). Without a proxy (local runs) every visitor shares one bucket.
 */
export function clientIp(headers: Headers) {
  const address = headers.get("x-forwarded-for")?.split(",").pop()?.trim();
  if (!address) return "direct";
  if (!address.includes(":") || address.includes(".")) return address.split(":").pop() ?? address;
  // One IPv6 client usually holds a whole /64: count it as one visitor.
  const [head, tail] = address.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups.slice(0, 4).join(":").toLowerCase()}::/64`;
}

/** The /48 of an IPv6 visitor (`clientIp`), which one customer of a provider may hold whole: 65,536 visitors. Null for IPv4. */
export const network48 = (visitor: string) => (visitor.endsWith("::/64") ? `${visitor.split(":").slice(0, 3).join(":")}::/48` : null);

// shortcut: in-memory fixed window, correct for the single web container; move to Postgres if web scales out.
const windows = new Map<string, { start: number; count: number; windowMs: number }>();
// Public actions key by visitor address: expired windows are swept (at most once a second, so a full map of live
// windows is not rescanned on every new key), and past MAX_KEYS new keys are refused rather than stored.
const SWEEP_AT = 10_000;
const MAX_KEYS = 100_000;
let lastSweep = 0;

/** True while `key` has made fewer than `limit` calls in the current window. */
export function allow(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
  const current = windows.get(key);
  if (!current || now - current.start >= windowMs) {
    if (windows.size >= SWEEP_AT && now - lastSweep >= 1000) {
      lastSweep = now;
      for (const [k, w] of windows) if (now - w.start >= w.windowMs) windows.delete(k);
    }
    if (!current && windows.size >= MAX_KEYS) return false;
    windows.set(key, { start: now, count: 1, windowMs });
    return true;
  }
  current.count += 1;
  return current.count <= limit;
}

/** Calls `key` made in its current window, without counting one. */
export function used(key: string, now = Date.now()) {
  const current = windows.get(key);
  return current && now - current.start < current.windowMs ? current.count : 0;
}

/** Whole seconds until `key`'s current window ends (for Retry-After answers). */
export function secondsLeft(key: string, now = Date.now()) {
  const current = windows.get(key);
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

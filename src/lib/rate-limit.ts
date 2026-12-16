// shortcut: in-memory fixed window, correct for the single web container; move to Postgres if web scales out.
const windows = new Map<string, { start: number; count: number; windowMs: number }>();
// Public actions key by visitor address: expired windows are swept so new addresses cannot grow the map forever.
const SWEEP_AT = 10_000;

/** True while `key` has made fewer than `limit` calls in the current window. */
export function allow(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
  const current = windows.get(key);
  if (!current || now - current.start >= windowMs) {
    if (windows.size >= SWEEP_AT) for (const [k, w] of windows) if (now - w.start >= w.windowMs) windows.delete(k);
    windows.set(key, { start: now, count: 1, windowMs });
    return true;
  }
  current.count += 1;
  return current.count <= limit;
}

/** True when `key` has already used `limit` calls in its current window (looks without counting). */
export function exhausted(key: string, limit: number, now = Date.now()): boolean {
  const current = windows.get(key);
  return Boolean(current && now - current.start < current.windowMs && current.count >= limit);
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

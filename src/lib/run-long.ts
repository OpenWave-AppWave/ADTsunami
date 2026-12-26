import type { LongActions } from "@/app/api/run/registry";

/**
 * Calls a slow Server Action (see `LONG_ACTIONS`) through a route handler, so the rest of the page stays usable
 * while it runs. Unlike a Server Action call it does not refresh the page: call `router.refresh()` when data changed.
 * A failed request resolves to `{ ok: false, error }` with `http_<status>` (signed out, server error) or `network`;
 * the UI shows those as the generic message with the code.
 */
export const runLong = <K extends keyof LongActions>(name: K, ...args: Parameters<LongActions[K]>) => call(name, args, false);

/** `runLong` for what must be kept even when the page is left at once: the browser finishes the request without it. */
export const runLeaving = <K extends keyof LongActions>(name: K, ...args: Parameters<LongActions[K]>) => call(name, args, true);

// Browsers refuse a larger body with `keepalive` (64 KiB for all such requests together).
const KEEPALIVE_BYTES = 60_000;

async function call<K extends keyof LongActions>(name: K, args: Parameters<LongActions[K]>, leaving: boolean): Promise<Awaited<ReturnType<LongActions[K]>>> {
  // JSON turns `undefined` into null; trailing optional arguments are left out instead, so they arrive as undefined.
  const sent: unknown[] = [...args];
  while (sent.length && sent.at(-1) === undefined) sent.pop();
  const body = JSON.stringify(sent);
  const keepalive = leaving && new Blob([body]).size < KEEPALIVE_BYTES;
  let error = "network";
  try {
    const response = await fetch(`/api/run/${name}`, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive });
    if (response.ok) return await response.json();
    // A server failure shows as the generic message with its status, so it can be reported.
    error = `http_${response.status}`;
  } catch {
    // Network failure: the generic message with "network".
  }
  return { ok: false, error } as Awaited<ReturnType<LongActions[K]>>;
}

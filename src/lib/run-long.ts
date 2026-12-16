import type { LongActions } from "@/app/api/run/registry";

/**
 * Calls a slow Server Action (see `LONG_ACTIONS`) through a route handler, so the rest of the page stays usable
 * while it runs. Unlike a Server Action call it does not refresh the page: call `router.refresh()` when data changed.
 * A failed request resolves to `{ ok: false, error }` with `http_<status>` (signed out, server error) or `network`;
 * the UI shows those as the generic message with the code.
 */
export async function runLong<K extends keyof LongActions>(name: K, ...args: Parameters<LongActions[K]>): Promise<Awaited<ReturnType<LongActions[K]>>> {
  // JSON turns `undefined` into null; trailing optional arguments are left out instead, so they arrive as undefined.
  const sent: unknown[] = [...args];
  while (sent.length && sent.at(-1) === undefined) sent.pop();
  let error = "network";
  try {
    const response = await fetch(`/api/run/${name}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sent) });
    if (response.ok) return await response.json();
    // A server failure shows as the generic message with its status, so it can be reported.
    error = `http_${response.status}`;
  } catch {
    // Network failure: the generic message with "network".
  }
  return { ok: false, error } as Awaited<ReturnType<LongActions[K]>>;
}

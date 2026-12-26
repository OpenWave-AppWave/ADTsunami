/** A Server Action whose answer never came (the connection dropped, the server restarted) as a failure to show, like any other. */
export const answered = <T extends { ok: boolean }>(call: Promise<T>) => call.catch(() => ({ ok: false as const, error: "network" }));

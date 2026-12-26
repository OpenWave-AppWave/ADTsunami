/** A Server Action whose answer never came (the connection dropped, the server restarted) as a failure to show, like any other. */
export const answered = <T extends { ok: boolean }>(call: Promise<T>) => call.catch(() => ({ ok: false as const, error: "network" }));

/** Such an action may have been done: the page shows what holds as soon as it can be read. Offline a refresh would leave the page. */
export function readAgain(error: string | undefined, refresh: () => void) {
  if (error !== "network") return;
  if (navigator.onLine) refresh();
  else window.addEventListener("online", refresh, { once: true });
}

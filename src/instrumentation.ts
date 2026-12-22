/** Runs once when the web server starts, before the first request: settings that must not be used end it here. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("@/lib/connect/peer");
}

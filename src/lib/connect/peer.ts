import type { ClientDeps } from "@/lib/ocean/client";
import { parseBaseUrl } from "@/lib/ocean/client";
import { resolvePublicHost } from "@/lib/net-guard";

// How ADTsunami reaches the other Ocean apps, and the address it gives them for itself.

/** Test hosts and the address for local runs (compose.dev.yaml, two real apps). Throws where they must never be set. */
export function peerSettings(env: Record<string, string | undefined> = process.env) {
  const testHosts = (env.OCEAN_TEST_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  const test = testHosts.length > 0 || Boolean(env.OCEAN_TEST_BASE_URL);
  if (test && new URL(env.BETTER_AUTH_URL ?? "http://localhost").protocol === "https:") throw new Error("OCEAN_TEST_HOSTS and OCEAN_TEST_BASE_URL are for local tests only");
  // Null on a plain http address: other apps can only call back over https.
  const own = env.OCEAN_TEST_BASE_URL ?? parseBaseUrl(new URL(env.BETTER_AUTH_URL ?? "http://localhost").origin);
  return { testHosts, own };
}

/** Next.js goes on serving after a module throws; a public server with test settings must not run at all. */
function settingsOrExit() {
  try {
    return peerSettings();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "wrong settings");
    process.exit(1);
  }
}
const settings = settingsOrExit();
if (settings.testHosts.length) console.warn("OCEAN_TEST_HOSTS is set: never use this in production");

export const OWN_URL = settings.own;
export const client: ClientDeps = { resolvePublicHost, testHosts: settings.testHosts };

import { isIP } from "node:net";
import { resolveBases } from "@/lib/ads-http";
import { isBlockedAddress } from "@/lib/net-guard";

const PRIVATE_SUFFIX = /(^|\.)(localhost|local|internal|lan|home\.arpa)$/;

/**
 * This deployment's Zernio webhook address, from BETTER_AUTH_URL only (never request headers), and whether Zernio can
 * reach it: https on a public host. Test hook: with the fake ads server configured (ADS_TEST_HOST), http is accepted.
 */
export function zernioWebhookAddress(env: Record<string, string | undefined> = process.env): { url: string; reachable: boolean } {
  const url = new URL("/api/webhooks/zernio", env.BETTER_AUTH_URL ?? "http://localhost");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const publicHost = isIP(host) ? !isBlockedAddress(host) : host.includes(".") && !PRIVATE_SUFFIX.test(host);
  if (url.protocol === "https:" && publicHost) return { url: url.href, reachable: true };
  return { url: url.href, reachable: Boolean(env.ADS_TEST_HOST) && new URL(resolveBases(env).zernio).hostname === env.ADS_TEST_HOST };
}

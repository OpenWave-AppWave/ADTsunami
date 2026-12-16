// Provider error codes (meta_<code>, zernio_<code>, transport errors) as message keys of the root namespace.

const BROKEN_CONNECTION = new Set(["meta_190", "meta_102", "zernio_key_refused", "reconnect_required", "zernio_key_scope", "workspace_changed", "zernio_key_removed"]);
// Zernio's own reasons the team can act on (billing, allowance): shown as they are.
const ZERNIO_REASONS = new Set(["zernio_payment_required", "zernio_usage_limit_reached", "zernio_ads_addon_required"]);

/** Why a connection needs reconnecting. `has` is the root translator's `t.has`. */
export function problemKey(code: string | null, has: (key: string) => boolean): string {
  if (code && has(`errors.${code}`)) return `errors.${code}`;
  if (code === "meta_190" || code === "meta_102") return "errors.token_invalid";
  if (code && /^meta_(10|2\d\d)$/.test(code)) return "errors.permission_missing";
  return "errors.reconnect_required";
}

/** Why the last sync of an ad account failed, in a few groups members can act on. */
export function syncErrorKey(code: string): string {
  if (code === "rate_limited") return "adAccount.syncErrors.limit";
  if (BROKEN_CONNECTION.has(code)) return "adAccount.syncErrors.connection";
  if (/^meta_(10|2\d\d|100_33)$/.test(code)) return "adAccount.syncErrors.access";
  if (ZERNIO_REASONS.has(code)) return `errors.${code}`;
  if (/^(deadline|timeout|network|too_large|meta_[12]|http_5\d\d)$/.test(code)) return "adAccount.syncErrors.unavailable";
  return "adAccount.syncErrors.invalid";
}

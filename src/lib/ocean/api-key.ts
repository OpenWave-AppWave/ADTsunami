import { createHash, randomBytes } from "node:crypto";
import type { App } from "./contract";

/** What a key may do; an app may add its own. `mcp` opens `/api/mcp`, `pii:read` adds people's data to the REST API. */
export const SCOPES = ["read", "pii:read", "write", "mcp"] as const;

export type KeyKind = "api" | "mcp";
/**
 * Whether these scopes make a key of this kind. A key is for the REST API (`read` and more) or for an AI assistant
 * (`mcp`, with `write` to make proposals), never both: an assistant holding a REST key would get past the tokens and
 * the approvals. Both handlers refuse the other kind; use this also where keys are made.
 */
export const isKeyFor = (kind: KeyKind, scopes: readonly string[]) => (kind === "mcp" ? scopes.includes("mcp") && scopes.every((s) => s === "mcp" || s === "write") : scopes.includes("read") && !scopes.includes("mcp"));

const random = () => randomBytes(32).toString("base64url");
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** A new API key, shown once; store only the hash and the last 4 characters. */
export function createApiKey(app: App) {
  const key = `ocn_${app}_${random()}`;
  return { key, hash: sha256(key), last4: key.slice(-4) };
}

/** Keys are looked up by this hash (unique): 256 random bits need no salt or slow hash. */
export const hashApiKey = sha256;

/** The key of this app in `Authorization: Bearer …`, or null (also for another app's key). */
export function bearerKey(headers: Headers, app: App): string | null {
  const [, key] = /^Bearer (\S+)$/i.exec(headers.get("authorization")?.slice(0, 200) ?? "") ?? [];
  const prefix = `ocn_${app}_`;
  return key?.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(key.slice(prefix.length)) ? key : null;
}

export const hasScope = (granted: readonly string[], needed: string) => granted.includes(needed);

/** A one-time pairing code, shown once; store only the hash. */
export function createPairingCode() {
  const code = `ocp_${random()}`;
  return { code, hash: sha256(code) };
}
export const hashPairingCode = (code: string) => sha256(code.trim());

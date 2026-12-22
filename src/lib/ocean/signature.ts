import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { MAX_EVENT_BYTES } from "./contract";

// Standard Webhooks (standardwebhooks.com): HMAC-SHA256 over `id.timestamp.body`.
export const TOLERANCE_S = 5 * 60;
const PREFIX = "whsec_";

/** A new signing secret: `whsec_` and 32 random bytes in base64. */
export const newSecret = () => PREFIX + randomBytes(32).toString("base64");

function digest(secret: string, id: string, timestamp: string, body: Uint8Array | string) {
  const key = secret.startsWith(PREFIX) ? Buffer.from(secret.slice(PREFIX.length), "base64") : Buffer.from(secret, "utf8");
  return createHmac("sha256", key).update(`${id}.${timestamp}.`).update(body).digest();
}

/** A key for one purpose (`ocean_inbox`, `pii_token`) from the app's encryption key, which itself signs and marks nothing. */
export const deriveKey = (master: Uint8Array, purpose: string) => Buffer.from(hkdfSync("sha256", master, new Uint8Array(), `ocean:${purpose}`, 32));

/** Marks a value so that the same one is recognised, without a way to guess it from the database. */
export const fingerprint = (key: Buffer, value: unknown) => createHmac("sha256", key).update(JSON.stringify(value)).digest("hex");

/** The headers of a signed request. Sign again for every attempt: receivers refuse timestamps over 5 minutes old. */
export function signedHeaders(secret: string, id: string, body: string, now = Date.now()) {
  const timestamp = String(Math.floor(now / 1000));
  return { "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${digest(secret, id, timestamp, body).toString("base64")}` };
}

export type Delivery = { id: string | null; timestamp: string | null; signature: string | null; body: Uint8Array };

export const deliveryFrom = (headers: Headers, body: Uint8Array): Delivery => ({
  id: headers.get("webhook-id"),
  timestamp: headers.get("webhook-timestamp"),
  signature: headers.get("webhook-signature")?.slice(0, 2000) ?? null,
  body,
});

/** True when one of the `v1,` signatures matches the body for this secret and the timestamp is within 5 minutes of now. */
export function verify({ id, timestamp, signature, body }: Delivery, secret: string, now = Date.now()): boolean {
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_S) return false;
  const expected = digest(secret, id, timestamp, body);
  return signature.split(" ").some((entry) => {
    if (!entry.startsWith("v1,")) return false;
    const given = Buffer.from(entry.slice(3), "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** The raw body, or null once it passes the limit (read chunk by chunk, never whole first). */
export async function readBody(request: Request, maxBytes = MAX_EVENT_BYTES): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return null;
  if (!request.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

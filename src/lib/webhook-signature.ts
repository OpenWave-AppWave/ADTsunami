import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Standard Webhooks (standardwebhooks.com), as Zernio signs v2 deliveries.
const TOLERANCE_S = 5 * 60;
const PREFIX = "whsec_";

/** A new signing secret: `whsec_` and 32 random bytes in base64. */
export const newWebhookSecret = () => PREFIX + randomBytes(32).toString("base64");

type Delivery = { id: string | null; timestamp: string | null; signature: string | null; body: Uint8Array };

/** True when one of the `v1,` signatures matches the body for this secret and the timestamp is within 5 minutes of now. */
export function verifyWebhook({ id, timestamp, signature, body }: Delivery, secret: string, now = Date.now()): boolean {
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_S) return false;
  const key = secret.startsWith(PREFIX) ? Buffer.from(secret.slice(PREFIX.length), "base64") : Buffer.from(secret, "utf8");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.`).update(body).digest();
  return signature.split(" ").some((entry) => {
    if (!entry.startsWith("v1,")) return false;
    const given = Buffer.from(entry.slice(3), "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { newWebhookSecret, verifyWebhook } from "./webhook-signature";

// The example from the Standard Webhooks specification.
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const vector = {
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  timestamp: "1614265330",
  signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
  body: new TextEncoder().encode('{"test": 2432232314}'),
};
const AT = 1614265330 * 1000;

describe("verifyWebhook", () => {
  it("accepts the specification's example", () => {
    expect(verifyWebhook(vector, SECRET, AT)).toBe(true);
  });

  it("accepts any matching entry among several signatures", () => {
    expect(verifyWebhook({ ...vector, signature: `v1,AAAA v2,xyz ${vector.signature}` }, SECRET, AT)).toBe(true);
  });

  it("refuses another secret, a changed body, id or timestamp", () => {
    expect(verifyWebhook(vector, newWebhookSecret(), AT)).toBe(false);
    expect(verifyWebhook({ ...vector, body: new TextEncoder().encode('{"test": 2432232315}') }, SECRET, AT)).toBe(false);
    expect(verifyWebhook({ ...vector, id: "msg_other" }, SECRET, AT)).toBe(false);
    expect(verifyWebhook({ ...vector, timestamp: "1614265331" }, SECRET, AT)).toBe(false);
  });

  it("refuses deliveries more than 5 minutes off either way", () => {
    expect(verifyWebhook(vector, SECRET, AT + 300_000)).toBe(true);
    expect(verifyWebhook(vector, SECRET, AT + 301_000)).toBe(false);
    expect(verifyWebhook(vector, SECRET, AT - 301_000)).toBe(false);
  });

  it("refuses missing or malformed headers", () => {
    expect(verifyWebhook({ ...vector, signature: null }, SECRET, AT)).toBe(false);
    expect(verifyWebhook({ ...vector, id: null }, SECRET, AT)).toBe(false);
    expect(verifyWebhook({ ...vector, timestamp: "1614265330.5" }, SECRET, AT)).toBe(false);
    expect(verifyWebhook({ ...vector, signature: vector.signature.replace("v1,", "v1a,") }, SECRET, AT)).toBe(false);
    expect(verifyWebhook({ ...vector, signature: "v1,c2hvcnQ=" }, SECRET, AT)).toBe(false);
  });

  it("verifies with a secret it generated", () => {
    const secret = newWebhookSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    const key = Buffer.from(secret.slice(6), "base64");
    const body = new TextEncoder().encode("{}");
    const signature = `v1,${createHmac("sha256", key).update("id1.1700000000.").update(body).digest("base64")}`;
    expect(verifyWebhook({ id: "id1", timestamp: "1700000000", signature, body }, secret, 1_700_000_000_000)).toBe(true);
  });
});

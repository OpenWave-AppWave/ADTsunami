import { describe, expect, it } from "vitest";
import example from "./fixtures/signature.json";
import { type Delivery, deliveryFrom, deriveKey, fingerprint, newSecret, readBody, signedHeaders, verify } from "./signature";

const bytes = (value: string) => new TextEncoder().encode(value);
const vector: Delivery = { id: example.id, timestamp: example.timestamp, signature: example.signature, body: bytes(example.body) };
const AT = Number(example.timestamp) * 1000;

describe("verify", () => {
  it("accepts the specification's example, also among several signatures", () => {
    expect(verify(vector, example.whsec, AT)).toBe(true);
    expect(verify({ ...vector, signature: `v1,AAAA v2,xyz ${example.signature}` }, example.whsec, AT)).toBe(true);
  });

  it("refuses another secret, a changed body, id or timestamp", () => {
    expect(verify(vector, newSecret(), AT)).toBe(false);
    expect(verify({ ...vector, body: bytes(example.body.replace("4}", "5}")) }, example.whsec, AT)).toBe(false);
    expect(verify({ ...vector, id: "msg_other" }, example.whsec, AT)).toBe(false);
    expect(verify({ ...vector, timestamp: String(Number(example.timestamp) + 1) }, example.whsec, AT)).toBe(false);
  });

  it("refuses deliveries more than 5 minutes off either way", () => {
    expect(verify(vector, example.whsec, AT + 300_000)).toBe(true);
    expect(verify(vector, example.whsec, AT + 301_000)).toBe(false);
    expect(verify(vector, example.whsec, AT - 301_000)).toBe(false);
  });

  it("refuses missing or malformed headers", () => {
    for (const broken of [{ signature: null }, { id: null }, { timestamp: null }, { timestamp: "1614265330.5" }, { signature: example.signature.replace("v1,", "v1a,") }, { signature: "v1,c2hvcnQ=" }]) {
      expect(verify({ ...vector, ...broken }, example.whsec, AT)).toBe(false);
    }
  });
});

describe("signedHeaders", () => {
  it("reproduces the specification's example", () => {
    expect(signedHeaders(example.whsec, example.id, example.body, AT)).toEqual({ "webhook-id": example.id, "webhook-timestamp": example.timestamp, "webhook-signature": example.signature });
  });

  it("signs text the receiver verifies from its request", () => {
    const secret = newSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    const body = JSON.stringify({ name: "Łucja 😀" });
    const headers = new Headers(signedHeaders(secret, "id-1", body));
    expect(verify(deliveryFrom(headers, bytes(body)), secret)).toBe(true);
  });
});

it("fingerprints are the same in every app and differ by key, purpose and value", () => {
  const master = Buffer.alloc(32, 1);
  const print = fingerprint(deriveKey(master, "ocean_inbox"), ["source", "id"]);
  // Fixed: a change here would make stored rows unrecognisable.
  expect(print).toBe("3e66ea230a91d9d0894d7904b88325d5278a07af65c1f5befe9d24c82d54b9b0");
  const others = [fingerprint(deriveKey(Buffer.alloc(32, 2), "ocean_inbox"), ["source", "id"]), fingerprint(deriveKey(master, "pii_token"), ["source", "id"]), fingerprint(deriveKey(master, "ocean_inbox"), ["source", "i", "d"])];
  expect(new Set([print, ...others]).size).toBe(4);
});

describe("readBody", () => {
  const request = (body: BodyInit | null, headers?: HeadersInit) => new Request("https://a.example", { method: "POST", body, headers });

  it("returns the bytes up to the limit and nothing beyond it", async () => {
    expect(Buffer.from((await readBody(request("abcd"), 4))!).toString()).toBe("abcd");
    expect(await readBody(request("abcde"), 4)).toBeNull();
    expect(await readBody(request(null), 4)).toHaveLength(0);
  });

  it("stops reading a stream without a length as soon as it is too long", async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({ pull: (c) => void (pulled++, c.enqueue(new Uint8Array(10))) });
    expect(await readBody(new Request("https://a.example", { method: "POST", body: stream, duplex: "half" } as RequestInit), 25)).toBeNull();
    expect(pulled).toBeLessThan(10);
  });
});

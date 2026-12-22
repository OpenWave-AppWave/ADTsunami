import { describe, expect, it } from "vitest";
import { bearerKey, createApiKey, createPairingCode, hashApiKey, hashPairingCode, hasScope } from "./api-key";

const headers = (value?: string) => new Headers(value === undefined ? {} : { authorization: value });

describe("API keys", () => {
  it("are found again by their hash and never contain it", () => {
    const made = createApiKey("adtsunami");
    expect(made.key).toMatch(/^ocn_adtsunami_[A-Za-z0-9_-]{43}$/);
    expect(hashApiKey(made.key)).toBe(made.hash);
    expect(made.key.endsWith(made.last4)).toBe(true);
    expect(createApiKey("adtsunami").key).not.toBe(made.key);
  });

  it("are read from a bearer header of this app only", () => {
    const { key } = createApiKey("adtsunami");
    expect(bearerKey(headers(`Bearer ${key}`), "adtsunami")).toBe(key);
    expect(bearerKey(headers(`bearer ${key}`), "adtsunami")).toBe(key);
    for (const value of [undefined, key, `Basic ${key}`, `Bearer ${key}x`, `Bearer ${key.slice(0, -1)}`, `Bearer ${key} x`, `Bearer ${createApiKey("hydrophone").key}`]) expect(bearerKey(headers(value), "adtsunami")).toBeNull();
  });

  it("grant exactly the scopes they have", () => {
    expect([hasScope(["read"], "read"), hasScope(["pii:read"], "read"), hasScope([], "read")]).toEqual([true, false, false]);
  });
});

it("a pairing code survives being pasted with spaces around it", () => {
  const { code, hash } = createPairingCode();
  expect(hashPairingCode(` ${code}\n`)).toBe(hash);
  expect(hashPairingCode(`${code}x`)).not.toBe(hash);
});

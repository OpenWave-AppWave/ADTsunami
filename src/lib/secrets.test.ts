import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "./secrets";

const key = () => randomBytes(32).toString("base64");
const original = process.env.ENCRYPTION_KEYS;

describe("secrets", () => {
  afterEach(() => {
    process.env.ENCRYPTION_KEYS = original;
  });

  it("round-trips and never stores the plaintext", () => {
    process.env.ENCRYPTION_KEYS = `k1:${key()}`;
    const stored = encryptSecret("app-password-123", "app_setting:a:password");
    expect(stored).toMatch(/^v1\.k1\./);
    expect(stored).not.toContain("app-password");
    expect(decryptSecret(stored, "app_setting:a:password")).toBe("app-password-123");
    expect(encryptSecret("same", "x")).not.toBe(encryptSecret("same", "x"));
  });

  it("refuses a value moved to another row or field, or tampered with", () => {
    process.env.ENCRYPTION_KEYS = `k1:${key()}`;
    const stored = encryptSecret("secret", "app_setting:a:password");
    expect(() => decryptSecret(stored, "app_setting:b:password")).toThrow();
    const parts = stored.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(parts.join("."), "app_setting:a:password")).toThrow();
  });

  it("encrypts with the first key and still decrypts with older ones", () => {
    const old = key();
    process.env.ENCRYPTION_KEYS = `k1:${old}`;
    const stored = encryptSecret("secret", "aad");
    process.env.ENCRYPTION_KEYS = `k2:${key()},k1:${old}`;
    expect(decryptSecret(stored, "aad")).toBe("secret");
    expect(encryptSecret("secret", "aad")).toMatch(/^v1\.k2\./);
  });

  it("rejects missing or malformed keys", () => {
    process.env.ENCRYPTION_KEYS = "";
    expect(() => encryptSecret("x", "aad")).toThrow("ENCRYPTION_KEYS is not set");
    process.env.ENCRYPTION_KEYS = "k1:dG9vc2hvcnQ=";
    expect(() => encryptSecret("x", "aad")).toThrow("32 bytes");
  });
});

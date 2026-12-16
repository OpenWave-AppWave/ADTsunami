import { describe, expect, it } from "vitest";
import { createInviteToken, createTemporaryPassword, hashInviteToken } from "./tokens";

describe("invite tokens", () => {
  it("are URL-safe, unique and stored only as a hash", () => {
    const a = createInviteToken();
    const b = createInviteToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.tokenHash).toBe(hashInviteToken(a.token));
    expect(a.tokenHash).not.toContain(a.token);
  });
});

describe("temporary passwords", () => {
  it("meet the 12-character minimum", () => {
    expect(createTemporaryPassword()).toMatch(/^[A-Za-z0-9_-]{16}$/);
  });
});

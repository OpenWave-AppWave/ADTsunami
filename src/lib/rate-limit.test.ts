import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { allow, clientIp, MAX_KEYS, network48, PUBLIC_KINDS, used } from "./rate-limit";

describe("allow", () => {
  it("permits the limit per window and resets afterwards", () => {
    const results = Array.from({ length: 4 }, () => allow("k", 3, 60_000, 1_000));
    expect(results).toEqual([true, true, true, false]);
    expect(allow("k", 3, 60_000, 61_000)).toBe(true);
    expect(allow("other", 3, 60_000, 1_000)).toBe(true);
  });

  it("sweeps expired windows once many keys exist, without resetting live ones", () => {
    allow("live", 1, 10 * 60_000, 0);
    for (let i = 0; i < 10_001; i++) allow(`visitor-${i}`, 1, 60_000, 0);
    allow("trigger", 1, 60_000, 120_000);
    expect(allow("live", 1, 10 * 60_000, 120_000)).toBe(false);
    expect(allow("visitor-1", 1, 60_000, 120_001)).toBe(true);
  });
});

describe("a full pool", () => {
  it("still takes and counts new keys, and keeps the count its filler is held by", () => {
    for (let i = 0; i < 10; i++) allow("signin-fail:anna@example.com:192.0.2.1", 10, 900_000, 0);
    for (let i = 0; i < 2 * MAX_KEYS; i++) allow(`signin-fail:x${i}@example.com`, 10, 900_000, 1000);
    expect(used("signin-fail:anna@example.com:192.0.2.1", 1000)).toBe(10);
    expect(allow("signin-fail:new@example.com", 2, 900_000, 1000)).toBe(true);
    expect(allow("signin-fail:new@example.com", 2, 900_000, 1000)).toBe(true);
    expect(allow("signin-fail:new@example.com", 2, 900_000, 1000)).toBe(false);
  });

  it("does not reach the other kinds or members' keys", () => {
    allow("reset-ip:192.0.2.1", 5, 900_000, 0);
    allow("api-key:member", 5, 900_000, 0);
    for (let i = 0; i < 2 * MAX_KEYS; i++) allow(`reset-email:x${i}@example.com`, 3, 900_000, 0);
    expect(used("reset-ip:192.0.2.1", 0)).toBe(1);
    expect(used("api-key:member", 0)).toBe(1);
  });

  it("takes a known amount of memory with every pool full of the longest keys", () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    gc();
    const before = process.memoryUsage().heapUsed;
    for (const kind of [...PUBLIC_KINDS, "member"]) for (let i = 0; i <= MAX_KEYS; i++) allow(`${kind}:${"x".repeat(240)}${i}`, 5, 900_000, 2_000_000_000);
    gc();
    const mb = (process.memoryUsage().heapUsed - before) / 2 ** 20;
    console.info(`rate limiter, every pool full: ${mb.toFixed(1)} MB`);
    expect(mb).toBeLessThan(40);
    // It measures memory: a busy machine may take its time.
  }, 30_000);
});

it("names the /48 of an IPv6 visitor", () => {
  expect(network48(clientIp(new Headers({ "x-forwarded-for": "2001:db8:1:2::1" })))).toBe("2001:db8:1::/48");
  expect(network48(clientIp(new Headers({ "x-forwarded-for": "192.0.2.1" })))).toBeNull();
  expect(network48("direct")).toBeNull();
});

describe("clientIp", () => {
  it("takes the address the proxy appended, not one the client prepended", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientIp(new Headers())).toBe("direct");
    expect(clientIp(new Headers({ "x-forwarded-for": "::ffff:203.0.113.9" }))).toBe("203.0.113.9");
    // Every address of one IPv6 /64 is one visitor.
    expect(clientIp(new Headers({ "x-forwarded-for": "2001:DB8:1:2::1" }))).toBe("2001:db8:1:2::/64");
    expect(clientIp(new Headers({ "x-forwarded-for": "2001:db8:1:2:aaaa:bbbb:cccc:dddd" }))).toBe("2001:db8:1:2::/64");
    expect(clientIp(new Headers({ "x-forwarded-for": "2001:db8::5" }))).toBe("2001:db8:0:0::/64");
  });
});

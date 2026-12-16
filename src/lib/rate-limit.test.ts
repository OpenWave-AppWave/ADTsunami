import { describe, expect, it } from "vitest";
import { allow, clientIp } from "./rate-limit";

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

import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

const rules = await nextConfig.headers!();
const headersFor = (path: string) => rules.filter((rule) => getPathMatch(rule.source)(path) !== false).flatMap((rule) => rule.headers.map((h) => h.key));

describe("next.config headers", () => {
  it("never sets a Content-Security-Policy over a route handler's own (media: default-src 'none')", () => {
    for (const path of ["/api/ads/11/media/0", "/api/ads/11/thumbnail", "/api/ads/11/video"]) {
      expect(headersFor(path)).not.toContain("Content-Security-Policy");
      expect(headersFor(path)).toEqual(expect.arrayContaining(["X-Frame-Options", "X-Content-Type-Options"]));
    }
    expect(headersFor("/_next/static/chunks/a.js")).toContain("Content-Security-Policy");
  });
});

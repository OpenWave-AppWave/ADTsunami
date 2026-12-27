import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

const rules = await nextConfig.headers!();
const headersFor = (path: string) => rules.filter((rule) => getPathMatch(rule.source)(path) !== false).flatMap((rule) => rule.headers.map((h) => h.key));

describe("next.config headers", () => {
  const policiesFor = (path: string) =>
    rules.filter((rule) => getPathMatch(rule.source)(path) !== false).flatMap((rule) => rule.headers.filter((h) => h.key === "Content-Security-Policy").map((h) => h.value));

  it("gives every API answer one sandboxed policy that runs nothing", () => {
    for (const path of ["/api/ads/11/media/0", "/api/ads/11/video", "/api/leads/export", "/api/compare/export", "/api/run/x"]) {
      expect(policiesFor(path)).toEqual(["default-src 'none'; frame-ancestors 'none'; sandbox"]);
      expect(headersFor(path)).toEqual(expect.arrayContaining(["X-Frame-Options", "X-Content-Type-Options", "Strict-Transport-Security"]));
    }
  });

  it("keeps framing refused on paths the proxy skips, and HSTS everywhere", () => {
    for (const path of ["/_next/static/chunks/a.js", "/favicon.ico", "/robots.txt"]) {
      expect(policiesFor(path)).toEqual(["frame-ancestors 'none'"]);
      expect(headersFor(path)).toContain("Strict-Transport-Security");
    }
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});

it("leads the address of the removed page to the start page, and no other", async () => {
  const to = (path: string) => redirects.find((rule) => getPathMatch(rule.source)(path) !== false);
  const redirects = await nextConfig.redirects!();
  expect(to("/approvals")).toMatchObject({ destination: "/", permanent: false });
  expect(to("/approvals/x")).toBeUndefined();
});

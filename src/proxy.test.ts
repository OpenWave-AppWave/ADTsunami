import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, contentSecurityPolicy, proxy } from "./proxy";

const SESSION = { cookie: "better-auth.session_token=abc.def" };
const request = (path: string, headers: Record<string, string> = SESSION) => new NextRequest(`http://localhost:3001${path}`, { headers });
const directive = (policy: string, name: string) => policy.split("; ").find((d) => d.startsWith(`${name} `));

describe("proxy Content-Security-Policy", () => {
  it("gives every page a policy with a fresh nonce that Next.js and the layout receive", () => {
    const nonces = ["/", "/sign-in", "/ads/11"].map((path) => {
      const response = proxy(request(path));
      const policy = response.headers.get("content-security-policy") ?? "";
      const nonce = response.headers.get("x-middleware-request-x-nonce") ?? "";
      expect(nonce).toMatch(/^[A-Za-z0-9+/=]{20,}$/);
      expect(directive(policy, "script-src")).toBe(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
      expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
      for (const d of ["default-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "frame-src https://www.facebook.com https://business.facebook.com", "form-action 'self'"]) expect(policy).toContain(d);
      return nonce;
    });
    expect(new Set(nonces).size).toBe(3);
  });

  it("allows eval in development only and never inline scripts", () => {
    expect(directive(contentSecurityPolicy("n", true), "script-src")).toBe("script-src 'self' 'nonce-n' 'strict-dynamic' 'unsafe-eval'");
    expect(contentSecurityPolicy("n", false)).not.toContain("unsafe-eval");
    expect(directive(contentSecurityPolicy("n", false), "script-src")).not.toContain("unsafe-inline");
  });

  it("upgrades insecure requests only on an https deployment", () => {
    expect(contentSecurityPolicy("n", false, true)).toContain("upgrade-insecure-requests");
    expect(contentSecurityPolicy("n", false, false)).not.toContain("upgrade-insecure-requests");
  });

  it("runs on page URLs that end like a file, and skips only the real static files", () => {
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    for (const path of ["/ads/x.png", "/leads/a.txt", "/favicon.ico.html", "/icon.svgx", "/api/authentic", "/.well-known/other"]) expect(matcher.test(path), path).toBe(true);
    for (const path of ["/favicon.ico", "/icon.svg", "/apple-icon.png", "/robots.txt", "/_next/static/a.js", "/api/webhooks/zernio", "/api/auth/sign-in/email", "/.well-known/oauth-protected-resource/api/mcp", "/api/uploads/recordings"]) expect(matcher.test(path), path).toBe(false);
  });

  it("leaves API answers to next.config and still refuses signed-out requests", () => {
    expect(proxy(request("/api/ads/11/media/0")).headers.get("content-security-policy")).toBeNull();
    expect(proxy(request("/api/ads/11/media/0", {})).status).toBe(401);
    expect(proxy(request("/ads/11", {})).headers.get("location")).toBe("http://localhost:3001/sign-in?next=%2Fads%2F11");
  });
});

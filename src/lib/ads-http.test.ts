import { afterEach, describe, expect, it, vi } from "vitest";
import { AD_FIELDS, adsRequest, assertAllowed, fetchThumbnail, ForbiddenCall, isHostedLoginUrl, isThumbnailUrl, resolveBases, waitFor } from "./ads-http";

afterEach(() => vi.unstubAllGlobals());

describe("assertAllowed (no ad changes, SR-008)", () => {
  it("lets the read calls through", () => {
    expect(() => assertAllowed("meta", "GET", "/me/adaccounts", { fields: "name", after: "x", appsecret_proof: "p" })).not.toThrow();
    expect(() => assertAllowed("meta", "GET", "/act_123/insights", { level: "campaign" })).not.toThrow();
    expect(() => assertAllowed("zernio", "POST", "/metrics/platform-queries/meta-ads", {})).not.toThrow();
    expect(() => assertAllowed("meta", "GET", "/act_123/campaigns", { fields: "id", effective_status: "[]", after: "x" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ad-accounts/act_123/live-campaigns", { connectionId: "c1", status: "ACTIVE", cursor: "x" })).not.toThrow();
  });

  it("lets the lead reads through (feature 004)", () => {
    for (const [service, path, query] of [
      ["meta", "/me/accounts", { fields: "id,name,access_token", limit: "100", after: "x", appsecret_proof: "p" }],
      ["meta", "/123/leadgen_forms", { fields: "id,name,status", limit: "100", appsecret_proof: "p" }],
      ["meta", "/123/leads", { fields: "id", filtering: "[]", limit: "100", after: "x", appsecret_proof: "p" }],
      ["meta", "/123", { fields: AD_FIELDS, thumbnail_width: "400", thumbnail_height: "400", appsecret_proof: "p" }],
      ["zernio", "/leads", { platform: "meta", since: "1", limit: "100", cursor: "c" }],
      ["zernio", "/ads/123", { accountId: "acc_1" }],
    ] as const) {
      expect(() => assertAllowed(service, "GET", path, query), path).not.toThrow();
    }
  });

  it("lets the calls that manage ADTsunami's own webhook through", () => {
    for (const [method, path, query] of [
      ["GET", "/webhooks", { limit: "100" }],
      ["POST", "/webhooks", {}],
      ["GET", "/webhooks/wh_1", {}],
      ["PATCH", "/webhooks/wh_1", {}],
      ["DELETE", "/webhooks/wh_1", {}],
      ["GET", "/webhooks/wh_1/credentials", {}],
      ["POST", "/webhooks/wh_1/tests", {}],
      ["GET", "/webhooks/wh_1/deliveries", { status: "failed", limit: "100" }],
    ] as const) {
      expect(() => assertAllowed("zernio", method, path, query), `${method} ${path}`).not.toThrow();
    }
  });

  it.each([
    ["meta", "POST", "/act_123/campaigns", {}],
    ["meta", "POST", "/act_123/insights", {}],
    ["meta", "GET", "/act_123/insights", { method: "post" }],
    ["meta", "GET", "/me/adaccounts", { batch: "[]" }],
    ["meta", "GET", "/me/adaccounts", { access_token: "t" }],
    ["meta", "GET", "/123/insights", {}],
    ["meta", "GET", "/act_123/insights/../campaigns", {}],
    ["zernio", "POST", "/ads/campaigns/pause", {}],
    ["zernio", "DELETE", "/accounts/abc", {}],
    ["zernio", "GET", "/connections/../profiles", {}],
    ["zernio", "PATCH", "/campaigns/c1", {}],
    ["zernio", "POST", "/campaigns/status-changes", {}],
    ["zernio", "DELETE", "/campaigns/c1", {}],
    ["zernio", "PATCH", "/webhooks/wh_1/deliveries", {}],
    ["zernio", "POST", "/webhooks/wh_1/deliveries/d1/redeliveries", {}],
    ["zernio", "GET", "/ad-accounts/123/live-campaigns", {}],
    ["meta", "GET", "/act_123/campaigns", { filtering: "[]" }],
    ["meta", "GET", "/123", { fields: "id,name,access_token" }],
    ["meta", "GET", "/123", {}],
    ["meta", "POST", "/123/leads", {}],
    ["meta", "GET", "/123/leads", { access_token: "t" }],
    ["meta", "GET", "/me/accounts", { access_token: "t" }],
    ["meta", "DELETE", "/123", {}],
    ["zernio", "GET", "/leads/l1", {}],
    ["zernio", "GET", "/leads", { q: "x" }],
    ["zernio", "PATCH", "/leads", {}],
    ["zernio", "GET", "/ads/abc", {}],
    ["zernio", "PATCH", "/ads/123", {}],
  ] as const)("refuses %s %s %s %o", (service, method, path, query) => {
    expect(() => assertAllowed(service, method as "GET", path, query)).toThrow(ForbiddenCall);
  });

  it("refuses before anything is sent", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(adsRequest("meta", "POST", "/act_1/adsets", { bearer: "t" })).rejects.toThrow(ForbiddenCall);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("adsRequest", () => {
  it("sends the token in the Authorization header, never in the URL, and refuses redirects", async () => {
    const fetch = vi.fn(async () => new Response('{"data":[]}', { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const result = await adsRequest("meta", "GET", "/me/adaccounts", { bearer: "secret-token", query: { limit: "1" } });
    expect(result).toMatchObject({ ok: true, status: 200, body: { data: [] } });
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe("https://graph.facebook.com/v27.0/me/adaccounts?limit=1");
    expect(url.toString()).not.toContain("secret-token");
    expect(init.headers).toMatchObject({ Authorization: "Bearer secret-token" });
    expect(init.redirect).toBe("error");
  });

  it("reports timeouts and network failures as codes", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new DOMException("t", "TimeoutError");
    });
    expect(await adsRequest("zernio", "GET", "/auth/verify", { bearer: "k" })).toEqual({ ok: false, error: "timeout" });
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    expect(await adsRequest("zernio", "GET", "/auth/verify", { bearer: "k" })).toEqual({ ok: false, error: "network" });
  });
});

describe("resolveBases (test hook, SR-013)", () => {
  it("uses Meta's and Zernio's hosts without the hook", () => {
    expect(resolveBases({})).toEqual({ meta: "https://graph.facebook.com/v27.0", zernio: "https://api.zernio.com/v2" });
  });

  it("accepts overrides only on the named test host, and only all together", () => {
    const env = { ADS_TEST_HOST: "fake-ads", META_GRAPH_URL: "http://fake-ads:3002/meta", ZERNIO_API_URL: "http://fake-ads:3002/zernio/" };
    expect(resolveBases(env)).toEqual({ meta: "http://fake-ads:3002/meta", zernio: "http://fake-ads:3002/zernio" });
    expect(() => resolveBases({ ...env, ZERNIO_API_URL: "https://evil.example/zernio" })).toThrow();
    expect(() => resolveBases({ META_GRAPH_URL: env.META_GRAPH_URL, ZERNIO_API_URL: env.ZERNIO_API_URL })).toThrow();
    expect(() => resolveBases({ ADS_TEST_HOST: "fake-ads", META_GRAPH_URL: env.META_GRAPH_URL })).toThrow();
  });
});

describe("isHostedLoginUrl", () => {
  it("accepts https on Zernio's and Facebook's domains only", () => {
    expect(isHostedLoginUrl("https://zernio.com/connect/x", {})).toBe(true);
    expect(isHostedLoginUrl("https://www.facebook.com/dialog/oauth", {})).toBe(true);
    expect(isHostedLoginUrl("http://zernio.com/connect", {})).toBe(false);
    expect(isHostedLoginUrl("https://zernio.com.evil.example/", {})).toBe(false);
    expect(isHostedLoginUrl("javascript:alert(1)", {})).toBe(false);
    expect(isHostedLoginUrl("http://localhost:3002/hosted/x", {})).toBe(false);
    expect(isHostedLoginUrl("http://localhost:3002/hosted/x", { ADS_TEST_HOST: "fake-ads" })).toBe(true);
  });
});

describe("thumbnails (SR-005)", () => {
  it("fetches only https from Meta's CDN hosts, or the test host with the hook", () => {
    expect(isThumbnailUrl("https://scontent.xx.fbcdn.net/v/t45/a.jpg?x=1", {})).toBe(true);
    expect(isThumbnailUrl("https://external.facebook.com/safe_image.php", {})).toBe(true);
    expect(isThumbnailUrl("http://scontent.xx.fbcdn.net/a.jpg", {})).toBe(false);
    expect(isThumbnailUrl("https://fbcdn.net.evil.example/a.jpg", {})).toBe(false);
    expect(isThumbnailUrl("https://evilfbcdn.net/a.jpg", {})).toBe(false);
    expect(isThumbnailUrl("https://user:pw@scontent.fbcdn.net/a.jpg", {})).toBe(false);
    expect(isThumbnailUrl("http://169.254.169.254/latest", {})).toBe(false);
    expect(isThumbnailUrl("http://fake-ads:3002/cdn/a.jpg", {})).toBe(false);
    expect(isThumbnailUrl("http://fake-ads:3002/cdn/a.jpg", { ADS_TEST_HOST: "fake-ads" })).toBe(true);
  });

  it("keeps image bytes up to 1 MB and refuses other types and larger bodies", async () => {
    const url = "https://scontent.fbcdn.net/a.png";
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }));
    expect(await fetchThumbnail(url)).toEqual({ bytes: Buffer.from([1, 2, 3]), type: "image/png" });
    vi.stubGlobal("fetch", async () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }));
    expect(await fetchThumbnail(url)).toBeNull();
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array(1024 * 1024 + 1), { headers: { "content-type": "image/jpeg" } }));
    expect(await fetchThumbnail(url)).toBeNull();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await fetchThumbnail("https://evil.example/a.png")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("waitFor", () => {
  it("keeps waits between 5 minutes and 24 hours", () => {
    expect(waitFor(1000, 0).getTime()).toBe(5 * 60_000);
    expect(waitFor(10 * 24 * 3600_000, 0).getTime()).toBe(24 * 3600_000);
    expect(waitFor(Number.NaN, 0).getTime()).toBe(15 * 60_000);
  });
});

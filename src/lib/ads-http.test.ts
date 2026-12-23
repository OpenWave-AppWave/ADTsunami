import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AD_FIELDS,
  AD_LIST_FIELDS,
  AD_PREVIEW_FIELDS,
  AD_STATUS_FIELDS,
  ADSET_FIELDS,
  ADSET_LIST_FIELDS,
  ADSET_SETUP_FIELDS,
  adsRequest,
  assertAllowed,
  assertWriteAllowed,
  BREAKDOWN_VALUES,
  CAMPAIGN_FIELDS,
  CAMPAIGN_SETUP_FIELDS,
  fetchThumbnail,
  ForbiddenCall,
  isHostedLoginUrl,
  isThumbnailUrl,
  isVideoUrl,
  MAX_MEDIA_IMAGE,
  openVideo,
  resolveBases,
  VIDEO_FIELDS,
  waitFor,
  type WriteRequest,
  writeRequest,
} from "./ads-http";
import { BREAKDOWNS } from "./meta-insights";

afterEach(() => vi.unstubAllGlobals());

describe("assertAllowed (no ad changes, SR-008)", () => {
  it("lets the read calls through", () => {
    expect(() => assertAllowed("meta", "GET", "/me/adaccounts", { fields: "name", after: "x", appsecret_proof: "p" })).not.toThrow();
    expect(() => assertAllowed("meta", "GET", "/act_123/insights", { level: "campaign" })).not.toThrow();
    expect(() => assertAllowed("zernio", "POST", "/metrics/platform-queries/meta-ads", {})).not.toThrow();
    expect(() => assertAllowed("meta", "GET", "/act_123/campaigns", { fields: "id", effective_status: "[]", after: "x" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ad-accounts/act_123/live-campaigns", { connectionId: "c1", status: "ACTIVE", cursor: "x" })).not.toThrow();
  });

  it("lets the lists of ad sets and ads through with their fixed fields only (feature 022)", () => {
    const paging = { effective_status: "[]", limit: "500", after: "x", appsecret_proof: "p" };
    expect(() => assertAllowed("meta", "GET", "/act_123/adsets", { fields: ADSET_LIST_FIELDS, ...paging })).not.toThrow();
    expect(() => assertAllowed("meta", "GET", "/act_123/ads", { fields: AD_LIST_FIELDS, ...paging })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ad-accounts/act_123/live-ad-sets", { connectionId: "c1", status: "ACTIVE", limit: "500", cursor: "x" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ad-accounts/act_123/ads", { accountId: "c1", limit: "100", cursor: "x" })).not.toThrow();
    for (const [service, method, path, query] of [
      ["meta", "GET", "/act_123/adsets", { fields: `${ADSET_LIST_FIELDS},targeting` }],
      ["meta", "GET", "/act_123/ads", {}],
      ["meta", "POST", "/act_123/ads", { fields: AD_LIST_FIELDS }],
      ["zernio", "GET", "/ad-accounts/all/ads", { accountId: "c1" }],
      ["zernio", "POST", "/ad-accounts/act_123/ads", {}],
      ["zernio", "GET", "/ad-accounts/act_123/ads", { include: "details" }],
    ] as const)
      expect(() => assertAllowed(service, method, path, query as Record<string, string>), `${method} ${path}`).toThrow(ForbiddenCall);
  });

  it("lets insights be split only by placement, age or gender (feature 020)", () => {
    for (const breakdowns of Object.values(BREAKDOWNS)) expect(() => assertAllowed("meta", "GET", "/act_123/insights", { level: "ad", breakdowns, appsecret_proof: "p" })).not.toThrow();
    for (const breakdowns of ["frequency_value", "impression_device", "age,gender", ""]) {
      expect(() => assertAllowed("meta", "GET", "/act_123/insights", { level: "ad", breakdowns })).toThrow(ForbiddenCall);
    }
    expect(BREAKDOWN_VALUES).toEqual(Object.values(BREAKDOWNS));
  });

  it("lets the lead reads through (feature 004)", () => {
    for (const [service, path, query] of [
      ["meta", "/me/accounts", { fields: "id,name,access_token", limit: "100", after: "x", appsecret_proof: "p" }],
      ["meta", "/123/leadgen_forms", { fields: "id,name,status", limit: "100", appsecret_proof: "p" }],
      ["meta", "/123/leads", { fields: "id", filtering: "[]", limit: "100", after: "x", appsecret_proof: "p" }],
      ["meta", "/123", { fields: AD_FIELDS, thumbnail_width: "400", thumbnail_height: "400", appsecret_proof: "p" }],
      ["zernio", "/leads", { platform: "meta", since: "1", limit: "100", cursor: "c" }],
      ["zernio", "/ads/123", { accountId: "acc_1", include: "details" }],
    ] as const) {
      expect(() => assertAllowed(service, "GET", path, query), path).not.toThrow();
    }
  });

  it("lets the ad preview reads through (feature 008): one of the fixed field sets, a fixed preview format", () => {
    for (const [service, path, query] of [
      ["meta", "/123", { fields: AD_PREVIEW_FIELDS, appsecret_proof: "p" }],
      ["meta", "/456", { fields: VIDEO_FIELDS, appsecret_proof: "p" }],
      ["meta", "/123/previews", { ad_format: "INSTAGRAM_STORY", appsecret_proof: "p" }],
      ["zernio", "/ads/123/media", { accountId: "acc_1" }],
      ["zernio", "/ads/123/previews", { accountId: "acc_1", formats: "MOBILE_FEED_STANDARD" }],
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
      ["DELETE", "/accounts/abc", {}],
      ["GET", "/ad-accounts/act_123", {}],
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
    ["zernio", "DELETE", "/accounts/abc/lead-forms", {}],
    ["zernio", "DELETE", "/ad-accounts/act_123", {}],
    ["zernio", "GET", "/ad-accounts/123", {}],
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
    ["zernio", "GET", "/ads/123", { include: "post" }],
    ["zernio", "GET", "/ads/123", { include: "details,post" }],
    ["meta", "GET", "/123", { fields: `${AD_PREVIEW_FIELDS},adcreatives` }],
    ["meta", "GET", "/123", { fields: "source" }],
    ["meta", "GET", "/123/previews", { ad_format: "RIGHT_COLUMN_STANDARD" }],
    ["meta", "GET", "/123/previews", {}],
    ["meta", "POST", "/123/previews", { ad_format: "INSTAGRAM_STORY" }],
    ["zernio", "GET", "/ads/123/previews", { formats: "MOBILE_FEED_STANDARD,INSTAGRAM_STORY" }],
    ["zernio", "GET", "/ads/123/previews", { formats: "MOBILE_FEED_STANDARD", productItemIds: "1" }],
    ["zernio", "GET", "/ads/123/media", { url: "https://evil.example" }],
    ["zernio", "POST", "/ads/123/media", {}],
  ] as const)("refuses %s %s %s %o", (service, method, path, query) => {
    expect(() => assertAllowed(service, method as "GET", path, query)).toThrow(ForbiddenCall);
  });

  it("refuses before anything is sent", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(adsRequest("meta", "POST", "/act_1/adsets", { bearer: "t" })).rejects.toThrow(ForbiddenCall);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lets the live reads of campaign control through (feature 014): fixed field sets only", () => {
    for (const fields of [CAMPAIGN_FIELDS, ADSET_FIELDS, AD_STATUS_FIELDS]) expect(() => assertAllowed("meta", "GET", "/123", { fields, appsecret_proof: "p" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/campaigns/123", { accountId: "acc_1", fields: CAMPAIGN_FIELDS })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ad-sets/123", { accountId: "acc_1", fields: ADSET_FIELDS })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ads/123/live-status", {})).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/campaigns/123", { accountId: "acc_1", fields: "name,ads{creative}" })).toThrow(ForbiddenCall);
    expect(() => assertAllowed("zernio", "GET", "/ad-sets/123", { accountId: "acc_1", fields: CAMPAIGN_FIELDS })).toThrow(ForbiddenCall);
  });

  it("lets the comparison's setup reads through (feature 016): fixed field sets only, on the matching Zernio path", () => {
    for (const fields of [CAMPAIGN_SETUP_FIELDS, ADSET_SETUP_FIELDS]) expect(() => assertAllowed("meta", "GET", "/123", { fields, appsecret_proof: "p" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/campaigns/123", { accountId: "acc_1", fields: CAMPAIGN_SETUP_FIELDS })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ad-sets/123", { accountId: "acc_1", fields: ADSET_SETUP_FIELDS })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ad-sets/123", { accountId: "acc_1", fields: CAMPAIGN_SETUP_FIELDS })).toThrow(ForbiddenCall);
    expect(() => assertAllowed("meta", "GET", "/123", { fields: `${ADSET_SETUP_FIELDS},adcreatives`, appsecret_proof: "p" })).toThrow(ForbiddenCall);
  });

  it("refuses every change to an ad account, even the ones adsWrite may send (feature 014)", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const [service, method, path] of [
      ["meta", "POST", "/123"],
      ["zernio", "PATCH", "/campaigns/123"],
      ["zernio", "PATCH", "/ad-sets/123"],
      ["zernio", "PATCH", "/ads/123"],
    ] as const) {
      await expect(adsRequest(service, method, path, { bearer: "t", body: { status: "PAUSED" } }), path).rejects.toThrow(ForbiddenCall);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("writes (feature 014): only what one change row says, only on WRITE_ROUTES", () => {
  const change = { source: "native", objectType: "campaign", objectId: "123", field: "status", after: "paused", currency: null, idempotencyKey: "4f1c0b6e-8d4a-4f6e-9a51-2b3c4d5e6f70", adAccountId: "1001" } as const;
  const proof = "a".repeat(64);

  it("builds the native write: POST /{id} with exactly the field and the proof", () => {
    expect(writeRequest(change, { appsecretProof: proof })).toEqual({ service: "meta", method: "POST", path: "/123", body: { status: "PAUSED", appsecret_proof: proof }, headers: {} });
    expect(writeRequest({ ...change, field: "daily_budget", after: "22500", currency: "PLN" }, { appsecretProof: proof }).body).toEqual({ daily_budget: "22500", appsecret_proof: proof });
    expect(writeRequest({ ...change, field: "lifetime_budget", after: "150000", currency: "JPY" }, { appsecretProof: proof }).body).toEqual({ lifetime_budget: "150000", appsecret_proof: proof });
  });

  it("builds the Zernio write: PATCH of the object with status or budget in whole units, and the dialog's key", () => {
    const zernio = { ...change, source: "zernio" } as const;
    expect(writeRequest(zernio)).toEqual({ service: "zernio", method: "PATCH", path: "/campaigns/123", body: { status: "paused" }, headers: { "Idempotency-Key": change.idempotencyKey } });
    expect(writeRequest({ ...zernio, objectType: "adset", field: "daily_budget", after: "22550", currency: "EUR" }).body).toEqual({ budget: { amount: 225.5, type: "daily" } });
    expect(writeRequest({ ...zernio, objectType: "adset", field: "lifetime_budget", after: "1500", currency: "JPY" })).toMatchObject({ path: "/ad-sets/123", body: { budget: { amount: 1500, type: "lifetime" } } });
    expect(writeRequest({ ...zernio, objectType: "ad", after: "active" })).toMatchObject({ path: "/ads/123", body: { status: "active" } });
  });

  it("accepts the writes it builds", () => {
    for (const request of [
      writeRequest(change, { appsecretProof: proof }),
      writeRequest({ ...change, field: "daily_budget", after: "500", currency: "PLN" }, { appsecretProof: proof }),
      writeRequest({ ...change, source: "zernio", objectType: "ad", after: "active" }),
      writeRequest({ ...change, source: "zernio", objectType: "adset", field: "lifetime_budget", after: "990", currency: "EUR" }),
    ]) {
      expect(() => assertWriteAllowed(request)).not.toThrow();
    }
  });

  const meta = (body: Record<string, unknown>, path = "/123"): WriteRequest => ({ service: "meta", method: "POST", path, body, headers: {} });
  const zernio = (body: Record<string, unknown>, path = "/campaigns/123", method: WriteRequest["method"] = "PATCH"): WriteRequest => ({ service: "zernio", method, path, body, headers: {} });
  it.each([
    ["another field", meta({ name: "x", appsecret_proof: proof })],
    ["two fields at once", meta({ status: "PAUSED", daily_budget: "500", appsecret_proof: proof })],
    ["archiving", meta({ status: "ARCHIVED", appsecret_proof: proof })],
    ["no proof", meta({ status: "PAUSED" })],
    ["a budget that is not offset units", meta({ daily_budget: "12.50", appsecret_proof: proof })],
    ["a zero budget", meta({ daily_budget: "0", appsecret_proof: proof })],
    ["an edge of the object", meta({ status: "PAUSED", appsecret_proof: proof }, "/123/ads")],
    ["an ad account", meta({ status: "PAUSED", appsecret_proof: proof }, "/act_123")],
    ["the budget type", zernio({ budget: { amount: 10, type: "daily", bidStrategy: "COST_CAP" } })],
    ["a Zernio name change", zernio({ name: "x" })],
    ["Zernio's staging flag", zernio({ status: "paused", stage: true })],
    ["an ad's budget", zernio({ budget: { amount: 10, type: "daily" } }, "/ads/123")],
    ["a Zernio delete", zernio({}, "/campaigns/123", "DELETE")],
    ["a Zernio id instead of Meta's", zernio({ status: "paused" }, "/campaigns/zc_1")],
  ])("refuses %s", (_, request) => {
    expect(() => assertWriteAllowed(request)).toThrow(ForbiddenCall);
  });
});

describe("publishing (feature 015): paused creates and deleting what a publish made, nothing else", () => {
  const proof = "a".repeat(64);
  const created = { source: "native", objectType: "campaign", objectId: "123", field: "delete", after: "deleted", currency: null, idempotencyKey: "k", adAccountId: "1001" } as const;

  it("lets the reads around a publish through: previews of a creative, Pages with Instagram, lead forms, the ad job", () => {
    expect(() => assertAllowed("meta", "GET", "/act_1001/generatepreviews", { creative: "{}", ad_format: "MOBILE_FEED_STANDARD", appsecret_proof: "p" })).not.toThrow();
    expect(() => assertAllowed("zernio", "POST", "/ad-accounts/act_1001/previews", { connectionId: "zacc_1" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ad-accounts/act_1001/instagram-identities", { connectionId: "zacc_1" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/accounts/zacc_1/lead-forms", { pageId: "5001", limit: "100" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/jobs/job_1", {})).not.toThrow();
    expect(() => assertAllowed("meta", "GET", "/act_1001/generatepreviews", { creative: "{}", ad_format: "RIGHT_COLUMN_STANDARD" })).toThrow(ForbiddenCall);
    expect(() => assertAllowed("zernio", "POST", "/accounts/zacc_1/lead-forms", {})).toThrow(ForbiddenCall);
    expect(() => assertAllowed("zernio", "POST", "/ad-accounts/act_1001/ads", {})).toThrow(ForbiddenCall);
    expect(() => assertAllowed("meta", "POST", "/act_1001/campaigns", {})).toThrow(ForbiddenCall);
  });

  it("deletes natively by status DELETED and through Zernio by deleting the ad", () => {
    expect(writeRequest(created, { appsecretProof: proof })).toEqual({ service: "meta", method: "POST", path: "/123", body: { status: "DELETED", appsecret_proof: proof }, headers: {} });
    const zernio = writeRequest({ ...created, source: "zernio", objectType: "ad" });
    expect(zernio).toEqual({ service: "zernio", method: "DELETE", path: "/ads/123", body: {}, headers: {} });
    expect(() => assertWriteAllowed(zernio)).not.toThrow();
  });

  const campaign = { name: "ADTsunami · Ogrody", objective: "OUTCOME_LEADS", status: "PAUSED", special_ad_categories: "[]", is_adset_budget_sharing_enabled: "false", appsecret_proof: proof };
  const meta = (path: string, body: Record<string, unknown>): WriteRequest => ({ service: "meta", method: "POST", path, body, headers: {} });
  const zernioAd = {
    name: "Ad",
    campaignName: "C",
    adSetName: "S",
    goal: "lead_generation",
    status: "PAUSED",
    budgetAmount: 50,
    budgetType: "daily",
    countries: ["PL"],
    ageMin: 18,
    ageMax: 65,
    startDate: "2026-12-17T23:00:00.000Z",
    imageUrl: "https://scontent.fake.fbcdn.net/x.jpg",
    body: "Text",
    headline: "Headline",
    callToAction: "SIGN_UP",
    linkUrl: "https://ogrody.example",
    leadGenFormId: "7001",
    pageId: "5001",
  };
  const zernio = (body: Record<string, unknown>, path = "/ad-accounts/act_1001/ads", query: Record<string, string> = { connectionId: "zacc_1" }): WriteRequest => ({ service: "zernio", method: "POST", path, query, body, headers: {} });
  it("accepts a paused campaign and a paused Zernio lead ad", () => {
    expect(() => assertWriteAllowed(meta("/act_1001/campaigns", campaign))).not.toThrow();
    expect(() => assertWriteAllowed(zernio(zernioAd))).not.toThrow();
  });
  it.each([
    ["an active campaign", meta("/act_1001/campaigns", { ...campaign, status: "ACTIVE" })],
    ["another objective", meta("/act_1001/campaigns", { ...campaign, objective: "OUTCOME_SALES" })],
    ["a special ad category", meta("/act_1001/campaigns", { ...campaign, special_ad_categories: '["HOUSING"]' })],
    ["an extra field", meta("/act_1001/campaigns", { ...campaign, spend_cap: "100" })],
    ["no proof", meta("/act_1001/campaigns", { ...campaign, appsecret_proof: undefined })],
    ["a campaign anywhere but an ad account", meta("/123/campaigns", campaign)],
    ["an active ad", meta("/act_1001/ads", { name: "A", adset_id: "1", creative: '{"creative_id":"2"}', status: "ACTIVE", appsecret_proof: proof })],
    ["an ad with a creative spelled out", meta("/act_1001/ads", { name: "A", adset_id: "1", creative: '{"creative_id":"2","object_story_spec":{}}', status: "PAUSED", appsecret_proof: proof })],
    ["a form on an ad account", meta("/act_1001/leadgen_forms", { name: "F", appsecret_proof: proof })],
    ["an active Zernio ad", zernio({ ...zernioAd, status: "ACTIVE" })],
    ["a Zernio ad without status (live)", zernio({ ...zernioAd, status: undefined })],
    ["a Zernio ad that is not a lead ad", zernio({ ...zernioAd, goal: "conversions" })],
    ["a Zernio ad staged", zernio({ ...zernioAd, stage: true })],
    ["a Zernio ad with both a new and an existing campaign", zernio({ ...zernioAd, existingCampaignId: "9001" })],
    ["a Zernio ad through another query", zernio(zernioAd, "/ad-accounts/act_1001/ads", { connectionId: "zacc_1", stage: "true" })],
    ["a Zernio image that is not an image", zernio({ imageBase64: "data:text/html;base64,PGI+", filename: "x" }, "/ad-accounts/act_1001/images")],
    ["a Zernio campaign delete", { service: "zernio", method: "DELETE", path: "/campaigns/123", body: {}, headers: {} } as WriteRequest],
  ])("refuses %s", (_, request) => {
    expect(() => assertWriteAllowed(request)).toThrow(ForbiddenCall);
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
    expect(isHostedLoginUrl("javascript://localhost/%0aalert(1)", { ADS_TEST_HOST: "fake-ads" })).toBe(false);
    expect(isHostedLoginUrl("ftp://fake-ads/x", { ADS_TEST_HOST: "fake-ads" })).toBe(false);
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

describe("ad preview images (feature 008)", () => {
  it("allows up to 4 MB when asked", async () => {
    const url = "https://scontent.fbcdn.net/a.jpg";
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array(2 * 1024 * 1024), { headers: { "content-type": "image/jpeg" } }));
    expect(await fetchThumbnail(url)).toBeNull();
    expect((await fetchThumbnail(url, MAX_MEDIA_IMAGE))?.bytes.length).toBe(2 * 1024 * 1024);
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array(MAX_MEDIA_IMAGE + 1), { headers: { "content-type": "image/jpeg" } }));
    expect(await fetchThumbnail(url, MAX_MEDIA_IMAGE)).toBeNull();
  });
});

describe("video streaming (feature 008)", () => {
  it("fetches only https from Meta's video hosts, or the test host with the hook", () => {
    expect(isVideoUrl("https://video.xx.fbcdn.net/v/a.mp4", {})).toBe(true);
    expect(isVideoUrl("https://scontent.cdninstagram.com/v/a.mp4", {})).toBe(true);
    expect(isVideoUrl("http://video.xx.fbcdn.net/v/a.mp4", {})).toBe(false);
    expect(isVideoUrl("https://cdninstagram.com.evil.example/a.mp4", {})).toBe(false);
    expect(isVideoUrl("https://u:p@video.fbcdn.net/a.mp4", {})).toBe(false);
    expect(isVideoUrl("http://fake-ads:3002/assets/videos/1.mp4", {})).toBe(false);
  });

  it("forwards the byte range without credentials and passes a 206 through as a stream", async () => {
    const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 0-3/100", "set-cookie": "x=1" } }));
    vi.stubGlobal("fetch", fetch);
    const video = await openVideo("https://video.fbcdn.net/a.mp4", "bytes=0-3");
    expect(video?.status).toBe(206);
    expect(video?.headers.get("content-range")).toBe("bytes 0-3/100");
    expect(video?.headers.get("set-cookie")).toBeNull();
    expect(Buffer.from(await new Response(video?.body).arrayBuffer())).toEqual(Buffer.from([1, 2, 3, 4]));
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toEqual({ Accept: "video/*", Range: "bytes=0-3" });
    expect(init.redirect).toBe("manual");
  });

  it("drops a malformed range, refuses other types and redirects off the host list", async () => {
    const fetch = vi.fn(async () => new Response("x", { status: 200, headers: { "content-type": "video/mp4" } }));
    vi.stubGlobal("fetch", fetch);
    await openVideo("https://video.fbcdn.net/a.mp4", "bytes=0-1,5-9");
    expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toEqual({ Accept: "video/*" });
    vi.stubGlobal("fetch", async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }));
    expect(await openVideo("https://video.fbcdn.net/a.mp4", null)).toBeNull();
    const redirect = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }));
    vi.stubGlobal("fetch", redirect);
    expect(await openVideo("https://video.fbcdn.net/a.mp4", null)).toBeNull();
    expect(redirect).toHaveBeenCalledTimes(1);
  });

  it("clears the idle timer when it refuses a redirect", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", async () => new Response(null, { status: 302, headers: { location: "https://evil.example/a.mp4" } }));
      expect(await openVideo("https://video.fbcdn.net/a.mp4", null)).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("waitFor", () => {
  it("keeps waits between 5 minutes and 24 hours", () => {
    expect(waitFor(1000, 0).getTime()).toBe(5 * 60_000);
    expect(waitFor(10 * 24 * 3600_000, 0).getTime()).toBe(24 * 3600_000);
    expect(waitFor(Number.NaN, 0).getTime()).toBe(15 * 60_000);
  });
});

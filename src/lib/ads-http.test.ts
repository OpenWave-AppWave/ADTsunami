import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AD_FIELDS,
  AD_LIST_FIELDS,
  AD_EDIT_FIELDS,
  AD_PREVIEW_FIELDS,
  AD_STATUS_FIELDS,
  ADSET_EDIT_FIELDS,
  ADSET_FIELDS,
  ADSET_LIST_FIELDS,
  ADSET_SETUP_FIELDS,
  ADSET_TREE_FIELDS,
  adsRequest,
  assertAllowed,
  assertWriteAllowed,
  BREAKDOWN_VALUES,
  CAMPAIGN_EDIT_FIELDS,
  CAMPAIGN_FIELDS,
  CAMPAIGN_SETUP_FIELDS,
  CAMPAIGN_TREE_FIELDS,
  CREATIVE_EDIT_FIELDS,
  DSA_FIELDS,
  fetchPicture,
  fetchThumbnail,
  ForbiddenCall,
  isHostedLoginUrl,
  isStorageUrl,
  isThumbnailUrl,
  isVideoUrl,
  LOCATION_TYPES,
  MAX_MEDIA_IMAGE,
  openVideo,
  resolveBases,
  validateEdit,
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

  it("lets Meta's Ad Library be searched in one way only (feature 031)", () => {
    const query = { platform: "meta", includeMedia: "true", limit: "25", status: "ACTIVE", countries: "PL", q: "ogród" };
    expect(() => assertAllowed("zernio", "GET", "/ad-library", { ...query, mediaType: "VIDEO", languages: "pl", cursor: "x" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ad-library", { ...query, status: "INACTIVE", countries: "ALL", pageIds: "1,2" })).not.toThrow();
    for (const change of [{ platform: "linkedin" }, { accountId: "c1" }, { fields: "spend" }, { limit: "100" }, { adType: "POLITICAL_AND_ISSUE_ADS" }, { countries: "PL,DE" }, { status: "ALL" }, { includeMedia: "false" }] as Record<string, string>[])
      expect(() => assertAllowed("zernio", "GET", "/ad-library", { ...query, ...change }), JSON.stringify(change)).toThrow(ForbiddenCall);
    expect(() => assertAllowed("zernio", "POST", "/ad-library", query)).toThrow(ForbiddenCall);
    expect(() => assertAllowed("meta", "GET", "/ads_archive", {})).toThrow(ForbiddenCall);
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

  it("builds a new chat ad only with the app's own link, and none in the looser shape an edit may have", () => {
    const post = (link: string, extra: object = {}) => {
      const story = { page_id: "5001", link_data: { image_hash: "0123456789abcdef", link, message: "Napisz do nas", name: "Ogród", call_to_action: { type: "MESSAGE_PAGE", value: { app_destination: "MESSENGER" } }, ...extra } };
      return () => writeRequest({ ...change, objectType: "creative", field: "create", after: JSON.stringify({ name: "Zima", object_story_spec: JSON.stringify(story) }) }, { appsecretProof: proof });
    };
    expect(post("https://www.facebook.com/5001")()).toMatchObject({ path: "/act_1001/adcreatives" });
    for (const link of ["https://www.facebook.com/5002", "https://www.instagram.com", "https://evil.example"]) expect(post(link), link).toThrow(ForbiddenCall);
    expect(post("https://www.facebook.com/5001", { caption: "evil.example" })).toThrow(ForbiddenCall);
  });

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
    ["another field", meta({ objective: "OUTCOME_SALES", appsecret_proof: proof })],
    ["two fields at once", meta({ status: "PAUSED", daily_budget: "500", appsecret_proof: proof })],
    ["no proof", meta({ status: "PAUSED" })],
    ["a budget that is not offset units", meta({ daily_budget: "12.50", appsecret_proof: proof })],
    ["a zero budget", meta({ daily_budget: "0", appsecret_proof: proof })],
    ["an edge of the object", meta({ status: "PAUSED", appsecret_proof: proof }, "/123/ads")],
    ["an ad account", meta({ status: "PAUSED", appsecret_proof: proof }, "/act_123")],
    ["the budget type", zernio({ budget: { amount: 10, type: "daily", bidStrategy: "COST_CAP" } })],
    ["another Zernio field", zernio({ platformSpecificData: { spendCap: 100 } })],
    ["Zernio's staging flag", zernio({ status: "paused", stage: true })],
    ["an ad's budget", zernio({ budget: { amount: 10, type: "daily" } }, "/ads/123")],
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

  it("lets the reads for sales and messages through (feature 022), with fixed fields", () => {
    expect(() => assertAllowed("meta", "GET", "/act_1001/adspixels", { fields: "id,name,last_fired_time,is_unavailable", limit: "100", appsecret_proof: "p" })).not.toThrow();
    expect(() => assertAllowed("meta", "GET", "/act_1001/adspixels", { fields: "id,code", appsecret_proof: "p" })).toThrow(ForbiddenCall);
    expect(() => assertAllowed("meta", "GET", "/5001", { fields: "id,has_whatsapp_business_number", appsecret_proof: "p" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/tracking/tags", { adAccountId: "za_1", connectionId: "zacc_1", limit: "100" })).not.toThrow();
    expect(() => assertAllowed("zernio", "POST", "/tracking/tags", {})).toThrow(ForbiddenCall);
    expect(() => assertAllowed("meta", "GET", "/act_1001", { fields: DSA_FIELDS, appsecret_proof: "p" })).not.toThrow();
    expect(() => assertAllowed("meta", "GET", "/act_1001", { fields: "id,funding_source_details", appsecret_proof: "p" })).toThrow(ForbiddenCall);
    expect(() => assertAllowed("zernio", "GET", "/ad-accounts/act_2001/dsa-defaults", { connectionId: "zacc_1" })).not.toThrow();
    expect(() => assertAllowed("zernio", "PATCH", "/ad-accounts/act_2001/dsa-defaults", { connectionId: "zacc_1" })).toThrow(ForbiddenCall);
    expect(() => assertAllowed("zernio", "GET", "/ad-accounts/act_1001/presets", { connectionId: "zacc_1", pageId: "5001" })).not.toThrow();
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
    ["another objective", meta("/act_1001/campaigns", { ...campaign, objective: "OUTCOME_AWARENESS" })],
    ["a special ad category", meta("/act_1001/campaigns", { ...campaign, special_ad_categories: '["HOUSING"]' })],
    ["an extra field", meta("/act_1001/campaigns", { ...campaign, spend_cap: "100" })],
    ["no proof", meta("/act_1001/campaigns", { ...campaign, appsecret_proof: undefined })],
    ["a campaign anywhere but an ad account", meta("/123/campaigns", campaign)],
    ["an active ad", meta("/act_1001/ads", { name: "A", adset_id: "1", creative: '{"creative_id":"2"}', status: "ACTIVE", appsecret_proof: proof })],
    ["an ad with a creative spelled out", meta("/act_1001/ads", { name: "A", adset_id: "1", creative: '{"creative_id":"2","object_story_spec":{}}', status: "PAUSED", appsecret_proof: proof })],
    ["a form on an ad account", meta("/act_1001/leadgen_forms", { name: "F", appsecret_proof: proof })],
    ["an active Zernio ad", zernio({ ...zernioAd, status: "ACTIVE" })],
    ["a Zernio ad without status (live)", zernio({ ...zernioAd, status: undefined })],
    ["a Zernio ad of another goal with a form", zernio({ ...zernioAd, goal: "conversions" })],
    ["a Zernio ad for a goal the app has not", zernio({ ...zernioAd, goal: "engagement" })],
    ["a lead ad on Zernio's messaging path", zernio(zernioAd, "/ad-accounts/act_1001/messaging-ads")],
    ["a Zernio ad staged", zernio({ ...zernioAd, stage: true })],
    ["a Zernio ad with both a new and an existing campaign", zernio({ ...zernioAd, existingCampaignId: "9001" })],
    ["a Zernio ad through another query", zernio(zernioAd, "/ad-accounts/act_1001/ads", { connectionId: "zacc_1", stage: "true" })],
    ["a Zernio image that is not an image", zernio({ imageBase64: "data:text/html;base64,PGI+", filename: "x" }, "/ad-accounts/act_1001/images")],
  ])("refuses %s", (_, request) => {
    expect(() => assertWriteAllowed(request)).toThrow(ForbiddenCall);
  });
});

describe("editing (feature 022): only the settings a row changed, whole specs only with what Meta had", () => {
  const proof = "a".repeat(64);
  const row = { source: "native", objectType: "adset", objectId: "8101", field: "edit", currency: "PLN", idempotencyKey: "k", adAccountId: "1001" } as const;
  const sides = (before: object, after: object) => ({ before: JSON.stringify(before), after: JSON.stringify(after) });
  const native = (before: object, after: object, more = {}) => writeRequest({ ...row, ...sides(before, after), ...more }, { appsecretProof: proof });
  const zernio = (before: object, after: object, more = {}) => writeRequest({ ...row, source: "zernio", ...sides(before, after), ...more });
  const spec = { geo_locations: { countries: ["PL"], location_types: ["home", "recent"] }, age_min: 25, age_max: 45, genders: [2], publisher_platforms: ["facebook"], facebook_positions: ["feed"], excluded_custom_audiences: [{ id: "5" }], targeting_automation: { advantage_audience: 0 } };

  it("builds the native bodies in Meta's units", () => {
    expect(native({ name: "A" }, { name: "B" })).toEqual({ service: "meta", method: "POST", path: "/8101", body: { name: "B", appsecret_proof: proof }, headers: {} });
    expect(native({ start: null, end: null }, { start: "2027-01-10T08:00:00+01:00", end: "2027-02-10T08:00:00+01:00" }).body).toEqual({ start_time: "1799564400", end_time: "1802242800", appsecret_proof: proof });
    expect(native({ end: "2027-02-10T08:00:00+01:00" }, { end: null }).body).toEqual({ end_time: "0", appsecret_proof: proof });
    const none = { strategy: "LOWEST_COST_WITHOUT_CAP", amount: null, roas: null };
    const cap = { strategy: "COST_CAP", amount: "12.50", roas: null };
    const roas = { strategy: "LOWEST_COST_WITH_MIN_ROAS", amount: null, roas: "2.5" };
    expect(native({ bid: none }, { bid: cap }).body).toEqual({ bid_strategy: "COST_CAP", bid_amount: "1250", appsecret_proof: proof });
    expect(native({ bid: none }, { bid: roas }).body).toEqual({ bid_strategy: "LOWEST_COST_WITH_MIN_ROAS", bid_constraints: '{"roas_average_floor":25000}', appsecret_proof: proof });
    // Meta clears the floor only when it is told to.
    expect(native({ bid: roas }, { bid: none }).body).toEqual({ bid_strategy: "LOWEST_COST_WITHOUT_CAP", bid_constraints: "{}", appsecret_proof: proof });
    expect(native({ bid: { ...cap, amount: "10.00" } }, { bid: cap, limitOnly: true }).body).toEqual({ bid_amount: "1250", appsecret_proof: proof });
    expect(native({ targeting: spec }, { targeting: { ...spec, age_min: 30 } }).body).toEqual({ targeting: JSON.stringify({ ...spec, age_min: 30 }), appsecret_proof: proof });
  });

  it("builds the Zernio bodies in whole units, naming what goes away", () => {
    const cap = { strategy: "LOWEST_COST_WITH_BID_CAP", amount: "12.50", roas: null };
    expect(zernio({ name: "A", bid: null, end: "2027-02-10T08:00:00+01:00" }, { name: "B", bid: cap, end: null })).toEqual({
      service: "zernio",
      method: "PATCH",
      path: "/ad-sets/8101",
      body: { name: "B", bidStrategy: "LOWEST_COST_WITH_BID_CAP", bidAmount: 12.5, platformSpecificData: { endDate: null } },
      headers: { "Idempotency-Key": row.idempotencyKey },
    });
    expect(zernio({ start: null }, { start: "2027-01-10T08:00:00+01:00" }).body).toEqual({ platformSpecificData: { startDate: "2027-01-10T07:00:00.000Z" } });
    const everyone = { geo_locations: spec.geo_locations, age_min: 25, age_max: 45, excluded_custom_audiences: spec.excluded_custom_audiences, targeting_automation: spec.targeting_automation };
    expect(zernio({ targeting: spec }, { targeting: everyone }).body).toEqual({ rawTargeting: everyone, placements: null, targeting: { gender: "all" } });
    expect(zernio({ bid: cap }, { bid: { strategy: "LOWEST_COST_WITHOUT_CAP", amount: null, roas: null } }, { objectType: "campaign" })).toMatchObject({ path: "/campaigns/8101", body: { bidStrategy: "LOWEST_COST_WITHOUT_CAP" } });
  });

  it("accepts what it builds", () => {
    for (const request of [native({ name: "A" }, { name: "B" }), native({ targeting: spec }, { targeting: { ...spec, genders: [1] } }), zernio({ targeting: spec }, { targeting: { ...spec, genders: [1] } }), zernio({ name: "A" }, { name: "B" }, { objectType: "campaign" })]) {
      expect(() => assertWriteAllowed(request)).not.toThrow();
    }
  });

  it("refuses a row that touches targeting the form does not show, and settings a campaign does not have", () => {
    for (const targeting of [
      { ...spec, excluded_custom_audiences: [] },
      { ...spec, custom_audiences: [{ id: "9" }] },
      { ...spec, geo_locations: { ...spec.geo_locations, location_types: ["home"] } },
      { ...spec, targeting_automation: { advantage_audience: 0, individual_setting: { age: 1 } } },
    ]) {
      expect(() => native({ targeting: spec }, { targeting })).toThrow(ForbiddenCall);
      expect(() => zernio({ targeting: spec }, { targeting })).toThrow(ForbiddenCall);
    }
    expect(() => native({ end: null }, { end: "2027-02-10T08:00:00+01:00" }, { objectType: "campaign" })).toThrow(ForbiddenCall);
    expect(() => native({ bid: null }, { bid: { strategy: "COST_CAP", amount: "5.00", roas: null } }, { objectType: "campaign" })).toThrow(ForbiddenCall);
  });

  const meta = (body: Record<string, unknown>): WriteRequest => ({ service: "meta", method: "POST", path: "/8101", body: { ...body, appsecret_proof: proof }, headers: {} });
  const patch = (body: Record<string, unknown>, path = "/ad-sets/8101"): WriteRequest => ({ service: "zernio", method: "PATCH", path, body, headers: {} });
  it.each([
    ["an extra key", meta({ name: "x", promoted_object: "{}" })],
    ["a name with a status", meta({ name: "x", status: "ACTIVE" })],
    ["an empty edit", meta({})],
    ["a name that is too long", meta({ name: "x".repeat(256) })],
    ["an unknown bid strategy", meta({ bid_strategy: "TARGET_COST" })],
    ["another bid constraint", meta({ bid_constraints: '{"roas_average_floor":100,"x":1}' })],
    ["an age under 13", meta({ targeting: JSON.stringify({ age_min: 12 }) })],
    ["targeting that is not a spec", meta({ targeting: '{"Countries":["PL"]}' })],
    ["the check's marker, which is not part of a write", meta({ name: "x", execution_options: '["validate_only"]' })],
    ["an extra Zernio key", patch({ name: "x", stage: true })],
    ["another Zernio setting", patch({ platformSpecificData: { startDate: "2027-01-10T07:00:00.000Z", dailyMinSpendTarget: 5 } })],
    ["placements spelled out next to the spec", patch({ placements: { publisherPlatforms: ["facebook"] } })],
    ["an ad set's setting on a campaign", patch({ bidStrategy: "COST_CAP" }, "/campaigns/9001")],
    ["the audience of an ad", patch({ rawTargeting: {} }, "/ads/7101")],
  ])("refuses %s", (_, request) => {
    expect(() => assertWriteAllowed(request)).toThrow(ForbiddenCall);
  });

  it("checks an edit with Meta only as a check: marked natively, on the validations path through Zernio, never anything but an edit", async () => {
    const sent: { url: string; method: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      sent.push({ url: url.pathname, method: init.method ?? "", body: String(init.body) });
      return new Response('{"success":true}', { status: 200 });
    });
    const edit = { ...row, ...sides({ name: "A" }, { name: "B" }) };
    await validateEdit(edit, { bearer: "t", appsecretProof: proof });
    await validateEdit({ ...edit, objectType: "campaign" }, { bearer: "t", appsecretProof: proof });
    await validateEdit({ ...edit, source: "zernio" }, { bearer: "k" });
    expect(sent.map((s) => [s.method, s.url])).toEqual([["POST", "/v27.0/8101"], ["POST", "/v27.0/8101"], ["POST", "/v2/ad-sets/8101/validations"]]);
    expect(sent.slice(0, 2).every((s) => new URLSearchParams(s.body).get("execution_options") === '["validate_only"]')).toBe(true);
    // Zernio has no check for a campaign: nothing is sent.
    expect(await validateEdit({ ...edit, source: "zernio", objectType: "campaign" }, { bearer: "k" })).toBeNull();
    await expect(validateEdit({ ...row, field: "status", after: "paused" }, { bearer: "t", appsecretProof: proof })).rejects.toThrow(ForbiddenCall);
    expect(sent).toHaveLength(3);
  });

  it("reads what an edit, a copy and the location search need, with fixed fields", () => {
    for (const fields of [CAMPAIGN_EDIT_FIELDS, ADSET_EDIT_FIELDS, CAMPAIGN_TREE_FIELDS, ADSET_TREE_FIELDS]) expect(() => assertAllowed("meta", "GET", "/123", { fields, appsecret_proof: "p" })).not.toThrow();
    for (const fields of [ADSET_EDIT_FIELDS, ADSET_TREE_FIELDS]) {
      expect(() => assertAllowed("zernio", "GET", "/ad-sets/123", { accountId: "a", fields })).not.toThrow();
      expect(() => assertAllowed("zernio", "GET", "/campaigns/123", { accountId: "a", fields })).toThrow(ForbiddenCall);
    }
    const search = { type: "adgeolocation", location_types: LOCATION_TYPES, q: "Poz", limit: "25", locale: "pl_PL", appsecret_proof: "p" };
    expect(() => assertAllowed("meta", "GET", "/search", search)).not.toThrow();
    expect(() => assertAllowed("meta", "GET", "/search", { ...search, type: "user" })).toThrow(ForbiddenCall);
    const zernioSearch = { connectionId: "c", dimension: "geo", geoType: "all", q: "Poz", limit: "25", locale: "en_US" };
    expect(() => assertAllowed("zernio", "GET", "/ad-accounts/act_1/targeting/search", zernioSearch)).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/ad-accounts/act_1/targeting/search", { ...zernioSearch, dimension: "interest" })).toThrow(ForbiddenCall);
  });
});

describe("editing an ad (feature 022): its own creative again with the member's changes, then the ad", () => {
  const proof = "a".repeat(64);
  const [hash, other] = ["b".repeat(32), "c".repeat(32)];
  const link = "https://sklep.example/zima";
  const creative = { id: "171", name: "Zima", url_tags: "utm=1", threads_user_id: "555", enable_direct_install: true, adlabels: [{ id: "31", name: "Zima" }], object_story_spec: { page_id: "5001", link_data: { message: "Stary", name: "Nagłówek", link, image_hash: hash, call_to_action: { type: "SHOP_NOW", value: { link } } } } };
  const picture = "0a1c0b6e-8d4a-4f6e-9a51-2b3c4d5e6f70";
  const row = { source: "native", objectType: "ad", objectId: "7101", field: "edit", currency: "PLN", idempotencyKey: "k", adAccountId: "1001" } as const;
  const asked = { name: "Nowa", text: "Nowy", picture };
  const change = { ...row, before: JSON.stringify({ name: "Stara", text: "Stary", creative }), after: JSON.stringify(asked) };
  const image = { bytes: Buffer.from("png"), type: "image/png" };
  const build = (more: object, context: object = {}) => writeRequest({ ...change, ...more }, { appsecretProof: proof, zernioAccountId: "zacc_1", ...context });

  it("builds the three native writes, each from what the row already made", () => {
    const upload = build({}, { step: "image", image });
    expect(upload).toMatchObject({ path: "/act_1001/adimages", body: { bytes: image.bytes.toString("base64"), appsecret_proof: proof } });
    const made = build({}, { step: "creative", made: { image: other } });
    expect(made).toMatchObject({ method: "POST", path: "/act_1001/adcreatives", body: { name: "Zima", url_tags: "utm=1", threads_user_id: "555", enable_direct_install: "true", adlabels: '[{"id":"31"}]', appsecret_proof: proof } });
    expect(JSON.parse(String(made.body.object_story_spec))).toEqual({ page_id: "5001", link_data: { ...creative.object_story_spec.link_data, message: "Nowy", image_hash: other } });
    const set = build({}, { made: { image: other, creative: "172" } });
    expect(set).toEqual({ service: "meta", method: "POST", path: "/7101", body: { name: "Nowa", creative: '{"creative_id":"172"}', appsecret_proof: proof }, headers: {} });
    for (const request of [upload, made, set]) expect(() => assertWriteAllowed(request)).not.toThrow();
  });

  it("builds Zernio's writes: the picture, then only the changed parts", () => {
    const zernio = { source: "zernio" as const };
    const upload = build(zernio, { step: "image", image });
    expect(upload).toMatchObject({ path: "/ad-accounts/act_1001/images", query: { connectionId: "zacc_1" }, body: { imageBase64: `data:image/png;base64,${image.bytes.toString("base64")}`, filename: "adtsunami-0a1c0b6e" }, headers: { "Idempotency-Key": `${row.idempotencyKey}-image` } });
    const imageUrl = "https://scontent.fake.fbcdn.net/x.png";
    const patch = build(zernio, { made: { image: other, imageUrl } });
    expect(patch).toEqual({ service: "zernio", method: "PATCH", path: "/ads/7101", body: { name: "Nowa", creative: { body: "Nowy", imageUrl } }, headers: { "Idempotency-Key": row.idempotencyKey } });
    const rest = build({ ...zernio, after: JSON.stringify({ headline: "H", description: null, button: "SIGN_UP", link, form: { id: "6002", name: "F" } }) });
    expect(rest.body).toEqual({ creative: { headline: "H", description: "", callToAction: "SIGN_UP", linkUrl: link, leadGenFormId: "6002" } });
    for (const request of [upload, patch, rest]) expect(() => assertWriteAllowed(request)).not.toThrow();
  });

  it("refuses a step the row does not carry, or whose parts were not made or were made already", () => {
    for (const [more, context] of [
      [{}, {}],
      [{}, { made: { image: other } }],
      [{}, { step: "creative" }],
      [{}, { step: "creative", made: { image: other, creative: "172" } }],
      [{}, { step: "image", image, made: { image: other } }],
      [{ after: '{"text":"Nowy"}' }, { step: "image", image }],
      [{ after: '{"name":"Nowa"}' }, { step: "creative" }],
      [{ before: '{"text":"Stary"}' }, { step: "creative", made: { image: other } }],
      [{ source: "zernio" }, {}],
      [{ source: "zernio" }, { step: "creative", made: { image: other } }],
    ] as [object, object][]) {
      expect(() => build(more, context), JSON.stringify([more, context])).toThrow(ForbiddenCall);
    }
  });

  const story = (data: object, more: object = {}) => ({ object_story_spec: JSON.stringify({ page_id: "5001", link_data: { link, ...data }, ...more }) });
  const meta = (path: string, body: Record<string, unknown>): WriteRequest => ({ service: "meta", method: "POST", path, body: { ...body, appsecret_proof: proof }, headers: {} });
  const patch = (body: Record<string, unknown>): WriteRequest => ({ service: "zernio", method: "PATCH", path: "/ads/7101", body, headers: {} });
  it.each([
    ["a story with a part Meta does not document", meta("/act_1001/adcreatives", story({ evil: 1 }))],
    ["a story with another kind of data", meta("/act_1001/adcreatives", story({}, { photo_data: {} }))],
    ["a story that is a link and a video at once", meta("/act_1001/adcreatives", story({}, { video_data: { video_id: "1" } }))],
    ["a creative of an existing post", meta("/act_1001/adcreatives", { object_story_id: "5001_9" })],
    ["the check's marker on a creative", meta("/act_1001/adcreatives", { ...story({}), execution_options: '["validate_only"]' })],
    ["a creative spelled out on the ad", meta("/7101", { creative: '{"object_story_spec":{}}' })],
    ["a creative with a switch", meta("/7101", { creative: '{"creative_id":"172"}', status: "ACTIVE" })],
    ["a creative with tracking", meta("/7101", { creative: '{"creative_id":"172"}', tracking_specs: "[]" })],
    ["a Zernio creative with another key", patch({ creative: { body: "x", urlTags: "utm=1" } })],
    ["an empty Zernio creative", patch({ creative: {} })],
    ["a link that is not https", patch({ creative: { linkUrl: "http://sklep.example" } })],
    ["Zernio's staging flag", patch({ creative: { body: "x" }, stage: true })],
  ])("refuses %s", (_, request) => {
    expect(() => assertWriteAllowed(request)).toThrow(ForbiddenCall);
  });

  it("asks Meta about the new creative and the name without writing, and lets the reads of an ad through", async () => {
    const sent: { path: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      sent.push({ path: url.pathname, body: String(init.body) });
      return new Response('{"success":true}', { status: 200 });
    });
    await validateEdit({ ...change, after: '{"text":"Nowy"}' }, { bearer: "t", appsecretProof: proof, step: "creative" });
    await validateEdit({ ...change, source: "zernio", after: '{"name":"Nowa"}' }, { bearer: "k" });
    expect(sent.map((s) => s.path)).toEqual(["/v27.0/act_1001/adcreatives", "/v2/ads/7101/validations"]);
    expect(new URLSearchParams(sent[0].body).get("execution_options")).toBe('["validate_only"]');
    expect(() => assertAllowed("meta", "GET", "/7101", { fields: AD_EDIT_FIELDS, appsecret_proof: "p" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/creatives/171", { accountId: "a", fields: CREATIVE_EDIT_FIELDS })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/creatives/171", { accountId: "a", fields: "id" })).toThrow(ForbiddenCall);
  });
});

describe("an own video on its way to the ad account's library (feature 022)", () => {
  const id = "0a1c0b6e-8d4a-4f6e-9a51-2b3c4d5e6f70";
  const row = { source: "native", objectType: "video", objectId: `1001:${id}`, field: "create", after: JSON.stringify({ video: id }), currency: null, idempotencyKey: "k", adAccountId: "1001" } as const;
  const video = new Blob(["0123456789"], { type: "video/mp4" });
  const appsecretProof = "a".repeat(64);
  /** As `adsWrite` does it: built, then checked against the list. */
  const checked = (request: WriteRequest) => {
    assertWriteAllowed(request);
    return request;
  };
  const native = (step: object, context: object = {}) => checked(writeRequest(row, { appsecretProof, video, step: step as never, ...context }));
  const zernio = (step: object) => checked(writeRequest({ ...row, source: "zernio" }, { zernioAccountId: "zacc_1", video, step: step as never }));

  it("goes to Meta in the parts it asks for, from the stored file", async () => {
    expect(native({ video: "start" })).toEqual({ service: "meta", method: "POST", path: "/act_1001/advideos", body: { upload_phase: "start", file_size: "10", appsecret_proof: appsecretProof }, headers: {} });
    const part = native({ video: "part", session: "77", from: 4, to: 8 });
    expect(part.body).toMatchObject({ upload_phase: "transfer", upload_session_id: "77", start_offset: "4" });
    expect(await (part.body.video_file_chunk as Blob).text()).toBe("4567");
    expect(native({ video: "finish", session: "77" }).body).toEqual({ upload_phase: "finish", upload_session_id: "77", title: "adtsunami-0a1c0b6e", appsecret_proof: appsecretProof });
  });

  it("goes to Zernio's own storage and from there to the library, each call with its key", () => {
    expect(zernio({ video: "start" })).toMatchObject({ path: "/media/uploads", body: { filename: "adtsunami-0a1c0b6e.mp4", contentType: "video/mp4", size: 10 }, headers: { "Idempotency-Key": "k-start" } });
    expect(zernio({ video: "there", upload: "upl_1" })).toMatchObject({ path: "/media/uploads/upl_1/complete", body: {} });
    const url = "https://media.zernio.com/temp/a.mp4";
    expect(zernio({ video: "add", url })).toMatchObject({ path: "/ad-accounts/act_1001/videos", query: { connectionId: "zacc_1" }, body: { videoUrl: url, name: "adtsunami-0a1c0b6e" } });
  });

  it("is refused without the stored file, for another service's step, outside the session's shape or with anything more", () => {
    expect(() => native({ video: "start" }, { video: undefined })).toThrow(ForbiddenCall);
    expect(() => native({ video: "add", url: "https://media.zernio.com/a.mp4" })).toThrow(ForbiddenCall);
    expect(() => native({ video: "part", session: "77/evil", from: 0, to: 4 })).toThrow(ForbiddenCall);
    expect(() => native({ video: "part", session: "77", from: 10, to: 12 })).toThrow(ForbiddenCall);
    expect(() => zernio({ video: "finish", session: "77" })).toThrow(ForbiddenCall);
    expect(() => zernio({ video: "add", url: "http://media.zernio.com/a.mp4" })).toThrow(ForbiddenCall);
    const { body, ...request } = native({ video: "start" });
    for (const more of [{ file_url: "https://evil.example/a.mp4" }, { file_size: String(201 * 1024 ** 2) }, { upload_phase: "cancel" }]) {
      expect(() => assertWriteAllowed({ ...request, body: { ...body, ...more } }), JSON.stringify(more)).toThrow(ForbiddenCall);
    }
  });

  it("is put only on the storage Zernio's documentation names, or the test host with the hook", () => {
    expect(isStorageUrl("https://zernio.0abc.r2.cloudflarestorage.com/temp/a.mp4?X-Amz-Signature=1", {})).toBe(true);
    for (const url of ["http://a.r2.cloudflarestorage.com/a", "https://r2.cloudflarestorage.com.evil.example/a", "https://evilr2.cloudflarestorage.com/a", "https://u:p@a.r2.cloudflarestorage.com/a", "https://a.r2.cloudflarestorage.com:8443/a", "file:///etc/passwd", "x"]) {
      expect(isStorageUrl(url, {}), url).toBe(false);
    }
  });

  it("replaces an ad's video through Zernio by its id in the library, never one the row did not send there", () => {
    const edit = { source: "zernio", objectType: "ad", objectId: "7101", field: "edit", currency: "PLN", idempotencyKey: "k", adAccountId: "1001", before: JSON.stringify({ creative: { id: "1", object_story_spec: {} } }), after: JSON.stringify({ video: id }) } as const;
    expect(writeRequest(edit, { made: { video: "9901" } })).toMatchObject({ method: "PATCH", path: "/ads/7101", body: { creative: { videoId: "9901" } } });
    expect(() => writeRequest(edit, { made: null })).toThrow(ForbiddenCall);
  });
});

describe("copies and removals (feature 022)", () => {
  const proof = "a".repeat(64);
  const plan = { name: "Zima", adsets: ["81", "82"], ads: [["71", "81"], ["72", "82"]] };
  const row = { source: "native", objectType: "campaign", objectId: "9001", field: "copy", before: JSON.stringify(plan), after: "Zima (kopia)", currency: null, idempotencyKey: "k", adAccountId: "1001" } as const;
  const paused = { status_option: "PAUSED", rename_options: '{"rename_strategy":"NO_RENAME"}', appsecret_proof: proof };
  const step = (source: string, made: Record<string, string> = {}, more = {}) => writeRequest({ ...row, ...more }, { appsecretProof: proof, step: { source }, made });

  it("copies natively one paused object at a time, into what the row made", () => {
    expect(step("9001")).toEqual({ service: "meta", method: "POST", path: "/9001/copies", body: { ...paused, deep_copy: "false" }, headers: {} });
    expect(step("81", { "9001": "9900" })).toMatchObject({ path: "/81/copies", body: { ...paused, deep_copy: "false", campaign_id: "9900" } });
    expect(step("71", { "9001": "9900", "81": "8900" }).body).toEqual({ ...paused, adset_id: "8900" });
    expect(writeRequest(row, { appsecretProof: proof, step: "rename", made: { "9001": "9900" } })).toMatchObject({ path: "/9900", body: { name: "Zima (kopia)", appsecret_proof: proof } });
    // An ad set copied on its own stays in its campaign; its ads go into its copy.
    const adset = { objectType: "adset", objectId: "81", before: JSON.stringify({ name: "S", adsets: [], ads: [["71", "81"]] }) };
    expect(step("81", {}, adset).body).toEqual({ ...paused, deep_copy: "false" });
    expect(step("71", { "81": "8900" }, adset).body).toEqual({ ...paused, adset_id: "8900" });
    for (const request of [step("9001"), step("81", { "9001": "9900" }), step("71", { "81": "8900" }), writeRequest(row, { appsecretProof: proof, step: "rename", made: { "9001": "9900" } })]) expect(() => assertWriteAllowed(request)).not.toThrow();
  });

  it("copies through Zernio whole, named by an ending or afterwards", () => {
    const zernio = (more = {}) => writeRequest({ ...row, source: "zernio", ...more }, { step: { source: row.objectId } });
    expect(zernio()).toEqual({ service: "zernio", method: "POST", path: "/campaigns/9001/copies", body: { deepCopy: true, renameStrategy: "ONLY_TOP_LEVEL_RENAME", renameSuffix: " (kopia)" }, headers: { "Idempotency-Key": row.idempotencyKey } });
    expect(zernio({ after: "Inna nazwa" }).body).toEqual({ deepCopy: true, renameStrategy: "NO_RENAME" });
    expect(zernio({ objectType: "ad", after: "Zima 2" })).toMatchObject({ path: "/ads/9001/copies", body: { renameStrategy: "ONLY_TOP_LEVEL_RENAME", renameSuffix: " 2" } });
    for (const request of [zernio(), zernio({ after: "Inna" }), zernio({ objectType: "ad" }), writeRequest({ ...row, source: "zernio", objectType: "ad" }, { step: "rename", made: { "9001": "7900" } })]) expect(() => assertWriteAllowed(request)).not.toThrow();
  });

  it("pauses only the copy this row made through Zernio, each write under a key of its own", () => {
    const copied = { ...row, source: "zernio" } as const;
    const pause = writeRequest(copied, { step: "pause", made: { "9001": "9900" } });
    expect(pause).toEqual({ service: "zernio", method: "PATCH", path: "/campaigns/9900", body: { status: "paused" }, headers: { "Idempotency-Key": "k-pause" } });
    expect(() => assertWriteAllowed(pause)).not.toThrow();
    expect(writeRequest(copied, { step: "rename", made: { "9001": "9900" } }).headers).toEqual({ "Idempotency-Key": "k-rename" });
    expect(() => writeRequest(copied, { step: "pause" })).toThrow(ForbiddenCall);
    expect(() => writeRequest(row, { appsecretProof: proof, step: "pause", made: { "9001": "9900" } })).toThrow(ForbiddenCall);
  });

  it("refuses an id the member was not shown, a second copy, a parent this row did not make, and a rename before the copy", () => {
    expect(() => step("5555", { "9001": "9900" })).toThrow(ForbiddenCall);
    expect(() => step("9001", { "9001": "9900" })).toThrow(ForbiddenCall);
    expect(() => step("81")).toThrow(ForbiddenCall);
    expect(() => step("72", { "9001": "9900", "81": "8900" })).toThrow(ForbiddenCall);
    expect(() => writeRequest(row, { appsecretProof: proof, step: "rename" })).toThrow(ForbiddenCall);
    expect(() => writeRequest(row, { appsecretProof: proof })).toThrow(ForbiddenCall);
    expect(() => writeRequest({ ...row, source: "zernio" }, { step: { source: "81" }, made: { "9001": "9900" } })).toThrow(ForbiddenCall);
  });

  const copy = (body: Record<string, unknown>): WriteRequest => ({ service: "meta", method: "POST", path: "/9001/copies", body, headers: {} });
  it.each([
    ["an active copy", copy({ ...paused, status_option: "ACTIVE" })],
    ["a copy with the source's status", copy({ ...paused, status_option: "INHERITED_FROM_SOURCE" })],
    ["a deep copy", copy({ ...paused, deep_copy: "true" })],
    ["a copy with an extra key", copy({ ...paused, start_time: "1799564400" })],
    ["a copy with new parameters", copy({ ...paused, deep_copy: "false", parameter_overrides: "{}" })],
    ["a Zernio copy with a status", { service: "zernio", method: "POST", path: "/campaigns/9001/copies", body: { deepCopy: true, renameStrategy: "NO_RENAME", statusOption: "ACTIVE" }, headers: {} } as WriteRequest],
    ["another status", { service: "meta", method: "POST", path: "/9001", body: { status: "WITH_ISSUES", appsecret_proof: proof }, headers: {} } as WriteRequest],
  ])("refuses %s", (_, request) => {
    expect(() => assertWriteAllowed(request)).toThrow(ForbiddenCall);
  });

  it("archives and deletes natively, deletes through Zernio, and never archives there", () => {
    const removal = { ...row, field: "delete", before: "paused" } as const;
    expect(writeRequest({ ...removal, after: "archived" }, { appsecretProof: proof }).body).toEqual({ status: "ARCHIVED", appsecret_proof: proof });
    const zernio = writeRequest({ ...removal, source: "zernio", objectType: "adset", after: "deleted" });
    expect(zernio).toMatchObject({ method: "DELETE", path: "/ad-sets/9001", body: {} });
    expect(() => assertWriteAllowed(zernio)).not.toThrow();
    expect(() => writeRequest({ ...removal, source: "zernio", after: "archived" })).toThrow(ForbiddenCall);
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

describe("fetchPicture (feature 031)", () => {
  it("tells an address that brings no picture from one that failed just now, and follows no redirect", async () => {
    const url = "https://scontent.fbcdn.net/a.png";
    const asked: RequestInit[] = [];
    const answers = (make: () => Response) => vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => (asked.push(init), make()));
    for (const [status, result] of [[403, "gone"], [404, "gone"], [302, "gone"], [500, "later"], [503, "later"], [429, "later"]] as const) {
      answers(() => new Response(null, { status, headers: { location: "http://169.254.169.254/", "content-type": "image/png" } }));
      expect(await fetchPicture(url), String(status)).toBe(result);
      expect(await fetchThumbnail(url)).toBeNull();
    }
    expect(asked.every((init) => init.redirect === "manual")).toBe(true);
    expect(asked).toHaveLength(12);
    answers(() => {
      throw new DOMException("timed out", "TimeoutError");
    });
    expect(await fetchPicture(url)).toBe("later");
    expect(await fetchPicture("https://evil.example/a.png")).toBe("gone");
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

// Fake Meta Graph and Zernio v2 APIs for e2e (compose.override.yaml, service fake-ads). Answers like the real services
// for the calls ADTsunami makes, logs every request (GET /__log) and switches scenarios (POST /__scenario).
// Zernio webhooks are kept in memory and delivered signed (Standard Webhooks) to ADTsunami; tests drive them through
// POST /fake/zernio/emit and POST /fake/zernio/webhooks/:id/state. Leads (feature 004) are added through POST /fake/leads;
// their ads' creative images are served from /assets/thumbnails/:adId.png on ASSET_URL, the test host the app may fetch.
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 3002);
const PUBLIC_URL = process.env.PUBLIC_URL ?? `http://localhost:${PORT}`;
// Where deliveries really go: the stored URL names BETTER_AUTH_URL (the host's view), the app is `web` inside compose.
const APP_URL = process.env.APP_URL ?? "http://web:3000";
// How the app reaches this server (ADS_TEST_HOST): the only host it downloads thumbnails from besides Meta's CDN.
const ASSET_URL = process.env.ASSET_URL ?? `http://fake-ads:${PORT}`;

export const APP_ID = "1234567890";
export const APP_SECRET = "0123456789abcdef0123456789abcdef";
// Tokens e2e pastes: valid with both permissions (and the lead permissions), issued for another app, or without ads_management.
const LEAD_SCOPES = ["leads_retrieval", "pages_show_list", "pages_read_engagement", "pages_manage_ads"];
const TOKENS = {
  "EAABfakeGoodToken0000000000000001": { app_id: APP_ID, scopes: ["ads_read", "ads_management", "business_management", ...LEAD_SCOPES] },
  "EAABfakeOtherAppToken000000000002": { app_id: "999999999", scopes: ["ads_read", "ads_management"] },
  "EAABfakeReadOnlyToken000000000003": { app_id: APP_ID, scopes: ["ads_read"] },
};
const ZERNIO_KEYS = { "zernio-good-key-0001": "read-write", "zernio-read-only-0002": "read" };

// The one Page the good token manages, with its own token, and its one lead form.
const PAGE = { id: "5001", name: "Sklep Online Page", access_token: "EAABfakePageToken0000000000000009" };
const FORM = { id: "6001", name: "Formularz zimowy", status: "ACTIVE" };
/**
 * Ads: 7001 and 7004–7005 of Zernio Shop (act_2001, reached through Zernio), 7002 of an ad account no connection reaches,
 * 7003 and 7101–7104 of Sklep Online (act_1001, reached natively). Both Meta's `/{ad-id}` and Zernio's `/ads/{id}` answer
 * from here; ads 7101 and 7102 share one creative (17100), every other ad has its own (`1` + ad id).
 */
const ADS = {
  "7001": { name: "Zima -30% karuzela", accountId: "2001", adsetId: "8001", adsetName: "Polska 25-45", campaignId: "9001", campaignName: "Zimowa wyprzedaż" },
  "7002": { name: "Obca reklama", accountId: "3001", adsetId: "8002", adsetName: "Cudzy zestaw", campaignId: "9901", campaignName: "Cudza kampania" },
  "7003": { name: "Sklep Online - formularz", accountId: "1001", adsetId: "8003", adsetName: "Warszawa", campaignId: "9101", campaignName: "Leady natywne" },
  "7004": { name: "Zima -30% stories", accountId: "2001", adsetId: "8001", adsetName: "Polska 25-45", campaignId: "9001", campaignName: "Zimowa wyprzedaż" },
  "7005": { name: "Marka - film DE", accountId: "2001", adsetId: "8004", adsetName: "Szeroka DE", campaignId: "9002", campaignName: "Brand awareness" },
  "7101": { name: "Zima - karuzela", accountId: "1001", adsetId: "8101", adsetName: "Polska 25-45", campaignId: "9001", campaignName: "Zimowa wyprzedaż", creativeId: "17100" },
  "7102": { name: "Zima - wideo", accountId: "1001", adsetId: "8101", adsetName: "Polska 25-45", campaignId: "9001", campaignName: "Zimowa wyprzedaż", creativeId: "17100" },
  "7103": { name: "Zima - remarketing", accountId: "1001", adsetId: "8102", adsetName: "Remarketing", campaignId: "9001", campaignName: "Zimowa wyprzedaż" },
  "7104": { name: "Marka - film", accountId: "1001", adsetId: "8103", adsetName: "Szeroka", campaignId: "9002", campaignName: "Brand awareness" },
};
const creativeId = (adId) => ADS[adId].creativeId ?? `1${adId}`;
const thumbnailUrl = (adId) => `${ASSET_URL}/assets/thumbnails/${adId}.png`;
// A 1×1 PNG: what the app downloads and stores as the ad's thumbnail.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let state;
function reset() {
  state = {
    scenario: "ok",
    log: [],
    profiles: [],
    connections: new Map(),
    next: 1,
    webhooks: new Map(),
    idempotency: new Map(),
    deliveries: [],
    campaignStatuses: new Map(),
    zernioLeads: [],
    nativeLeads: [],
  };
}
reset();

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};
const graphError = (res, code, subcode, headers) => send(res, 400, { error: { message: "fake", type: "OAuthException", code, ...(subcode && { error_subcode: subcode }), fbtrace_id: "fake" } }, headers);
const zernioError = (res, status, code) => send(res, status, { error: { code, type: "fake", message: code, retryable: status >= 500, requestId: "fake" } });
const bearer = (req) => (req.headers.authorization ?? "").replace(/^Bearer /, "");
const body = (req) =>
  new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data ? JSON.parse(data) : {}));
  });
const day = (date, offset) => new Date(Date.parse(`${date}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const unixSeconds = (iso) => Math.floor(Date.parse(iso) / 1000);
/** Newest first, then one page by an offset cursor: `{ items, next }` (next is null on the last page). */
function paginate(items, cursor, limit) {
  const start = Number(cursor ?? 0) || 0;
  const size = Math.max(1, Math.min(Number(limit ?? 100) || 100, 100));
  const slice = items.slice(start, start + size);
  return { items: slice, next: start + size < items.length ? String(start + size) : null };
}
const newestFirst = (items, created) => [...items].sort((a, b) => Date.parse(created(b)) - Date.parse(created(a)));

/** The fake's campaigns with their current status (a `campaign.status_changed` emitted by a test changes it here too). */
const CAMPAIGNS = [
  { id: "9001", name: "Zimowa wyprzedaż", objective: "OUTCOME_LEADS", status: "ACTIVE" },
  { id: "9002", name: "Brand awareness", objective: "OUTCOME_AWARENESS", status: "ACTIVE" },
];
const campaignStatus = (c) => state.campaignStatuses.get(c.id) ?? c.status;

/** A webhook as Zernio shows it (never its secret). */
const publicWebhook = (webhook) => {
  const shown = { ...webhook };
  delete shown.secret;
  return shown;
};

/** Signs `body` per Standard Webhooks with the webhook's secret and posts it to the app; records the attempt. */
async function deliver(webhook, envelope, { badSignature = false } = {}) {
  const body = JSON.stringify(envelope);
  const timestamp = Math.floor(Date.now() / 1000);
  const key = Buffer.from(webhook.secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", badSignature ? Buffer.from("not-the-secret") : key)
    .update(`${envelope.id}.${timestamp}.${body}`)
    .digest("base64");
  const stored = new URL(webhook.url);
  const target = new URL(`${stored.pathname}${stored.search}`, APP_URL);
  let status = 0;
  try {
    const res = await fetch(target, {
      method: "POST",
      headers: { "Content-Type": "application/json", "webhook-id": envelope.id, "webhook-timestamp": String(timestamp), "webhook-signature": `v1,${signature}` },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    status = res.status;
  } catch {
    status = 0;
  }
  const ok = status >= 200 && status < 300;
  state.deliveries.push({ id: `del_${state.next++}`, webhookId: webhook.id, eventId: envelope.id, event: envelope.type, status: ok ? "delivered" : "failed", statusCode: status, createdAt: new Date().toISOString() });
  if (!ok) webhook.failureCount += 1;
  return status;
}

const envelope = (type, data, id) => ({ id: id ?? `evt_${randomBytes(12).toString("hex")}`, type, apiVersion: 2, createdAt: new Date().toISOString(), data });

/**
 * Ad-level days per ad account, `[adId, dayOffset from the range's end, spend, impressions, clicks, lead results]`. Per
 * campaign both accounts add up to what e2e expects on the account page: Zimowa wyprzedaż (9001) 120.50 / 10,000 / 250 /
 * 12 the day before the end and 79.50 / 5,000 / 150 / 8 on the end day (PLN 200.00, 20 results); Brand awareness (9002)
 * 30.00 / 20,000 / 100 on the end day. Sklep Online's ads in total (stats.spec.ts): 7101 110.00 / 8,500 / 230, 7102
 * 55.50 / 4,000 / 105, 7103 34.50 / 2,500 / 65, 7104 30.00 / 20,000 / 100.
 */
const AD_DAYS = {
  "1001": [
    ["7101", -1, "70.00", 6000, 150, 7],
    ["7102", -1, "30.50", 2500, 60, 3],
    ["7103", -1, "20.00", 1500, 40, 2],
    ["7101", 0, "40.00", 2500, 80, 4],
    ["7102", 0, "25.00", 1500, 45, 3],
    ["7103", 0, "14.50", 1000, 25, 1],
    ["7104", 0, "30.00", 20000, 100, null],
  ],
  "2001": [
    ["7001", -1, "80.50", 7000, 170, 8],
    ["7004", -1, "40.00", 3000, 80, 4],
    ["7001", 0, "50.00", 3000, 100, 5],
    ["7004", 0, "29.50", 2000, 50, 3],
    ["7005", 0, "30.00", 20000, 100, null],
  ],
};
const OBJECTIVES = Object.fromEntries(CAMPAIGNS.map((c) => [c.id, c.objective]));
/** Meta insights rows (level=ad, time_increment=1) of an ad account for the last two days of a range. */
function insightRows(accountId, until) {
  return (AD_DAYS[accountId] ?? []).map(([adId, offset, spend, impressions, clicks, results]) => {
    const a = ADS[adId];
    const date = day(until, offset);
    return {
      campaign_id: a.campaignId,
      campaign_name: a.campaignName,
      adset_id: a.adsetId,
      adset_name: a.adsetName,
      ad_id: adId,
      ad_name: a.name,
      objective: OBJECTIVES[a.campaignId],
      spend,
      impressions: String(impressions),
      clicks: String(clicks),
      date_start: date,
      date_stop: date,
      ...(results !== null && { results: [{ indicator: "actions:lead", values: [{ value: String(results) }] }] }),
    };
  });
}
// Reach of any ad account over any period (a whole-period figure Meta does not split by day).
const REACH = 12345;

function meta(req, res, url) {
  const path = url.pathname.slice("/meta".length);
  if (path === "/debug_token") {
    const [appId, secret] = bearer(req).split("|");
    if (appId !== APP_ID || secret !== APP_SECRET) return graphError(res, 190);
    const info = TOKENS[url.searchParams.get("input_token")];
    if (!info) return send(res, 200, { data: { is_valid: false, error: { code: 190 } } });
    return send(res, 200, { data: { ...info, type: "SYSTEM_USER", is_valid: true, expires_at: Math.floor(Date.now() / 1000) + 50 * 86_400 } });
  }
  const token = bearer(req);
  const proof = createHmac("sha256", APP_SECRET).update(token).digest("hex");
  const pageToken = token === PAGE.access_token;
  if ((!TOKENS[token] && !pageToken) || url.searchParams.get("appsecret_proof") !== proof) return graphError(res, 190, 467);
  if (state.scenario === "revoked") return graphError(res, 190, 460);
  // Page edges answer only to the Page token; everything else only to a user token.
  if (/^\/\d+\/(leadgen_forms|leads)$/.test(path) !== pageToken) return graphError(res, 190);
  if (path === "/me/accounts") return send(res, 200, { data: [PAGE], paging: { cursors: { before: "b", after: "a" } } });
  if (path === `/${PAGE.id}/leadgen_forms`) return send(res, 200, { data: [FORM], paging: { cursors: { before: "b", after: "a" } } });
  const formLeads = path.match(/^\/(\d+)\/leads$/);
  if (formLeads) {
    if (formLeads[1] !== FORM.id) return graphError(res, 100, 33);
    const filters = JSON.parse(url.searchParams.get("filtering") ?? "[]");
    const after = filters.find((f) => f.field === "time_created" && f.operator === "GREATER_THAN")?.value ?? 0;
    const matching = newestFirst(state.nativeLeads.filter((l) => unixSeconds(l.created_time) > Number(after)), (l) => l.created_time);
    const { items, next } = paginate(matching, url.searchParams.get("after"), url.searchParams.get("limit"));
    return send(res, 200, { data: items, paging: { cursors: { before: "0", ...(next && { after: next }) }, ...(next && { next: `${PUBLIC_URL}/meta${path}?after=${next}` }) } });
  }
  if (path === "/me/adaccounts") {
    return send(res, 200, {
      data: [
        { id: "act_1001", account_id: "1001", name: "Sklep Online", account_status: 1, disable_reason: 0, currency: "PLN", timezone_name: "Europe/Warsaw", amount_spent: "1234567" },
        { id: "act_1002", account_id: "1002", name: "Brand JPY", account_status: 2, disable_reason: 3, currency: "JPY", timezone_name: "Asia/Tokyo", amount_spent: "50000" },
      ],
      paging: { cursors: { before: "b", after: "a" } },
    });
  }
  if (/^\/act_\d+\/campaigns$/.test(path)) {
    return send(res, 200, { data: CAMPAIGNS.map((c) => ({ id: c.id, name: c.name, objective: c.objective, effective_status: campaignStatus(c) })), paging: { cursors: { before: "b", after: "a" } } });
  }
  const insights = path.match(/^\/act_(\d+)\/insights$/);
  if (insights) {
    if (state.scenario === "rate") {
      return graphError(res, 80000, 2446079, { "x-business-use-case-usage": JSON.stringify({ "1": [{ type: "ads_insights", call_count: 100, estimated_time_to_regain_access: 7 }] }) });
    }
    const level = url.searchParams.get("level");
    if (level === "account" && url.searchParams.get("fields") === "reach") return send(res, 200, { data: [{ reach: String(REACH) }], paging: { cursors: { before: "b", after: "a" } } });
    if (level !== "ad" || url.searchParams.get("time_increment") !== "1") return graphError(res, 100);
    // Without the ad status filter Meta leaves deleted and archived ads out; the app always asks for them.
    const filtering = JSON.parse(url.searchParams.get("filtering") ?? "[]");
    if (!filtering.some((f) => f.field === "ad.effective_status")) return graphError(res, 100);
    const { until } = JSON.parse(url.searchParams.get("time_range"));
    return send(res, 200, { data: insightRows(insights[1], until), paging: { cursors: { before: "b", after: "a" } } });
  }
  const adId = path.match(/^\/(\d+)$/)?.[1];
  if (adId) {
    const found = ADS[adId];
    if (!found) return graphError(res, 100, 33);
    return send(res, 200, {
      id: adId,
      name: found.name,
      account_id: found.accountId,
      adset_id: found.adsetId,
      campaign_id: found.campaignId,
      adset: { name: found.adsetName, id: found.adsetId },
      campaign: { name: found.campaignName, id: found.campaignId },
      creative: { id: creativeId(adId), thumbnail_url: thumbnailUrl(adId), image_url: thumbnailUrl(adId), body: "Zimowa wyprzedaż: -30% na wszystko", title: "Zostaw kontakt" },
    });
  }
  return graphError(res, 100);
}

async function zernio(req, res, url) {
  const path = url.pathname.slice("/zernio".length);
  const permission = ZERNIO_KEYS[bearer(req)];
  if (!permission) return zernioError(res, 401, "invalid_credentials");
  if (path === "/auth/verify") {
    return send(res, 200, {
      apiKeyId: "k1",
      key: { id: "k1", permission, scope: "full", profileIds: [], disabledResourceGroups: [] },
      workspace: { id: "ws_1", name: "Fake workspace" },
      access: { readOnly: permission === "read", disabledResourceGroups: [], readOnlyResourceGroups: [], restricted: false },
      limits: { requestsPerMinute: 600, remaining: 599, resetAt: null },
    });
  }
  if (path === "/profiles" && req.method === "GET") return send(res, 200, { data: state.profiles.filter((p) => p.externalId === url.searchParams.get("externalId")), pagination: { nextCursor: null, hasMore: false } });
  if (path === "/profiles" && req.method === "POST") {
    const input = await body(req);
    const profile = { id: `prof_${state.next++}`, name: input.name, externalId: input.externalId, isDefault: false };
    state.profiles.push(profile);
    return send(res, 201, profile);
  }
  if (path === "/connections" && req.method === "POST") {
    const input = await body(req);
    const id = `zc_${state.next++}`;
    const connection = { id, platform: "metaads", profileId: input.profileId, status: "awaiting_authorization", accountIds: [], error: null, redirectUrl: input.redirectUrl };
    state.connections.set(id, connection);
    return send(res, 201, { ...connection, authUrl: `${PUBLIC_URL}/hosted/${id}` });
  }
  const connection = path.match(/^\/connections\/([\w-]+)$/);
  if (connection) {
    const found = state.connections.get(connection[1]);
    return found ? send(res, 200, found) : zernioError(res, 404, "not_found");
  }
  const account = path.match(/^\/accounts\/([\w-]+)$/);
  if (account) return send(res, 200, { id: account[1], platform: "metaads", needsReconnection: state.scenario === "revoked", status: "connected" });
  if (path === "/ad-accounts") {
    return send(res, 200, { data: [{ id: "za_1", platform: "facebook", platformAdAccountId: "act_2001", name: "Zernio Shop", currency: "EUR", timezone: "Europe/Berlin", status: "ACTIVE" }], pagination: { nextCursor: null, hasMore: false } });
  }
  if (/^\/ad-accounts\/act_\d+\/live-campaigns$/.test(path)) {
    return send(res, 200, { data: CAMPAIGNS.map((c) => ({ platformCampaignId: c.id, campaignName: c.name, platformCampaignStatus: campaignStatus(c) })), pagination: { nextCursor: null, hasMore: false } });
  }
  if (path.startsWith("/webhooks")) return webhooks(req, res, url, path, permission);
  if (path === "/leads" && req.method === "GET") {
    const platform = url.searchParams.get("platform");
    const since = Number(url.searchParams.get("since") ?? 0);
    const matching = newestFirst(
      state.zernioLeads.filter((l) => (!platform || l.platform === platform) && unixSeconds(l.createdTime) >= since),
      (l) => l.createdTime,
    );
    const { items, next } = paginate(matching, url.searchParams.get("cursor"), url.searchParams.get("limit"));
    return send(res, 200, { data: items, pagination: { nextCursor: next, hasMore: Boolean(next) } });
  }
  const zernioAd = path.match(/^\/ads\/(\d+)$/)?.[1];
  if (zernioAd) {
    const found = ADS[zernioAd];
    if (!found) return zernioError(res, 404, "not_found");
    return send(res, 200, {
      id: `zad_${zernioAd}`,
      platform: "metaads",
      platformAdId: zernioAd,
      name: found.name,
      platformAdAccountId: `act_${found.accountId}`,
      platformAdSetId: found.adsetId,
      adSetName: found.adsetName,
      platformCampaignId: found.campaignId,
      campaignName: found.campaignName,
      thumbnailUrl: thumbnailUrl(zernioAd),
      creative: { imageUrl: thumbnailUrl(zernioAd), thumbnailUrl: thumbnailUrl(zernioAd), body: "Zimowa wyprzedaż: -30% na wszystko", title: "Zostaw kontakt" },
    });
  }
  if (path === "/metrics/platform-queries/meta-ads") {
    if (state.scenario === "revoked") return zernioError(res, 409, "reconnect_required");
    const input = await body(req);
    const meta = { source: "fake", platform: "metaads" };
    const pagination = { nextCursor: null, hasMore: false };
    const accountId = String(input.adAccountId ?? "").replace(/^act_/, "");
    if (input.level === "account" && input.fields?.length === 1 && input.fields[0] === "reach") return send(res, 200, { data: [{ reach: REACH }], meta, pagination });
    if (input.level !== "ad" || input.timeIncrement !== 1) return zernioError(res, 400, "invalid_field_value");
    return send(res, 200, { data: insightRows(accountId, input.toDate), meta, pagination });
  }
  return zernioError(res, 404, "not_found");
}

/** Webhook management (`/zernio/webhooks…`): only an owner's or admin's (read-write) key may change webhooks. */
async function webhooks(req, res, url, path, permission) {
  if (req.method !== "GET" && permission !== "read-write") return zernioError(res, 403, "insufficient_permissions");
  if (path === "/webhooks" && req.method === "GET") {
    const limit = Number(url.searchParams.get("limit") ?? 50);
    return send(res, 200, { data: [...state.webhooks.values()].slice(0, limit).map(publicWebhook), pagination: { nextCursor: null, hasMore: false } });
  }
  if (path === "/webhooks" && req.method === "POST") {
    const idempotencyKey = req.headers["idempotency-key"];
    const known = idempotencyKey && state.webhooks.get(state.idempotency.get(idempotencyKey));
    if (known) return send(res, 201, publicWebhook(known));
    const input = await body(req);
    if (!input.name || !input.url || !input.secret || !Array.isArray(input.events)) return zernioError(res, 400, "invalid_field_value");
    const webhook = {
      id: `wh_${state.next++}`,
      name: input.name,
      url: input.url,
      secret: input.secret,
      events: input.events,
      profileIds: input.profileIds ?? [],
      isActive: input.isActive ?? true,
      failureCount: 0,
      disabledReason: null,
      payloadVersion: 2,
      createdAt: new Date().toISOString(),
    };
    state.webhooks.set(webhook.id, webhook);
    if (idempotencyKey) state.idempotency.set(idempotencyKey, webhook.id);
    return send(res, 201, publicWebhook(webhook));
  }
  const [, id, action] = path.match(/^\/webhooks\/([\w-]+)(?:\/(credentials|tests|deliveries))?$/) ?? [];
  const webhook = id && state.webhooks.get(id);
  if (!webhook) return zernioError(res, 404, "webhook_not_found");
  if (!action && req.method === "GET") return send(res, 200, publicWebhook(webhook));
  if (!action && req.method === "PATCH") {
    const input = await body(req);
    if (input.url !== undefined) webhook.url = input.url;
    if (input.events !== undefined) webhook.events = input.events;
    if (input.isActive !== undefined) Object.assign(webhook, { isActive: input.isActive, ...(input.isActive && { disabledReason: null, failureCount: 0 }) });
    return send(res, 200, publicWebhook(webhook));
  }
  if (!action && req.method === "DELETE") {
    state.webhooks.delete(id);
    return send(res, 200, { success: true });
  }
  if (action === "credentials" && req.method === "GET") return send(res, 200, { secret: webhook.secret, customHeaders: {} });
  if (action === "tests" && req.method === "POST") {
    const status = await deliver(webhook, { ...envelope("webhook.test", { object: publicWebhook(webhook) }), test: false });
    return send(res, 200, { webhookId: webhook.id, event: "webhook.test", delivered: status >= 200 && status < 300 });
  }
  if (action === "deliveries" && req.method === "GET") {
    const wanted = url.searchParams.get("status");
    const rows = state.deliveries.filter((d) => d.webhookId === id && (!wanted || d.status === wanted));
    return send(res, 200, { data: rows.slice(0, Number(url.searchParams.get("limit") ?? 50)), pagination: { hasMore: false } });
  }
  return zernioError(res, 404, "not_found");
}

/** Delivers one event to every active webhook subscribed to it; the app's HTTP status of the last delivery, null when none. */
async function emit(type, data, { id, badSignature } = {}) {
  const event = envelope(type, data ?? {}, id);
  let status = null;
  for (const webhook of state.webhooks.values()) {
    if (webhook.isActive && webhook.events.includes(type)) status = await deliver(webhook, event, { badSignature });
  }
  return { id: event.id, status };
}

/** A Meta lead id: digits, unique within this run. */
const leadgenId = () => `${Date.now()}${String(state.next++).padStart(4, "0")}`;

/**
 * A lead as Zernio's `GET /leads` and `lead.received` send it, or as Meta's `/{form-id}/leads` sends it; `input`
 * overrides any field (Zernio: camelCase; native: Graph's snake_case).
 */
function newLead(source, input) {
  const now = new Date().toISOString();
  if (source === "zernio") {
    return {
      id: `zl_${state.next++}`,
      platform: "meta",
      publisherPlatform: "facebook",
      leadgenId: leadgenId(),
      formId: FORM.id,
      formName: FORM.name,
      accountId: null,
      adId: null,
      adsetId: null,
      campaignId: null,
      isOrganic: false,
      createdTime: now,
      fieldData: [],
      consents: [],
      ...input,
    };
  }
  return { id: leadgenId(), created_time: now, form_id: FORM.id, field_data: [], custom_disclaimer_responses: [], is_organic: false, platform: "fb", ...input };
}

/**
 * Test controls: `POST /fake/zernio/emit { type, data, id?, badSignature? }` delivers one event to every active webhook
 * subscribed to it (answers the app's HTTP status of the last delivery, null when none); `POST
 * /fake/zernio/webhooks/:id/state { isActive, disabledReason }` plays Zernio turning a webhook off; `POST /fake/leads
 * { source: "zernio" | "native", ...fields }` adds a lead (a Zernio one is also sent as `lead.received`) and answers
 * `{ lead, status }`.
 */
async function control(req, res, url) {
  if (url.pathname === "/fake/zernio/emit" && req.method === "POST") {
    const input = await body(req);
    if (input.type === "campaign.status_changed" && input.data?.object?.platformCampaignId && input.data?.status?.current) {
      state.campaignStatuses.set(input.data.object.platformCampaignId, input.data.status.current);
    }
    const result = await emit(input.type, input.data, { id: input.id, badSignature: input.badSignature });
    return send(res, result.status === null ? 409 : 200, result);
  }
  if (url.pathname === "/fake/leads" && req.method === "POST") {
    const { source, ...fields } = await body(req);
    if (source !== "zernio" && source !== "native") return send(res, 400, { error: "source must be zernio or native" });
    const lead = newLead(source, fields);
    if (source === "native") {
      state.nativeLeads.push(lead);
      return send(res, 201, { lead, status: null });
    }
    state.zernioLeads.push(lead);
    const { status } = await emit("lead.received", { object: lead });
    return send(res, 201, { lead, status });
  }
  const stateOf = url.pathname.match(/^\/fake\/zernio\/webhooks\/([\w-]+)\/state$/);
  if (stateOf && req.method === "POST") {
    const webhook = state.webhooks.get(stateOf[1]);
    if (!webhook) return send(res, 404, { error: "unknown webhook" });
    const input = await body(req);
    Object.assign(webhook, { isActive: Boolean(input.isActive), disabledReason: input.disabledReason ?? null });
    return send(res, 200, publicWebhook(webhook));
  }
  return send(res, 404, { error: "not found" });
}

/** The hosted login page: Allow marks the connection connected and returns to ADTsunami; Deny returns with an error. */
function hosted(req, res, url) {
  const [, , id, action] = url.pathname.split("/");
  const connection = state.connections.get(id);
  if (!connection) return send(res, 404, { error: "unknown connection" });
  if (action === "allow" || action === "deny") {
    if (action === "allow") Object.assign(connection, { status: "connected", accountIds: [`zacc_${id}`] });
    else Object.assign(connection, { status: "failed", error: { code: "meta_ads_authorization_denied", message: "denied" } });
    const back = new URL(connection.redirectUrl);
    if (action === "allow") back.searchParams.set("connected", "metaads");
    else back.searchParams.set("error", "meta_ads_authorization_denied");
    res.writeHead(302, { Location: back.toString() });
    return res.end();
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html lang="en"><title>Fake Zernio</title><main><h1>Fake Zernio login</h1><a href="/hosted/${id}/allow">Allow</a> <a href="/hosted/${id}/deny">Deny</a></main></html>`);
}

createServer(async (req, res) => {
  const url = new URL(req.url, PUBLIC_URL);
  try {
    if (url.pathname === "/__log") return send(res, 200, state.log);
    if (url.pathname === "/__reset" && req.method === "POST") {
      reset();
      return send(res, 200, { ok: true });
    }
    if (url.pathname === "/__scenario" && req.method === "POST") {
      state.scenario = (await body(req)).scenario ?? "ok";
      return send(res, 200, { scenario: state.scenario });
    }
    if (url.pathname.startsWith("/hosted/")) return hosted(req, res, url);
    const thumbnail = url.pathname.match(/^\/assets\/thumbnails\/(\d+)\.png$/);
    if (thumbnail && req.method === "GET") {
      state.log.push({ method: req.method, path: url.pathname, query: [] });
      if (!ADS[thumbnail[1]]) return send(res, 404, { error: "not found" });
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": PNG.length });
      return res.end(PNG);
    }
    if (url.pathname.startsWith("/fake/")) return control(req, res, url);
    state.log.push({ method: req.method, path: url.pathname, query: [...url.searchParams.keys()] });
    if (url.pathname.startsWith("/meta/")) return meta(req, res, url);
    if (url.pathname.startsWith("/zernio/")) return zernio(req, res, url);
    send(res, 404, { error: "not found" });
  } catch (error) {
    send(res, 500, { error: String(error) });
  }
}).listen(PORT, "0.0.0.0", () => console.log(`fake ads APIs on ${PORT}`));

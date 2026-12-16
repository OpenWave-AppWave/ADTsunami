// Fake Meta Graph and Zernio v2 APIs for e2e (compose.override.yaml, service fake-ads). Answers like the real services
// for the calls ADTsunami makes, logs every request (GET /__log) and switches scenarios (POST /__scenario).
// Zernio webhooks are kept in memory and delivered signed (Standard Webhooks) to ADTsunami; tests drive them through
// POST /fake/zernio/emit and POST /fake/zernio/webhooks/:id/state.
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 3002);
const PUBLIC_URL = process.env.PUBLIC_URL ?? `http://localhost:${PORT}`;
// Where deliveries really go: the stored URL names BETTER_AUTH_URL (the host's view), the app is `web` inside compose.
const APP_URL = process.env.APP_URL ?? "http://web:3000";

export const APP_ID = "1234567890";
export const APP_SECRET = "0123456789abcdef0123456789abcdef";
// Tokens e2e pastes: valid with both permissions, issued for another app, or without ads_management.
const TOKENS = {
  "EAABfakeGoodToken0000000000000001": { app_id: APP_ID, scopes: ["ads_read", "ads_management", "business_management"] },
  "EAABfakeOtherAppToken000000000002": { app_id: "999999999", scopes: ["ads_read", "ads_management"] },
  "EAABfakeReadOnlyToken000000000003": { app_id: APP_ID, scopes: ["ads_read"] },
};
const ZERNIO_KEYS = { "zernio-good-key-0001": "read-write", "zernio-read-only-0002": "read" };

let state;
function reset() {
  state = { scenario: "ok", log: [], profiles: [], connections: new Map(), next: 1, webhooks: new Map(), idempotency: new Map(), deliveries: [], campaignStatuses: new Map() };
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

/** Meta insights rows for the last two days of a range: what e2e expects to see. */
function insightRows(until) {
  return [
    { campaign_id: "9001", campaign_name: "Zimowa wyprzedaż", objective: "OUTCOME_LEADS", spend: "120.50", impressions: "10000", clicks: "250", date_start: day(until, -1), date_stop: day(until, -1), results: [{ indicator: "actions:lead", values: [{ value: "12" }] }] },
    { campaign_id: "9001", campaign_name: "Zimowa wyprzedaż", objective: "OUTCOME_LEADS", spend: "79.50", impressions: "5000", clicks: "150", date_start: until, date_stop: until, results: [{ indicator: "actions:lead", values: [{ value: "8" }] }] },
    { campaign_id: "9002", campaign_name: "Brand awareness", objective: "OUTCOME_AWARENESS", spend: "30.00", impressions: "20000", clicks: "100", date_start: until, date_stop: until },
  ];
}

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
  if (!TOKENS[token] || url.searchParams.get("appsecret_proof") !== proof) return graphError(res, 190, 467);
  if (state.scenario === "revoked") return graphError(res, 190, 460);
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
  if (/^\/act_\d+\/insights$/.test(path)) {
    if (state.scenario === "rate") {
      return graphError(res, 80000, 2446079, { "x-business-use-case-usage": JSON.stringify({ "1": [{ type: "ads_insights", call_count: 100, estimated_time_to_regain_access: 7 }] }) });
    }
    const { until } = JSON.parse(url.searchParams.get("time_range"));
    return send(res, 200, { data: insightRows(until), paging: { cursors: { before: "b", after: "a" } } });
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
  if (path === "/metrics/platform-queries/meta-ads") {
    if (state.scenario === "revoked") return zernioError(res, 409, "reconnect_required");
    const input = await body(req);
    return send(res, 200, { data: insightRows(input.toDate), meta: { source: "fake", platform: "metaads" }, pagination: { nextCursor: null, hasMore: false } });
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

/**
 * Test controls: `POST /fake/zernio/emit { type, data, id?, badSignature? }` delivers one event to every active webhook
 * subscribed to it (answers the app's HTTP status of the last delivery, null when none); `POST
 * /fake/zernio/webhooks/:id/state { isActive, disabledReason }` plays Zernio turning a webhook off.
 */
async function control(req, res, url) {
  if (url.pathname === "/fake/zernio/emit" && req.method === "POST") {
    const input = await body(req);
    const event = envelope(input.type, input.data ?? {}, input.id);
    if (input.type === "campaign.status_changed" && input.data?.object?.platformCampaignId && input.data?.status?.current) {
      state.campaignStatuses.set(input.data.object.platformCampaignId, input.data.status.current);
    }
    let status = null;
    for (const webhook of state.webhooks.values()) {
      if (webhook.isActive && webhook.events.includes(input.type)) status = await deliver(webhook, event, { badSignature: input.badSignature });
    }
    return send(res, status === null ? 409 : 200, { id: event.id, status });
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
    if (url.pathname.startsWith("/fake/")) return control(req, res, url);
    state.log.push({ method: req.method, path: url.pathname, query: [...url.searchParams.keys()] });
    if (url.pathname.startsWith("/meta/")) return meta(req, res, url);
    if (url.pathname.startsWith("/zernio/")) return zernio(req, res, url);
    send(res, 404, { error: "not found" });
  } catch (error) {
    send(res, 500, { error: String(error) });
  }
}).listen(PORT, "0.0.0.0", () => console.log(`fake ads APIs on ${PORT}`));

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, gt, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, adAccount, appSetting, metaConnection, user, zernioConnect, type ZernioMode } from "@/db/schema";
import { applyListing } from "@/lib/ad-accounts";
import type { AdAccountInfo, ProviderError } from "@/lib/ads-types";
import { db } from "@/lib/db";
import { checkLeadPagesSoon } from "@/lib/lead-cursors";
import * as graph from "@/lib/meta-graph";
import type { NativeCredentials } from "@/lib/meta-graph";
import { queueNotification } from "@/lib/notifications";
import { decryptSecret, encryptSecret, readable } from "@/lib/secrets";
import { actorIsActive, type Allowed, isUniqueViolation, type Result, type SignedIn, stillSignedIn, type Tx } from "@/lib/team";
import * as zernio from "@/lib/zernio";

// FR-019: members are warned a week before a native token expires.
export const EXPIRY_WARNING_MS = 7 * 24 * 60 * 60_000;
const REQUIRED_SCOPES = ["ads_read"];
// Feature 014: pausing campaigns and changing budgets needs this too; without it the connection only reads.
const WRITE_SCOPE = "ads_management";
// FR-012: native leads need these too; without them ads keep working and leads stay off for the connection.
export const LEAD_SCOPES = ["leads_retrieval", "pages_show_list", "pages_read_engagement", "pages_manage_ads"];
const secretAad = (connectionId: string) => `meta_connection:${connectionId}:secret`;
const last4 = (value: string) => value.slice(-4);

export const APP_ID = /^\d{5,32}$/;
export const APP_SECRET = /^[0-9a-f]{32}$/;
export const ACCESS_TOKEN = /^\S{20,1000}$/;
export const ZERNIO_KEY = /^\S{8,500}$/;

/** A provider error as a code members see while saving (errors.<code>). */
function saveError(error: ProviderError, service: "meta" | "zernio"): string {
  if (error.kind === "rate_limited") return "rate_limited";
  if (error.kind === "transient") return `${service}_unavailable`;
  if (error.kind === "auth") return service === "meta" ? "meta_refused" : error.code;
  return error.code.startsWith("zernio_") ? error.code : `${service}_refused`;
}

/** The stored app secret and token of a native connection (server only). */
export function nativeCredentials(row: { id: string; appId: string | null; secret: string | null }): NativeCredentials {
  if (!row.appId || !row.secret) throw new Error("native connection without credentials");
  const { appSecret, token } = z.object({ appSecret: z.string(), token: z.string() }).parse(JSON.parse(decryptSecret(row.secret, secretAad(row.id))));
  return { appId: row.appId, appSecret, token };
}

/** What the panel shows about every connection; never a secret. */
export async function connectionStatus() {
  return db
    .select({
      id: metaConnection.id,
      kind: metaConnection.kind,
      label: metaConnection.label,
      status: metaConnection.status,
      problem: metaConnection.problem,
      appId: metaConnection.appId,
      secretLast4: metaConnection.secretLast4,
      tokenExpiresAt: metaConnection.tokenExpiresAt,
      expiresSoon: sql<boolean>`coalesce(${metaConnection.tokenExpiresAt} < now() + ${EXPIRY_WARNING_MS} * interval '1 millisecond', false)`,
      updatedAt: metaConnection.updatedAt,
      updatedBy: user.name,
      leadScopesOk: metaConnection.leadScopesOk,
      canWrite: metaConnection.canWrite,
      zernioMode: metaConnection.zernioMode,
      leadPages: metaConnection.leadPages,
      accounts: sql<number>`(select count(*)::int from ad_account_reach where "ad_account_reach"."connection_id" = "meta_connection"."id")`,
      tracked: sql<number>`(select count(*)::int from ad_account where ad_account.connection_id = "meta_connection"."id" and ad_account.tracked)`,
    })
    .from(metaConnection)
    .leftJoin(user, eq(user.id, metaConnection.updatedById))
    .orderBy(metaConnection.createdAt);
}

type NativeDeps = { debug?: typeof graph.debugToken; list?: typeof graph.listAdAccounts };

/**
 * Checks the app and token with Meta, then saves the native connection and its ad accounts. Empty secret or token
 * keep the stored ones, but only for the same app id: a stored secret only ever goes to the app it was saved for.
 */
export async function saveNativeConnection(input: { appId: string; appSecret: string; token: string }, by: SignedIn, deps: NativeDeps = {}): Promise<Result<{ accounts: number }>> {
  const [existing] = await db.select({ id: metaConnection.id, appId: metaConnection.appId, secret: metaConnection.secret, secretVersion: metaConnection.secretVersion }).from(metaConnection).where(eq(metaConnection.kind, "native"));
  const stored = existing && existing.appId === input.appId ? nativeCredentials(existing) : null;
  const credentials = { appId: input.appId, appSecret: input.appSecret || stored?.appSecret || "", token: input.token || stored?.token || "" };
  if (!credentials.appSecret || !credentials.token) return { ok: false, error: "meta_secret_required" };
  const usesStored = !input.appSecret || !input.token;

  const info = await (deps.debug ?? graph.debugToken)(credentials);
  if (!info.ok) return { ok: false, error: info.error.kind === "auth" || info.error.kind === "invalid" ? "meta_app_refused" : saveError(info.error, "meta") };
  if (!info.value.valid) return { ok: false, error: "token_invalid" };
  if (info.value.appId !== input.appId) return { ok: false, error: "token_wrong_app" };
  if (!REQUIRED_SCOPES.every((s) => info.value.scopes.includes(s))) return { ok: false, error: "permission_missing" };
  const listing = await (deps.list ?? graph.listAdAccounts)(credentials);
  if (!listing.ok) return { ok: false, error: saveError(listing.error, "meta") };

  try {
    const refused = await db.transaction(async (tx) => {
      if (!(await stillSignedIn(tx, by.id, by.sessionId))) return "unauthorized";
      const now = new Date();
      // Locked and reused: the secret is sealed with the row id it will be read back with.
      const [row] = await tx.select({ id: metaConnection.id, secretVersion: metaConnection.secretVersion }).from(metaConnection).where(eq(metaConnection.kind, "native")).for("update");
      // The stored credentials were removed or replaced while Meta answered: they must not come back.
      if (usesStored && (row?.id !== existing?.id || row?.secretVersion !== existing?.secretVersion)) return "conflict";
      const id = row?.id ?? randomUUID();
      const values = {
        appId: input.appId,
        label: `Meta app ${input.appId}`,
        secret: encryptSecret(JSON.stringify({ appSecret: credentials.appSecret, token: credentials.token }), secretAad(id)),
        secretLast4: last4(credentials.token),
        tokenExpiresAt: info.value.expiresAt,
        leadScopesOk: LEAD_SCOPES.every((s) => info.value.scopes.includes(s)),
        canWrite: info.value.scopes.includes(WRITE_SCOPE),
        status: "ok" as const,
        problem: null,
        waitUntil: null,
        updatedById: by.id,
        updatedAt: now,
      };
      if (row) await tx.update(metaConnection).set({ ...values, secretVersion: sql`${metaConnection.secretVersion} + 1` }).where(eq(metaConnection.id, id));
      else await tx.insert(metaConnection).values({ id, kind: "native", ...values, createdById: by.id, createdAt: now });
      await applyListing(tx, id, listing.value, now);
      await tx.insert(accountEvent).values({ type: "meta_connection_saved", actorId: by.id, detail: `${values.label} · …${values.secretLast4}` });
      return null;
    });
    if (refused) return { ok: false, error: refused };
  } catch (error) {
    // Two members saving the first native connection at the same moment: one wins.
    if (isUniqueViolation(error)) return { ok: false, error: "conflict" };
    throw error;
  }
  return { ok: true, accounts: listing.value.length };
}

/**
 * Deletes a connection and its credentials at once; its accounts keep their results, marked disconnected. A Zernio
 * login is then disconnected at Zernio too (best effort), so the next login on its profile cannot silently reuse it.
 */
export async function removeConnection(connectionId: string, memberId: string, deps: { revoke?: typeof zernio.deleteAccount } = {}): Promise<Result> {
  const removed = await db.transaction(async (tx) => {
    const [row] = await tx.select({ label: metaConnection.label, zernioAccountId: metaConnection.zernioAccountId }).from(metaConnection).where(eq(metaConnection.id, connectionId)).for("update");
    if (!row) return null;
    await tx.update(adAccount).set({ access: "disconnected", connectionId: null, lastSyncError: null, updatedAt: new Date() }).where(eq(adAccount.connectionId, connectionId));
    await tx.delete(metaConnection).where(eq(metaConnection.id, connectionId));
    await tx.insert(accountEvent).values({ type: "meta_connection_removed", actorId: memberId, detail: row.label });
    return row;
  });
  if (!removed) return { ok: false, error: "not_found" };
  if (removed.zernioAccountId) {
    try {
      const setting = await zernioSetting();
      const revoked = setting && (await (deps.revoke ?? zernio.deleteAccount)(setting.key, removed.zernioAccountId, REVOKE_TIMEOUT_MS));
      if (revoked && !revoked.ok) console.warn(`zernio login not revoked: ${revoked.error.kind} ${"code" in revoked.error ? revoked.error.code : ""}`);
    } catch (error) {
      // An unreadable key (decryption) or a refused call: the removal itself stands. Codes only.
      console.warn(`zernio login not revoked: ${error instanceof Error ? error.name : "error"}`);
    }
  }
  return { ok: true };
}

/**
 * Marks a working connection "needs reconnect" inside `tx`, unless its credentials changed since `version` was loaded
 * (a newer token). Only the first report of the transition gets a row back, so members are emailed once.
 */
export async function breakConnection(tx: Tx, connectionId: string, code: string, version?: number) {
  const [broken] = await tx
    .update(metaConnection)
    .set({ status: "needs_reconnect", problem: code, updatedAt: new Date() })
    .where(and(eq(metaConnection.id, connectionId), version === undefined ? undefined : eq(metaConnection.secretVersion, version), eq(metaConnection.status, "ok")))
    .returning({ label: metaConnection.label });
  if (!broken) return false;
  await tx.insert(accountEvent).values({ type: "meta_connection_broken", detail: `${broken.label} · ${code}` });
  await queueNotification(tx, "connection_broken", connectionId, code);
  return true;
}

export async function markBroken(connectionId: string, version: number, code: string) {
  await db.transaction((tx) => breakConnection(tx, connectionId, code, version));
}

// ---- Zernio

// profileId: the deployment's first profile; profiles: the ones made for further logins (one Meta Ads login per profile).
const zernioStored = z.object({ key: z.string(), last4: z.string(), workspaceId: z.string(), profileId: z.string(), profiles: z.array(z.string()).default([]) });
type ZernioSetting = z.infer<typeof zernioStored>;
const ZERNIO_AAD = "app_setting:zernio:key";

/** The team's Zernio key (decrypted) with its workspace and profile, or null. Server only. */
export async function zernioSetting(tx: Tx | typeof db = db, lock = false): Promise<ZernioSetting | null> {
  const query = tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "zernio"));
  const [row] = lock ? await query.for("share") : await query;
  if (!row) return null;
  const stored = zernioStored.parse(JSON.parse(row.value));
  return { ...stored, key: decryptSecret(stored.key, ZERNIO_AAD) };
}

/** What the panel shows about the Zernio key. */
export async function zernioStatus() {
  const [row] = await db
    .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(eq(appSetting.name, "zernio"));
  if (!row) return null;
  const { last4, key } = zernioStored.parse(JSON.parse(row.value));
  return { last4, readable: readable(key, ZERNIO_AAD), updatedAt: row.updatedAt, updatedBy: row.updatedBy };
}

/** This deployment's id (names its Zernio profile); generated once and kept when the Zernio key changes. */
export async function deploymentId(): Promise<string> {
  await db.insert(appSetting).values({ name: "deployment_id", value: randomUUID() }).onConflictDoNothing();
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "deployment_id"));
  return row.value;
}

async function breakZernioConnections(tx: Tx, code: string) {
  const broken = await tx
    .update(metaConnection)
    .set({ status: "needs_reconnect", problem: code, updatedAt: new Date() })
    .where(and(eq(metaConnection.kind, "zernio"), eq(metaConnection.status, "ok")))
    .returning({ id: metaConnection.id, label: metaConnection.label });
  if (!broken.length) return;
  await tx.insert(accountEvent).values(broken.map((b) => ({ type: "meta_connection_broken" as const, detail: `${b.label} · ${code}` })));
  for (const b of broken) await queueNotification(tx, "connection_broken", b.id, code);
}

type ZernioDeps = { verify?: typeof zernio.verifyKey; profile?: typeof zernio.ensureProfile };

/** Checks the key (read-write, ads allowed, our profile in scope) and saves it; another workspace breaks old connections. */
export async function saveZernioKey(key: string, by: SignedIn, deps: ZernioDeps = {}): Promise<Result> {
  const info = await (deps.verify ?? zernio.verifyKey)(key);
  if (!info.ok) return { ok: false, error: saveError(info.error, "zernio") };
  const early = zernio.keyProblem(info.value);
  if (early) return { ok: false, error: early };
  const profile = await (deps.profile ?? zernio.ensureProfile)(key, await deploymentId());
  if (!profile.ok) return { ok: false, error: saveError(profile.error, "zernio") };
  const scoped = zernio.keyProblem(info.value, profile.value);
  if (scoped) return { ok: false, error: scoped };

  return db.transaction(async (tx): Promise<Result> => {
    if (!(await stillSignedIn(tx, by.id, by.sessionId))) return { ok: false, error: "unauthorized" };
    const [previous] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "zernio")).for("update");
    const before = previous ? zernioStored.parse(JSON.parse(previous.value)) : null;
    const sameWorkspace = before?.workspaceId === info.value.workspaceId;
    if (before && !sameWorkspace) await breakZernioConnections(tx, "workspace_changed");
    // Profiles made for further logins stay with their workspace.
    const profiles = sameWorkspace ? before.profiles : [];
    const value = JSON.stringify({ key: encryptSecret(key, ZERNIO_AAD), last4: last4(key), workspaceId: info.value.workspaceId, profileId: profile.value, profiles } satisfies ZernioSetting);
    const row = { value, updatedById: by.id, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: "zernio", ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "zernio_key_saved", actorId: by.id, detail: `…${last4(key)}` });
    return { ok: true };
  });
}

export async function removeZernioKey(memberId: string): Promise<Result> {
  return db.transaction(async (tx) => {
    const [removed] = await tx.delete(appSetting).where(eq(appSetting.name, "zernio")).returning({ value: appSetting.value });
    if (!removed) return { ok: false, error: "not_found" };
    // One set up while the key was being removed.
    await tx.delete(appSetting).where(eq(appSetting.name, "zernio_webhook"));
    await breakZernioConnections(tx, "zernio_key_removed");
    await tx.insert(accountEvent).values({ type: "zernio_key_removed", actorId: memberId, detail: `…${zernioStored.parse(JSON.parse(removed.value)).last4}` });
    return { ok: true };
  });
}

const stateHash = (state: string) => createHash("sha256").update(state).digest("hex");
export const CONNECT_COOKIE = "adt_zernio_connect";
const COOKIE_AAD = "zernio_connect:cookie";
const LOGIN_TTL_MS = 3 * 60 * 60_000;
// A profile is held for a login while Zernio is asked for it; a crash in between frees it this soon.
const RESERVE_MS = 2 * 60_000;
const REVOKE_TIMEOUT_MS = 10_000;
// Serialises the choice of a free profile with the row that takes it, so two members never share a profile.
const PROFILE_LOCK = sql`select pg_advisory_xact_lock(hashtext('zernio_profile'))`;

class NotAllowed extends Error {}

/** The browser half of a pending Zernio login: the state, sealed so it cannot be read or made up. */
export const sealState = (state: string) => encryptSecret(state, COOKIE_AAD);

/** Every Zernio profile of this deployment: the webhook covers all of them. */
export const zernioProfiles = (setting: ZernioSetting) => [setting.profileId, ...setting.profiles];

type ConnectDeps = { create?: typeof zernio.createConnection; profile?: typeof zernio.createProfile } & FinishDeps;

/**
 * Reserves the profile a login goes to with its pending row (no Zernio connection id yet): a reconnect keeps its
 * connection's profile and mode; otherwise the first profile of this deployment that holds no connection and no login
 * in progress, or a new one (Zernio holds one Meta Ads login per profile). The choice and the row are one locked
 * transaction. A new profile is remembered with its reservation, so a failed login leaves it for the next one.
 */
async function reserveLogin(setting: ZernioSetting, hash: string, memberId: string, request: { mode: ZernioMode; connectionId?: string }, deps: ConnectDeps, allowed: Allowed): Promise<Result<{ profileId: string; mode: ZernioMode; created: boolean }>> {
  const reserve = async (tx: Tx, profileId: string, mode: ZernioMode) => {
    if (!(await allowed(tx))) throw new NotAllowed();
    await tx.insert(zernioConnect).values({ stateHash: hash, memberId, zernioConnectionId: "", profileId, mode, expiresAt: new Date(Date.now() + RESERVE_MS) });
  };
  if (request.connectionId) {
    const [row] = await db
      .select({ profileId: metaConnection.zernioProfileId, mode: metaConnection.zernioMode })
      .from(metaConnection)
      .where(and(eq(metaConnection.id, request.connectionId), eq(metaConnection.kind, "zernio")));
    if (!row) return { ok: false, error: "not_found" };
    const target = { profileId: row.profileId ?? setting.profileId, mode: row.mode ?? "business", created: false };
    await db.transaction((tx) => reserve(tx, target.profileId, target.mode));
    return { ok: true, ...target };
  }
  const free = await db.transaction(async (tx) => {
    await tx.execute(PROFILE_LOCK);
    const [used, waiting] = await Promise.all([
      tx.select({ id: metaConnection.zernioProfileId }).from(metaConnection).where(eq(metaConnection.kind, "zernio")),
      tx.select({ id: zernioConnect.profileId }).from(zernioConnect).where(gt(zernioConnect.expiresAt, new Date())),
    ]);
    const taken = new Set([...used, ...waiting].map((r) => r.id || setting.profileId));
    const id = zernioProfiles(setting).find((p) => !taken.has(p));
    if (id) await reserve(tx, id, request.mode);
    return id;
  });
  if (free) return { ok: true, profileId: free, mode: request.mode, created: false };
  const created = await (deps.profile ?? zernio.createProfile)(setting.key, await deploymentId(), randomBytes(4).toString("hex"));
  if (!created.ok) return { ok: false, error: saveError(created.error, "zernio") };
  // A new profile is ours alone: nobody else can pick it before it is in the setting.
  await db.transaction(async (tx) => {
    await reserve(tx, created.value, request.mode);
    const [row] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "zernio")).for("update");
    if (!row) return;
    const stored = zernioStored.parse(JSON.parse(row.value));
    if (stored.workspaceId !== setting.workspaceId) return;
    await tx.update(appSetting).set({ value: JSON.stringify({ ...stored, profiles: [...stored.profiles, created.value] }) }).where(eq(appSetting.name, "zernio"));
  });
  return { ok: true, profileId: created.value, mode: request.mode, created: true };
}

/**
 * Starts Zernio's hosted Meta login: business (a business portfolio) or personal (ad accounts of a person), or a
 * reconnect of one connection on its own profile. The state is kept on the server (3 h, one use) and in the member's
 * browser. `profileCreated` tells the caller to widen the webhook to the new profile.
 */
export async function startZernioConnect(
  memberId: string,
  request: { mode: ZernioMode; connectionId?: string },
  deps: ConnectDeps = {},
  allowed: Allowed = (tx) => actorIsActive(tx, memberId),
): Promise<Result<{ state: string; url: string; profileCreated: boolean }>> {
  const setting = await zernioSetting();
  if (!setting) return { ok: false, error: "zernio_not_configured" };
  const state = randomBytes(24).toString("base64url");
  const hash = stateHash(state);
  const target = await reserveLogin(setting, hash, memberId, request, deps, allowed).catch((error) => {
    if (error instanceof NotAllowed) return { ok: false as const, error: "unauthorized" };
    throw error;
  });
  if (!target.ok) return target;
  const { mode } = target;
  const redirectUrl = new URL(`/api/zernio/callback?state=${state}`, process.env.BETTER_AUTH_URL).toString();
  const started = await (deps.create ?? zernio.createConnection)(setting.key, target.profileId, redirectUrl, mode);
  // Connected at once means Zernio reused a login the profile still holds: right for a reconnect, never for a new
  // login (it would bring back a removed one, with its mode unknown).
  if (!started.ok || (!started.value.authUrl && !request.connectionId)) {
    await db.delete(zernioConnect).where(eq(zernioConnect.stateHash, hash));
    // Codes only (Zernio's own error code or our kind), never the key or the address.
    if (started.ok) console.warn("zernio connect refused: connected at once for a new login");
    else console.warn(`zernio connect refused: ${started.error.kind} ${"code" in started.error ? started.error.code : ""}`);
    return { ok: false, error: started.ok ? "zernio_connect_failed" : saveError(started.error, "zernio") };
  }
  const pending: Pending = { stateHash: hash, memberId, zernioConnectionId: started.value.id, profileId: target.profileId, mode };
  await db.update(zernioConnect).set({ zernioConnectionId: started.value.id, expiresAt: new Date(Date.now() + LOGIN_TTL_MS) }).where(and(eq(zernioConnect.stateHash, hash), lt(zernioConnect.expiresAt, new Date(Date.now() + 86_400_000))));
  if (started.value.authUrl) return { ok: true, state, url: started.value.authUrl, profileCreated: target.created };
  // A reconnect Zernio connected at once (the profile still had a working login): record it now, back to the panel.
  const finished = await finishPending(pending, setting, deps);
  if (!finished.ok) return finished;
  return { ok: true, state, url: "/integrations?zernio=ok", profileCreated: target.created };
}

type Pending = { stateHash: string; memberId: string; zernioConnectionId: string; profileId: string; mode: ZernioMode };
const pendingColumns = { stateHash: zernioConnect.stateHash, memberId: zernioConnect.memberId, zernioConnectionId: zernioConnect.zernioConnectionId, profileId: zernioConnect.profileId, mode: zernioConnect.mode };

type FinishDeps = { connection?: typeof zernio.getConnection; account?: typeof zernio.getAccount; list?: typeof zernio.listAdAccounts };

/**
 * Records a finished Zernio login after confirming it with Zernio (never from the return link): connected, on this
 * deployment's profile, with a Meta Ads account. The pending row is consumed once; a login still in progress keeps it.
 */
async function finishPending(pending: Pending, setting: ZernioSetting, deps: FinishDeps): Promise<Result<{ accounts: number }>> {
  const profile = pending.profileId || setting.profileId;
  const connection = await (deps.connection ?? zernio.getConnection)(setting.key, pending.zernioConnectionId);
  if (!connection.ok) return { ok: false, error: saveError(connection.error, "zernio") };
  const { status, profileId, accountIds = [], error } = connection.value;
  if (status === "awaiting_authorization" || status === "awaiting_selection") return { ok: false, error: "zernio_connect_pending" };
  if (status !== "connected") return { ok: false, error: error?.code === "no_pages_granted" ? "zernio_no_pages_granted" : "zernio_connect_failed" };
  if (profileId !== profile) return { ok: false, error: "zernio_connect_failed" };
  let found: { id: string; name: string | null } | null = null;
  for (const id of accountIds) {
    const account = await (deps.account ?? zernio.getAccount)(setting.key, id);
    if (account.ok && /meta|facebook/i.test(account.value.platform) && /ads/i.test(account.value.platform)) {
      found = { id, name: account.value.displayName || account.value.username || null };
      break;
    }
  }
  if (!found) return { ok: false, error: "zernio_connect_failed" };
  const listing = await (deps.list ?? zernio.listAdAccounts)(setting.key, profile, found.id);
  if (!listing.ok) return { ok: false, error: saveError(listing.error, "zernio") };
  return storeZernioConnection({ ...pending, profileId: profile }, found, listing.value);
}

/** The panel name of a Zernio login: the Meta account it reached (a business or a person), else the service. */
const zernioLabel = (name: string | null) => `Zernio · ${(name ?? "Meta").replace(/\p{Cc}/gu, " ").trim().slice(0, 60) || "Meta"}`;

type ZernioLogin = { memberId: string; profileId: string; mode: ZernioMode; account: { id: string; name: string | null }; accounts: AdAccountInfo[] };

/** Records a Zernio Meta Ads login as a connection with its ad accounts (a new one, or one reconnected). */
async function recordZernioLogin(tx: Tx, login: ZernioLogin) {
  const now = new Date();
  const label = zernioLabel(login.account.name);
  // One login per profile: a reconnect that landed on another Zernio account (another Page picked) moves the connection.
  await tx
    .update(metaConnection)
    .set({ zernioAccountId: login.account.id })
    .where(
      and(
        eq(metaConnection.kind, "zernio"),
        eq(metaConnection.zernioProfileId, login.profileId),
        ne(metaConnection.zernioAccountId, login.account.id),
        sql`not exists (select 1 from ${metaConnection} m where m.zernio_account_id = ${login.account.id})`,
      ),
    );
  const [row] = await tx
    .insert(metaConnection)
    .values({
      id: randomUUID(),
      kind: "zernio",
      label,
      zernioAccountId: login.account.id,
      zernioProfileId: login.profileId,
      zernioMode: login.mode,
      createdById: login.memberId,
      updatedById: login.memberId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: metaConnection.zernioAccountId,
      targetWhere: sql`zernio_account_id is not null`,
      set: {
        status: "ok",
        problem: null,
        waitUntil: null,
        label,
        zernioProfileId: login.profileId,
        zernioMode: login.mode,
        updatedById: login.memberId,
        updatedAt: now,
        secretVersion: sql`${metaConnection.secretVersion} + 1`,
      },
    })
    .returning({ id: metaConnection.id, label: metaConnection.label });
  await applyListing(tx, row.id, login.accounts, now);
  await checkLeadPagesSoon(tx);
  await tx.insert(accountEvent).values({ type: "meta_connection_saved", actorId: login.memberId, detail: row.label });
}

async function storeZernioConnection(pending: Pending, account: { id: string; name: string | null }, accounts: AdAccountInfo[]): Promise<Result<{ accounts: number }>> {
  return db.transaction(async (tx) => {
    // One use: whoever deletes the row records the connection.
    const [consumed] = await tx.delete(zernioConnect).where(and(eq(zernioConnect.stateHash, pending.stateHash), eq(zernioConnect.memberId, pending.memberId), eq(zernioConnect.zernioConnectionId, pending.zernioConnectionId))).returning({ memberId: zernioConnect.memberId });
    if (!consumed) return { ok: false, error: "zernio_connect_expired" };
    await recordZernioLogin(tx, { memberId: consumed.memberId, profileId: pending.profileId, mode: pending.mode, account, accounts });
    return { ok: true, accounts: accounts.length };
  });
}

/** The return from Zernio: the same member and browser (cookie state equals query state), confirmed with Zernio. */
export async function completeZernioConnect(memberId: string, state: string, sealedCookie: string | undefined, deps: FinishDeps = {}): Promise<Result<{ accounts: number }>> {
  let cookieState: string;
  try {
    cookieState = sealedCookie ? decryptSecret(sealedCookie, COOKIE_AAD) : "";
  } catch {
    cookieState = "";
  }
  const a = Buffer.from(cookieState);
  const b = Buffer.from(state);
  if (!state || a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: "zernio_connect_expired" };
  const [pending] = await db
    .select(pendingColumns)
    .from(zernioConnect)
    .where(and(eq(zernioConnect.stateHash, stateHash(state)), eq(zernioConnect.memberId, memberId), ne(zernioConnect.zernioConnectionId, ""), gt(zernioConnect.expiresAt, new Date())));
  if (!pending) return { ok: false, error: "zernio_connect_expired" };
  const setting = await zernioSetting();
  if (!setting) return { ok: false, error: "zernio_not_configured" };
  return finishPending(pending, setting, deps);
}

/** Picks up Zernio logins finished after their return (younger than 3 h). */
export async function reconcileZernioConnects(deps: FinishDeps & { profileAccounts?: typeof zernio.profileAccounts } = {}, memberId?: string, allowed?: Allowed): Promise<number> {
  const setting = await zernioSetting();
  if (!setting) return 0;
  // Expired rows are dropped by the worker; a profile still being reserved has no Zernio connection yet.
  const pending = await db
    .select(pendingColumns)
    .from(zernioConnect)
    .where(and(ne(zernioConnect.zernioConnectionId, ""), gt(zernioConnect.expiresAt, new Date())));
  let finished = 0;
  for (const p of pending) if ((await finishPending(p, setting, deps)).ok) finished++;
  if (memberId) finished += await adoptUnrecordedLogins(setting, memberId, deps, allowed ?? ((tx) => actorIsActive(tx, memberId)));
  return finished;
}

/**
 * A member's "Refresh Zernio connections": a Meta Ads login that finished on one of this deployment's own profiles
 * but was never recorded (its return was lost, older than 3 hours) is recorded now. Only our profiles, only a profile
 * that holds no connection and no login in progress; a removed connection's login was disconnected at Zernio, so it
 * cannot come back this way.
 */
async function adoptUnrecordedLogins(setting: ZernioSetting, memberId: string, deps: FinishDeps & { profileAccounts?: typeof zernio.profileAccounts }, allowed: Allowed): Promise<number> {
  const [used, waiting] = await Promise.all([
    db.select({ id: metaConnection.zernioProfileId }).from(metaConnection).where(eq(metaConnection.kind, "zernio")),
    db.select({ id: zernioConnect.profileId }).from(zernioConnect).where(gt(zernioConnect.expiresAt, new Date())),
  ]);
  const taken = new Set([...used, ...waiting].map((r) => r.id || setting.profileId));
  let adopted = 0;
  for (const profileId of zernioProfiles(setting).filter((p) => !taken.has(p))) {
    const accounts = await (deps.profileAccounts ?? zernio.profileAccounts)(setting.key, profileId);
    if (!accounts.ok) continue;
    const login = accounts.value.find((a) => a.platform === "metaads" && a.status === "connected");
    if (!login) continue;
    const listing = await (deps.list ?? zernio.listAdAccounts)(setting.key, profileId, login.id);
    if (!listing.ok) continue;
    const mode: ZernioMode = login.platformUserId?.startsWith("business:") ? "business" : "personal";
    const recorded = await db.transaction(async (tx) => {
      if (!(await allowed(tx))) return false;
      await recordZernioLogin(tx, { memberId, profileId, mode, account: { id: login.id, name: login.displayName || login.username || null }, accounts: listing.value });
      return true;
    });
    if (!recorded) return adopted;
    adopted++;
  }
  return adopted;
}

/** Native connection token expiring within 7 days, and connections needing reconnect: for the shell banners. */
export async function connectionWarnings() {
  const rows = await db.select({ label: metaConnection.label, status: metaConnection.status, tokenExpiresAt: metaConnection.tokenExpiresAt }).from(metaConnection);
  const soon = new Date(Date.now() + EXPIRY_WARNING_MS);
  return {
    expiring: rows.flatMap((r) => (r.status === "ok" && r.tokenExpiresAt && r.tokenExpiresAt < soon ? [{ label: r.label, expiresAt: r.tokenExpiresAt }] : [])),
    broken: rows.filter((r) => r.status === "needs_reconnect").map((r) => r.label),
  };
}


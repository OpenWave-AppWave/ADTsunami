import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, appConnection, connectionCode, externalRef, oceanOutbox, PEER_APPS, type PeerApp, user } from "@/db/schema";
import { db } from "@/lib/db";
import { createPairingCode, hashPairingCode } from "@/lib/ocean/api-key";
import { type JsonResult, parseBaseUrl, type Peer, postEvent, postJson } from "@/lib/ocean/client";
import { buildEvent, CONTRACT_VERSION, errorBody, errorReply, type EventData, type EventType, PAIR_PATH, pairReply, pairRequest, REJECTIONS, sameOrigin } from "@/lib/ocean/contract";
import { classify, type Outcome } from "@/lib/ocean/delivery";
import { newSecret } from "@/lib/ocean/signature";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { actorIsActive, isUniqueViolation, type Result, type Tx } from "@/lib/team";
import { stillSignedIn } from "./keys";
import { queueMissedErasures } from "./erasure-out";
import { client, OWN_URL } from "./peer";

// Connections with the other Ocean apps (contract §3). App A makes a code, app B pastes it with A's address; A calls B
// back with a signed question before it trusts the address, and each side makes the secret the other one signs with.

const CODE_MS = 15 * 60_000;
// Longer than our wait for the other app's answer: a pending row younger than this is a pairing under way.
const PENDING_MS = 60_000;
const underWay = (app: PeerApp) => and(eq(appConnection.app, app), eq(appConnection.state, "pending"), gt(appConnection.createdAt, new Date(Date.now() - PENDING_MS)));
/** One pairing step per app at a time, whichever side started it. */
const lockApp = (tx: Tx, app: PeerApp) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ocean_pairing:${app}`}))`);

type SecretColumn = "secret_out" | "secret_in";
const aad = (id: string, column: SecretColumn) => `app_connection:${id}:${column}`;
const peerApp = z.enum(PEER_APPS);

const record = (tx: Tx, type: "app_connected" | "app_disconnected", app: PeerApp, baseUrl: string, actorId: string | null, by = "") =>
  tx.insert(accountEvent).values({ type, actorId, detail: `${app} ${baseUrl}${by}` });

/** An event sent at once and answered at once: a question, or the news that we disconnected. */
export async function ask<T extends EventType>(peer: Peer, type: T, data: EventData<T>): Promise<Outcome<T>> {
  const id = randomUUID();
  const event = buildEvent({ id, type, origin: "adtsunami", actor: null, occurredAt: new Date(), data });
  if (!event.ok) throw new Error(`cannot build ${type}`);
  return classify(type, await postEvent(client, peer, id, event.body));
}

/**
 * Makes a code for one app at one address, and gives our address to paste with it; earlier unused codes for that app stop
 * working.
 */
export async function createCode(memberId: string, sessionId: string, app: string, theirAddress: string): Promise<Result<{ code: string; address: string; for: string; expiresAt: Date }>> {
  const parsed = peerApp.safeParse(app);
  const baseUrl = parseBaseUrl(theirAddress, client.testHosts);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const ownUrl = OWN_URL;
  if (!ownUrl) return { ok: false, error: "own_address" };
  if (!baseUrl || baseUrl === ownUrl) return { ok: false, error: "invalid_address" };
  const { code, hash } = createPairingCode();
  const expiresAt = new Date(Date.now() + CODE_MS);
  return db.transaction(async (tx) => {
    await lockApp(tx, parsed.data);
    if (!(await stillSignedIn(tx, memberId, sessionId))) return { ok: false, error: "unauthorized" };
    if (await activeId(tx, parsed.data)) return { ok: false, error: "already_connected" };
    await tx.delete(connectionCode).where(eq(connectionCode.app, parsed.data));
    await tx.insert(connectionCode).values({ hash, app: parsed.data, baseUrl, createdById: memberId, expiresAt });
    return { ok: true, code, address: ownUrl, for: baseUrl, expiresAt };
  });
}

/**
 * A new connection with the same app at the same address goes on where the last one ended: the links to its records and
 * the traces of erased ones move over, with the choices made for it (contract K8). Another address is another database.
 */
async function takeOver(tx: Tx, id: string, app: PeerApp, baseUrl: string, actorId: string) {
  const before = await tx.select({ id: appConnection.id, settings: appConnection.settings }).from(appConnection).where(and(eq(appConnection.app, app), eq(appConnection.baseUrl, baseUrl), eq(appConnection.state, "closed"))).orderBy(desc(appConnection.closedAt));
  if (!before.length) return;
  await tx.update(externalRef).set({ connectionId: id }).where(inArray(externalRef.connectionId, before.map((c) => c.id)));
  await tx.update(appConnection).set({ settings: before[0].settings }).where(eq(appConnection.id, id));
  await queueMissedErasures(tx, id, actorId);
}

const activeId = async (tx: Tx, app: PeerApp) => (await tx.select({ id: appConnection.id }).from(appConnection).where(and(eq(appConnection.app, app), eq(appConnection.state, "active"))))[0]?.id;

const refusal = (status: number, code: string) => ({ status, body: errorBody(code, code) });

/**
 * Side A: another app sent the code a member made here. The code works once, also when a later step fails. Before the
 * connection counts, the address must answer a question signed with the secret that came with the code.
 */
export async function acceptPairing(input: unknown): Promise<{ status: number; body: unknown }> {
  const parsed = pairRequest.safeParse(input);
  if (!parsed.success) return refusal(400, "invalid");
  const { code, app, baseUrl: address, secret, contractVersion } = parsed.data;
  // As the database gives it back: the secrets are bound to it.
  const id = parsed.data.connectionId.toLowerCase();
  const hash = hashPairingCode(code);
  const [used] = await db
    .update(connectionCode)
    .set({ usedAt: new Date() })
    .where(and(eq(connectionCode.hash, hash), isNull(connectionCode.usedAt), gt(connectionCode.expiresAt, new Date())))
    .returning({ app: connectionCode.app, baseUrl: connectionCode.baseUrl, memberId: connectionCode.createdById });
  if (!used) return refusal(403, "code_invalid");
  if (used.app !== app) return refusal(403, "wrong_app");
  if (contractVersion !== CONTRACT_VERSION) return refusal(409, "version_mismatch");
  const baseUrl = parseBaseUrl(address, client.testHosts);
  if (!baseUrl) return refusal(400, "invalid_address");
  // Another site than the member meant has the code: it is spent, and we do not even answer it.
  if (baseUrl !== used.baseUrl) return refusal(403, "wrong_address");
  const answer = await ask({ id, baseUrl, secret }, "connection.verify", {});
  if (answer.kind !== "delivered" || answer.result.app !== app) return refusal(502, "verify_failed");
  // Pasted with another address: a site in between passed the request on and would get our secret.
  if (!OWN_URL || !sameOrigin(answer.result.baseUrl, OWN_URL)) return refusal(403, "wrong_address");
  const ours = newSecret();
  try {
    return await db.transaction(async (tx) => {
      await lockApp(tx, used.app);
      // The member may have left, or a password reset taken back their codes, while the other app was answering.
      const [mine] = (await actorIsActive(tx, used.memberId)) ? await tx.delete(connectionCode).where(eq(connectionCode.hash, hash)).returning({ app: connectionCode.app }) : [];
      if (!mine) return refusal(403, "code_invalid");
      // We are pasting a code of that app at this moment: two pairings would end with a different one on each side.
      if ((await tx.select({ id: appConnection.id }).from(appConnection).where(underWay(used.app))).length) return refusal(409, "busy");
      await tx.insert(appConnection).values({ id, app: used.app, baseUrl, state: "active", secretOut: encryptSecret(secret, aad(id, "secret_out")), secretIn: encryptSecret(ours, aad(id, "secret_in")), createdById: used.memberId, activatedAt: new Date(), lastSuccessAt: new Date() });
      await takeOver(tx, id, used.app, baseUrl, used.memberId);
      await record(tx, "app_connected", used.app, baseUrl, used.memberId);
      return { status: 200, body: { app: "adtsunami", secret: ours, contractVersion: CONTRACT_VERSION } satisfies z.infer<typeof pairReply> };
    });
  } catch (error) {
    // Two codes at once, or an id that is taken.
    if (isUniqueViolation(error)) return refusal(409, "already_connected");
    throw error;
  }
}

const PAIR_ERRORS = ["code_invalid", "wrong_app", "version_mismatch", "invalid_address", "verify_failed", "already_connected", "busy", "wrong_address"];
const pairError = (answer: JsonResult) => {
  if (!answer.ok) return answer.error;
  const code = errorReply.safeParse(answer.body).data?.error.code;
  return code && PAIR_ERRORS.includes(code) ? code : answer.status === 429 ? "rate_limited" : "not_ocean";
};

/** Side B: a member pasted the address and the code of the other app. */
export async function connect(memberId: string, sessionId: string, app: string, address: string, code: string): Promise<Result> {
  const parsed = z.object({ app: peerApp, code: z.string().trim().min(1).max(200) }).safeParse({ app, code });
  const baseUrl = parseBaseUrl(address, client.testHosts);
  if (!parsed.success) return { ok: false, error: "code_invalid" };
  if (!baseUrl || baseUrl === OWN_URL) return { ok: false, error: "invalid_address" };
  if (!OWN_URL) return { ok: false, error: "own_address" };
  const id = randomUUID();
  const theirs = newSecret();
  const waiting = await db.transaction(async (tx): Promise<Result> => {
    await lockApp(tx, parsed.data.app);
    if (!(await stillSignedIn(tx, memberId, sessionId))) return { ok: false, error: "unauthorized" };
    if (await activeId(tx, parsed.data.app)) return { ok: false, error: "already_connected" };
    if ((await tx.select({ id: appConnection.id }).from(appConnection).where(underWay(parsed.data.app))).length) return { ok: false, error: "busy" };
    // What an earlier attempt left when the server stopped in the middle of it.
    await tx.delete(appConnection).where(and(eq(appConnection.app, parsed.data.app), eq(appConnection.state, "pending")));
    await tx.insert(appConnection).values({ id, app: parsed.data.app, baseUrl, state: "pending", secretIn: encryptSecret(theirs, aad(id, "secret_in")), createdById: memberId, createdAt: new Date() });
    return { ok: true };
  });
  if (!waiting.ok) return waiting;
  const give = async (error: string): Promise<Result> => {
    await db.delete(appConnection).where(and(eq(appConnection.id, id), eq(appConnection.state, "pending")));
    return { ok: false, error };
  };
  const request = { code: parsed.data.code, connectionId: id, app: "adtsunami", baseUrl: OWN_URL, secret: theirs, contractVersion: CONTRACT_VERSION } satisfies z.infer<typeof pairRequest>;
  // Longer than an event: the other app calls us back before it answers.
  const answer = await postJson(client, baseUrl, PAIR_PATH, JSON.stringify(request), { timeoutMs: 25_000 });
  const reply = answer.ok && answer.status === 200 ? pairReply.safeParse(answer.body) : null;
  if (!reply?.success) return give(pairError(answer));
  const { secret } = reply.data;
  // The other app counts us as connected from its answer on: tell it when we end up not being.
  const undo = async (error: string): Promise<Result> => {
    await ask({ id, baseUrl, secret }, "connection.closed", {});
    return give(error);
  };
  if (reply.data.app !== parsed.data.app) return undo("wrong_app");
  if (reply.data.contractVersion !== CONTRACT_VERSION) return undo("version_mismatch");
  try {
    const active = await db.transaction(async (tx): Promise<Result> => {
      await lockApp(tx, parsed.data.app);
      if (!(await stillSignedIn(tx, memberId, sessionId))) return { ok: false, error: "unauthorized" };
      const [row] = await tx
        .update(appConnection)
        .set({ state: "active", secretOut: encryptSecret(secret, aad(id, "secret_out")), activatedAt: new Date(), lastSuccessAt: new Date() })
        .where(and(eq(appConnection.id, id), eq(appConnection.state, "pending")))
        .returning({ id: appConnection.id });
      if (!row) return { ok: false, error: "interrupted" };
      // A code made here meanwhile would let a second one in after a disconnect.
      await tx.delete(connectionCode).where(eq(connectionCode.app, parsed.data.app));
      await takeOver(tx, id, parsed.data.app, baseUrl, memberId);
      await record(tx, "app_connected", parsed.data.app, baseUrl, memberId);
      return { ok: true };
    });
    return active.ok ? active : undo(active.error);
  } catch (error) {
    const given = await undo("already_connected");
    if (isUniqueViolation(error)) return given;
    throw error;
  }
}

/** The connection with an app that is active now. */
export async function activeConnection(app: PeerApp, conn: Tx | typeof db = db) {
  const [row] = await conn.select({ id: appConnection.id, settings: appConnection.settings }).from(appConnection).where(and(eq(appConnection.app, app), eq(appConnection.state, "active")));
  return row ?? null;
}

/** The peer of an active connection, ready to be sent to. */
export async function peerOf(id: string): Promise<Peer | null> {
  const [row] = await db.select({ baseUrl: appConnection.baseUrl, secret: appConnection.secretOut }).from(appConnection).where(and(eq(appConnection.id, id), eq(appConnection.state, "active")));
  return row?.secret ? { id, baseUrl: row.baseUrl, secret: decryptSecret(row.secret, aad(id, "secret_out")) } : null;
}

/** What an arriving event is checked against: a pending connection only answers the question of its pairing, while it runs. */
export async function incoming(id: string): Promise<{ app: PeerApp; baseUrl: string; state: "pending" | "active" | "closed"; secret: string | null } | null> {
  const [row] = await db.select({ app: appConnection.app, baseUrl: appConnection.baseUrl, state: appConnection.state, secret: appConnection.secretIn, createdAt: appConnection.createdAt }).from(appConnection).where(eq(appConnection.id, id));
  if (row?.state === "pending" && row.createdAt.getTime() < Date.now() - PENDING_MS) return null;
  return row ? { app: row.app, baseUrl: row.baseUrl, state: row.state, secret: row.secret && decryptSecret(row.secret, aad(id, "secret_in")) } : null;
}

/** Closes a connection here and forgets its secrets. `actorId` null: the other app did it. */
export async function closeConnection(tx: Tx, id: string, actorId: string | null): Promise<boolean> {
  const [row] = await tx
    .update(appConnection)
    .set({ state: "closed", closedAt: new Date(), secretOut: null, secretIn: null })
    .where(and(eq(appConnection.id, id), eq(appConnection.state, "active")))
    .returning({ app: appConnection.app, baseUrl: appConnection.baseUrl });
  if (row) await tx.update(oceanOutbox).set({ state: "dead", errorCode: "disconnected", finishedAt: new Date() }).where(and(eq(oceanOutbox.connectionId, id), eq(oceanOutbox.state, "pending")));
  if (row) await record(tx, "app_disconnected", row.app, row.baseUrl, actorId, actorId ? "" : ` (${row.app})`);
  return Boolean(row);
}

/** A member disconnects: at once here, and the other app is told as well as it can be. */
export async function disconnect(memberId: string, id: string): Promise<Result<{ told: boolean }>> {
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "invalid" };
  // A secret nobody can read any more must not keep the connection open.
  const peer = await peerOf(id).catch(() => null);
  const closed = await db.transaction(async (tx): Promise<Result> => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    return (await closeConnection(tx, id, memberId)) ? { ok: true } : { ok: false, error: "not_found" };
  });
  if (!closed.ok || !peer) return closed.ok ? { ok: true, told: false } : closed;
  const answer = await ask(peer, "connection.closed", {});
  return { ok: true, told: answer.kind === "delivered" || answer.kind === "closed" };
}

// The other app's own words are not shown: only codes we know, and the status of an answer that had none.
const KNOWN = [...REJECTIONS, "address_not_allowed", "host_not_found", "connection_failed", "tls_error", "timeout", "too_large", "redirected", "bad_reply", "unauthorized", "rate_limited", "internal"] as const;
export const knownCode = (code: string) => ((KNOWN as readonly string[]).includes(code) || /^http_\d{3}$/.test(code) ? code : "bad_reply");

/** Notes how the last exchange went; the other app's "closed" closes the connection here too. */
export async function noteOutcome(id: string, outcome: Outcome<EventType>): Promise<string | null> {
  if (outcome.kind === "closed") {
    await db.transaction((tx) => closeConnection(tx, id, null));
    return "closed_there";
  }
  const code = outcome.kind === "delivered" ? null : knownCode(outcome.code);
  await db
    .update(appConnection)
    .set(code ? { lastError: code, lastErrorAt: new Date() } : { lastSuccessAt: new Date(), lastError: null, lastErrorAt: null })
    .where(and(eq(appConnection.id, id), eq(appConnection.state, "active")));
  return code;
}

/** Asks the other app who it is. */
export async function testConnection(id: string): Promise<Result> {
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "invalid" };
  const peer = await peerOf(id);
  if (!peer) return { ok: false, error: "not_found" };
  const error = await noteOutcome(id, await ask(peer, "connection.verify", {}));
  return error ? { ok: false, error } : { ok: true };
}

/** For the Integrations page: the active connection of each app. */
export const listConnections = () =>
  db
    .select({ id: appConnection.id, app: appConnection.app, baseUrl: appConnection.baseUrl, activatedAt: appConnection.activatedAt, connectedBy: user.name, lastSuccessAt: appConnection.lastSuccessAt, lastError: appConnection.lastError, lastErrorAt: appConnection.lastErrorAt })
    .from(appConnection)
    .leftJoin(user, eq(user.id, appConnection.createdById))
    .where(eq(appConnection.state, "active"))
    .orderBy(desc(appConnection.activatedAt));
export type ConnectionRow = Awaited<ReturnType<typeof listConnections>>[number];

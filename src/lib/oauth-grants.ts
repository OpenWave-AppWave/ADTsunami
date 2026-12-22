import { createHash } from "node:crypto";
import { and, arrayContains, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { accountEvent, oauthAccessToken, oauthClient, oauthClientAssertion, oauthConsent, oauthGrant, oauthRefreshToken, session, user } from "@/db/schema";
import { db } from "@/lib/db";
import type { McpPrincipal } from "@/lib/ocean/mcp";
import { actorIsActive, closeProposalsOf, type Tx } from "@/lib/team";

// AI assistants that members signed in to `/api/mcp` with OAuth (contract K41), next to the keys. The library runs the
// protocol (`oauth.ts`); what a token opens is decided here, in the database, at every call: `oauthGrant` is one sign-in a
// member allowed, and revoking it ends everything that came from it at once.

/** The only programs that may sign in, by the address of the document that describes them; there is no registration. */
const CLIENTS: Record<string, string> = {
  "https://claude.ai/oauth/claude-code-client-metadata": "Claude Code",
  "https://claude.ai/oauth/mcp-oauth-client-metadata": "Claude",
  "https://chatgpt.com/oauth/client.json": "ChatGPT",
};
/** Our name for a client: its own document could say anything. */
export const clientName = (clientId: string): string | null => (Object.hasOwn(CLIENTS, clientId) ? CLIENTS[clientId] : null);

export const TOKEN_PREFIX = "oca_adtsunami_";
const TOKEN = new RegExp(`^Bearer ${TOKEN_PREFIX}([A-Za-z0-9_-]{16,200})$`, "i");
const USED_EVERY_MS = 60_000;
/** As the library keeps codes and tokens. */
const sha = (value: string) => createHash("sha256").update(value).digest("base64url");
export const origin = () => new URL(process.env.BETTER_AUTH_URL ?? "http://localhost").origin;
/** The one thing a token is for. */
export const mcpResource = () => `${origin()}/api/mcp`;

// ---- Grants

/**
 * Stores what a member just allowed, when the client gets its first tokens. Throws, and the client gets none, when the
 * member's session is gone: a password reset that ran meanwhile must leave nothing behind.
 */
export async function recordGrant(code: string) {
  const codeId = sha(code);
  await db.transaction(async (tx) => {
    const [token] = await tx.select({ userId: oauthAccessToken.userId, clientId: oauthAccessToken.clientId, scopes: oauthAccessToken.scopes, sessionId: oauthAccessToken.sessionId }).from(oauthAccessToken).where(eq(oauthAccessToken.authorizationCodeId, codeId));
    const name = token && clientName(token.clientId);
    if (!token?.userId || !token.sessionId || !name || !(await actorIsActive(tx, token.userId))) throw new Error("no member to grant for");
    const [live] = await tx.select({ id: session.id }).from(session).where(and(eq(session.id, token.sessionId), eq(session.userId, token.userId), gt(session.expiresAt, new Date()))).for("share");
    const [member] = await tx.select({ mustChangePassword: user.mustChangePassword }).from(user).where(eq(user.id, token.userId));
    if (!live || member?.mustChangePassword) throw new Error("the session has ended");
    await tx.insert(oauthGrant).values({ authorizationCodeId: codeId, userId: token.userId, clientId: token.clientId, scopes: token.scopes.filter((s) => s !== "offline_access") });
    await tx.insert(accountEvent).values({ type: "assistant_connected", actorId: token.userId, detail: name });
  });
}

/** Ends grants: their tokens open nothing from now on, and what their assistants proposed waits no longer. */
async function endGrants(tx: Tx, which: ReturnType<typeof and>, actorId: string | null): Promise<number> {
  const ended = await tx
    .update(oauthGrant)
    .set({ revokedAt: new Date() })
    .where(and(which, isNull(oauthGrant.revokedAt)))
    .returning({ id: oauthGrant.id, codeId: oauthGrant.authorizationCodeId, clientId: oauthGrant.clientId, userId: oauthGrant.userId });
  if (!ended.length) return 0;
  const codes = ended.map((g) => g.codeId);
  await tx.delete(oauthAccessToken).where(inArray(oauthAccessToken.authorizationCodeId, codes));
  await tx.delete(oauthRefreshToken).where(inArray(oauthRefreshToken.authorizationCodeId, codes));
  await closeProposalsOf(tx, ended.map((g) => g.id));
  await tx.insert(accountEvent).values(ended.map((g) => ({ type: "assistant_disconnected" as const, actorId: actorId ?? g.userId, detail: clientName(g.clientId) ?? "—" })));
  return ended.length;
}

/** Everything a member's assistants can do ends with their access: deactivation, a password reset, a temporary password. */
export async function revokeGrantsOf(tx: Tx, memberId: string, actorId: string) {
  await endGrants(tx, eq(oauthGrant.userId, memberId), actorId);
  // Also tokens of a sign-in that is being finished at this moment and has no grant yet.
  await tx.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, memberId));
  await tx.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, memberId));
  await tx.delete(oauthConsent).where(eq(oauthConsent.userId, memberId));
}

/** Any member can disconnect any assistant, as they can revoke any key. */
export async function revokeGrant(memberId: string, id: string) {
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" } as const;
    return (await endGrants(tx, eq(oauthGrant.id, id), memberId)) ? ({ ok: true } as const) : ({ ok: false, error: "not_found" } as const);
  });
}

/**
 * Ends grants the library no longer has a working token for: the client gave its own back, let them expire, or an old
 * refresh token was used again, which the library answers by deleting every token of that member and client.
 */
export async function endDeadGrants(now = new Date()) {
  // One that was just exchanged counts as well: the next one may not be stored yet.
  const alive = sql`exists (select 1 from ${oauthRefreshToken} where ${oauthRefreshToken.authorizationCodeId} = ${oauthGrant.authorizationCodeId} and ${oauthRefreshToken.expiresAt} > ${now.toISOString()}::timestamp and (${oauthRefreshToken.revoked} is null or ${oauthRefreshToken.rotatedAt} > ${new Date(now.getTime() - 60_000).toISOString()}::timestamp))
    or exists (select 1 from ${oauthAccessToken} where ${oauthAccessToken.authorizationCodeId} = ${oauthGrant.authorizationCodeId} and ${oauthAccessToken.expiresAt} > ${now.toISOString()}::timestamp and ${oauthAccessToken.revoked} is null)`;
  await db.transaction((tx) => endGrants(tx, sql`not (${alive})`, null));
}

/** Daily: what expired, answers kept for a repeated request, and grants without a working token. */
export async function cleanUpOauth(now = new Date()) {
  const past = new Date(now.getTime() - 86_400_000);
  await endDeadGrants(now);
  await db.update(oauthRefreshToken).set({ rotationReplayResponse: null }).where(lt(oauthRefreshToken.rotationReplayExpiresAt, now));
  await db.delete(oauthAccessToken).where(lt(oauthAccessToken.expiresAt, past));
  // Used ones stay until they expire: only so is a second use noticed.
  await db.delete(oauthRefreshToken).where(lt(oauthRefreshToken.expiresAt, past));
  await db.delete(oauthClientAssertion).where(lt(oauthClientAssertion.expiresAt, past));
}

/** The assistant a request's token stands for, if it works right now; null also for anything that is no such token. */
export async function authenticateGrant(request: Request, now = new Date()): Promise<McpPrincipal | null> {
  const token = TOKEN.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const [row] = await db
    .select({ id: oauthGrant.id, clientId: oauthGrant.clientId, granted: oauthGrant.scopes, scopes: oauthAccessToken.scopes, lastUsedAt: oauthGrant.lastUsedAt })
    .from(oauthAccessToken)
    .innerJoin(oauthGrant, and(eq(oauthGrant.authorizationCodeId, oauthAccessToken.authorizationCodeId), eq(oauthGrant.userId, oauthAccessToken.userId), eq(oauthGrant.clientId, oauthAccessToken.clientId), isNull(oauthGrant.revokedAt)))
    .innerJoin(user, and(eq(user.id, oauthGrant.userId), isNull(user.deactivatedAt)))
    .innerJoin(oauthClient, and(eq(oauthClient.clientId, oauthGrant.clientId), or(isNull(oauthClient.disabled), eq(oauthClient.disabled, false))))
    .where(and(eq(oauthAccessToken.token, sha(token)), gt(oauthAccessToken.expiresAt, now), isNull(oauthAccessToken.revoked), isNull(oauthAccessToken.confirmation), arrayContains(oauthAccessToken.resources, [mcpResource()])));
  const name = row && clientName(row.clientId);
  if (!row || !name) return null;
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > USED_EVERY_MS) await db.update(oauthGrant).set({ lastUsedAt: now }).where(eq(oauthGrant.id, row.id));
  // Never more than the member allowed, whatever a later token says.
  return { id: row.id, name, scopes: row.scopes.filter((s) => row.granted.includes(s)), signedIn: true };
}

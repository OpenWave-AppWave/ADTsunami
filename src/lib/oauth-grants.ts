import { createHash } from "node:crypto";
import { and, arrayContains, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, oauthAccessToken, oauthClient, oauthClientAssertion, oauthConsent, oauthGrant, oauthRefreshToken, session, user } from "@/db/schema";
import { conversationsRead, type Reader } from "@/lib/connect/reads";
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
/** Signing in with OAuth needs https (or this computer); an app at a plain http address in a local network has keys only. */
export function oauthPossible() {
  const { protocol, hostname } = new URL(origin());
  return protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}
/** The one thing a token is for. */
export const mcpResource = () => `${origin()}/api/mcp`;

/**
 * The sign-in an assistant started, from the address of a page it was interrupted by (to sign in, to change a password):
 * starts it once more, now that nothing is in the way. Null for any other address.
 */
export function resumeAuthorize(query: Record<string, string | string[] | undefined>): string | null {
  if (typeof query.client_id !== "string" || !clientName(query.client_id)) return null;
  const params = new URLSearchParams();
  for (const name of ["response_type", "client_id", "redirect_uri", "scope", "state", "code_challenge", "code_challenge_method", "resource"]) {
    const value = query[name];
    if (typeof value === "string") params.set(name, value);
  }
  return `/api/auth/oauth2/authorize?${params}`;
}

/** The library's name for the session a consent page was made for, in that page's signed address. */
export const ASKED_SESSION = "ba_pl";

/** How long after a sign-in an assistant may ask, how long its question waits, and so how old an answer's sign-in may be. */
export const ASK_MS = 15 * 60_000;
export const QUESTION_MS = 10 * 60_000;
export const ANSWER_MS = ASK_MS + QUESTION_MS;
/** Its answer would be refused (`exp` in the question's address, in seconds; the library checks it with the signature). */
export const questionOver = (exp: string) => !(Number(exp) * 1000 > Date.now());
export const signedInWithin = ({ createdAt }: { createdAt: Date }, ms: number) => Date.now() - new Date(createdAt).getTime() < ms;

// ---- Grants

/**
 * Stores what a member just allowed, when the client gets its first tokens. False when the member's session is gone: a
 * password reset that ran meanwhile must leave nothing behind, and tokens without a grant open nothing.
 */
export async function recordGrant(code: string): Promise<boolean> {
  const codeId = sha(code);
  return db.transaction(async (tx) => {
    const [token] = await tx.select({ userId: oauthAccessToken.userId, clientId: oauthAccessToken.clientId, scopes: oauthAccessToken.scopes, sessionId: oauthAccessToken.sessionId }).from(oauthAccessToken).where(eq(oauthAccessToken.authorizationCodeId, codeId));
    const name = token && clientName(token.clientId);
    if (!token?.userId || !token.sessionId || !name || !(await actorIsActive(tx, token.userId))) return false;
    const [live] = await tx.select({ id: session.id }).from(session).where(and(eq(session.id, token.sessionId), eq(session.userId, token.userId), gt(session.expiresAt, new Date()))).for("share");
    const [member] = await tx.select({ mustChangePassword: user.mustChangePassword }).from(user).where(eq(user.id, token.userId));
    if (!live || member?.mustChangePassword) return false;
    await tx.insert(oauthGrant).values({ authorizationCodeId: codeId, userId: token.userId, clientId: token.clientId, scopes: token.scopes.filter((s) => s !== "offline_access") });
    // Never an answer to a later question: a member is asked at every sign-in.
    await tx.delete(oauthConsent).where(and(eq(oauthConsent.userId, token.userId), eq(oauthConsent.clientId, token.clientId)));
    await tx.insert(accountEvent).values({ type: "assistant_connected", actorId: token.userId, detail: name });
    return true;
  });
}

/** Ends grants: their tokens open nothing from now on. */
async function endGrants(tx: Tx, which: SQL | undefined, actorId: string | null): Promise<number> {
  const living = and(which, isNull(oauthGrant.revokedAt));
  // Members first, in the order of ids: a password reset holds its member and then asks for the grants.
  const members = await tx.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, tx.select({ id: oauthGrant.userId }).from(oauthGrant).where(living))).orderBy(user.id).for("key share");
  await tx.select({ id: oauthGrant.id }).from(oauthGrant).where(living).orderBy(oauthGrant.id).for("update");
  const ended = await tx
    .update(oauthGrant)
    .set({ revokedAt: new Date() })
    .where(living)
    .returning({ id: oauthGrant.id, codeId: oauthGrant.authorizationCodeId, clientId: oauthGrant.clientId, userId: oauthGrant.userId });
  if (!ended.length) return 0;
  const codes = ended.map((g) => g.codeId);
  await tx.delete(oauthAccessToken).where(inArray(oauthAccessToken.authorizationCodeId, codes));
  await tx.delete(oauthRefreshToken).where(inArray(oauthRefreshToken.authorizationCodeId, codes));
  await closeProposalsOf(tx, ended.map((g) => g.id));
  await tx.insert(accountEvent).values(
    ended.map((g) => {
      const client = clientName(g.clientId) ?? "—";
      // Whose it was, when somebody else ends it.
      const owner = actorId && actorId !== g.userId ? members.find((m) => m.id === g.userId)?.name : null;
      return { type: "assistant_disconnected" as const, actorId: actorId ?? g.userId, detail: owner ? `${client} (${owner})` : client };
    }),
  );
  return ended.length;
}

/** The assistants members signed in, newest first. */
export async function listGrants() {
  const rows = await db
    .select({ id: oauthGrant.id, clientId: oauthGrant.clientId, createdAt: oauthGrant.createdAt, lastUsedAt: oauthGrant.lastUsedAt, widenedAt: oauthGrant.widenedAt, conversationsRead: conversationsRead(oauthGrant.id), member: user.name })
    .from(oauthGrant)
    .innerJoin(user, eq(user.id, oauthGrant.userId))
    .where(isNull(oauthGrant.revokedAt))
    .orderBy(desc(oauthGrant.createdAt));
  return rows.map(({ clientId, ...r }) => ({ ...r, name: clientName(clientId) ?? "—" }));
}
export type GrantRow = Awaited<ReturnType<typeof listGrants>>[number];

/** How many assistants a member signed in that still work. */
export const workingGrants = (memberId: string) => db.$count(oauthGrant, and(eq(oauthGrant.userId, memberId), isNull(oauthGrant.revokedAt)));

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
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "invalid" } as const;
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" } as const;
    return (await endGrants(tx, eq(oauthGrant.id, id), memberId)) ? ({ ok: true } as const) : ({ ok: false, error: "not_found" } as const);
  });
}

/** Ends the sign-in a refresh token belongs to, whatever state the token is in: the client gave it back. */
export async function endByToken(token: string, which?: SQL): Promise<boolean> {
  const [found] = await db.select({ codeId: oauthRefreshToken.authorizationCodeId }).from(oauthRefreshToken).where(and(eq(oauthRefreshToken.token, sha(token)), which));
  const codeId = found?.codeId;
  return Boolean(codeId && (await db.transaction((tx) => endGrants(tx, eq(oauthGrant.authorizationCodeId, codeId), null))));
}

/**
 * A refresh token that was exchanged before and comes again after the time for a repeated request: someone else may hold
 * it, so the whole sign-in ends. Before the library answers: it would delete the tokens of every sign-in of that member
 * and client, and could miss a pair being made at that moment.
 */
export const endReused = (token: string, now = new Date()) =>
  endByToken(token, and(isNotNull(oauthRefreshToken.revoked), or(isNull(oauthRefreshToken.rotationReplayExpiresAt), lte(oauthRefreshToken.rotationReplayExpiresAt, now))));

/** Ends grants the library has no working token for any more: all of them daily, or the one of a code that was used twice. */
export async function endDeadGrants(now = new Date(), code?: string) {
  // One that was just exchanged counts as well: the next one may not be stored yet.
  const alive = sql`exists (select 1 from ${oauthRefreshToken} where ${oauthRefreshToken.authorizationCodeId} = ${oauthGrant.authorizationCodeId} and ${oauthRefreshToken.expiresAt} > ${now.toISOString()}::timestamp and (${oauthRefreshToken.revoked} is null or ${oauthRefreshToken.rotatedAt} > ${new Date(now.getTime() - 60_000).toISOString()}::timestamp))
    or exists (select 1 from ${oauthAccessToken} where ${oauthAccessToken.authorizationCodeId} = ${oauthGrant.authorizationCodeId} and ${oauthAccessToken.expiresAt} > ${now.toISOString()}::timestamp and ${oauthAccessToken.revoked} is null)`;
  await db.transaction((tx) => endGrants(tx, and(code === undefined ? undefined : eq(oauthGrant.authorizationCodeId, sha(code)), sql`not (${alive})`), null));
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
export async function authenticateGrant(request: Request, now = new Date()): Promise<(McpPrincipal & Reader) | null> {
  const token = TOKEN.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const [row] = await db
    .select({ id: oauthGrant.id, memberId: oauthGrant.userId, clientId: oauthGrant.clientId, granted: oauthGrant.scopes, scopes: oauthAccessToken.scopes, lastUsedAt: oauthGrant.lastUsedAt })
    .from(oauthAccessToken)
    .innerJoin(oauthGrant, and(eq(oauthGrant.authorizationCodeId, oauthAccessToken.authorizationCodeId), eq(oauthGrant.userId, oauthAccessToken.userId), eq(oauthGrant.clientId, oauthAccessToken.clientId), isNull(oauthGrant.revokedAt)))
    .innerJoin(user, and(eq(user.id, oauthGrant.userId), isNull(user.deactivatedAt)))
    .innerJoin(oauthClient, and(eq(oauthClient.clientId, oauthGrant.clientId), or(isNull(oauthClient.disabled), eq(oauthClient.disabled, false))))
    .where(and(eq(oauthAccessToken.token, sha(token)), gt(oauthAccessToken.expiresAt, now), isNull(oauthAccessToken.revoked), isNull(oauthAccessToken.confirmation), arrayContains(oauthAccessToken.resources, [mcpResource()])));
  const name = row && clientName(row.clientId);
  if (!row || !name) return null;
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > USED_EVERY_MS) await db.update(oauthGrant).set({ lastUsedAt: now }).where(eq(oauthGrant.id, row.id));
  // Never more than the member allowed, whatever a later token says; and never `write`, which sign-ins before 034 may have.
  return { id: row.id, name, memberId: row.memberId, scopes: row.scopes.filter((s) => s !== "write" && row.granted.includes(s)), signedIn: true };
}

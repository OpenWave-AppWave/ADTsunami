import { and, count, desc, eq, gt, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, apiKey, user } from "@/db/schema";
import { db } from "@/lib/db";
import { conversationsRead, type Reader } from "./reads";
import { bearerKey, createApiKey, hashApiKey, isKeyFor, SCOPES } from "@/lib/ocean/api-key";
import { actorIsActive, type Allowed, closeProposalsOf, type Result, stillSignedIn, type Tx } from "@/lib/team";

export const KEY_DAYS = [30, 90, 365] as const;
const USED_EVERY_MS = 60_000;

const keyInput = z.object({
  name: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]+$/u),
  // An assistant only reads: `write` beside `mcp` stands in older keys alone.
  scopes: z.array(z.enum(SCOPES)).refine((list) => new Set(list).size === list.length && (isKeyFor("api", list) || list.join() === "mcp")),
  /** Null: never expires. */
  days: z.union(KEY_DAYS.map((d) => z.literal(d))).nullable(),
});
export type KeyInput = z.input<typeof keyInput>;

/**
 * Makes a key. The key itself is in this answer only. The session is checked again under the lock on the member: one a
 * password reset just ended must not leave a key behind, and the reset revokes a key made before it.
 */
export async function createKey(memberId: string, sessionId: string, input: unknown, allowed: Allowed = (tx) => stillSignedIn(tx, memberId, sessionId)): Promise<Result<{ key: string }>> {
  const parsed = keyInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.some((i) => i.path[0] === "name") ? "key_name_invalid" : "invalid" };
  const { name, scopes, days } = parsed.data;
  const made = createApiKey("adtsunami");
  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    await tx.insert(apiKey).values({ name, scopes, hash: made.hash, last4: made.last4, createdById: memberId, expiresAt: days && new Date(Date.now() + days * 86_400_000) });
    await tx.insert(accountEvent).values({ type: "api_key_created", actorId: memberId, detail: `${name} …${made.last4}` });
    return { ok: true, key: made.key };
  });
}

/** Any member can revoke any key; it stops working at once and its waiting proposals are closed. */
export async function revokeKey(memberId: string, id: string): Promise<Result> {
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "invalid" };
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    const [row] = await tx
      .update(apiKey)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKey.id, id), isNull(apiKey.revokedAt)))
      .returning({ name: apiKey.name, last4: apiKey.last4 });
    if (!row) return { ok: false, error: "not_found" };
    await closeProposalsOf(tx, [id]);
    await tx.insert(accountEvent).values({ type: "api_key_revoked", actorId: memberId, detail: `${row.name} …${row.last4}` });
    return { ok: true };
  });
}

/** Keys that were not revoked, newest first (expired ones too, so a stopped integration explains itself). */
export async function listKeys(now = new Date()) {
  const rows = await db
    .select({ id: apiKey.id, name: apiKey.name, scopes: apiKey.scopes, last4: apiKey.last4, createdAt: apiKey.createdAt, expiresAt: apiKey.expiresAt, lastUsedAt: apiKey.lastUsedAt, widenedAt: apiKey.widenedAt, conversationsRead: conversationsRead(apiKey.id), createdBy: user.name })
    .from(apiKey)
    .leftJoin(user, eq(user.id, apiKey.createdById))
    .where(isNull(apiKey.revokedAt))
    .orderBy(desc(apiKey.createdAt));
  return rows.map((r) => ({ ...r, expired: r.expiresAt !== null && r.expiresAt <= now }));
}
export type KeyRow = Awaited<ReturnType<typeof listKeys>>[number];

/** How many keys a member made that still work. */
export async function workingKeys(memberId: string, now = new Date()): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(apiKey)
    .where(and(eq(apiKey.createdById, memberId), isNull(apiKey.revokedAt), or(isNull(apiKey.expiresAt), gt(apiKey.expiresAt, now))));
  return row.n;
}

/** The key a request carries, if it works right now: not revoked, not expired, its creator still an active member. */
export async function authenticateKey(request: Request, now = new Date()): Promise<Reader | null> {
  const key = bearerKey(request.headers, "adtsunami");
  if (!key) return null;
  const [row] = await db
    .select({ id: apiKey.id, name: apiKey.name, scopes: apiKey.scopes, lastUsedAt: apiKey.lastUsedAt, memberId: user.id })
    .from(apiKey)
    .innerJoin(user, and(eq(user.id, apiKey.createdById), isNull(user.deactivatedAt)))
    .where(and(eq(apiKey.hash, hashApiKey(key)), isNull(apiKey.revokedAt), or(isNull(apiKey.expiresAt), gt(apiKey.expiresAt, now))));
  if (!row) return null;
  // Once a minute is enough to tell a used key from a forgotten one.
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > USED_EVERY_MS) await db.update(apiKey).set({ lastUsedAt: now }).where(eq(apiKey.id, row.id));
  // Keys for assistants made before 034 may have `write`: they go on reading, and nothing more.
  return { id: row.id, name: row.name, memberId: row.memberId, scopes: row.scopes.includes("mcp") ? row.scopes.filter((s) => s !== "write") : row.scopes };
}

/** Whether the key still works, held until the transaction that writes with it ends: a revoked key changes nothing more. */
export async function keyStillWorks(tx: Tx, id: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: apiKey.id })
    .from(apiKey)
    .innerJoin(user, and(eq(user.id, apiKey.createdById), isNull(user.deactivatedAt)))
    .where(and(eq(apiKey.id, id), isNull(apiKey.revokedAt), or(isNull(apiKey.expiresAt), gt(apiKey.expiresAt, new Date()))))
    .for("share", { of: apiKey });
  return Boolean(row);
}

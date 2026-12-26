import { randomUUID } from "node:crypto";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { account, accountEvent, adAccount, apiKey, appConnection, appSetting, connectionCode, invite, managerAutopilot, metaConnection, oauthGrant, oceanProposal, passwordReset, session, user, zernioConnect } from "@/db/schema";
import { db } from "@/lib/db";
import { normalized } from "@/lib/ocean/normalized";
import { revokeGrantsOf } from "@/lib/oauth-grants";
import { allow, giveBack } from "@/lib/rate-limit";
import { createInviteToken, createTemporaryPassword, hashInviteToken } from "@/lib/tokens";

const INVITE_TTL_MS = 48 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const ACCESS_LOCK = 7_310_001;

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

/**
 * Always the first lock of a transaction. Whatever ends access or decides how links are mailed takes it alone: a
 * password that changes, a member's status, the mail server. Whatever makes a link shares it (`making`). So no link is
 * made between the moment the old ones end and the moment that is saved, and none of these can wait for each other.
 */
export const lockAccess = (tx: Tx, making = false) => tx.execute(making ? sql`select pg_advisory_xact_lock_shared(${ACCESS_LOCK})` : sql`select pg_advisory_xact_lock(${ACCESS_LOCK})`);

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/**
 * A member's display name: one line, no links. It appears in invite mail sent from the system address, so it must
 * not be usable to make that mail say something else.
 */
export const memberName = z
  .string()
  .trim()
  .min(1)
  // Ends here: the rules below read the whole name.
  .max(100, { abort: true })
  .regex(/^[^\p{Cc}]+$/u)
  // Mail programs also make links of other full stops ("evil。com") and of IP addresses.
  .refine((name) => !/https?:|www\.|:\/\/|\.(?:com|net|org|io|pl|xyz|top|ru)\b|\d{1,3}(?:\.\d{1,3}){3}/i.test(normalized(name, "NFKC").replace(/[\u3002\uff61]/g, ".")));

/**
 * A name as it goes into mail to somebody outside: mail programs make a link of a full stop between letters
 * ("firma.dev"), and no list of endings names them all.
 */
export const mailName = (name: string) => name.replace(/(?<=[\p{L}\p{N}])([.\u3002\uff0e\uff61])(?=\p{L})/gu, "$1 ");

export const isUniqueViolation = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  ((error as { code?: string }).code === "23505" || isUniqueViolation((error as { cause?: unknown }).cause));

/** Locks the actor's row against a concurrent deactivation and confirms they are still active. */
export async function actorIsActive(tx: Tx, actorId: string) {
  const [actor] = await tx.select({ deactivatedAt: user.deactivatedAt }).from(user).where(eq(user.id, actorId)).for("share");
  return Boolean(actor && !actor.deactivatedAt);
}

/** Locks the member and checks their session once more: one that a password reset just ended must leave nothing behind. */
export async function stillSignedIn(tx: Tx, memberId: string, sessionId: string): Promise<boolean> {
  if (!(await actorIsActive(tx, memberId))) return false;
  const [current] = await tx.select({ id: session.id }).from(session).where(and(eq(session.id, sessionId), eq(session.userId, memberId), gt(session.expiresAt, new Date())));
  return Boolean(current);
}

/** The member and the session of an action that waits on the network before it saves: both are asked for again then. */
export type SignedIn = { id: string; sessionId: string };

async function insertMember(tx: Tx, email: string, name: string, password: string) {
  const id = randomUUID();
  const now = new Date();
  await tx.insert(user).values({ id, email, name, emailVerified: true, createdAt: now, updatedAt: now });
  await tx.insert(account).values({
    id: randomUUID(),
    accountId: id,
    providerId: "credential",
    userId: id,
    password: await hashPassword(password),
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

/** Used by the CLI; the password is already validated. */
export async function createMember(email: string, name: string, password: string): Promise<Result<{ userId: string }>> {
  const normalized = normalizeEmail(email);
  try {
    const userId = await db.transaction(async (tx) => {
      const id = await insertMember(tx, normalized, name, password);
      await tx.insert(accountEvent).values({ type: "member_created", targetUserId: id, email: normalized });
      return id;
    });
    return { ok: true, userId };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "email_taken" };
    throw error;
  }
}

export async function createInvite(actorId: string, email: string, allowed: Allowed = (tx) => actorIsActive(tx, actorId)): Promise<Result<{ token: string; expiresAt: Date }>> {
  const normalized = normalizeEmail(email);
  return db.transaction(async (tx) => {
    await lockAccess(tx, true);
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [member] = await tx.select({ id: user.id }).from(user).where(eq(user.email, normalized));
    if (member) return { ok: false, error: "already_member" };
    const now = new Date();
    await tx
      .update(invite)
      .set({ revokedAt: now })
      .where(and(eq(invite.email, normalized), isNull(invite.acceptedAt), isNull(invite.revokedAt), lte(invite.expiresAt, now)));
    const { token, tokenHash } = createInviteToken();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    const [created] = await tx
      .insert(invite)
      .values({ email: normalized, tokenHash, createdById: actorId, expiresAt })
      .onConflictDoNothing()
      .returning({ id: invite.id });
    if (!created) return { ok: false, error: "invite_open" };
    await tx.insert(accountEvent).values({ type: "invite_created", actorId, inviteId: created.id, email: normalized });
    return { ok: true, token, expiresAt };
  });
}

export async function revokeInvite(actorId: string, inviteId: string): Promise<Result> {
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, actorId))) return { ok: false, error: "unauthorized" };
    const [revoked] = await tx
      .update(invite)
      .set({ revokedAt: new Date(), revokedById: actorId })
      .where(and(eq(invite.id, inviteId), isNull(invite.acceptedAt), isNull(invite.revokedAt)))
      .returning({ id: invite.id, email: invite.email });
    if (!revoked) return { ok: false, error: "not_found" };
    await tx.insert(accountEvent).values({ type: "invite_revoked", actorId, inviteId: revoked.id, email: revoked.email });
    return { ok: true };
  });
}

/** The open, unexpired invite behind a link, or null. */
export async function findOpenInvite(token: string) {
  const [found] = await db
    .select({ email: invite.email, expiresAt: invite.expiresAt })
    .from(invite)
    .where(
      and(
        eq(invite.tokenHash, hashInviteToken(token)),
        isNull(invite.acceptedAt),
        isNull(invite.revokedAt),
        gt(invite.expiresAt, new Date()),
      ),
    );
  return found ?? null;
}

/** Consumes the invite and creates the member atomically; a concurrent revoke or second accept gets invite_invalid. */
export async function acceptInvite(token: string, name: string, password: string): Promise<Result<{ email: string }>> {
  try {
    return await db.transaction(async (tx) => {
      const [consumed] = await tx
        .update(invite)
        .set({ acceptedAt: new Date() })
        .where(
          and(
            eq(invite.tokenHash, hashInviteToken(token)),
            isNull(invite.acceptedAt),
            isNull(invite.revokedAt),
            gt(invite.expiresAt, new Date()),
          ),
        )
        .returning({ id: invite.id, email: invite.email });
      if (!consumed) return { ok: false as const, error: "invite_invalid" };
      const userId = await insertMember(tx, consumed.email, name, password);
      await tx.update(invite).set({ acceptedUserId: userId }).where(eq(invite.id, consumed.id));
      await tx
        .insert(accountEvent)
        .values({ type: "invite_accepted", actorId: userId, targetUserId: userId, inviteId: consumed.id, email: consumed.email });
      return { ok: true as const, email: consumed.email };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "already_member" };
    throw error;
  }
}

async function setCredentialPassword(tx: Tx, userId: string, hash: string) {
  // The member first, always: a sign-in that is being finished waits here, and then sees the new password.
  await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("no key update");
  await tx
    .update(account)
    .set({ password: hash, updatedAt: new Date() })
    .where(and(eq(account.userId, userId), eq(account.providerId, "credential")));
  // Any password change ends reset links still in someone's mailbox.
  await tx.delete(passwordReset).where(eq(passwordReset.userId, userId));
}

/**
 * Creates a one-hour reset link for an active member, replacing their previous one. Returns null for an unknown or
 * deactivated address; the caller answers the same either way.
 */
export async function requestPasswordReset(email: string, ip = "cli"): Promise<{ token: string; email: string } | null> {
  const normalized = normalizeEmail(email);
  return db.transaction(async (tx) => {
    await lockAccess(tx, true);
    // Locked so two requests at once still leave one open link.
    const [member] = await tx.select({ id: user.id, deactivatedAt: user.deactivatedAt }).from(user).where(eq(user.email, normalized)).for("update");
    if (!member || member.deactivatedAt) return null;
    const now = new Date();
    await tx.delete(passwordReset).where(sql`${passwordReset.userId} = ${member.id} or ${passwordReset.expiresAt} < ${now}`);
    const { token, tokenHash } = createInviteToken();
    await tx.insert(passwordReset).values({ userId: member.id, tokenHash, expiresAt: new Date(now.getTime() + RESET_TTL_MS) });
    // The visitor's address makes a reset requested by someone else traceable.
    await tx.insert(accountEvent).values({ type: "password_reset_requested", targetUserId: member.id, email: normalized, detail: ip });
    return { token, email: normalized };
  });
}

/** The address behind an open, unexpired reset link of an active member, or null. */
export async function findOpenReset(token: string) {
  const [found] = await db
    .select({ email: user.email })
    .from(passwordReset)
    .innerJoin(user, eq(user.id, passwordReset.userId))
    .where(and(eq(passwordReset.tokenHash, hashInviteToken(token)), gt(passwordReset.expiresAt, new Date()), isNull(user.deactivatedAt)));
  return found ?? null;
}

/**
 * What a revoked key's assistant proposed no longer waits for anyone. Locked in the order of ids, as an erasure does, so
 * that the two cannot wait for each other.
 */
export async function closeProposalsOf(tx: Tx, keyIds: string[]) {
  const mine = and(inArray(oceanProposal.sourceId, keyIds), eq(oceanProposal.state, "pending"));
  await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(mine).orderBy(oceanProposal.id).for("update");
  await tx.update(oceanProposal).set({ state: "expired", decidedAt: new Date(), errorCode: "key_revoked" }).where(mine);
}

/** Whoever got into an account could have invited themselves or an app of theirs: open invites and codes end with its password. */
async function endOffersOf(tx: Tx, memberId: string, actorId: string) {
  await tx.delete(connectionCode).where(eq(connectionCode.createdById, memberId));
  // Zernio logins they started and may still finish: nobody records them, and their profile is held long enough that a
  // colleague's "refresh" does not take the login found on it for one of ours.
  await tx.update(zernioConnect).set({ zernioConnectionId: "", expiresAt: new Date(Date.now() + 7 * 86_400_000) }).where(eq(zernioConnect.memberId, memberId));
  const revoked = await tx
    .update(invite)
    .set({ revokedAt: new Date(), revokedById: actorId })
    .where(and(eq(invite.createdById, memberId), isNull(invite.acceptedAt), isNull(invite.revokedAt)))
    .returning({ id: invite.id, email: invite.email });
  if (revoked.length) await tx.insert(accountEvent).values(revoked.map((r) => ({ type: "invite_revoked" as const, actorId, inviteId: r.id, email: r.email })));
  await endTemporaryPasswordsBy(tx, memberId, actorId);
  await distrustMailServerOf(tx, memberId, actorId);
  await noteIntegrationsOf(tx, memberId, actorId);
  await noteAccountsOf(tx, memberId, actorId);
}

/** What a "check them" notice lists at most, in characters. */
const NAMES_MAX = 4000;

/**
 * Accounts the member could still be in, closed ones too: they reactivated them, set the temporary password that was
 * then replaced, or in the last 30 days made the invite or answered for the mail server that carried the invite or the
 * reset link; nobody can tell who used it. Only a later password that did not pass through them settles it.
 */
async function noteAccountsOf(tx: Tx, memberId: string, actorId: string) {
  const answeredAt = (at: SQL) => sql`(select case when m.type in ('smtp_saved', 'smtp_confirmed') then m.actor_id end from ${accountEvent} m where m.type in ('smtp_saved', 'smtp_confirmed', 'smtp_removed', 'smtp_unconfirmed') and m.created_at <= ${at} order by m.created_at desc limit 1)`;
  const settledAfter = (at: SQL) => sql`exists (select 1 from ${accountEvent} l where l.target_user_id = ${user.id} and l.created_at > ${at} and (l.type = 'password_reset' or (l.type = 'temporary_password_set' and l.actor_id <> ${memberId})))`;
  const knew = sql`exists (select 1 from ${accountEvent} e where e.target_user_id = ${user.id} and ((e.type in ('temporary_password_set', 'member_reactivated') and e.actor_id = ${memberId}) or (e.type = 'password_reset' and e.created_at > now() - interval '30 days' and ${answeredAt(sql`e.created_at`)} = ${memberId})) and not ${settledAfter(sql`e.created_at`)})`;
  const joined = sql`exists (select 1 from ${invite} i where i.email = ${user.email} and i.accepted_at > now() - interval '30 days' and (i.created_by_id = ${memberId} or ${answeredAt(sql`i.accepted_at`)} = ${memberId}) and not ${settledAfter(sql`i.accepted_at`)})`;
  const accounts = await tx.select({ name: user.name }).from(user).where(and(eq(user.mustChangePassword, false), ne(user.id, memberId), or(knew, joined))).orderBy(user.name);
  if (accounts.length) await tx.insert(accountEvent).values({ type: "accounts_to_check", actorId, targetUserId: memberId, detail: accounts.map((a) => a.name).join(", ").slice(0, NAMES_MAX) });
}

/** Whoever set a temporary password knows it: those not replaced yet stop working. The person gets a new one or a reset link. */
async function endTemporaryPasswordsBy(tx: Tx, memberId: string, actorId: string) {
  const setBy = sql`(select e.actor_id from ${accountEvent} e where e.type = 'temporary_password_set' and e.target_user_id = ${user.id} order by e.created_at desc limit 1)`;
  const people = await tx.select({ id: user.id }).from(user).where(and(eq(user.mustChangePassword, true), ne(user.id, memberId), sql`${setBy} = ${memberId}`)).orderBy(user.id);
  for (const { id } of people) {
    await setCredentialPassword(tx, id, await hashPassword(createTemporaryPassword()));
    await endSessionsOf(tx, id);
    await tx.insert(accountEvent).values({ type: "temporary_password_ended", actorId, targetUserId: id });
  }
}

/**
 * Every reset link and invite goes through the system mail server, so whoever chose it can become any member. When the
 * one who answers for it (`updated_by_id`) loses access or changes their password, nothing is sent through it until a
 * member confirms it (`confirmSmtp`), and the links it may have carried end.
 */
async function distrustMailServerOf(tx: Tx, memberId: string, actorId: string) {
  const [server] = await tx
    .update(appSetting)
    .set({ value: sql`jsonb_set(${appSetting.value}::jsonb, '{trusted}', 'false')::text` })
    .where(and(eq(appSetting.name, "system_smtp"), eq(appSetting.updatedById, memberId), sql`${appSetting.value}::jsonb->>'trusted' = 'true'`))
    .returning({ host: sql<string>`${appSetting.value}::jsonb->>'host'` });
  if (!server) return;
  await tx.insert(accountEvent).values({ type: "smtp_unconfirmed", actorId, targetUserId: memberId, detail: server.host });
  await endMailedLinks(tx, actorId);
}

/** Ends every reset link and open invite: a mail server or mailbox the team no longer uses may have carried them. */
export async function endMailedLinks(tx: Tx, actorId: string) {
  await tx.delete(passwordReset);
  const revoked = await tx
    .update(invite)
    .set({ revokedAt: new Date(), revokedById: actorId })
    .where(and(isNull(invite.acceptedAt), isNull(invite.revokedAt)))
    .returning({ id: invite.id, email: invite.email });
  if (revoked.length) await tx.insert(accountEvent).values(revoked.map((r) => ({ type: "invite_revoked" as const, actorId, inviteId: r.id, email: r.email })));
}

const INTEGRATIONS = { system_smtp: "SMTP", slack: "Slack", zernio: "Zernio", runware: "Runware", openrouter: "OpenRouter" } as const;
/**
 * Integrations belong to the team, so they go on working when the member who saved them loses access. The history names
 * them: somebody who was in that account could have pointed one at an address of their own.
 */
async function noteIntegrationsOf(tx: Tx, memberId: string, actorId: string) {
  const [settings, meta, pilots, apps] = [
    await tx.select({ name: appSetting.name }).from(appSetting).where(and(eq(appSetting.updatedById, memberId), inArray(appSetting.name, Object.keys(INTEGRATIONS) as (keyof typeof INTEGRATIONS)[]))),
    await tx.select({ label: metaConnection.label }).from(metaConnection).where(eq(metaConnection.updatedById, memberId)),
    await tx.select({ name: adAccount.name }).from(managerAutopilot).innerJoin(adAccount, eq(adAccount.id, managerAutopilot.adAccountId)).where(and(eq(managerAutopilot.enabledById, memberId), eq(managerAutopilot.enabled, true))),
    await tx.select({ app: appConnection.app }).from(appConnection).where(and(eq(appConnection.createdById, memberId), eq(appConnection.state, "active"))),
  ];
  const names = [...settings.map((r) => INTEGRATIONS[r.name as keyof typeof INTEGRATIONS]), ...meta.map((r) => r.label), ...pilots.map((r) => `Autopilot: ${r.name.slice(0, 60)}`), ...apps.map((r) => (r.app === "hydrophone" ? "Hydrophone" : "MailOcean"))];
  if (names.length) await tx.insert(accountEvent).values({ type: "integrations_to_check", actorId, targetUserId: memberId, detail: names.sort().join(", ").slice(0, NAMES_MAX) });
}

/**
 * Revokes every API key, connection code and open invite a member made, and disconnects the AI assistants they signed in. Also when someone else had to restore their access: whoever got into the account
 * could have made a key that outlives the sessions.
 */
async function revokeKeysOf(tx: Tx, memberId: string, actorId: string) {
  await endOffersOf(tx, memberId, actorId);
  // The proposals of all their keys and assistants in one pass, in the order an erasure locks them: two passes could
  // each wait for it. The keys first, as when one is revoked.
  const held = await tx.select({ id: apiKey.id }).from(apiKey).where(and(eq(apiKey.createdById, memberId), isNull(apiKey.revokedAt))).orderBy(apiKey.id).for("update");
  const grants = await tx.select({ id: oauthGrant.id }).from(oauthGrant).where(and(eq(oauthGrant.userId, memberId), isNull(oauthGrant.revokedAt)));
  await closeProposalsOf(tx, [...held, ...grants].map((s) => s.id));
  await revokeGrantsOf(tx, memberId, actorId);
  const keys = await tx
    .update(apiKey)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKey.createdById, memberId), isNull(apiKey.revokedAt)))
    .returning({ id: apiKey.id, name: apiKey.name, last4: apiKey.last4 });
  if (!keys.length) return;
  await tx.insert(accountEvent).values(keys.map((k) => ({ type: "api_key_revoked" as const, actorId, detail: `${k.name} …${k.last4}` })));
}

/**
 * Ends every session of a member. Their assistants' grants are locked first: deleting a session also writes to the tokens
 * it gave out, and disconnecting an assistant locks the grant before its tokens.
 */
async function endSessionsOf(tx: Tx, memberId: string) {
  await tx.select({ id: oauthGrant.id }).from(oauthGrant).where(eq(oauthGrant.userId, memberId)).orderBy(oauthGrant.id).for("update");
  await tx.delete(session).where(eq(session.userId, memberId));
}

/** Consumes the link and sets the password; every session of the member ends (a stolen one included) and their API keys stop. */
export async function resetPassword(token: string, password: string, ip = "cli"): Promise<Result<{ email: string }>> {
  const hashed = await hashPassword(password);
  const open = and(eq(passwordReset.tokenHash, hashInviteToken(token)), gt(passwordReset.expiresAt, new Date()));
  return db.transaction(async (tx) => {
    // The member first, like everything else that ends their links; the delete then decides who used this one.
    const [asked] = await tx.select({ userId: passwordReset.userId }).from(passwordReset).where(open);
    if (!asked) return { ok: false, error: "reset_invalid" };
    await lockAccess(tx);
    const [member] = await tx.select({ email: user.email, deactivatedAt: user.deactivatedAt }).from(user).where(eq(user.id, asked.userId)).for("no key update");
    const [link] = await tx.delete(passwordReset).where(open).returning({ userId: passwordReset.userId });
    if (!link || !member || member.deactivatedAt) return { ok: false, error: "reset_invalid" };
    await setCredentialPassword(tx, link.userId, hashed);
    await tx.update(user).set({ mustChangePassword: false }).where(eq(user.id, link.userId));
    await endSessionsOf(tx, link.userId);
    await tx.insert(accountEvent).values({ type: "password_reset", actorId: link.userId, targetUserId: link.userId, detail: ip });
    await revokeKeysOf(tx, link.userId, link.userId);
    return { ok: true, email: member.email };
  });
}

/** What the actor needs, asked in the transaction. The actions ask for more: `stillProven`, their own password. */
export type Allowed = (tx: Tx) => Promise<boolean>;

/** What ends a member's access whatever session they have. A sign-out, or a session that ran out, writes none of these. */
const ACCESS_ENDS = ["member_deactivated", "password_reset", "password_changed", "temporary_password_set", "temporary_password_ended"] as const;
/** How often that happened to a member: what `stillStands` compares, also in another process. Counted, not timed: an event carries the time its transaction began, which may be before what it ends. */
export const accessEnds = (tx: Tx, memberId: string) => tx.$count(accountEvent, and(eq(accountEvent.targetUserId, memberId), inArray(accountEvent.type, [...ACCESS_ENDS])));

/** Whether a member is active and nothing ended their access since `ends` was counted. */
export const stillStands = (memberId: string, ends: number): Allowed => async (tx) => (await actorIsActive(tx, memberId)) && (await accessEnds(tx, memberId)) === ends;

/**
 * For what a member confirms and leaves running (a video on its way to Meta takes minutes): asks `allowed` now, and
 * answers what is asked before each later write instead. That holds while the member is active and nothing ended their
 * access since, so signing out stops nothing they confirmed, and a reset, a new password or a deactivation does, also
 * after a reactivation. Null: not allowed now.
 */
export async function confirmed(tx: Tx, memberId: string, allowed: Allowed): Promise<Allowed | null> {
  if (!(await allowed(tx))) return null;
  return stillStands(memberId, await accessEnds(tx, memberId));
}

/** How long a temporary password works. */
export const TEMPORARY_HOURS = 72;

/** Whether the temporary password a member has (`mustChangePassword`) was set recently enough to work. */
async function temporaryIsFresh(tx: Tx, userId: string) {
  const [set] = await tx.select({ at: accountEvent.createdAt }).from(accountEvent).where(and(eq(accountEvent.type, "temporary_password_set"), eq(accountEvent.targetUserId, userId))).orderBy(desc(accountEvent.createdAt)).limit(1);
  return Boolean(set && Date.now() - set.at.getTime() < TEMPORARY_HOURS * 3_600_000);
}

/** Generates a temporary password, ends every session of the target, revokes their API keys and forces a change at next sign-in. */
export async function setTemporaryPassword(actorId: string, targetId: string, allowed: Allowed = (tx) => actorIsActive(tx, actorId)): Promise<Result<{ password: string }>> {
  if (actorId === targetId) return { ok: false, error: "self" };
  const password = createTemporaryPassword();
  const hashed = await hashPassword(password);
  return db.transaction(async (tx) => {
    await lockAccess(tx);
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [target] = await tx.select({ deactivatedAt: user.deactivatedAt }).from(user).where(eq(user.id, targetId));
    if (!target) return { ok: false, error: "not_found" };
    if (target.deactivatedAt) return { ok: false, error: "inactive" };
    await setCredentialPassword(tx, targetId, hashed);
    await tx.update(user).set({ mustChangePassword: true }).where(eq(user.id, targetId));
    await endSessionsOf(tx, targetId);
    await tx.insert(accountEvent).values({ type: "temporary_password_set", actorId, targetUserId: targetId });
    await revokeKeysOf(tx, targetId, actorId);
    return { ok: true, password };
  });
}

export async function deactivateMember(actorId: string, targetId: string, allowed: Allowed = (tx) => actorIsActive(tx, actorId)): Promise<Result> {
  if (actorId === targetId) return { ok: false, error: "self" };
  return db.transaction(async (tx) => {
    await lockAccess(tx);
    // The actor stays active and is not the target, so at least one active member always remains.
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [target] = await tx
      .update(user)
      .set({ deactivatedAt: new Date() })
      .where(and(eq(user.id, targetId), isNull(user.deactivatedAt)))
      .returning({ id: user.id });
    if (!target) return { ok: false, error: "not_found" };
    await endSessionsOf(tx, targetId);
    // A link requested before the deactivation must not work again after a reactivation.
    await tx.delete(passwordReset).where(eq(passwordReset.userId, targetId));
    await tx.insert(accountEvent).values({ type: "member_deactivated", actorId, targetUserId: targetId });
    await revokeKeysOf(tx, targetId, actorId);
    return { ok: true };
  });
}

export async function reactivateMember(actorId: string, targetId: string, allowed: Allowed = (tx) => actorIsActive(tx, actorId)): Promise<Result> {
  return db.transaction(async (tx) => {
    await lockAccess(tx);
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [target] = await tx
      .update(user)
      .set({ deactivatedAt: null })
      .where(and(eq(user.id, targetId), isNotNull(user.deactivatedAt)))
      .returning({ id: user.id });
    if (!target) return { ok: false, error: "not_found" };
    await tx.insert(accountEvent).values({ type: "member_reactivated", actorId, targetUserId: targetId });
    return { ok: true };
  });
}

async function currentPasswordHash(userId: string, conn: Tx | typeof db = db) {
  const [credential] = await conn
    .select({ password: account.password })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "credential")));
  return credential?.password ?? null;
}

/** Signing in again in the same browser ends the session it had: its cookie is gone, so nobody could sign it out any more. */
export async function endReplacedSession(oldToken: string, newToken: string) {
  if (oldToken === newToken) return;
  await db.transaction(async (tx) => {
    const [old] = await tx.select({ id: session.id, userId: session.userId }).from(session).where(eq(session.token, oldToken));
    if (!old) return;
    // The grants first, as in `endSessionsOf`.
    await tx.select({ id: oauthGrant.id }).from(oauthGrant).where(eq(oauthGrant.userId, old.userId)).orderBy(oauthGrant.id).for("update");
    await tx.delete(session).where(eq(session.id, old.id));
  });
}

/**
 * Whether a sign-in may keep the session it just made. The library checks the password first and stores the session
 * later; a reset, a password change or a deactivation in between ended every session but this one. Asked again here with
 * the member locked, as each of them locks it: either it is seen here, or it sees this session and ends it.
 */
export async function confirmSignIn(made: { id: string; userId: string }, password: unknown): Promise<boolean> {
  const hash = await currentPasswordHash(made.userId);
  const right = hash !== null && typeof password === "string" && (await verifyPassword({ hash, password }));
  return db.transaction(async (tx) => {
    const [member] = await tx.select({ deactivatedAt: user.deactivatedAt, temporary: user.mustChangePassword }).from(user).where(eq(user.id, made.userId)).for("no key update");
    if (right && member && !member.deactivatedAt && (await currentPasswordHash(made.userId, tx)) === hash && (!member.temporary || (await temporaryIsFresh(tx, made.userId)))) {
      await tx.update(user).set({ lastSignInAt: new Date() }).where(eq(user.id, made.userId));
      return true;
    }
    await tx.delete(session).where(eq(session.id, made.id));
    return false;
  });
}

/**
 * Locks a member who is changing their password and says whether what was checked before still holds: the session that
 * asks was not ended, and the password is the one they gave. Otherwise an old password would replace the one a reset set.
 */
async function stillTheirs(tx: Tx, userId: string, sessionToken: string, hash: string | null) {
  await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("no key update");
  const [current] = await tx.select({ id: session.id }).from(session).where(and(eq(session.userId, userId), eq(session.token, sessionToken), gt(session.expiresAt, new Date())));
  return Boolean(current) && (await currentPasswordHash(userId, tx)) === hash;
}

/** Checks a member's own password before a step a stolen session alone must not take; `stillProven` asks again in its transaction. */
export async function provePassword({ id, sessionId }: SignedIn, password: string): Promise<Result<{ hash: string }>> {
  // A field left empty is no guess: it costs no try.
  if (!password) return { ok: false, error: "wrong_password" };
  // Also not a way to guess it: counted before the check, so many at once get no more. Per session, so that a stolen one
  // does not use up the member's own tries, and per member, so that several sessions are no more tries than a few. The
  // session first: refused there, a try is not counted for the member.
  const keys = [[`password-change:${sessionId}`, 5], [`password-change:all:${id}`, 20]] as const;
  if (!keys.every(([key, limit]) => allow(key, limit, 15 * 60_000))) return { ok: false, error: "rate_limited" };
  const hash = await currentPasswordHash(id);
  if (!hash || !(await verifyPassword({ hash, password }))) return { ok: false, error: "wrong_password" };
  for (const [key] of keys) giveBack(key);
  return { ok: true, hash };
}

/** Under the member's lock: they are still signed in and the password is still the one they gave. */
export const stillProven = async (tx: Tx, by: SignedIn, hash: string) => (await stillSignedIn(tx, by.id, by.sessionId)) && (await currentPasswordHash(by.id, tx)) === hash;

/**
 * Own password change: verifies the current one and ends every session, also the one that asks: a copy of its cookie would
 * go on working. The caller signs the member in again. Open invites end too; API keys and assistants stay (the page says so).
 */
export async function changeOwnPassword(userId: string, sessionToken: string, current: string, next: string): Promise<Result> {
  const [asking] = await db.select({ id: session.id }).from(session).where(and(eq(session.userId, userId), eq(session.token, sessionToken)));
  if (!asking) return { ok: false, error: "unauthorized" };
  const proof = await provePassword({ id: userId, sessionId: asking.id }, current);
  if (!proof.ok) return proof;
  const hashed = await hashPassword(next);
  return db.transaction(async (tx): Promise<Result> => {
    await lockAccess(tx);
    if (!(await stillTheirs(tx, userId, sessionToken, proof.hash))) return { ok: false, error: "unauthorized" };
    await setCredentialPassword(tx, userId, hashed);
    await endSessionsOf(tx, userId);
    await tx.insert(accountEvent).values({ type: "password_changed", actorId: userId, targetUserId: userId });
    await endOffersOf(tx, userId, userId);
    return { ok: true };
  });
}

/** Replaces a temporary password; must differ from it. Ends every session, like `changeOwnPassword`. */
export async function replaceTemporaryPassword(userId: string, sessionToken: string, next: string): Promise<Result> {
  const hash = await currentPasswordHash(userId);
  if (hash && (await verifyPassword({ hash, password: next }))) return { ok: false, error: "same_as_temporary" };
  const hashed = await hashPassword(next);
  return db.transaction(async (tx): Promise<Result> => {
    await lockAccess(tx);
    if (!(await stillTheirs(tx, userId, sessionToken, hash))) return { ok: false, error: "unauthorized" };
    if (!(await temporaryIsFresh(tx, userId))) return { ok: false, error: "temporary_expired" };
    await setCredentialPassword(tx, userId, hashed);
    await tx.update(user).set({ mustChangePassword: false }).where(eq(user.id, userId));
    await endSessionsOf(tx, userId);
    await tx.insert(accountEvent).values({ type: "password_changed", actorId: userId, targetUserId: userId, detail: "temporary_replaced" });
    return { ok: true };
  });
}

export async function updateProfile(userId: string, values: { name?: string; locale?: string }) {
  await db.update(user).set(values).where(eq(user.id, userId));
}

export async function getTeam() {
  const actor = alias(user, "actor");
  const target = alias(user, "target");
  const eventsWhere = (where?: SQL) =>
    db
      .select({
        id: accountEvent.id,
        type: accountEvent.type,
        actor: actor.name,
        actorEmail: actor.email,
        target: target.name,
        targetEmail: target.email,
        email: accountEvent.email,
        detail: accountEvent.detail,
        createdAt: accountEvent.createdAt,
      })
      .from(accountEvent)
      .leftJoin(actor, eq(actor.id, accountEvent.actorId))
      .leftJoin(target, eq(target.id, accountEvent.targetUserId))
      .where(where)
      .orderBy(desc(accountEvent.createdAt))
      .limit(50);
  const [members, invites, events, notices] = await Promise.all([
    db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        deactivatedAt: user.deactivatedAt,
        lastSignInAt: user.lastSignInAt,
        // A temporary password that ended or ran out: only a new one (or a reset by email) lets them in. Drizzle writes a
        // selected column without its table, which would be the event's own id in here.
        needsPassword: sql<boolean>`${user.mustChangePassword} and coalesce((select e.type = 'temporary_password_ended' or e.created_at < now() - make_interval(hours => ${TEMPORARY_HOURS}::int) from ${accountEvent} e where e.type in ('temporary_password_set', 'temporary_password_ended') and e.target_user_id = "user"."id" order by e.created_at desc limit 1), true)`,
      })
      .from(user)
      .orderBy(user.name),
    db
      .select({ id: invite.id, email: invite.email, expiresAt: invite.expiresAt, createdBy: user.name })
      .from(invite)
      .innerJoin(user, eq(user.id, invite.createdById))
      .where(and(isNull(invite.acceptedAt), isNull(invite.revokedAt), gt(invite.expiresAt, new Date())))
      .orderBy(invite.expiresAt),
    eventsWhere(),
    // What somebody has to check stays in sight for 30 days, however much was done since.
    eventsWhere(and(inArray(accountEvent.type, ["accounts_to_check", "integrations_to_check"]), sql`${accountEvent.createdAt} > now() - interval '30 days'`)),
  ]);
  const shown = new Set(events.map((e) => e.id));
  return { members, invites, events: [...events, ...notices.filter((e) => !shown.has(e.id))] };
}

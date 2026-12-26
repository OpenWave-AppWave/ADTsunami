import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { accountEvent, apiKey, invite, passwordReset, session, user } from "@/db/schema";
import { db } from "@/lib/db";
import {
  acceptInvite,
  changeOwnPassword,
  confirmed,
  createInvite,
  createMember,
  deactivateMember,
  findOpenInvite,
  findOpenReset,
  memberName,
  reactivateMember,
  replaceTemporaryPassword,
  requestPasswordReset,
  resetPassword,
  revokeInvite,
  setTemporaryPassword,
  stillSignedIn,
} from "@/lib/team";
import { hashInviteToken } from "@/lib/tokens";
import { signedIn } from "@/test/signed-in";
import { verifyPassword } from "better-auth/crypto";
import { account } from "@/db/schema";

const email = (label: string) => `${label}.${randomBytes(4).toString("hex")}@db-test.example`;
const password = () => `db-test-${randomBytes(12).toString("hex")}`;

async function member(label: string) {
  const result = await createMember(email(label), label, password());
  if (!result.ok) throw new Error(result.error);
  return result.userId;
}

const isActive = async (id: string) => !(await db.select().from(user).where(eq(user.id, id)))[0].deactivatedAt;

afterAll(async () => {
  await db.$client.end();
});

describe("what a member confirmed and left running", () => {
  /** A signed-in member who confirmed something, and whether it may still go on. */
  async function confirming() {
    const by = await signedIn(await member("Confirms"));
    const stands = await db.transaction((tx) => confirmed(tx, by.id, (own) => stillSignedIn(own, by.id, by.sessionId)));
    if (!stands) throw new Error("not signed in");
    return { by, stands: () => db.transaction(stands) };
  }

  it("goes on after a sign-out and a new sign-in, and needs a session to begin", async () => {
    const { by, stands } = await confirming();
    await db.delete(session).where(eq(session.userId, by.id));
    expect(await stands()).toBe(true);
    await signedIn(by.id);
    expect(await stands()).toBe(true);
    expect(await db.transaction((tx) => confirmed(tx, by.id, (own) => stillSignedIn(own, by.id, by.sessionId)))).toBeNull();
  });

  it.each([
    ["a deactivation, also after a reactivation", async (id: string, colleague: string) => {
      await deactivateMember(colleague, id);
      await reactivateMember(colleague, id);
    }],
    ["a password reset", async (id: string) => {
      const token = randomBytes(16).toString("hex");
      await db.insert(passwordReset).values({ userId: id, tokenHash: hashInviteToken(token), expiresAt: new Date(Date.now() + 60_000) });
      expect(await resetPassword(token, password())).toMatchObject({ ok: true });
    }],
    ["a temporary password", async (id: string, colleague: string) => void expect(await setTemporaryPassword(colleague, id)).toMatchObject({ ok: true })],
  ])("ends with %s", async (_, ends) => {
    const { by, stands } = await confirming();
    await ends(by.id, await member("Colleague"));
    expect(await stands()).toBe(false);
  });

  it("ends with a new password of their own", async () => {
    const own = password();
    const made = await createMember(email("own"), "Own", own);
    if (!made.ok) throw new Error(made.error);
    const by = await signedIn(made.userId);
    const stands = await db.transaction((tx) => confirmed(tx, by.id, async () => true));
    const [{ token }] = await db.select({ token: session.token }).from(session).where(eq(session.id, by.sessionId));
    expect(await changeOwnPassword(by.id, token, own, password())).toEqual({ ok: true });
    expect(await db.transaction(stands!)).toBe(false);
  });
});

describe("deactivation", () => {
  it("refuses self-deactivation", async () => {
    const a = await member("self");
    expect(await deactivateMember(a, a)).toEqual({ ok: false, error: "self" });
  });

  it("never leaves zero active members when two members deactivate each other at once", async () => {
    const a = await member("mutual-a");
    const b = await member("mutual-b");
    const results = await Promise.all([deactivateMember(a, b), deactivateMember(b, a)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: "unauthorized" }]);
    expect([await isActive(a), await isActive(b)].filter(Boolean)).toHaveLength(1);
  });

  it("ends the target's sessions and revokes their open invites with an event each", async () => {
    const actor = await member("deact-actor");
    const target = await member("deact-target");
    await db.insert(session).values({ id: randomBytes(8).toString("hex"), token: randomBytes(16).toString("hex"), userId: target, expiresAt: new Date(Date.now() + 60_000), updatedAt: new Date() });
    const invited = email("deact-invitee");
    expect((await createInvite(target, invited)).ok).toBe(true);

    expect(await deactivateMember(actor, target)).toEqual({ ok: true });
    expect(await db.select().from(session).where(eq(session.userId, target))).toEqual([]);
    const [open] = await db.select().from(invite).where(eq(invite.email, invited));
    expect(open.revokedAt).not.toBeNull();
    const events = await db.select().from(accountEvent).where(eq(accountEvent.email, invited));
    expect(events.map((e) => e.type).sort()).toEqual(["invite_created", "invite_revoked"]);
  });

  it("stops a deactivated member from acting", async () => {
    const actor = await member("gone-actor");
    const other = await member("gone-other");
    const third = await member("gone-third");
    await deactivateMember(other, actor);
    const unauthorized = { ok: false, error: "unauthorized" };
    expect(await createInvite(actor, email("late"))).toEqual(unauthorized);
    expect(await setTemporaryPassword(actor, third)).toEqual(unauthorized);
    expect(await reactivateMember(actor, actor)).toEqual(unauthorized);
    expect(await deactivateMember(actor, third)).toEqual(unauthorized);
  });

  it("serialises members acting on each other instead of deadlocking", async () => {
    const a = await member("cross-a");
    const b = await member("cross-b");
    const results = await Promise.all([setTemporaryPassword(a, b), deactivateMember(b, a)]);
    expect(results.every((r) => r.ok || r.error === "unauthorized")).toBe(true);
  });

  it("does not hand out temporary passwords for deactivated members", async () => {
    const actor = await member("temp-actor");
    const target = await member("temp-target");
    await deactivateMember(actor, target);
    expect(await setTemporaryPassword(actor, target)).toEqual({ ok: false, error: "inactive" });
  });
});

describe("invites", () => {
  it("lets exactly one of two concurrent accepts succeed", async () => {
    const actor = await member("race-accept");
    const created = await createInvite(actor, email("race-invitee"));
    if (!created.ok) throw new Error(created.error);
    const results = await Promise.all([acceptInvite(created.token, "One", password()), acceptInvite(created.token, "Two", password())]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, error: "invite_invalid" });
  });

  it("gives accept-versus-revoke exactly one winner", async () => {
    const actor = await member("race-revoke");
    const invitee = email("race-revoked");
    const created = await createInvite(actor, invitee);
    if (!created.ok) throw new Error(created.error);
    const [row] = await db.select().from(invite).where(eq(invite.email, invitee));
    const [accepted, revoked] = await Promise.all([acceptInvite(created.token, "Racer", password()), revokeInvite(actor, row.id)]);
    expect([accepted.ok, revoked.ok].filter(Boolean)).toHaveLength(1);
    const members = await db.select().from(user).where(eq(user.email, invitee));
    expect(members).toHaveLength(accepted.ok ? 1 : 0);
  });

  it("refuses expired invites and allows a fresh one for the same email", async () => {
    const actor = await member("expiry");
    const invitee = email("expired");
    const first = await createInvite(actor, invitee);
    if (!first.ok) throw new Error(first.error);
    await db.update(invite).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invite.email, invitee));
    expect(await findOpenInvite(first.token)).toBeNull();
    expect(await acceptInvite(first.token, "Late", password())).toEqual({ ok: false, error: "invite_invalid" });
    expect((await createInvite(actor, invitee)).ok).toBe(true);
  });

  it("binds the account to the invited email, case-insensitively", async () => {
    const actor = await member("binding");
    const invitee = email("Bound").replace("bound", "BOUND");
    const created = await createInvite(actor, invitee);
    if (!created.ok) throw new Error(created.error);
    expect(await acceptInvite(created.token, "Bound", password())).toEqual({ ok: true, email: invitee.toLowerCase() });
    expect(await createInvite(actor, invitee.toUpperCase())).toEqual({ ok: false, error: "already_member" });
  });
});

describe("password reset by email", () => {
  const credential = async (id: string) => (await db.select({ password: account.password }).from(account).where(eq(account.userId, id)))[0].password ?? "";

  it("answers null for unknown and deactivated addresses and keeps one open link per member", async () => {
    expect(await requestPasswordReset(email("nobody"))).toBeNull();
    const admin = await member("reset-admin");
    const address = email("reset-off");
    const created = await createMember(address, "Off", password());
    if (!created.ok) throw new Error(created.error);
    await deactivateMember(admin, created.userId);
    expect(await requestPasswordReset(address)).toBeNull();

    const id = await member("reset-twice");
    const [row] = await db.select({ email: user.email }).from(user).where(eq(user.id, id));
    const first = await requestPasswordReset(` ${row.email.toUpperCase()} `);
    const second = await requestPasswordReset(row.email);
    expect(first?.email).toBe(row.email);
    expect(await findOpenReset(first!.token)).toBeNull();
    expect(await findOpenReset(second!.token)).toEqual({ email: row.email });
    expect(await db.select().from(passwordReset).where(eq(passwordReset.userId, id))).toHaveLength(1);
    const events = await db.select({ type: accountEvent.type }).from(accountEvent).where(eq(accountEvent.targetUserId, id));
    expect(events.filter((e) => e.type === "password_reset_requested")).toHaveLength(2);
  });

  it("sets the password once, ends every session and records the event", async () => {
    const id = await member("reset-use");
    const [row] = await db.select({ email: user.email }).from(user).where(eq(user.id, id));
    await db.update(user).set({ mustChangePassword: true }).where(eq(user.id, id));
    await db.insert(session).values({ id: randomBytes(8).toString("hex"), token: randomBytes(16).toString("hex"), userId: id, expiresAt: new Date(Date.now() + 3_600_000), createdAt: new Date(), updatedAt: new Date() });
    const link = await requestPasswordReset(row.email);
    const next = password();

    expect(await resetPassword(link!.token, next)).toEqual({ ok: true, email: row.email });
    expect(await verifyPassword({ hash: await credential(id), password: next })).toBe(true);
    expect(await db.select().from(session).where(eq(session.userId, id))).toHaveLength(0);
    expect((await db.select({ must: user.mustChangePassword }).from(user).where(eq(user.id, id)))[0].must).toBe(false);
    expect(await db.select({ type: accountEvent.type }).from(accountEvent).where(eq(accountEvent.actorId, id))).toEqual([{ type: "password_reset" }]);
    expect(await resetPassword(link!.token, password())).toEqual({ ok: false, error: "reset_invalid" });
  });

  it("refuses expired links, links of deactivated members and links outlived by another password change", async () => {
    const admin = await member("reset-admin2");
    const expired = await member("reset-expired");
    const [e] = await db.select({ email: user.email }).from(user).where(eq(user.id, expired));
    const old = await requestPasswordReset(e.email);
    await db.update(passwordReset).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(passwordReset.tokenHash, hashInviteToken(old!.token)));
    expect(await findOpenReset(old!.token)).toBeNull();
    expect(await resetPassword(old!.token, password())).toEqual({ ok: false, error: "reset_invalid" });

    const off = await member("reset-deactivated");
    const [o] = await db.select({ email: user.email }).from(user).where(eq(user.id, off));
    const offLink = await requestPasswordReset(o.email);
    const before = await credential(off);
    await deactivateMember(admin, off);
    expect(await findOpenReset(offLink!.token)).toBeNull();
    expect(await resetPassword(offLink!.token, password())).toEqual({ ok: false, error: "reset_invalid" });
    expect(await credential(off)).toBe(before);
    // Reactivation does not bring the old link back.
    await reactivateMember(admin, off);
    expect(await findOpenReset(offLink!.token)).toBeNull();

    const changed = await member("reset-changed");
    const [c] = await db.select({ email: user.email }).from(user).where(eq(user.id, changed));
    const stale = await requestPasswordReset(c.email);
    await setTemporaryPassword(admin, changed);
    expect(await findOpenReset(stale!.token)).toBeNull();
  });

  it("stops the member's API keys when their access is restored, not when they change their own password", async () => {
    const admin = await member("keys-admin");
    const target = await member("keys-target");
    const [t] = await db.select({ email: user.email }).from(user).where(eq(user.id, target));
    const add = async (label: string) => (await db.insert(apiKey).values({ name: label, scopes: ["read"], hash: `${label}-${target}`, last4: "0000", createdById: target }).returning({ id: apiKey.id }))[0].id;
    const revoked = async (id: string) => (await db.select().from(apiKey).where(eq(apiKey.id, id)))[0].revokedAt !== null;
    const first = await add("first");
    const others = (await db.insert(apiKey).values({ name: "admin", scopes: ["read"], hash: `admin-${admin}`, last4: "0000", createdById: admin }).returning({ id: apiKey.id }))[0].id;
    await setTemporaryPassword(admin, target);
    expect(await revoked(first)).toBe(true);
    const second = await add("second");
    const link = await requestPasswordReset(t.email);
    await resetPassword(link!.token, password());
    expect(await revoked(second)).toBe(true);
    expect(await revoked(others)).toBe(false);
    await db.delete(apiKey).where(eq(apiKey.id, others));
  });
});

describe("own password change", () => {
  const withSession = async (id: string) => {
    const token = randomBytes(16).toString("hex");
    await db.insert(session).values({ id: randomBytes(8).toString("hex"), token, userId: id, expiresAt: new Date(Date.now() + 3_600_000), createdAt: new Date(), updatedAt: new Date() });
    return token;
  };
  const events = (id: string) => db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, id));

  it("records the change", async () => {
    const current = password();
    const created = await createMember(email("own-change"), "Own", current);
    if (!created.ok) throw new Error(created.error);
    const id = created.userId;
    const token = await withSession(id);

    expect(await changeOwnPassword(id, token, current, password())).toEqual({ ok: true });
    expect(await events(id)).toEqual([{ type: "password_changed", detail: null }]);
  });

  it("refuses the sixth attempt within 15 minutes", async () => {
    const id = await member("own-guess");
    const token = await withSession(id);
    for (let i = 0; i < 5; i++) expect(await changeOwnPassword(id, token, "wrong", password())).toEqual({ ok: false, error: "wrong_password" });
    expect(await changeOwnPassword(id, token, "wrong", password())).toEqual({ ok: false, error: "rate_limited" });
  });

  it("records a replaced temporary password", async () => {
    const [id, admin] = [await member("own-temporary"), await member("temporary-setter")];
    await setTemporaryPassword(admin, id);
    expect(await replaceTemporaryPassword(id, await withSession(id), password())).toEqual({ ok: true });
    expect(await events(id)).toContainEqual({ type: "password_changed", detail: "temporary_replaced" });
  });
});

describe("member names", () => {
  it("are one line without links, because invite mail quotes them", () => {
    for (const ok of ["Ola Sprzedaż", "Jan K.", "Anna-Maria O'Neil", "J.Kowalski"]) expect(memberName.safeParse(ok).success).toBe(true);
    for (const bad of ["", "Ola\nBcc: x", "Verify at https://evil.example", "go to www.evil", "evil.com support", "evil。com", "evil．com", "evil｡com", "ｅvil.ｃom", "195.1.2.3/x"]) expect(memberName.safeParse(bad).success).toBe(false);
  });
});

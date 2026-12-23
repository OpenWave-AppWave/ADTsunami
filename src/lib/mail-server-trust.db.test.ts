import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, gte, isNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, appSetting, invite, metaConnection, notification, session, user } from "@/db/schema";
import { db } from "@/lib/db";
import { sendPendingNotifications } from "@/lib/notifications";
import { clearSmtp, confirmSmtp, saveSmtp, sendSystemMail, sendSystemMails, smtpConfigured, smtpStatus } from "@/lib/system-mail";
import { acceptInvite, changeOwnPassword, confirmSignIn, createInvite, createMember, deactivateMember, findOpenInvite, findOpenReset, getTeam, provePassword, reactivateMember, replaceTemporaryPassword, requestPasswordReset, resetPassword, setTemporaryPassword } from "@/lib/team";
import { hashInviteToken } from "@/lib/tokens";
import { signedIn } from "@/test/signed-in";

/** What each server was given: whoever runs it reads all of it. */
const carried: { host: string; to: string; text: string }[] = [];
vi.mock("@/lib/mail-connection", async (original) => ({
  ...(await original<object>()),
  createSmtpTransport: async ({ host }: { host: string }) => ({ sendMail: async (m: { to: string; text: string }) => host.startsWith("slow.") && m.to === "stuck@example.com" ? new Promise(() => {}) : void carried.push({ host, to: m.to, text: m.text }), close: () => {} }),
}));

const fresh = () => `Gx7-${randomBytes(12).toString("hex")}`;
const server = (host: string) => ({ host, port: 587, username: "u", password: "server-secret", fromEmail: `no-reply@${host}`, fromName: "ADTsunami" });
const works = async () => null;
type Person = { id: string; email: string; password: string };
const person = async (name: string): Promise<Person> => {
  const [email, password] = [`${name}.${randomBytes(5).toString("hex")}@db-test.example`, fresh()];
  const made = await createMember(email, name, password);
  if (!made.ok) throw new Error(made.error);
  return { id: made.userId, email, password };
};
const save = async (who: Person, host: string) => saveSmtp(server(host), await signedIn(who.id), who.password, works);
const confirm = async (who: Person, password = who.password) => confirmSmtp(await signedIn(who.id), password, (await smtpStatus())!.updatedAt.toISOString());
/** What the public form does for an address, then the token its mail carried on `host`. */
const askForReset = async (email: string) => {
  if (!(await smtpConfigured())) return;
  const link = await requestPasswordReset(email);
  if (link) await sendSystemMail({ to: link.email, subject: "Reset", text: link.token });
};
const caught = (host: string, to: string) => carried.findLast((m) => m.host === host && m.to === to)?.text;

let [thief, victim, admin]: Person[] = [];
beforeEach(async () => {
  await db.delete(appSetting).where(eq(appSetting.name, "system_smtp"));
  [thief, victim, admin] = [await person("thief"), await person("victim"), await person("admin")];
  carried.length = 0;
});
afterAll(async () => {
  await db.delete(appSetting).where(eq(appSetting.name, "system_smtp"));
  await db.$client.end();
});

const ends = {
  "a deactivation": async (p: Person) => void (await deactivateMember(admin.id, p.id)),
  "a temporary password": async (p: Person) => {
    const made = await setTemporaryPassword(admin.id, p.id);
    if (made.ok) p.password = made.password;
  },
  "their own password change": async (p: Person) => {
    const { sessionId } = await signedIn(p.id);
    const [{ token }] = await db.select({ token: session.token }).from(session).where(eq(session.id, sessionId));
    const old = p.password;
    p.password = fresh();
    expect(await changeOwnPassword(p.id, token, old, p.password)).toEqual({ ok: true });
  },
  "a reset": async (p: Person) => {
    const link = await requestPasswordReset(p.email);
    p.password = fresh();
    expect(await resetPassword(link!.token, p.password)).toMatchObject({ ok: true });
  },
};

describe.each(Object.entries(ends))("a mail server whose member lost access by %s", (_name, end) => {
  it("carries no reset link or invite, and the ones it had open nothing", async () => {
    expect(await save(thief, "smtp.thief.example")).toEqual({ ok: true });
    // Asked for while it was trusted, kept for later.
    await askForReset(victim.email);
    const early = caught("smtp.thief.example", victim.email);
    const invited = await createInvite(admin.id, `new.${victim.email}`);
    if (!invited.ok) throw new Error(invited.error);
    expect(early).toBeTruthy();

    await end(thief);
    carried.length = 0;
    await askForReset(victim.email);
    expect(await sendSystemMail({ to: "x@example.com", subject: "Invite", text: "link" })).toBe("unconfirmed");
    expect(carried).toEqual([]);
    expect(await resetPassword(early!, fresh())).toEqual({ ok: false, error: "reset_invalid" });
    expect(await acceptInvite(invited.token, "Thief", fresh())).toEqual({ ok: false, error: "invite_invalid" });
    expect(await smtpStatus()).toMatchObject({ host: "smtp.thief.example", trusted: false });
    const events = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(and(eq(accountEvent.targetUserId, thief.id), eq(accountEvent.type, "smtp_unconfirmed")));
    expect(events).toEqual([{ type: "smtp_unconfirmed", detail: "smtp.thief.example" }]);
  });
});

it("alerts wait for the server to be confirmed, use up no try, and arrive once; one older than a day does not", async () => {
  await db.update(notification).set({ sentAt: new Date() }).where(isNull(notification.sentAt));
  await save(thief, "smtp.team.example");
  const [connection] = await db.insert(metaConnection).values({ id: randomUUID(), kind: "zernio", label: "Zernio login", secretLast4: "0000", status: "needs_reconnect", problem: "meta_190" } as never).returning({ id: metaConnection.id });
  const queue = async (createdAt: Date) => (await db.insert(notification).values({ kind: "connection_broken", subjectId: connection.id, detail: "meta_190", createdAt }).returning({ id: notification.id }))[0].id;
  await deactivateMember(admin.id, thief.id);
  const [fresh, old] = [await queue(new Date()), await queue(new Date(Date.now() - 25 * 3_600_000))];
  const row = async (id: string) => (await db.select({ sentAt: notification.sentAt, attempts: notification.attempts }).from(notification).where(eq(notification.id, id)))[0];
  for (let i = 0; i < 4; i++) await sendPendingNotifications();
  expect(carried).toEqual([]);
  expect(await row(fresh)).toEqual({ sentAt: null, attempts: 0 });
  expect((await row(old)).sentAt).not.toBeNull();
  expect(await confirm(admin)).toEqual({ ok: true });
  for (let i = 0; i < 2; i++) await sendPendingNotifications();
  expect(carried.filter((m) => m.to === admin.email)).toHaveLength(1);
  expect(await row(fresh)).toMatchObject({ attempts: 1 });
  await db.delete(metaConnection).where(eq(metaConnection.id, connection.id));
});

it("goes on when somebody else loses access", async () => {
  await save(admin, "smtp.team.example");
  await deactivateMember(admin.id, thief.id);
  expect(await smtpConfigured()).toBe(true);
});

it("is confirmed with one's own password, for the server that was seen, and then follows whoever confirmed it", async () => {
  await save(thief, "smtp.team.example");
  const seen = (await smtpStatus())!.updatedAt.toISOString();
  await deactivateMember(admin.id, thief.id);
  expect(await confirm(victim, "wrong-password-1")).toEqual({ ok: false, error: "wrong_password" });
  expect(await confirmSmtp(await signedIn(victim.id), victim.password, new Date(0).toISOString())).toEqual({ ok: false, error: "smtp_changed" });
  expect(await confirmSmtp({ id: victim.id, sessionId: "ended" }, victim.password, seen)).toEqual({ ok: false, error: "unauthorized" });
  expect(await smtpConfigured()).toBe(false);
  expect(await confirm(victim)).toEqual({ ok: true });
  expect(await smtpConfigured()).toBe(true);
  await reactivateMember(admin.id, thief.id);
  await deactivateMember(admin.id, thief.id);
  expect(await smtpConfigured()).toBe(true);
  await deactivateMember(admin.id, victim.id);
  expect(await smtpConfigured()).toBe(false);
});

it("is saved only with one's own password, and the team hears of it through the server it had", async () => {
  await save(admin, "smtp.team.example");
  expect(carried).toEqual([]);
  expect(await saveSmtp(server("smtp.thief.example"), await signedIn(thief.id), "stolen-cookie-only", works)).toEqual({ ok: false, error: "wrong_password" });
  expect(await smtpStatus()).toMatchObject({ host: "smtp.team.example" });
  // The same server saved again is no news.
  await save(admin, "smtp.team.example");
  expect(carried).toEqual([]);

  await save(thief, "smtp.thief.example");
  const active = await db.$count(user, isNull(user.deactivatedAt));
  expect(carried).toHaveLength(active);
  expect(new Set(carried.map((m) => m.host))).toEqual(new Set(["smtp.team.example"]));
  expect(caught("smtp.team.example", admin.email)).toMatch(/thief[^]*smtp\.thief\.example/);
  carried.length = 0;
  await clearSmtp(admin.id);
  expect(new Set(carried.map((m) => m.host))).toEqual(new Set(["smtp.thief.example"]));
});

it("links that went through a server end when it is replaced or removed, not when only its sender changes", async () => {
  const links = async () => {
    await askForReset(victim.email);
    const invited = await createInvite(victim.id, `${randomBytes(4).toString("hex")}.${victim.email}`);
    if (!invited.ok) throw new Error(invited.error);
    return { reset: caught((await smtpStatus())!.host, victim.email)!, invite: invited.token };
  };
  const open = async (l: { reset: string; invite: string }) => [Boolean(await findOpenReset(l.reset)), Boolean(await findOpenInvite(l.invite))];
  await save(admin, "smtp.team.example");
  let sent = await links();
  await saveSmtp({ ...server("smtp.team.example"), fromEmail: "other@team.example" }, await signedIn(admin.id), admin.password, works);
  expect(await open(sent)).toEqual([true, true]);
  // Saved again since they went out: they end all the same. Another login on the same host is another mailbox.
  const before = sent;
  sent = await links();
  await saveSmtp({ ...server("smtp.team.example"), username: "other-mailbox" }, await signedIn(admin.id), admin.password, works);
  expect([...(await open(before)), ...(await open(sent))]).toEqual([false, false, false, false]);
  sent = await links();
  await save(admin, "smtp.other.example");
  expect(await open(sent)).toEqual([false, false]);
  sent = await links();
  await clearSmtp(admin.id);
  expect(await open(sent)).toEqual([false, false]);
});

describe.each(Object.entries(ends))("a temporary password set by a member who lost access by %s", (_name, end) => {
  it("stops working while it was not replaced, and only that one", async () => {
    const [mine, others] = [await person("new"), await person("other")];
    const set = await setTemporaryPassword(thief.id, mine.id);
    const kept = await setTemporaryPassword(admin.id, others.id);
    if (!set.ok || !kept.ok) throw new Error("temporary");
    const { sessionId } = await signedIn(mine.id);
    await end(thief);
    expect(await provePassword({ id: mine.id, sessionId: mine.id }, set.password)).toEqual({ ok: false, error: "wrong_password" });
    expect(await db.$count(session, eq(session.id, sessionId))).toBe(0);
    expect(await provePassword({ id: others.id, sessionId: others.id }, kept.password)).toMatchObject({ ok: true });
    const shown = async () => (await getTeam()).members.filter((p) => p.needsPassword).map((p) => p.id);
    expect(await shown()).toContain(mine.id);
    expect(await shown()).not.toContain(others.id);
    // Their own way back in.
    expect(await setTemporaryPassword(admin.id, mine.id)).toMatchObject({ ok: true });
  });
});

it("accounts somebody was let into are named when that member loses access, until a reset settles it", async () => {
  const [replaced, settled, back] = [await person("Replaced"), await person("Settled"), await person("Back")];
  for (const p of [replaced, settled]) {
    const set = await setTemporaryPassword(thief.id, p.id);
    if (!set.ok) throw new Error(set.error);
    const { sessionId } = await signedIn(p.id);
    const [{ token }] = await db.select({ token: session.token }).from(session).where(eq(session.id, sessionId));
    expect(await replaceTemporaryPassword(p.id, token, fresh())).toEqual({ ok: true });
  }
  await deactivateMember(admin.id, back.id);
  await reactivateMember(thief.id, back.id);
  await resetPassword((await requestPasswordReset(settled.email))!.token, fresh());
  // Made through an invite of theirs: also one accepted long ago is not named for ever.
  for (const [name, days] of [["Invited", 1], ["Veteran", 31]] as const) {
    const invited = await createInvite(thief.id, `${name}.${randomBytes(5).toString("hex")}@db-test.example`);
    if (!invited.ok || !(await acceptInvite(invited.token, name, fresh())).ok) throw new Error("invite");
    await db.update(invite).set({ acceptedAt: new Date(Date.now() - days * 86_400_000) }).where(eq(invite.tokenHash, hashInviteToken(invited.token)));
  }
  await deactivateMember(admin.id, thief.id);
  const [event] = await db.select({ detail: accountEvent.detail }).from(accountEvent).where(and(eq(accountEvent.targetUserId, thief.id), eq(accountEvent.type, "accounts_to_check")));
  expect(event).toEqual({ detail: "Back, Invited, Replaced" });
});

it("names the accounts let in through their mail server, and a reactivation by somebody else settles nothing", async () => {
  const [reset, kept, closed, before] = [await person("Reset"), await person("Kept"), await person("Closed"), await person("Before")];
  await save(admin, "smtp.team.example");
  await resetPassword((await requestPasswordReset(before.email))!.token, fresh());
  await save(thief, "smtp.thief.example");
  await resetPassword((await requestPasswordReset(reset.email))!.token, fresh());
  const invited = await createInvite(admin.id, `Joined.${randomBytes(5).toString("hex")}@db-test.example`);
  if (!invited.ok || !(await acceptInvite(invited.token, "Joined", fresh())).ok) throw new Error("invite");
  for (const p of [kept, closed]) {
    await deactivateMember(admin.id, p.id);
    await reactivateMember(thief.id, p.id);
    await deactivateMember(admin.id, p.id);
  }
  await reactivateMember(admin.id, kept.id);
  await deactivateMember(admin.id, thief.id);
  const notice = and(eq(accountEvent.targetUserId, thief.id), eq(accountEvent.type, "accounts_to_check"));
  expect(await db.select({ detail: accountEvent.detail }).from(accountEvent).where(notice)).toEqual([{ detail: "Closed, Joined, Kept, Reset" }]);
  // Rows made since do not push it off the page.
  await db.insert(accountEvent).values(Array.from({ length: 60 }, () => ({ type: "password_reset_requested" as const, actorId: admin.id, targetUserId: admin.id })));
  const { events } = await getTeam();
  expect(events.filter((e) => e.type === "accounts_to_check" && e.targetEmail === thief.email)).toHaveLength(1);
  expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
});

it("a temporary password works for 72 hours: to sign in and to choose a new one", async () => {
  const set = await setTemporaryPassword(admin.id, victim.id);
  if (!set.ok) throw new Error(set.error);
  const at = async (hours: number) => {
    const { sessionId } = await signedIn(victim.id);
    const [{ token }] = await db.select({ token: session.token }).from(session).where(eq(session.id, sessionId));
    vi.useFakeTimers({ now: Date.now() + hours * 3_600_000, toFake: ["Date"] });
    await db.update(session).set({ expiresAt: new Date(Date.now() + 3_600_000) }).where(eq(session.id, sessionId));
    try {
      return [await confirmSignIn({ id: sessionId, userId: victim.id }, set.password), await replaceTemporaryPassword(victim.id, token, fresh())];
    } finally {
      vi.useRealTimers();
    }
  };
  // Refused, a sign-in ends its session: the second answer then comes from a session made for it.
  expect((await at(73))[0]).toBe(false);
  expect(await at(71)).toEqual([true, { ok: true }]);
});

it("the right password never uses up the tries that wrong ones do", async () => {
  for (let i = 0; i < 8; i++) expect(await provePassword({ id: admin.id, sessionId: admin.id }, admin.password)).toMatchObject({ ok: true });
  for (let i = 0; i < 8; i++) expect(await provePassword({ id: admin.id, sessionId: admin.id }, "")).toEqual({ ok: false, error: "wrong_password" });
  for (let i = 0; i < 5; i++) expect(await provePassword({ id: admin.id, sessionId: admin.id }, "wrong-password-1")).toEqual({ ok: false, error: "wrong_password" });
  expect(await provePassword({ id: admin.id, sessionId: admin.id }, admin.password)).toEqual({ ok: false, error: "rate_limited" });
  // Those of one session (a stolen one) leave the member's others their own; all of them together end at 20.
  expect(await provePassword({ id: admin.id, sessionId: "other" }, admin.password)).toMatchObject({ ok: true });
  for (let i = 0; i < 15; i++) await provePassword({ id: admin.id, sessionId: `s${i}` }, "wrong-password-1");
  expect(await provePassword({ id: admin.id, sessionId: "last" }, admin.password)).toEqual({ ok: false, error: "rate_limited" });
});

it("one stolen session, however often it guesses, leaves the member's other sessions their tries", async () => {
  const guesses = await Promise.all(Array.from({ length: 40 }, () => provePassword({ id: victim.id, sessionId: "stolen" }, "wrong-password-1")));
  expect(guesses.filter((g) => !g.ok && g.error === "wrong_password")).toHaveLength(5);
  expect(await provePassword({ id: victim.id, sessionId: "own" }, victim.password)).toMatchObject({ ok: true });
});

it("a team of one comes back by a reset, confirms the server, and links go out again", async () => {
  await save(admin, "smtp.team.example");
  await askForReset(admin.email);
  const since = new Date();
  admin.password = fresh();
  expect(await resetPassword(caught("smtp.team.example", admin.email)!, admin.password)).toMatchObject({ ok: true });
  expect(await smtpConfigured()).toBe(false);
  expect(await confirm(admin)).toEqual({ ok: true });
  expect(await sendSystemMails([{ to: victim.email, subject: "s", text: "t" }])).toEqual([null]);
  expect(await db.$count(accountEvent, and(eq(accountEvent.type, "smtp_confirmed"), eq(accountEvent.actorId, admin.id), gte(accountEvent.createdAt, since)))).toBe(1);
});

it("a server that never finishes a message holds nobody up: what went out is known, the rest timed out", async () => {
  await save(admin, "slow.example");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const sending = sendSystemMails(["stuck@example.com", victim.email].map((to) => ({ to, subject: "s", text: "t" })));
    await vi.waitFor(() => expect(carried.at(-1)).toMatchObject({ host: "slow.example", to: victim.email }));
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(await sending).toEqual(["timeout", null]);
  } finally {
    vi.useRealTimers();
  }
});

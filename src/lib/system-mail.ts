import { eq, isNull } from "drizzle-orm";
import { createFormatter, createTranslator } from "next-intl";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { accountEvent, appSetting, user } from "@/db/schema";
import { db } from "@/lib/db";
import { createSmtpTransport, mapConnectionError, testSmtp, type ConnectionError, withDeadline } from "@/lib/mail-connection";
import { MAIL_LOGO_CID, MAIL_LOGO_PNG } from "@/lib/mail-logo";
import { isLocale } from "@/lib/locale";
import { decryptSecret, encryptSecret, readable } from "@/lib/secrets";
import { type SystemMailContent, systemMailHtml } from "@/lib/system-mail-html";
import { actorIsActive, type Allowed, endMailedLinks, lockAccess, mailName, provePassword, type Result, type SignedIn, stillProven } from "@/lib/team";

/**
 * The SMTP server ADTsunami sends its own mail through (password reset links, invites), set in Integrations.
 * Stored as one `app_setting` row (JSON); the password inside is encrypted and never leaves this module.
 */
export type SmtpSettings = { host: string; port: number; username: string; fromEmail: string; fromName: string };
/** `trusted`: an active member answers for it (`updated_by_id`). Without it nothing is sent, see `distrustMailServerOf`. */
type Stored = SmtpSettings & { password: string; trusted: boolean };

const NAME = "system_smtp";
const AAD = "app_setting:system_smtp:password";

async function load(): Promise<Stored | null> {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, NAME));
  return row ? (JSON.parse(row.value) as Stored) : null;
}

/** What the panel shows: the settings without the password, and who saved them. */
export async function smtpStatus() {
  const [row] = await db
    .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name, updatedById: appSetting.updatedById })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(eq(appSetting.name, NAME));
  if (!row) return null;
  const { host, port, username, fromEmail, fromName, trusted, password } = JSON.parse(row.value) as Stored;
  return { readable: readable(password, AAD), host, port, username, fromEmail, fromName, trusted: trusted === true, updatedAt: row.updatedAt, updatedBy: row.updatedBy, updatedById: row.updatedById };
}

/** A server is saved, but nobody answers for it now: mail that can wait does, until somebody confirms it. */
export async function smtpWaits() {
  const saved = await load();
  return saved !== null && !saved.trusted;
}

/** Whether mail goes out: a server nobody answers for counts as none. */
export const smtpConfigured = async () => (await load())?.trusted === true;

/**
 * Logs in to the server before saving, with the member's own password: every reset link will go through it. An empty
 * server password keeps the stored one, but only for the same host and login: it is only ever sent to the server it was
 * saved for. The team hears of another server through the one it had.
 */
export async function saveSmtp(input: SmtpSettings & { password: string }, by: SignedIn, ownPassword: string, tester = testSmtp): Promise<Result | { ok: false; error: "connection"; detail: ConnectionError }> {
  const previous = await load();
  let password = input.password;
  if (!password) {
    if (!previous || previous.host !== input.host || previous.username !== input.username) return { ok: false, error: "smtp_password_required" };
    password = decryptSecret(previous.password, AAD);
  }
  const failure = await tester({ host: input.host, port: input.port }, { username: input.username, password });
  if (failure) return { ok: false, error: "connection", detail: failure };
  // After the server's answer: its details mistyped a few times must not use up the tries of the own password.
  const proof = await provePassword(by, ownPassword);
  if (!proof.ok) return proof;
  const { host, port, username, fromEmail, fromName } = input;
  const value = JSON.stringify({ host, port, username, fromEmail, fromName, password: encryptSecret(password, AAD), trusted: true } satisfies Stored);
  const saved = await db.transaction(async (tx) => {
    await lockAccess(tx);
    if (!(await stillProven(tx, by, proof.hash))) return "unauthorized";
    const [found] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, NAME)).for("update");
    const before = found ? (JSON.parse(found.value) as Stored) : null;
    // The stored password was removed or replaced while the server answered: it must not come back.
    if (!input.password && before?.password !== previous?.password) return "smtp_changed";
    // Another login on the same host is another mailbox.
    if (before && (before.host !== host || before.username !== username)) await endMailedLinks(tx, by.id);
    const row = { value, updatedById: by.id, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: NAME, ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "smtp_saved", actorId: by.id, detail: `${host}:${port} · ${fromEmail}` });
    return { before };
  });
  if (typeof saved === "string") return { ok: false, error: saved };
  const { before } = saved;
  if (before && (before.host !== host || before.username !== username || before.fromEmail !== fromEmail)) await tellTeam(before, by.id, host);
  return { ok: true };
}

/** A member answers for the server as they see it (`seen`: when it was saved) with their own password; mail goes out again. */
export async function confirmSmtp(by: SignedIn, ownPassword: string, seen: string): Promise<Result> {
  const proof = await provePassword(by, ownPassword);
  if (!proof.ok) return proof;
  return db.transaction(async (tx): Promise<Result> => {
    await lockAccess(tx);
    if (!(await stillProven(tx, by, proof.hash))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.select({ value: appSetting.value, updatedAt: appSetting.updatedAt }).from(appSetting).where(eq(appSetting.name, NAME)).for("update");
    if (row?.updatedAt.toISOString() !== seen) return { ok: false, error: "smtp_changed" };
    const server = JSON.parse(row.value) as Stored;
    await tx.update(appSetting).set({ value: JSON.stringify({ ...server, trusted: true } satisfies Stored), updatedById: by.id, updatedAt: new Date() }).where(eq(appSetting.name, NAME));
    await tx.insert(accountEvent).values({ type: "smtp_confirmed", actorId: by.id, detail: `${server.host}:${server.port} · ${server.fromEmail}` });
    return { ok: true };
  });
}

export async function clearSmtp(memberId: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result> {
  const removed = await db.transaction(async (tx) => {
    await lockAccess(tx);
    if (!(await allowed(tx))) return "unauthorized" as const;
    const [row] = await tx.delete(appSetting).where(eq(appSetting.name, NAME)).returning({ value: appSetting.value });
    if (!row) return null;
    await endMailedLinks(tx, memberId);
    const server = JSON.parse(row.value) as Stored;
    await tx.insert(accountEvent).values({ type: "smtp_removed", actorId: memberId, detail: `${server.host}:${server.port}` });
    return server;
  });
  if (removed === "unauthorized") return { ok: false, error: removed };
  if (!removed) return { ok: false, error: "not_found" };
  await tellTeam(removed, memberId, null);
  return { ok: true };
}

/**
 * Tells every active member, through the server the team had until now, that mail goes another way (`host`) or nowhere
 * (null): the one place whoever changed it does not hold. Best effort; nothing when nobody answered for that server.
 */
async function tellTeam(before: Stored, memberId: string, host: string | null) {
  if (!before.trusted) return;
  const members = await db.select({ id: user.id, name: user.name, email: user.email, locale: user.locale }).from(user).where(isNull(user.deactivatedAt));
  const who = mailName(members.find((m) => m.id === memberId)?.name ?? "—");
  const url = new URL("/integrations#mail", process.env.BETTER_AUTH_URL).toString();
  const results = await deliver(
    before,
    members.map((m) => {
      const locale = isLocale(m.locale) ? m.locale : "en";
      const t = createTranslator({ locale, messages: locale === "pl" ? pl : en, namespace: "integrations.smtp.notice" });
      const when = createFormatter({ locale, timeZone: "Europe/Warsaw" }).dateTime(new Date(), { dateStyle: "medium", timeStyle: "short" });
      const what = host ? t("changed", { name: who, when, host }) : t("removed", { name: who, when });
      return { to: m.email, subject: t("subject"), text: `${what}\n\n${t("check")}\n${url}`, html: { preheader: what, heading: t("subject"), paragraphs: [what, t("check")], button: { label: t("button"), url }, footer: t("footer") } };
    }),
  );
  const failed = results.filter(Boolean);
  if (failed.length) console.error(`mail server notice: ${failed.length} of ${results.length} not sent (${failed[0]})`);
}

/** An image shown inline in the HTML part (`cid:<cid>` in a section item). */
export type InlineImage = { cid: string; content: Buffer; contentType: string };
/** Why nothing was tried. */
type Unsent = "not_configured" | "unconfirmed";
export type SystemMessage = { to: string; subject: string; text: string; html?: SystemMailContent; images?: InlineImage[] };

/**
 * Sends messages through the system SMTP server over one connection: plain text plus, when `html` is given, a branded
 * HTML part with the logo and `images` inline. Returns "not_configured", "unconfirmed" (see `smtpWaits`), or one result per message (null = sent, else
 * its error), never throws; a failed connection fails every message with its error.
 */
export async function sendSystemMails(messages: SystemMessage[]): Promise<Unsent | (ConnectionError | null)[]> {
  const settings = await load();
  if (!settings) return "not_configured";
  return settings.trusted ? deliver(settings, messages) : "unconfirmed";
}

/** For one batch, however slowly its server answers: the library's own limits only cover silence. */
const SEND_MS = 60_000;

async function deliver(settings: Stored, messages: SystemMessage[]): Promise<(ConnectionError | null)[]> {
  let transport: Awaited<ReturnType<typeof createSmtpTransport>>;
  try {
    transport = await createSmtpTransport(
      { host: settings.host, port: settings.port },
      { username: settings.username, password: decryptSecret(settings.password, AAD) },
      { pooled: messages.length > 1 },
    );
  } catch (error) {
    return messages.map(() => mapConnectionError(error));
  }
  const done: (ConnectionError | null)[] = messages.map(() => "timeout");
  try {
    // The pooled transport queues them over its connections.
    // shortcut: a send cut off here leaves its socket to the library's own time limits; own the sockets if one ever stays.
    const sending = Promise.all(
      messages.map(async ({ html, images = [], ...plain }, i) => {
        try {
          await transport.sendMail({
            from: { name: settings.fromName, address: settings.fromEmail },
            ...plain,
            ...(html && {
              html: systemMailHtml(html),
              attachments: [
                { filename: "adtsunami.png", content: MAIL_LOGO_PNG, cid: MAIL_LOGO_CID, contentType: "image/png", contentDisposition: "inline" as const },
                ...images.map((image) => ({ filename: `${image.cid.split("@")[0]}.${image.contentType.split("/")[1]}`, content: image.content, cid: image.cid, contentType: image.contentType, contentDisposition: "inline" as const })),
              ],
            }),
          });
          done[i] = null;
        } catch (error) {
          done[i] = mapConnectionError(error);
        }
      }),
    );
    await withDeadline(sending, SEND_MS + messages.length * 2000, () => transport.close());
    return done;
  } catch {
    return [...done];
  } finally {
    transport.close();
  }
}

/** Sends one message (see `sendSystemMails`). */
export async function sendSystemMail(message: SystemMessage): Promise<Unsent | ConnectionError | null> {
  const results = await sendSystemMails([message]);
  return typeof results === "string" ? results : results[0];
}

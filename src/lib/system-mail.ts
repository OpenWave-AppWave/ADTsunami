import { eq } from "drizzle-orm";
import { accountEvent, appSetting, user } from "@/db/schema";
import { db } from "@/lib/db";
import { createSmtpTransport, mapConnectionError, testSmtp, type ConnectionError } from "@/lib/mail-connection";
import { MAIL_LOGO_CID, MAIL_LOGO_PNG } from "@/lib/mail-logo";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { type SystemMailContent, systemMailHtml } from "@/lib/system-mail-html";
import type { Result } from "@/lib/team";

/**
 * The SMTP server ADTsunami sends its own mail through (password reset links, invites), set in Integrations.
 * Stored as one `app_setting` row (JSON); the password inside is encrypted and never leaves this module.
 */
export type SmtpSettings = { host: string; port: number; username: string; fromEmail: string; fromName: string };
type Stored = SmtpSettings & { password: string };

const NAME = "system_smtp";
const AAD = "app_setting:system_smtp:password";

async function load(): Promise<Stored | null> {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, NAME));
  return row ? (JSON.parse(row.value) as Stored) : null;
}

/** What the panel shows: the settings without the password, and who saved them. */
export async function smtpStatus() {
  const [row] = await db
    .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(eq(appSetting.name, NAME));
  if (!row) return null;
  const { host, port, username, fromEmail, fromName } = JSON.parse(row.value) as Stored;
  return { host, port, username, fromEmail, fromName, updatedAt: row.updatedAt, updatedBy: row.updatedBy };
}

export const smtpConfigured = async () => Boolean(await load());

/**
 * Logs in to the server before saving. An empty password keeps the stored one, but only for the same host and login:
 * a stored password is only ever sent to the server it was saved for.
 */
export async function saveSmtp(input: SmtpSettings & { password: string }, memberId: string, tester = testSmtp): Promise<Result | { ok: false; error: "connection"; detail: ConnectionError }> {
  const previous = await load();
  let password = input.password;
  if (!password) {
    if (!previous || previous.host !== input.host || previous.username !== input.username) return { ok: false, error: "smtp_password_required" };
    password = decryptSecret(previous.password, AAD);
  }
  const failure = await tester({ host: input.host, port: input.port }, { username: input.username, password });
  if (failure) return { ok: false, error: "connection", detail: failure };
  const { host, port, username, fromEmail, fromName } = input;
  const value = JSON.stringify({ host, port, username, fromEmail, fromName, password: encryptSecret(password, AAD) } satisfies Stored);
  await db.transaction(async (tx) => {
    const row = { value, updatedById: memberId, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: NAME, ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "smtp_saved", actorId: memberId, detail: `${host}:${port} · ${fromEmail}` });
  });
  return { ok: true };
}

export async function clearSmtp(memberId: string): Promise<Result> {
  const removed = await db.transaction(async (tx) => {
    const [row] = await tx.delete(appSetting).where(eq(appSetting.name, NAME)).returning({ value: appSetting.value });
    if (!row) return false;
    const { host, port } = JSON.parse(row.value) as Stored;
    await tx.insert(accountEvent).values({ type: "smtp_removed", actorId: memberId, detail: `${host}:${port}` });
    return true;
  });
  return removed ? { ok: true } : { ok: false, error: "not_found" };
}

/**
 * Sends one message through the system SMTP server: plain text plus, when `html` is given, a branded HTML part with
 * the logo inline. Returns an error code instead of throwing.
 */
export async function sendSystemMail(message: { to: string; subject: string; text: string; html?: SystemMailContent }): Promise<"not_configured" | ConnectionError | null> {
  const settings = await load();
  if (!settings) return "not_configured";
  try {
    const transport = await createSmtpTransport(
      { host: settings.host, port: settings.port },
      { username: settings.username, password: decryptSecret(settings.password, AAD) },
    );
    try {
      const { html, ...plain } = message;
      await transport.sendMail({
        from: { name: settings.fromName, address: settings.fromEmail },
        ...plain,
        ...(html && {
          html: systemMailHtml(html),
          attachments: [{ filename: "adtsunami.png", content: MAIL_LOGO_PNG, cid: MAIL_LOGO_CID, contentType: "image/png", contentDisposition: "inline" as const }],
        }),
      });
    } finally {
      transport.close();
    }
    return null;
  } catch (error) {
    return mapConnectionError(error);
  }
}

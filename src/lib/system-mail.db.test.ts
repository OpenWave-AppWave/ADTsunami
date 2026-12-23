import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signedIn } from "@/test/signed-in";
import { accountEvent, appSetting } from "@/db/schema";
import { db } from "@/lib/db";
import type { Credentials } from "@/lib/mail-connection";
import type { MailServer } from "@/lib/mail-connection";
import { clearSmtp, saveSmtp, smtpConfigured, smtpStatus } from "@/lib/system-mail";
import { createMember } from "@/lib/team";

// The local stack's e2e runs may have saved a server: put the shared row back afterwards.
const OWN = "db-test-password-1234";
let member: string;
let saved: { value: string } | undefined;

beforeAll(async () => {
  const created = await createMember(`smtp.${randomBytes(4).toString("hex")}@db-test.example`, "Mailer", OWN);
  if (!created.ok) throw new Error(created.error);
  member = created.userId;
  [saved] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "system_smtp"));
  await db.delete(appSetting).where(eq(appSetting.name, "system_smtp"));
});

afterAll(async () => {
  await db.delete(appSetting).where(eq(appSetting.name, "system_smtp"));
  if (saved) await db.insert(appSetting).values({ name: "system_smtp", value: saved.value });
  await db.$client.end();
});

const settings = { host: "smtp.postmark.test", port: 587, username: "token-user", fromEmail: "no-reply@firma.test", fromName: "ADTsunami" };

describe("system SMTP server", () => {
  it("is saved only after a login, keeps its password only for the same server and never shows it", async () => {
    const seen: { server: MailServer; credentials: Credentials }[] = [];
    const tester = async (server: MailServer, credentials: Credentials) => {
      seen.push({ server, credentials });
      return credentials.username === "wrong" ? ("wrong_password" as const) : null;
    };

    expect(await saveSmtp({ ...settings, username: "wrong", password: "secret-1" }, await signedIn(member), OWN, tester)).toEqual({ ok: false, error: "connection", detail: "wrong_password" });
    expect(await smtpConfigured()).toBe(false);
    expect(await saveSmtp({ ...settings, password: "" }, await signedIn(member), OWN, tester)).toEqual({ ok: false, error: "smtp_password_required" });

    expect(await saveSmtp({ ...settings, password: "secret-1" }, await signedIn(member), OWN, tester)).toEqual({ ok: true });
    const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "system_smtp"));
    expect(row.value).not.toContain("secret-1");
    expect(await smtpStatus()).toMatchObject({ ...settings, updatedBy: "Mailer" });
    expect(JSON.stringify(await smtpStatus())).not.toContain("password");

    // Same server and login: the stored password is reused.
    expect(await saveSmtp({ ...settings, fromName: "Zespół", password: "" }, await signedIn(member), OWN, tester)).toEqual({ ok: true });
    expect(seen.at(-1)?.credentials).toEqual({ username: "token-user", password: "secret-1" });
    // Another server: the stored password is never sent there.
    const before = seen.length;
    expect(await saveSmtp({ ...settings, host: "smtp.other.test", password: "" }, await signedIn(member), OWN, tester)).toEqual({ ok: false, error: "smtp_password_required" });
    expect(seen).toHaveLength(before);

    // Removed while the server answered: the stored password does not come back.
    const removedMeanwhile = async () => (await clearSmtp(member), null);
    expect(await saveSmtp({ ...settings, password: "" }, await signedIn(member), OWN, removedMeanwhile)).toEqual({ ok: false, error: "smtp_changed" });
    expect(await smtpStatus()).toBeNull();
    expect(await smtpConfigured()).toBe(false);
    const events = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, member));
    expect(events.map((e) => e.type).filter((type) => type.startsWith("smtp_")).sort()).toEqual(["smtp_removed", "smtp_saved", "smtp_saved"]);
    expect(events.every((e) => !e.detail?.includes("secret"))).toBe(true);
  });
});

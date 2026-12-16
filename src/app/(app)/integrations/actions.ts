"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { HOSTNAME } from "@/lib/net-guard";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { clearSmtp, saveSmtp, sendSystemMail } from "@/lib/system-mail";

// Header-safe one-line text: no control characters (CR/LF would split mail headers).
const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u);
const smtpInput = z.object({
  host: z.string().trim().toLowerCase().max(253).regex(HOSTNAME),
  // 465 or 587: the connection guard refuses other ports (and private addresses) when it logs in.
  port: z.coerce.number().int().min(1).max(65535),
  username: line(254),
  password: z.string().max(500).regex(/^[^\p{Cc}]*$/u),
  fromEmail: z.email().max(254),
  fromName: line(100),
});
export type SmtpInput = z.input<typeof smtpInput>;

/** Logs in to the SMTP server for system mail (password reset links, invites) before saving it. */
export async function saveSmtpAction(input: SmtpInput) {
  const { user } = await requireMember();
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = smtpInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "smtp_invalid", field: String(parsed.error.issues[0]?.path[0] ?? "") } as const;
  const result = await withoutQueryValues(saveSmtp(parsed.data, user.id));
  revalidatePath("/", "layout");
  return result;
}

export async function clearSmtpAction() {
  const { user } = await requireMember();
  const result = await withoutQueryValues(clearSmtp(user.id));
  revalidatePath("/", "layout");
  return result;
}

/** Sends a short test message to the signed-in member through the saved server. */
export async function sendSmtpTestAction() {
  const { user } = await requireMember();
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const t = await getTranslations("integrations.smtp.test");
  const failure = await withoutQueryValues(sendSystemMail({ to: user.email, subject: t("subject"), text: t("body"), html: { preheader: t("body"), heading: t("heading"), paragraphs: [t("body")], footer: t("footer") } }));
  return failure ? ({ ok: false, error: failure } as const) : ({ ok: true, to: user.email } as const);
}

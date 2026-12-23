"use server";

import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { allow, clientIp, used } from "@/lib/rate-limit";
import { sendSystemMail, smtpConfigured } from "@/lib/system-mail";
import { requestPasswordReset } from "@/lib/team";

const MAILS_PER_HOUR = 100;
const address = z.string().trim().max(254, { abort: true }).toLowerCase().email();

/**
 * Always answers the same, at the same speed: the lookup and the mail happen after the response, so neither the
 * answer nor its timing tells whether the address belongs to a member.
 */
export async function requestResetAction(email: string) {
  const parsed = address.safeParse(email);
  if (!parsed.success) return { ok: false, error: "invalid_email" } as const;
  const ip = clientIp(await headers());
  if (!allow(`reset-ip:${ip}`, 5, 15 * 60_000)) return { ok: false, error: "reset_rate_limited" } as const;
  const t = await getTranslations("passwordReset.mail");
  after(async () => {
    try {
      // Silently capped per address, so nobody can flood a member's inbox.
      if (!allow(`reset-email:${parsed.data}`, 3, 60 * 60_000) || !(await smtpConfigured())) return;
      // Asked before the link is made: making one ends the link the member already has.
      if (used("reset-all") >= MAILS_PER_HOUR) return void console.error("password reset mail not sent: hourly limit of the whole team");
      const link = await withoutQueryValues(requestPasswordReset(parsed.data, ip));
      // The overall cap counts only mails to members, so made-up addresses cannot switch reset off for the team.
      if (!link || !allow("reset-all", MAILS_PER_HOUR, 60 * 60_000)) return;
      const url = new URL(`/reset-password/${link.token}`, process.env.BETTER_AUTH_URL).toString();
      const failure = await sendSystemMail({
        to: link.email,
        subject: t("subject"),
        text: t("body", { url }),
        html: { preheader: t("preheader"), heading: t("heading"), paragraphs: [t("intro")], button: { label: t("button"), url }, after: [t("fallback"), url], footer: t("ignore") },
      });
      if (failure) console.error(`password reset mail not sent: ${failure}`);
    } catch {
      console.error("password reset mail not sent: internal error");
    }
  });
  return { ok: true } as const;
}

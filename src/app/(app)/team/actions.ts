"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { sendSystemMail } from "@/lib/system-mail";
import { createInvite, deactivateMember, reactivateMember, revokeInvite, setTemporaryPassword } from "@/lib/team";

export type InviteState = { error?: string; email?: string; link?: string; expiresAt?: string; mailed?: boolean; mailError?: string };

const memberId = z.string().min(1).max(100);

export async function createInviteAction(_state: InviteState, form: FormData): Promise<InviteState> {
  const { user } = await requireMember();
  const email = z.email().max(254).safeParse(String(form.get("email") ?? "").trim());
  if (!email.success) return { error: "invalid_email" };
  const result = await createInvite(user.id, email.data);
  if (!result.ok) return { error: result.error };
  revalidatePath("/team");
  // Built from the configured public URL, never from the Host header (no poisoned links).
  const link = new URL(`/invite/${result.token}`, process.env.BETTER_AUTH_URL).toString();
  const state = { email: email.data.toLowerCase(), link, expiresAt: result.expiresAt.toISOString() };
  if (form.get("send") !== "on") return state;
  // Mail goes out through the system SMTP server (Integrations); the link is shown either way.
  // Per member and for the whole team: invites cannot become a way to mail many outside addresses.
  if (!allow(`invite-mail:${user.id}`, 20, 60 * 60_000) || !allow("invite-mail-all", 50, 60 * 60_000)) return { ...state, mailError: "rate_limited" };
  const t = await getTranslations("team.invite.mail");
  const failure = await withoutQueryValues(
    sendSystemMail({
      to: state.email,
      subject: t("subject", { name: user.name }),
      text: t("body", { name: user.name, url: link }),
      html: { preheader: t("preheader"), heading: t("heading"), paragraphs: [t("intro", { name: user.name })], button: { label: t("button"), url: link }, after: [t("fallback"), link], footer: t("footer") },
    }),
  );
  if (failure) console.error(`invite mail not sent: ${failure}`);
  return failure ? { ...state, mailError: failure } : { ...state, mailed: true };
}

export async function revokeInviteAction(form: FormData) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(form.get("inviteId"));
  if (id.success) await revokeInvite(user.id, id.data);
  revalidatePath("/team");
}

export async function setTemporaryPasswordAction(targetId: string) {
  const { user } = await requireMember();
  const id = memberId.safeParse(targetId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const result = await setTemporaryPassword(user.id, id.data);
  revalidatePath("/team");
  return result;
}

export async function deactivateMemberAction(targetId: string) {
  const { user } = await requireMember();
  const id = memberId.safeParse(targetId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const result = await deactivateMember(user.id, id.data);
  revalidatePath("/team");
  return result;
}

export async function reactivateMemberAction(targetId: string) {
  const { user } = await requireMember();
  const id = memberId.safeParse(targetId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const result = await reactivateMember(user.id, id.data);
  revalidatePath("/team");
  return result;
}

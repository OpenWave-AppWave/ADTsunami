"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { sendSystemMail } from "@/lib/system-mail";
import { createInvite, deactivateMember, mailName, provePassword, reactivateMember, type Result, revokeInvite, setTemporaryPassword, stillProven, stillSignedIn, type Tx } from "@/lib/team";

export type InviteState = { error?: string; email?: string; link?: string; expiresAt?: string; mailed?: boolean; mailError?: string };

const memberId = z.string().min(1).max(100);

export async function createInviteAction(_state: InviteState, form: FormData): Promise<InviteState> {
  const { user, session } = await requireMember();
  const email = z.email().max(254).safeParse(String(form.get("email") ?? "").trim());
  if (!email.success) return { error: "invalid_email" };
  const result = await withoutQueryValues(createInvite(user.id, email.data, (tx) => stillSignedIn(tx, user.id, session.id)));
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
  const name = mailName(user.name);
  const failure = await withoutQueryValues(
    sendSystemMail({
      to: state.email,
      subject: t("subject", { name }),
      text: t("body", { name, url: link }),
      html: { preheader: t("preheader"), heading: t("heading"), paragraphs: [t("intro", { name })], button: { label: t("button"), url: link }, after: [t("fallback"), link], footer: t("footer") },
    }),
  );
  if (failure) console.error(`invite mail not sent: ${failure}`);
  return failure ? { ...state, mailError: failure } : { ...state, mailed: true };
}

export async function revokeInviteAction(form: FormData) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(form.get("inviteId"));
  if (id.success) await withoutQueryValues(revokeInvite(user.id, id.data));
  revalidatePath("/team");
}

/** Lets somebody into another account, so a session alone (a stolen cookie) is not enough: with the member's own password. */
async function withOwnPassword<T extends object>(targetId: string, ownPassword: string, act: (actorId: string, targetId: string, allowed: (tx: Tx) => Promise<boolean>) => Promise<Result<T>>): Promise<Result<T>> {
  const { user, session } = await requireMember();
  const id = memberId.safeParse(targetId);
  if (!id.success) return { ok: false, error: "not_found" };
  const own = z.string().max(1024).safeParse(ownPassword);
  if (!own.success) return { ok: false, error: "wrong_password" };
  const proof = await withoutQueryValues(provePassword({ id: user.id, sessionId: session.id }, own.data));
  if (!proof.ok) return proof;
  const result = await withoutQueryValues(act(user.id, id.data, (tx) => stillProven(tx, { id: user.id, sessionId: session.id }, proof.hash)));
  revalidatePath("/team");
  return result;
}

export async function setTemporaryPasswordAction(targetId: string, ownPassword: string) {
  return withOwnPassword(targetId, ownPassword, setTemporaryPassword);
}

export async function deactivateMemberAction(targetId: string) {
  const { user } = await requireMember();
  const id = memberId.safeParse(targetId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(deactivateMember(user.id, id.data));
  revalidatePath("/team");
  return result;
}

export async function reactivateMemberAction(targetId: string, ownPassword: string) {
  return withOwnPassword(targetId, ownPassword, reactivateMember);
}

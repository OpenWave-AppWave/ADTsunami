"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { sendSystemMail } from "@/lib/system-mail";
import { type Allowed, createInvite, deactivateMember, mailName, provePassword, reactivateMember, type Result, revokeInvite, setTemporaryPassword, stillProven } from "@/lib/team";

export type InviteState = { error?: string; email?: string; link?: string; expiresAt?: string; mailed?: boolean; mailError?: string };

const memberId = z.string().min(1).max(100);

/**
 * Lets somebody in or puts somebody out, so a session alone (a stolen cookie) is not enough: with the member's own
 * password, asked for again when `act` saves.
 */
async function withOwnPassword<T extends object>(ownPassword: unknown, act: (actorId: string, allowed: Allowed) => Promise<Result<T>>): Promise<Result<T>> {
  const { user, session } = await requireMember();
  const own = z.string().max(1024).safeParse(ownPassword);
  if (!own.success) return { ok: false, error: "wrong_password" };
  const by = { id: user.id, sessionId: session.id };
  const proof = await withoutQueryValues(provePassword(by, own.data));
  if (!proof.ok) return proof;
  const result = await withoutQueryValues(act(user.id, (tx) => stillProven(tx, by, proof.hash)));
  revalidatePath("/team");
  return result;
}

export async function createInviteAction(_state: InviteState, form: FormData): Promise<InviteState> {
  const { user } = await requireMember();
  const email = z.email().max(254).safeParse(String(form.get("email") ?? "").trim());
  if (!email.success) return { error: "invalid_email" };
  const result = await withOwnPassword(form.get("ownPassword"), (actorId, allowed) => createInvite(actorId, email.data, allowed));
  if (!result.ok) return { error: result.error, email: email.data };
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

const onMember = <T extends object>(targetId: string, ownPassword: string, act: (actorId: string, targetId: string, allowed: Allowed) => Promise<Result<T>>): Promise<Result<T>> | Result<T> =>
  memberId.safeParse(targetId).success ? withOwnPassword(ownPassword, (actorId, allowed) => act(actorId, targetId, allowed)) : { ok: false, error: "not_found" };

export async function setTemporaryPasswordAction(targetId: string, ownPassword: string) {
  return onMember(targetId, ownPassword, setTemporaryPassword);
}

export async function deactivateMemberAction(targetId: string, ownPassword: string) {
  return onMember(targetId, ownPassword, deactivateMember);
}

export async function reactivateMemberAction(targetId: string, ownPassword: string) {
  return onMember(targetId, ownPassword, reactivateMember);
}

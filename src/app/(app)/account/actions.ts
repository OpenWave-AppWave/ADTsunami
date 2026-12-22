"use server";

import { revalidatePath } from "next/cache";
import { withoutQueryValues } from "@/lib/db";
import { saveNotificationPreferences } from "@/lib/lead-alerts";
import { validateNewPassword } from "@/lib/passwords";
import { requireMember, signInAgain } from "@/lib/session";
import { changeOwnPassword, memberName, updateProfile } from "@/lib/team";

export type FormState = { ok?: boolean; error?: string };

export async function updateProfileAction(_state: FormState, form: FormData): Promise<FormState> {
  const { user } = await requireMember();
  const name = memberName.safeParse(form.get("name"));
  if (!name.success) return { error: "invalid_name" };
  await withoutQueryValues(updateProfile(user.id, { name: name.data }));
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function changePasswordAction(_state: FormState, form: FormData): Promise<FormState> {
  const { user, session } = await requireMember();
  const current = String(form.get("currentPassword") ?? "");
  const next = String(form.get("newPassword") ?? "");
  if (next !== String(form.get("repeatPassword") ?? "")) return { error: "password_mismatch" };
  if (current.length > 1024) return { error: "wrong_password" };
  const passwordError = await validateNewPassword(next);
  if (passwordError) return { error: passwordError };
  const result = await withoutQueryValues(changeOwnPassword(user.id, session.token, current, next));
  if (!result.ok) return { error: result.error };
  await signInAgain(user.email, next);
  return { ok: true };
}

/** The member's own emails: leads (mine, all or off), the report (off, daily or weekly) and alerts (on or off). */
export async function saveNotificationsAction(_state: FormState, form: FormData): Promise<FormState> {
  const { user } = await requireMember();
  const result = await saveNotificationPreferences(user.id, { leadAlerts: form.get("leadAlerts"), digest: form.get("digest"), alerts: form.get("alerts") === "on" });
  return result.ok ? { ok: true } : { error: result.error };
}

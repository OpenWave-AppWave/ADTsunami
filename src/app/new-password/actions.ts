"use server";

import { redirect } from "next/navigation";
import { validateNewPassword } from "@/lib/passwords";
import { requireMember } from "@/lib/session";
import { replaceTemporaryPassword } from "@/lib/team";

export type NewPasswordState = { error?: string };

export async function setNewPasswordAction(_state: NewPasswordState, form: FormData): Promise<NewPasswordState> {
  const { user, session } = await requireMember({ allowMustChangePassword: true });
  if (!user.mustChangePassword) redirect("/");
  const password = String(form.get("password") ?? "");
  if (password !== String(form.get("repeat") ?? "")) return { error: "password_mismatch" };
  const passwordError = await validateNewPassword(password);
  if (passwordError) return { error: passwordError };
  const result = await replaceTemporaryPassword(user.id, session.token, password);
  if (!result.ok) return { error: result.error };
  redirect("/");
}

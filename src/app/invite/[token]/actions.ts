"use server";

import { z } from "zod";
import { validateNewPassword } from "@/lib/passwords";
import { getSession } from "@/lib/session";
import { acceptInvite, findOpenInvite, memberName } from "@/lib/team";

const input = z.object({ token: z.string().min(1).max(100), name: memberName, password: z.string().max(1024) });

export async function acceptInviteAction(token: string, name: string, password: string) {
  if (await getSession()) return { ok: false, error: "signed_in" } as const;
  const parsed = input.safeParse({ token, name, password });
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return { ok: false, error: field === "name" ? "invalid_name" : field === "password" ? "password_too_long" : "invite_invalid" } as const;
  }
  // An invalid link must not trigger the breach-check request.
  if (!(await findOpenInvite(parsed.data.token))) return { ok: false, error: "invite_invalid" } as const;
  const passwordError = await validateNewPassword(parsed.data.password);
  if (passwordError) return { ok: false, error: passwordError } as const;
  return acceptInvite(parsed.data.token, parsed.data.name, parsed.data.password);
}

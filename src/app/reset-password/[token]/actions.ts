"use server";

import { cookies, headers } from "next/headers";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { deviceCookie, newDevice } from "@/lib/known-device";
import { validateNewPassword } from "@/lib/passwords";
import { allow, clientIp } from "@/lib/rate-limit";
import { findOpenReset, resetPassword } from "@/lib/team";

const input = z.object({ token: z.string().min(1).max(100), password: z.string().max(1024), repeat: z.string().max(1024) });

export async function resetPasswordAction(token: string, password: string, repeat: string) {
  const ip = clientIp(await headers());
  if (!allow(`reset-use:${ip}`, 10, 15 * 60_000)) return { ok: false, error: "reset_rate_limited" } as const;
  const parsed = input.safeParse({ token, password, repeat });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.path[0] === "token" ? "reset_invalid" : "password_too_long" } as const;
  if (parsed.data.password !== parsed.data.repeat) return { ok: false, error: "password_mismatch" } as const;
  // An invalid link must not trigger the breach-check request.
  if (!(await withoutQueryValues(findOpenReset(parsed.data.token)))) return { ok: false, error: "reset_invalid" } as const;
  const passwordError = await validateNewPassword(parsed.data.password);
  if (passwordError) return { ok: false, error: passwordError } as const;
  const result = await withoutQueryValues(resetPassword(parsed.data.token, parsed.data.password, ip));
  // Whoever has the mailbox gets in, also while strangers keep the address at its limit for browsers not known.
  const device = result.ok ? await withoutQueryValues(newDevice(result.email)) : null;
  const { name, options } = deviceCookie();
  if (device) (await cookies()).set(name, device, options);
  return result;
}

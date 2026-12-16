"use server";

import { cookies } from "next/headers";
import { isLocale, LOCALE_COOKIE } from "@/lib/locale";
import { getSession } from "@/lib/session";
import { updateProfile } from "@/lib/team";

/** Public: the sign-in page switcher sets only the cookie; a signed-in member's choice is also saved. */
export async function setLocaleAction(locale: string) {
  if (!isLocale(locale)) return { ok: false, error: "invalid_locale" } as const;
  (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 365 });
  const session = await getSession();
  if (session && !session.user.deactivatedAt) await updateProfile(session.user.id, { locale });
  return { ok: true } as const;
}

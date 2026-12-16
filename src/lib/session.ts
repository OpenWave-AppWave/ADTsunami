import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { auth } from "@/lib/auth";
import { safeNext } from "@/lib/redirects";

/** One session lookup per request, shared by layouts, pages, actions and the i18n config. */
export const getSession = cache(async () => auth.api.getSession({ headers: await headers() }));

/** The real access check (the proxy only does an optimistic cookie check). */
export async function requireMember({ allowMustChangePassword = false } = {}) {
  const session = await getSession();
  if (!session || session.user.deactivatedAt) {
    const next = safeNext((await headers()).get("x-pathname"));
    redirect(next === "/" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(next)}`);
  }
  if (session.user.mustChangePassword && !allowMustChangePassword) redirect("/new-password");
  return session;
}

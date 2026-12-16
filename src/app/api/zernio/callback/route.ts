import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { completeZernioConnect, CONNECT_COOKIE } from "@/lib/connections";
import { withoutQueryValues } from "@/lib/db";
import { getSession } from "@/lib/session";

// Zernio sends the member back here after its hosted Meta login. This is a cross-site return, so the session is checked
// here directly (memberForRequest refuses cross-site requests); the sealed state cookie is the CSRF check.
export async function GET(request: Request) {
  const back = (path: string) => NextResponse.redirect(new URL(path, process.env.BETTER_AUTH_URL));
  const session = await getSession();
  if (!session || session.user.deactivatedAt || session.user.mustChangePassword) return back("/sign-in?next=%2Fintegrations");
  const state = new URL(request.url).searchParams.get("state") ?? "";
  const store = await cookies();
  const sealed = store.get(CONNECT_COOKIE)?.value;
  // One use: the browser's half goes whatever happens next (the server half is consumed by a successful finish).
  store.delete({ name: CONNECT_COOKIE, path: "/api/zernio" });
  const result = /^[A-Za-z0-9_-]{32}$/.test(state) ? await withoutQueryValues(completeZernioConnect(session.user.id, state, sealed)) : ({ ok: false, error: "zernio_connect_expired" } as const);
  return back(`/integrations?zernio=${result.ok ? "ok" : result.error}#zernio`);
}

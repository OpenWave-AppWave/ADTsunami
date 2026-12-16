import { getSession } from "@/lib/session";

/**
 * The signed-in member behind a route handler request, or null. Route handlers serve long work (connection tests)
 * outside the Server Action queue, which runs one action at a time per tab; like Server Actions they accept
 * same-origin requests only, so another site cannot use the member's cookie.
 */
export async function memberForRequest(request: Request) {
  const origin = request.headers.get("origin");
  // Browsers omit Origin on same-origin GETs; Fetch Metadata then still tells same-origin from cross-site.
  if (!origin) {
    if (request.headers.get("sec-fetch-site") !== "same-origin") return null;
  } else if (!process.env.BETTER_AUTH_URL || origin !== new URL(process.env.BETTER_AUTH_URL).origin) return null;
  const session = await getSession();
  if (!session || session.user.deactivatedAt || session.user.mustChangePassword) return null;
  return session.user;
}

/**
 * The signed-in member behind a read-only GET (a thumbnail, a CSV download), or null. No origin check: such a request
 * changes nothing, and the session cookie (SameSite=Lax) is not sent with cross-site image or fetch requests anyway.
 */
export async function memberForRead() {
  const session = await getSession();
  if (!session || session.user.deactivatedAt || session.user.mustChangePassword) return null;
  return session.user;
}

export const unauthorized = () => Response.json({ ok: false, error: "unauthorized" }, { status: 401 });

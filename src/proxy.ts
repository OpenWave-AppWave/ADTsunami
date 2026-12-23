import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

const PUBLIC_PATHS = [/^\/sign-in$/, /^\/forgot-password$/, /^\/reset-password\/[^/]+$/, /^\/invite\/[^/]+$/, /^\/oauth\/error$/, /^\/api\/health$/];

/**
 * The pages' Content-Security-Policy: scripts only with this request's nonce (Next.js adds it to its own scripts) and
 * what they load; Meta's preview iframe is the only outside content. React needs eval in development only.
 */
export function contentSecurityPolicy(nonce: string, dev = process.env.NODE_ENV === "development", https = process.env.BETTER_AUTH_URL?.startsWith("https:")) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self'",
    // Meta's preview hosts, as PREVIEW_HOSTS in lib/ad-preview.ts.
    "frame-src https://www.facebook.com https://business.facebook.com",
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Not on a plain-http local stack, where it would send every asset to https.
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const api = pathname.startsWith("/api/");
  if (!PUBLIC_PATHS.some((path) => path.test(pathname)) && !getSessionCookie(request)) {
    if (api) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const signIn = new URL("/sign-in", request.url);
    if (pathname !== "/") signIn.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(signIn);
  }

  // Lets server-side checks send an expired session back to the page it asked for.
  const forwarded = new Headers(request.headers);
  forwarded.set("x-pathname", `${pathname}${search}`);
  // API answers get their policy from next.config.ts.
  if (api) return NextResponse.next({ request: { headers: forwarded } });

  // Next.js reads the nonce from the request's policy and puts it on its scripts; the layout reads x-nonce.
  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce);
  forwarded.set("x-nonce", nonce);
  forwarded.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  // Only real static files skip the proxy: a page URL ending in ".png" must still get the CSP. api/webhooks/ (public),
  // api/v1/ and api/mcp (API keys) api/uploads/ (recordings up to 1 GB, feature 018, photos and videos, 022) and a brief's reference image must not be buffered by the proxy: their
  // routes read and limit the raw body and check the key or session themselves. .well-known/oauth-*: public documents. api/auth/: the doors are in `authRoute`.
  matcher: ["/((?!_next/|\\.well-known/oauth-|api/auth/|api/webhooks/|api/uploads/|api/generator/briefs/[^/]+/reference$|api/v1/|api/mcp$|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|robots\\.txt$).*)"],
};

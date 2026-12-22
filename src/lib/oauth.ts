import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import { clientName, endDeadGrants, mcpResource, origin, recordGrant, TOKEN_PREFIX } from "@/lib/oauth-grants";

// Signing in to `/api/mcp` with OAuth: the library's settings and what of it is open to the network.

// How long an answer that got lost may be asked for again: the library then gives the same pair, kept encrypted.
const REUSE_S = 30;

const grants = {
  id: "oauth-grants",
  hooks: {
    after: [
      {
        matcher: (ctx) => ctx.path === "/oauth2/token" || ctx.path === "/oauth2/revoke",
        handler: createAuthMiddleware(async (ctx) => {
          const failed = isAPIError(ctx.context.returned);
          const body = ctx.body as { grant_type?: string; code?: string } | undefined;
          if (ctx.path === "/oauth2/token" && body?.grant_type === "authorization_code") {
            if (!failed) await recordGrant(String(body.code));
          } else if (ctx.path === "/oauth2/revoke" || (failed && body?.grant_type === "refresh_token")) await endDeadGrants();
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

/**
 * `next build` imports the pages, and with them auth.ts; the library writes its resource to the database as soon as it
 * is made, so it is left out there.
 */
export function oauthPlugins(): BetterAuthPlugin[] {
  if (process.env.NEXT_PHASE === "phase-production-build") return [];
  return [
    mcp({
      resource: mcpResource(),
      loginPage: "/sign-in",
      consentPage: "/oauth/consent",
      scopes: ["mcp", "write", "offline_access"],
      grantTypes: ["authorization_code", "refresh_token"],
      // Tokens are looked up at every call: a signed one would work until it expires, whatever happened to the member.
      disableJwtPlugin: true,
      prefix: { opaqueAccessToken: TOKEN_PREFIX },
      refreshTokenReuseInterval: REUSE_S,
      // Nobody makes clients or resources, members neither.
      clientPrivileges: () => false,
      resourcePrivileges: () => false,
      postLogin: { page: "/new-password", shouldRedirect: ({ user: member }) => Boolean((member as { mustChangePassword?: boolean }).mustChangePassword), consentReferenceId: () => undefined },
    }) as BetterAuthPlugin,
    cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28", isMetadataDocumentUrlAllowed: (url) => clientName(url) !== null }) as BetterAuthPlugin,
    grants,
  ];
}

// ---- The doors

const AUTH = "/api/auth";
const path = (route: string) => route.replace(" ", ` ${AUTH}`);
/** What signing in itself needs. */
export const SIGN_IN_ROUTES = ["POST /sign-in/email", "POST /sign-out", "GET /get-session"].map(path);
export const OAUTH_ROUTES = ["GET /oauth2/authorize", "POST /oauth2/token", "POST /oauth2/consent", "POST /oauth2/continue", "POST /oauth2/revoke"].map(path);

/**
 * `/api/auth/*`: only the listed routes, compared with the path as it was sent, so that neither another spelling nor an
 * update of a package opens one more.
 */
export function authRoute(handler: (request: Request) => Promise<Response>, routes: readonly string[]) {
  const open = new Set(routes);
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (!open.has(`${request.method} ${url.pathname}`)) return new Response("Not Found", { status: 404 });
    const route = url.pathname.slice(AUTH.length);
    if (route === "/oauth2/authorize") {
      const one = (name: string) => (url.searchParams.getAll(name).length === 1 ? url.searchParams.get(name) : null);
      const refuse = (error: string) => Response.redirect(`${origin()}/oauth/error?error=${error}`, 302);
      // Before the library, which would spend its limit of fetched documents on strangers.
      if (!clientName(one("client_id") ?? "")) return refuse("invalid_client");
      if (one("resource") !== mcpResource()) return refuse("invalid_target");
      // A member is asked every time, also when they allowed the same before.
      url.searchParams.set("prompt", (one("prompt") ?? "").split(" ").includes("login") ? "login consent" : "consent");
      url.searchParams.delete("dpop_jkt");
      return handler(new Request(url, { headers: request.headers }));
    }
    // Allowing an assistant is a click on our own page, never a request another one sends.
    if ((route === "/oauth2/consent" || route === "/oauth2/continue") && request.headers.get("origin") !== origin()) return new Response("Forbidden", { status: 403 });
    if (route === "/oauth2/token" || route === "/oauth2/revoke") {
      const headers = new Headers(request.headers);
      // Plain bearer tokens only (`/api/mcp` checks no DPoP proof), and nothing here depends on a cookie.
      for (const name of ["dpop", "cookie"]) headers.delete(name);
      return handler(new Request(request, { headers }));
    }
    return handler(request);
  };
}

/** The library's `/.well-known` documents, without the DPoP it would otherwise promise. */
export const wellKnown = (handler: (request: Request) => Promise<Response>) => async (request: Request): Promise<Response> => {
  const response = await handler(request);
  if (!response.ok) return response;
  const document = (await response.json()) as Record<string, unknown>;
  delete document.dpop_signing_alg_values_supported;
  return Response.json(document, { headers: { "Cache-Control": "no-store" } });
};

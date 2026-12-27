import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { ANSWER_MS, ASK_MS, ASKED_SESSION, clientName, endByToken, endDeadGrants, endReused, mcpResource, oauthPossible, origin, QUESTION_MS, recordGrant, signedInWithin, TOKEN_PREFIX } from "@/lib/oauth-grants";
import { readBody } from "@/lib/ocean/signature";

// Signing in to `/api/mcp` with OAuth: the library's settings and what of it is open to the network.

// How long an answer that got lost may be asked for again: the library then gives the same pair, kept encrypted.
const REUSE_S = 30;

/** Local tests only: the clients' documents come from the fake server, so that no test needs claude.ai. */
function documents(env = process.env): typeof fetchClientMetadataResource {
  const { OAUTH_TEST_URL: base, ADS_TEST_HOST: host } = env;
  if (!base) return fetchClientMetadataResource;
  if (!host || new URL(base).hostname !== host || env.BETTER_AUTH_URL?.startsWith("https:")) throw new Error("OAUTH_TEST_URL is for local tests only and must point at ADS_TEST_HOST");
  return (input, init) => fetch(`${base}?client=${encodeURIComponent(String(input instanceof Request ? input.url : input))}`, init);
}

type TokenBody = { grant_type?: unknown; code?: unknown; refresh_token?: unknown; token?: unknown; oauth_query?: unknown } | undefined;
const field = (body: unknown, name: keyof NonNullable<TokenBody>) => String((body as TokenBody)?.[name] ?? "").trim();

const grants = {
  id: "oauth-grants",
  hooks: {
    before: [
      {
        // The library signs a new query without the question when it stops on the way (an old session, a password to
        // change), and would go on from it to a code.
        matcher: (ctx) => (ctx.body as TokenBody)?.oauth_query !== undefined,
        handler: createAuthMiddleware(async (ctx) => {
          // Also a list of pairs would do for the library.
          if (typeof ctx.body.oauth_query !== "string") throw new APIError("BAD_REQUEST", { error: "invalid_request" });
          const prompts = new URLSearchParams(field(ctx.body, "oauth_query")).getAll("prompt");
          if (prompts.length !== 1 || !prompts[0].split(" ").includes("consent")) throw new APIError("BAD_REQUEST", { error: "invalid_request" });
        }),
      },
      {
        // An assistant outlives the session that allows it, so a session alone (a stolen cookie) is not enough: one that
        // did not begin just now signs in again first. That ends it and starts a new one, which is then asked.
        matcher: (ctx) => ctx.path === "/oauth2/authorize",
        handler: createAuthMiddleware(async (ctx) => {
          const session = await getSessionFromCtx(ctx);
          // An answer ends in the same place, with its signed question: it has the question's time on top.
          const limit = field(ctx.body, "oauth_query") ? ANSWER_MS : ASK_MS;
          if (session && !signedInWithin(session.session, limit)) return { context: { query: { ...ctx.query, prompt: "login consent" } } };
        }),
      },
      {
        // Answered by the session that was asked: the library signs its id into the question.
        matcher: (ctx) => ctx.path === "/oauth2/consent",
        handler: createAuthMiddleware(async (ctx) => {
          const session = await getSessionFromCtx(ctx);
          if (!session || new URLSearchParams(field(ctx.body, "oauth_query")).get(ASKED_SESSION) !== session.session.id || !signedInWithin(session.session, ANSWER_MS)) throw new APIError("BAD_REQUEST", { error: "invalid_request" });
        }),
      },
      {
        matcher: (ctx) => ctx.path === "/oauth2/token" && field(ctx.body, "grant_type") === "refresh_token",
        handler: createAuthMiddleware(async (ctx) => void (await endReused(field(ctx.body, "refresh_token")))),
      },
      {
        matcher: (ctx) => ctx.path === "/oauth2/revoke",
        // Answered here: the library calls a token that is gone an error, and the client did what it should.
        handler: createAuthMiddleware(async (ctx) => ((await endByToken(field(ctx.body, "token"))) ? ctx.json(null) : undefined)),
      },
    ],
    after: [
      {
        matcher: (ctx) => ctx.path === "/oauth2/token" && field(ctx.body, "grant_type") === "authorization_code",
        handler: createAuthMiddleware(async (ctx) => {
          const code = field(ctx.body, "code");
          if (isAPIError(ctx.context.returned)) await endDeadGrants(new Date(), code);
          else if (!(await recordGrant(code))) throw new APIError("BAD_REQUEST", { error: "invalid_grant" });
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
  // It also refuses to start at an address where OAuth cannot work, and the whole app with it.
  if (process.env.NEXT_PHASE === "phase-production-build" || !oauthPossible()) return [];
  return [
    mcp({
      resource: mcpResource(),
      loginPage: "/sign-in",
      consentPage: "/oauth/consent",
      // `write` stays known to the library only for sign-ins before 034, whose refresh would fail without it: it is not
      // advertised, and `authRoute` takes it out of what a client asks for.
      scopes: ["mcp", "write", "offline_access"],
      advertisedMetadata: { scopes_supported: ["mcp", "offline_access"] },
      grantTypes: ["authorization_code", "refresh_token"],
      signedQueryExpiresIn: QUESTION_MS / 1000,
      // Tokens are looked up at every call: a signed one would work until it expires, whatever happened to the member.
      disableJwtPlugin: true,
      prefix: { opaqueAccessToken: TOKEN_PREFIX },
      refreshTokenReuseInterval: REUSE_S,
      // Nobody makes clients or resources, members neither.
      clientPrivileges: () => false,
      resourcePrivileges: () => false,
      postLogin: { page: "/new-password", shouldRedirect: ({ user: member }) => Boolean((member as { mustChangePassword?: boolean }).mustChangePassword), consentReferenceId: () => undefined },
    }) as BetterAuthPlugin,
    cimd({ fetchClientMetadataResource: documents(), metadataProfile: "mcp-2026-07-28", isMetadataDocumentUrlAllowed: (url) => clientName(url) !== null }) as BetterAuthPlugin,
    grants,
  ];
}

// ---- The doors

const AUTH = "/api/auth";
const path = (route: string) => route.replace(" ", ` ${AUTH}`);
/** What signing in itself needs. */
export const SIGN_IN_ROUTES = ["POST /sign-in/email", "POST /sign-out", "GET /get-session"].map(path);
/** Never `POST /oauth2/authorize`: the longer time for an answer (`ANSWER_MS`, where the body has `oauth_query`) rests on its absence. */
export const OAUTH_ROUTES = ["GET /oauth2/authorize", "POST /oauth2/token", "POST /oauth2/consent", "POST /oauth2/revoke"].map(path);

type Handler = (request: Request) => Promise<Response>;

/** Unexpected errors: `auth.ts` has the library throw them, as it would print them with every value of a failed query. */
async function quietly(answer: Promise<Response>): Promise<Response> {
  try {
    return await answer;
  } catch (error) {
    console.error(`auth: ${error instanceof Error ? error.name : "error"}`);
    return Response.json({ error: "server_error" }, { status: 500 });
  }
}

/** Every client a token request names, also inside a signed assertion: the library would fetch the document of each. */
function namedClients(form: URLSearchParams): unknown[] {
  const ids: unknown[] = form.getAll("client_id");
  for (const assertion of form.getAll("client_assertion")) {
    try {
      const { iss, sub } = JSON.parse(Buffer.from(assertion.split(".", 2)[1] ?? "", "base64url").toString());
      ids.push(iss, sub);
    } catch {
      ids.push(null);
    }
  }
  return ids;
}

/** Assistants only read (034): one that still asks for `write` gets the rest of what it asked for, never an error. */
const reading = (scope: string) => scope.split(" ").filter((s) => s !== "write");

const MAX_BODY = 64 * 1024;

/**
 * `/api/auth/*`: only the listed routes, compared with the path as it was sent, so that neither another spelling nor an
 * update of a package opens one more.
 */
export function authRoute(handler: Handler, routes: readonly string[]): Handler {
  const open = new Set(routes);
  return async (request) => {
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
      // A client that asks for exactly the scope of our 401 would have its member sign in every hour: the specification
      // keeps this scope out of there. All listed clients take refresh tokens, and the question says how long it lasts.
      const scopes = reading(one("scope") ?? "");
      if (scopes.includes("mcp")) url.searchParams.set("scope", [...new Set([...scopes, "offline_access"])].join(" "));
      for (const name of ["dpop_jkt", "max_age"]) url.searchParams.delete(name);
      const response = await quietly(handler(new Request(url, { headers: request.headers })));
      // A person is waiting in a browser: an error is a page, never the library's JSON.
      if (response.status < 400) return response;
      return refuse(response.status === 429 || response.status >= 500 ? "unavailable" : "invalid_request");
    }
    // Allowing an assistant is a click on our own page, never a request another one sends.
    if (route === "/oauth2/consent" && request.headers.get("origin") !== origin()) return new Response("Forbidden", { status: 403 });
    if (request.method !== "POST") return quietly(handler(request));

    // Read here with a limit, and only in the form each route is meant to get: the library would take any size and type.
    const form = route === "/oauth2/token" || route === "/oauth2/revoke";
    const bytes = await readBody(request, MAX_BODY);
    const type = request.headers.get("content-type") ?? "";
    if (!bytes || (bytes.length > 0 && !(form ? /^application\/x-www-form-urlencoded(;|$)/i : /^application\/json(;|$)/i).test(type))) return Response.json({ error: "invalid_request" }, { status: bytes ? 415 : 413 });
    let body = new TextDecoder().decode(bytes);
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    if (form) {
      const sent = new URLSearchParams(body);
      const clients = namedClients(sent);
      if (!clients.length || !clients.every((id) => typeof id === "string" && clientName(id))) return Response.json({ error: "invalid_client" }, { status: 401 });
      // Plain bearer tokens only (`/api/mcp` checks no DPoP proof), no client has a password, and nothing depends on a cookie.
      for (const name of ["dpop", "cookie", "authorization"]) headers.delete(name);
      // A refresh may name what the client asked for at the start. Without a scope it means "as before": one named with
      // less than was given would lose the refresh token.
      if (sent.get("grant_type") === "refresh_token" && sent.get("scope")?.split(" ").includes("mcp")) {
        sent.delete("scope");
        body = sent.toString();
      }
    }
    return quietly(handler(new Request(request.url, { method: "POST", headers, body })));
  };
}

/** The library's `/.well-known` documents, without what it promises and `authRoute` does not let in. */
export const wellKnown = (handler: Handler): Handler => async (request) => {
  const response = await quietly(handler(request));
  if (!response.ok || request.method === "HEAD") return response;
  const document = Object.fromEntries(
    Object.entries((await response.json()) as Record<string, unknown>)
      .filter(([name]) => !name.startsWith("introspection_") && name !== "dpop_signing_alg_values_supported")
      // No client has a secret.
      .map(([name, value]) => [name, name.endsWith("_auth_methods_supported") && Array.isArray(value) ? value.filter((method) => !String(method).startsWith("client_secret_")) : value]),
  );
  return Response.json(document, { headers: { "Cache-Control": "no-store" } });
};

import { type BetterAuthPlugin, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { db } from "@/lib/db";
import { oauthPlugins } from "@/lib/oauth";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/lib/passwords";
import { allow, clientIp, secondsLeft, used } from "@/lib/rate-limit";
import { confirmSignIn, normalizeEmail } from "@/lib/team";

const SIGN_IN_FAIL_WINDOW_MS = 15 * 60_000;
// Failed sign-ins per address: from one visitor address (IPv6 /64), and from everywhere. The IP limit (3 per 10 s)
// caps one visitor below the global ceiling, so locking a member out takes dozens of networks, not one.
const FAILS_PER_VISITOR = 10;
const FAILS_PER_ADDRESS = 300;

/** Limiter keys for a sign-in; the body is parsed by better-auth for both JSON and form posts. */
function failKeys(ctx: { body?: unknown; headers?: Headers }) {
  const email = (ctx.body as { email?: unknown } | undefined)?.email;
  // The key is capped so huge inputs cannot bloat the limiter; addresses that are not members count the same.
  const address = typeof email === "string" ? normalizeEmail(email).slice(0, 254) : "";
  return [
    [`signin-fail:${address}:${ctx.headers ? clientIp(ctx.headers) : "direct"}`, FAILS_PER_VISITOR],
    [`signin-fail:${address}`, FAILS_PER_ADDRESS],
  ] as const;
}

const wrongPassword = () => new APIError("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });

const isSignIn = (ctx: { path?: string }) => ctx.path === "/sign-in/email";

/**
 * Runs after better-auth's per-IP limit: only failed attempts count, so the right password still works while a stranger
 * guesses. Also hides the parametrised routes that `disabledPaths` (exact match only) cannot name.
 */
const signInGuard = {
  id: "sign-in-guard",
  onRequest: async (request: Request) => {
    const path = new URL(request.url).pathname.replace(/\/+$/, "").replace(/^\/api\/auth(?=\/)/, "");
    if (path.startsWith("/callback/") || path.startsWith("/reset-password/")) return { response: new Response("Not Found", { status: 404 }) };
  },
  hooks: {
    before: [
      {
        matcher: isSignIn,
        handler: createAuthMiddleware(async (ctx) => {
          const full = failKeys(ctx).find(([key, limit]) => used(key) >= limit);
          // Same status and message as better-auth's IP limiter, so the sign-in form shows its rate-limit message.
          if (full) throw new APIError("TOO_MANY_REQUESTS", { message: "Too many requests. Please try again later." }, { "X-Retry-After": String(secondsLeft(full[0])) });
        }),
      },
    ],
    after: [
      {
        matcher: isSignIn,
        handler: createAuthMiddleware(async (ctx) => {
          if (isAPIError(ctx.context.returned)) for (const [key, limit] of failKeys(ctx)) allow(key, limit, SIGN_IN_FAIL_WINDOW_MS);
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

export const auth = betterAuth({
  appName: "ADTsunami",
  database: drizzleAdapter(db, { provider: "pg", schema }),
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    maxPasswordLength: MAX_PASSWORD_LENGTH,
  },
  session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
  rateLimit: { customRules: { "/sign-in/email": { window: 10, max: 3 } } },
  user: {
    additionalFields: {
      locale: { type: "string", required: false, input: false },
      mustChangePassword: { type: "boolean", required: false, defaultValue: false, input: false },
      deactivatedAt: { type: "date", required: false, input: false },
      lastSignInAt: { type: "date", required: false, input: false },
    },
  },
  databaseHooks: {
    session: {
      create: {
        before: async (session) => {
          const [member] = await db
            .select({ deactivatedAt: schema.user.deactivatedAt })
            .from(schema.user)
            .where(eq(schema.user.id, session.userId));
          // Same answer as a wrong password, so deactivation is not revealed.
          if (!member || member.deactivatedAt) {
            throw wrongPassword();
          }
        },
        // Signing in with a password is the only way a session is made. Same answer as a wrong password, no cookie yet.
        after: async (session, ctx) => {
          if (!(await confirmSignIn(session, ctx?.body?.password))) throw wrongPassword();
        },
      },
    },
  },
  // Only sign-in, sign-out and session reads are served over HTTP. Password, profile and session changes go through
  // the app's own actions, which apply the breach check, revoke sessions and write account events.
  disabledPaths: [
    "/sign-up/email",
    "/change-password",
    "/verify-password",
    "/update-user",
    "/update-session",
    "/change-email",
    "/delete-user",
    "/delete-user/callback",
    "/list-sessions",
    "/revoke-session",
    "/revoke-sessions",
    "/revoke-other-sessions",
    "/request-password-reset",
    "/reset-password",
    "/verify-email",
    "/send-verification-email",
    "/list-accounts",
    "/account-info",
    "/link-social",
    "/unlink-account",
    "/sign-in/social",
    "/get-access-token",
    "/refresh-token",
    "/error",
    "/ok",
    // Of the OAuth library, a second lock behind the list of open routes (`authRoute`).
    ...["register", "introspect", "userinfo", "end-session", "end-session/confirm", "create-client", "get-client", "get-clients", "public-client", "public-client-prelogin", "update-client", "delete-client", "client/rotate-secret", "client/rotate-keys", "get-consent", "get-consents", "update-consent", "delete-consent"].map((name) => `/oauth2/${name}`),
  ],
  // Unexpected errors go to `authRoute`, which logs no values.
  onAPIError: { throw: true, errorURL: "/oauth/error" },
  // Only the first line: a failed query's message goes on with its parameters.
  logger: { level: "error", log: (level, message) => console[level === "error" ? "error" : "warn"](`auth: ${String(message).split("\n")[0].slice(0, 200)}`) },
  advanced: {
    // A non-empty list switches X-Forwarded-For parsing to right-to-left: the rightmost entry is the address the
    // reverse proxy saw, so values a client prepends cannot pick or merge rate-limit buckets.
    ipAddress: { trustedProxies: ["127.0.0.1/32"] },
  },
  plugins: [signInGuard, ...oauthPlugins(), nextCookies()],
});

export type Session = typeof auth.$Infer.Session;

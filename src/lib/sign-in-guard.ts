import { AsyncLocalStorage } from "node:async_hooks";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { deviceCookie, knownDevice, newDevice } from "@/lib/known-device";
import { allow, clientIp, giveBack, network48, secondsLeft, used } from "@/lib/rate-limit";
import { endReplacedSession, normalizeEmail } from "@/lib/team";

const WINDOW_MS = 15 * 60_000;
/** Sign-ins from one known browser; past them it counts as any other. */
const TRIES_PER_DEVICE = 10;
// Failed sign-ins per address from browsers not known: from one visitor (IPv6 /64), one IPv6 customer (/48) and everywhere.
// Guessing on from many networks ends at the last one, and with it only new browsers wait, for 15 minutes at most.
const FAILS_PER_VISITOR = 10;
const FAILS_PER_NETWORK = 30;
const FAILS_PER_ADDRESS = 300;

type SignIn = { path?: string; body?: unknown; headers?: Headers };

/** The body is parsed by better-auth for both JSON and form posts. Capped: addresses that are not members count the same. */
function addressOf({ body }: SignIn) {
  const email = (body as { email?: unknown } | undefined)?.email;
  return typeof email === "string" ? normalizeEmail(email.slice(0, 1000)).slice(0, 254) : "";
}

function failKeys(ctx: SignIn): [key: string, limit: number][] {
  const address = addressOf(ctx);
  const visitor = ctx.headers ? clientIp(ctx.headers) : "direct";
  const network = network48(visitor);
  // Scope, then the proxy's word, and what a stranger typed always last: it may look like another count's key.
  return [[`signin-fail:one:${visitor}:${address}`, FAILS_PER_VISITOR], ...(network ? [[`signin-fail:net:${network}:${address}`, FAILS_PER_NETWORK] as [string, number]] : []), [`signin-fail:all:${address}`, FAILS_PER_ADDRESS]];
}

/** To the byte what better-auth answers to a wrong password, the order of the fields too. */
export const wrongPassword = () => new APIError("UNAUTHORIZED", { message: "Invalid email or password", code: "INVALID_EMAIL_OR_PASSWORD" });

const isSignIn = (ctx: { path?: string }) => ctx.path === "/sign-in/email";
/** The counts this request was added to. */
const counted = new AsyncLocalStorage<string[]>();

/** A sign-in that ended in an error of ours says nothing about the password: a database that is down locks nobody out. */
export const countFairly = (handler: (request: Request) => Promise<Response>) => async (request: Request) => {
  const keys: string[] = [];
  let answered = false;
  try {
    const response = await counted.run(keys, () => handler(request));
    answered = response.status < 500;
    return response;
  } finally {
    if (!answered) keys.forEach(giveBack);
  }
};

/** Sign-ins going on under their browser's own count, by the call's context (one object for both hooks). */
const byDevice = new WeakSet<object>();

/**
 * Runs after better-auth's per-IP limit: a sign-in that works gives its try back, so the right password still works while a stranger
 * guesses. Also hides the parametrised routes that `disabledPaths` (exact match only) cannot name.
 */
export const signInGuard = {
  id: "sign-in-guard",
  onRequest: async (request: Request) => {
    const path = new URL(request.url).pathname.replace(/(?<!\/)\/+$/, "").replace(/^\/api\/auth(?=\/)/, "");
    if (path.startsWith("/callback/") || path.startsWith("/reset-password/")) return { response: new Response("Not Found", { status: 404 }) };
  },
  hooks: {
    before: [
      {
        matcher: isSignIn,
        handler: createAuthMiddleware(async (ctx) => {
          const device = await knownDevice(ctx.headers, addressOf(ctx));
          // Counted before the password is looked at, here and below: many at once get no more than one by one.
          if (device && allow(`signin-device:${device}`, TRIES_PER_DEVICE, WINDOW_MS)) {
            counted.getStore()?.push(`signin-device:${device}`);
            return void byDevice.add(ctx.context);
          }
          const keys = failKeys(ctx);
          const full = keys.find(([key, limit]) => used(key) >= limit);
          // Same status and message as better-auth's IP limiter, so the sign-in form shows its rate-limit message.
          if (full) throw new APIError("TOO_MANY_REQUESTS", { message: "Too many requests. Please try again later." }, { "X-Retry-After": String(secondsLeft(full[0])) });
          for (const [key, limit] of keys) {
            allow(key, limit, WINDOW_MS);
            counted.getStore()?.push(key);
          }
        }),
      },
    ],
    after: [
      {
        matcher: isSignIn,
        handler: createAuthMiddleware(async (ctx) => {
          if (isAPIError(ctx.context.returned)) return;
          if (!byDevice.has(ctx.context)) for (const [key] of failKeys(ctx)) giveBack(key);
          // After `confirmSignIn`. A refusal never touches the cookie, so it tells nothing about the address.
          const value = await newDevice(addressOf(ctx));
          const { name, options } = deviceCookie();
          if (value) ctx.setCookie(name, value, options);
          const before = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret);
          const made = ctx.context.newSession?.session.token;
          if (before && made) await endReplacedSession(before, made);
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

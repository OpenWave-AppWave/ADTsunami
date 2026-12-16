import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { db } from "@/lib/db";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/lib/passwords";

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
            throw new APIError("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
          }
        },
        after: async (session) => {
          await db.update(schema.user).set({ lastSignInAt: new Date() }).where(eq(schema.user.id, session.userId));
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
  ],
  advanced: {
    // A non-empty list switches X-Forwarded-For parsing to right-to-left: the rightmost entry is the address the
    // reverse proxy saw, so values a client prepends cannot pick or merge rate-limit buckets.
    ipAddress: { trustedProxies: ["127.0.0.1/32"] },
  },
  plugins: [nextCookies()],
});

export type Session = typeof auth.$Infer.Session;

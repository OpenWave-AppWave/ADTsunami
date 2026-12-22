import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { account, user } from "@/db/schema";
import { db } from "@/lib/db";

// A browser that signed in before is told apart from strangers who guess (OWASP: device cookies). The cookie opens
// nothing: it only gives sign-ins from that browser a count of their own, so strangers cannot use up the member's.

const MAX_AGE_S = 180 * 86_400;

function hmac(purpose: "signature" | "password", ...parts: string[]) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is not set");
  return createHmac("sha256", secret).update(JSON.stringify(["known-device", purpose, ...parts])).digest("base64url");
}
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** `__Host-` and Secure need https; an installation on plain http has neither, like its session cookie. */
const secure = () => process.env.BETTER_AUTH_URL?.startsWith("https://") === true;
export const deviceCookie = () => ({
  name: `${secure() ? "__Host-" : ""}known_device`,
  options: { httpOnly: true, secure: secure(), sameSite: "lax", path: "/", maxAge: MAX_AGE_S } as const,
});

/** Changes with the password, so an older cookie ends with it. Null when nobody active has the address. */
async function passwordPrint(address: string): Promise<string | null> {
  const [found] = await db
    .select({ id: user.id, hash: account.password })
    .from(user)
    .innerJoin(account, and(eq(account.userId, user.id), eq(account.providerId, "credential")))
    .where(and(eq(user.email, address), isNull(user.deactivatedAt)));
  return found?.hash ? hmac("password", found.id, found.hash) : null;
}

/** The cookie's value for a browser that has just proved it is `address` (normalized), or null when nobody is. */
export async function newDevice(address: string): Promise<string | null> {
  const print = await passwordPrint(address);
  if (!print) return null;
  const given = [randomBytes(16).toString("base64url"), String(Date.now() + MAX_AGE_S * 1000), print];
  return [...given, hmac("signature", address, ...given)].join(".");
}

/** The browser's own id when its cookie was made for `address` and the password it has now; null for anything else. */
export async function knownDevice(headers: Headers | undefined, address: string): Promise<string | null> {
  const start = `${deviceCookie().name}=`;
  const value = headers
    ?.get("cookie")
    ?.split(/; */)
    .find((part) => part.startsWith(start))
    ?.slice(start.length);
  const [id, expires, print, signature, more] = (value ?? "").split(".");
  // Signed for this address first: a made-up cookie never reaches the database, so it tells nothing by its time.
  if (!signature || more !== undefined || !same(signature, hmac("signature", address, id, expires, print)) || Number(expires) < Date.now()) return null;
  const now = await passwordPrint(address);
  return now && same(print, now) ? id : null;
}

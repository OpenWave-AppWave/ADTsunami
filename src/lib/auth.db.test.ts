import { afterAll, describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { createMember } from "@/lib/team";

const url = (path: string) => new URL(`/api/auth${path}`, process.env.BETTER_AUTH_URL).toString();
const origin = () => new URL(process.env.BETTER_AUTH_URL!).origin;

function signIn(email: string, password: string, ip: string, form = false) {
  return auth.handler(
    new Request(url("/sign-in/email"), {
      method: "POST",
      headers: {
        "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json",
        origin: origin(),
        "x-forwarded-for": ip,
      },
      body: form ? new URLSearchParams({ email, password }).toString() : JSON.stringify({ email, password }),
    }),
  );
}

afterAll(async () => {
  await db.$client.end();
});

describe("sign-in guard", () => {
  it("stops a visitor after 10 failed guesses on one address, JSON or form, but not the member elsewhere", async () => {
    const address = `guard.${Date.now()}@db-test.example`;
    const password = `Gx7-${crypto.randomUUID()}`;
    expect(await createMember(address, "Guard", password)).toMatchObject({ ok: true });
    const attacker = "198.51.100.7";
    for (let i = 0; i < 10; i++) expect((await signIn(i % 2 ? address : address.toUpperCase(), "wrong-password-123", attacker, i % 2 === 0)).status).toBe(401);
    const blocked = await signIn(address, password, attacker, true);
    expect(blocked.status).toBe(429);
    const retryAfter = Number(blocked.headers.get("X-Retry-After"));
    expect(retryAfter).toBeGreaterThan(890);
    expect(retryAfter).toBeLessThanOrEqual(900);
    expect(await blocked.json()).toMatchObject({ message: "Too many requests. Please try again later." });
    // The member signs in from their own network, and successful sign-ins never count.
    for (let i = 0; i < 12; i++) expect((await signIn(address, password, "203.0.113.9")).status).toBe(200);
  });

  it("hides routes the app does not use", async () => {
    for (const path of ["/ok", "/error", "/callback/facebook", "/reset-password/abc"]) {
      expect((await auth.handler(new Request(url(path)))).status, path).toBe(404);
    }
  });
});

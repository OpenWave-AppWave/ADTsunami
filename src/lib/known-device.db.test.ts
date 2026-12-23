import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { account } from "@/db/schema";
import { POST } from "@/app/api/auth/[...all]/route";
import { db } from "@/lib/db";
import { deviceCookie, knownDevice, newDevice } from "@/lib/known-device";
import { allow, used } from "@/lib/rate-limit";
import { createMember, deactivateMember, requestPasswordReset, resetPassword, setTemporaryPassword } from "@/lib/team";

const fresh = () => `Gx7-${randomBytes(12).toString("hex")}`;
let [address, password, memberId, adminId] = ["", "", "", ""];
let visitor = 0;
/** An address no other test used. */
const somewhere = () => `198.18.${Math.floor(++visitor / 250)}.${visitor % 250}`;

async function signIn(given: { email?: string; password?: string; device?: string | null; ip?: string } = {}) {
  const response = await POST(
    new Request(new URL("/api/auth/sign-in/email", process.env.BETTER_AUTH_URL), {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: new URL(process.env.BETTER_AUTH_URL!).origin, "x-forwarded-for": given.ip ?? somewhere(), ...(given.device && { cookie: `a=b; ${deviceCookie().name}=${given.device}` }) },
      body: JSON.stringify({ email: given.email ?? address, password: given.password ?? password }),
    }),
  );
  const cookie = response.headers.getSetCookie().find((c) => c.includes("known_device=")) ?? null;
  return { status: response.status, cookie, device: cookie?.split(";")[0].split("=")[1] ?? null, body: response.ok ? null : await response.text() };
}
/** Strangers from everywhere have used up what an address has for browsers not known. */
const lockOut = () => Array.from({ length: 300 }, () => allow(`signin-fail:all:${address}`, 300, 900_000));

beforeAll(async () => {
  const admin = await createMember(`dev.admin.${randomBytes(4).toString("hex")}@db-test.example`, "Admin", fresh());
  if (!admin.ok) throw new Error(admin.error);
  adminId = admin.userId;
});
beforeEach(async () => {
  [address, password] = [`dev.${randomBytes(5).toString("hex")}@db-test.example`, fresh()];
  const made = await createMember(address, "Device", password);
  if (!made.ok) throw new Error(made.error);
  memberId = made.userId;
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await db.$client.end();
});

it("a stranger cannot lock out a browser that signed in before, and a new one waits", async () => {
  const { device } = await signIn();
  lockOut();
  expect((await signIn()).status).toBe(429);
  expect((await signIn({ device })).status).toBe(200);
});

it("a known browser has 10 tries of its own, then the usual limits, and leaves the strangers' count alone", async () => {
  const { device } = await signIn();
  const ip = somewhere();
  // At once: the count is taken before the password is looked at.
  const own = await Promise.all(Array.from({ length: 10 }, () => signIn({ device, ip, password: "wrong-password-1" })));
  expect(own.map((r) => r.status)).toEqual(Array(10).fill(401));
  expect(used(`signin-fail:all:${address}`)).toBe(0);
  for (let i = 0; i < 10; i++) expect((await signIn({ device, ip, password: "wrong-password-1" })).status).toBe(401);
  expect((await signIn({ device, ip })).status).toBe(429);
  expect(used(`signin-fail:all:${address}`)).toBe(10);
});

it("many wrong passwords at once from a browser not known get no more tries than one by one, and the right one costs none", async () => {
  const ip = somewhere();
  for (let i = 0; i < 3; i++) expect((await signIn({ ip })).status).toBe(200);
  expect(used(`signin-fail:all:${address}`)).toBe(0);
  const at = await Promise.all(Array.from({ length: 25 }, () => signIn({ ip, password: "wrong-password-1" })));
  expect(at.filter((r) => r.status === 401)).toHaveLength(10);
  expect(at.filter((r) => r.status === 429)).toHaveLength(15);
});

it("a database that is down uses up nobody's tries, from a new browser and from a known one", async () => {
  const { device } = await signIn();
  const ip = somewhere();
  const down = vi.spyOn(db, "insert").mockImplementation(() => {
    throw new Error("connection refused");
  });
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const from of [null, device]) for (let i = 0; i < 12; i++) expect((await signIn({ ip, device: from })).status).toBe(500);
  } finally {
    down.mockRestore();
    quiet.mockRestore();
  }
  expect(used(`signin-fail:all:${address}`)).toBe(0);
  expect(used(`signin-device:${device?.split(".")[0]}`)).toBe(0);
  expect((await signIn({ ip })).status).toBe(200);
});

it("a cookie works only for its address, its password, its time and as it was made", async () => {
  const device = (await signIn()).device as string;
  const has = (value: string, email = address) => knownDevice(new Headers({ cookie: `${deviceCookie().name}=${value}` }), email);
  const [id, expires, print, signature] = device.split(".");
  expect(await has(device)).toBe(id);
  expect(await has(device, "somebody@else.example")).toBeNull();
  for (const forged of ["", "x", `${id}.${expires}.${print}`, `${id}.${Number(expires) + 1}.${print}.${signature}`, `other.${expires}.${print}.${signature}`, `${device}.x`]) expect(await has(forged), forged).toBeNull();
  vi.useFakeTimers({ now: Number(expires) + 1, toFake: ["Date"] });
  expect(await has(device)).toBeNull();
  vi.useRealTimers();
  const [{ hash }] = await db.select({ hash: account.password }).from(account).where(eq(account.userId, memberId));
  for (const part of (hash as string).split(":")) expect(device).not.toContain(part.slice(0, 16));
});

it.each([
  ["a reset", async () => {
    const link = await requestPasswordReset(address);
    await resetPassword(link!.token, (password = fresh()));
  }],
  ["a temporary password", async () => {
    const made = await setTemporaryPassword(adminId, memberId);
    if (made.ok) password = made.password;
  }],
])("%s ends older cookies, and a new one gets in through a lock-out", async (_name, change) => {
  const { device } = await signIn();
  await change();
  lockOut();
  expect((await signIn({ device })).status).toBe(429);
  expect((await signIn({ device: await newDevice(address) })).status).toBe(200);
});

it("answers a deactivated member, an address nobody has and a wrong password the same, and never touches the cookie", async () => {
  const { device } = await signIn();
  const wrong = await signIn({ device, password: "wrong-password-1" });
  await deactivateMember(adminId, memberId);
  const gone = await signIn({ device });
  const nobody = await signIn({ device, email: `nobody.${address}` });
  const forged = await signIn({ device: "a.b.c.d", email: `nobody.${address}` });
  for (const answer of [wrong, gone, nobody, forged]) expect(answer).toEqual({ status: 401, cookie: null, device: null, body: wrong.body });
  expect(await newDevice(address)).toBeNull();
});

it("an address made to look like another count does not reach it", async () => {
  const ip = somewhere();
  for (const email of [`${address}:${ip}`, `${ip}:${address}`, `one:${ip}:${address}`]) for (let i = 0; i < 11; i++) await signIn({ email, password: "wrong-password-1" });
  expect((await signIn({ ip })).status).toBe(200);
});

it("one IPv6 customer cannot use up an address by itself", async () => {
  for (let i = 0; i < 30; i++) expect((await signIn({ ip: `2001:db8:7:${i.toString(16)}::1`, password: "wrong-password-1" })).status).toBe(401);
  expect((await signIn({ ip: "2001:db8:7:ffff::1" })).status).toBe(429);
  expect((await signIn({ ip: "2001:db8:8::1" })).status).toBe(200);
});

it("follows the installation's scheme, like the session cookie", async () => {
  vi.stubEnv("BETTER_AUTH_URL", "http://ads.internal");
  expect((await signIn()).cookie).toMatch(/^known_device=[\w.-]+; Max-Age=15552000; Path=\/; HttpOnly; SameSite=Lax$/);
  vi.stubEnv("BETTER_AUTH_URL", "https://ads.example");
  const { name, options } = deviceCookie();
  expect([name, options.secure, options.path, "domain" in options]).toEqual(["__Host-known_device", true, "/", false]);
});

import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { metaConnection } from "@/db/schema";
import { relistNow, runAdsSync } from "@/lib/ads-sync";
import { saveNativeConnection } from "@/lib/connections";
import { db } from "@/lib/db";
import { createMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

let id: string;
let listings = 0;
let works = false;
beforeAll(async () => {
  await db.delete(metaConnection);
  const email = `listing-${randomBytes(4).toString("hex")}@example.com`;
  const member = await createMember(email, "Listing", randomBytes(12).toString("hex"));
  if (!member.ok) throw new Error(member.error);
  const saved = await saveNativeConnection({ appId: "1234567890", appSecret: randomBytes(16).toString("hex"), token: `EAAB${randomBytes(16).toString("hex")}` }, await signedIn(member.userId), {
    debug: async () => ({ ok: true, value: { appId: "1234567890", valid: true, scopes: ["ads_read", "ads_management"], expiresAt: null } }),
    list: async () => ({ ok: true, value: [] }),
  });
  if (!saved.ok) throw new Error(saved.error);
  [{ id }] = await db.select({ id: metaConnection.id }).from(metaConnection);
  vi.stubGlobal("fetch", async () => (listings++, new Response(JSON.stringify(works ? { data: [] } : { error: { code: 2, message: "x" } }), { status: works ? 200 : 500, headers: { "Content-Type": "application/json" } })));
});
afterEach(() => void (listings = 0));
afterAll(() => void vi.unstubAllGlobals());

const row = async () => (await db.select().from(metaConnection).where(eq(metaConnection.id, id)))[0];

it("a listing that failed is tried again later and later, not every minute; a member's own is not held back", async () => {
  await db.update(metaConnection).set({ accountsListedAt: null }).where(eq(metaConnection.id, id));
  const now = new Date();
  await runAdsSync(now);
  const asked = listings;
  expect(asked).toBeGreaterThan(0);
  const first = await row();
  expect(first).toMatchObject({ listFailures: 1, listLockedUntil: null, status: "ok" });
  await runAdsSync(new Date(now.getTime() + 60_000));
  expect(listings).toBe(asked);
  await runAdsSync(new Date(first.listRetryAt!.getTime() + 1000));
  const second = await row();
  expect(second.listFailures).toBe(2);
  expect(second.listRetryAt!.getTime() - Date.now()).toBeGreaterThan(first.listRetryAt!.getTime() - now.getTime());
  works = true;
  expect(await relistNow(id)).toBeNull();
  expect(await row()).toMatchObject({ listFailures: 0, listRetryAt: null });
});

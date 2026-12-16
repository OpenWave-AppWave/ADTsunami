import { createHmac, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appSetting, metaConnection, zernioDelivery } from "@/db/schema";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/secrets";
import { newWebhookSecret } from "@/lib/webhook-signature";
import { POST } from "./route";

const secret = newWebhookSecret();
const connectionId = randomUUID();

function signed(body: string, { id = `msg_${randomUUID()}`, at = Math.floor(Date.now() / 1000), key = secret } = {}) {
  const signature = createHmac("sha256", Buffer.from(key.slice(6), "base64")).update(`${id}.${at}.${body}`).digest("base64");
  return new Request("http://localhost/api/webhooks/zernio", {
    method: "POST",
    headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(at), "webhook-signature": `v1,${signature}`, "x-forwarded-for": "203.0.113.9" },
    body,
  });
}
const disconnect = JSON.stringify({ id: "evt_1", type: "account.disconnected", apiVersion: 2, createdAt: new Date().toISOString(), data: { object: { id: "zacc_route" } } });
const status = async () => (await db.select().from(metaConnection).where(eq(metaConnection.id, connectionId)))[0].status;

beforeAll(async () => {
  await db.execute(sql`delete from ad_account_reach; delete from ad_account where connection_id is not null; delete from meta_connection; delete from notification; delete from zernio_delivery`);
  await db
    .insert(appSetting)
    .values({ name: "zernio_webhook", value: JSON.stringify({ webhookId: "wh_1", url: "https://x/api/webhooks/zernio", secret: encryptSecret(secret, "app_setting:zernio_webhook:secret"), workspaceId: "w1" }) })
    .onConflictDoNothing();
  await db.insert(metaConnection).values({ id: connectionId, kind: "zernio", label: "Zernio route", zernioAccountId: "zacc_route", updatedAt: new Date(Date.now() - 60_000) });
});

afterAll(async () => {
  await db.execute(sql`delete from meta_connection; delete from notification; delete from zernio_delivery`);
  await db.delete(appSetting).where(eq(appSetting.name, "zernio_webhook"));
  await db.$client.end();
});

describe("POST /api/webhooks/zernio", () => {
  it("refuses unsigned, wrongly signed, stale and oversize deliveries without changing anything", async () => {
    expect((await POST(new Request("http://localhost/api/webhooks/zernio", { method: "POST", body: disconnect }))).status).toBe(401);
    expect((await POST(signed(disconnect, { key: newWebhookSecret() }))).status).toBe(401);
    expect((await POST(signed(disconnect, { at: Math.floor(Date.now() / 1000) - 600 }))).status).toBe(401);
    expect((await POST(signed("x".repeat(300 * 1024)))).status).toBe(413);
    expect(await status()).toBe("ok");
    expect(await db.select().from(zernioDelivery)).toHaveLength(0);
  });

  it("answers 200 to signed garbage, applies a delivery once and acknowledges its retry", async () => {
    expect((await POST(signed("not json"))).status).toBe(200);
    expect((await POST(signed(JSON.stringify({ type: "post.published", data: {} })))).status).toBe(200);
    const first = await POST(signed(disconnect, { id: "msg_fixed" }));
    expect(first.status).toBe(200);
    expect(await status()).toBe("needs_reconnect");
    await db.update(metaConnection).set({ status: "ok" }).where(eq(metaConnection.id, connectionId));
    const retry = await POST(signed(disconnect, { id: "msg_fixed" }));
    expect(await retry.json()).toEqual({ ok: true, duplicate: true });
    expect(await status()).toBe("ok");
  });
});

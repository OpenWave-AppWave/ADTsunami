import { after } from "next/server";
import { zernioDelivery } from "@/db/schema";
import { relistNow } from "@/lib/ads-sync";
import { db, withoutQueryValues } from "@/lib/db";
import { allow, clientIp, used } from "@/lib/rate-limit";
import { deliveryFrom, readBody, verify } from "@/lib/ocean/signature";
import { applyZernioEvent, eventType } from "@/lib/zernio-events";
import { webhookSigningSecret } from "@/lib/zernio-webhooks";

// Public: Zernio has no session. Excluded from the proxy matcher, so nothing buffers the body before this handler.
const FAILURES_PER_MINUTE = 60;
const ID = /^[\x21-\x7e]{1,100}$/;

// The secret, read at most once a second: an unsigned flood costs no database read per request, and a secret set up a
// moment ago is picked up by the first delivery signed with it (a failed check re-reads it when a second has passed).
let cached: { secret: string | null; at: number } | null = null;
async function signingSecret(fresh = false) {
  if (!cached || Date.now() - cached.at > (fresh ? 1_000 : 5_000)) cached = { secret: await webhookSigningSecret(), at: Date.now() };
  return cached.secret;
}

const reply = (status: number, body: object = { ok: status < 300 }) => Response.json(body, { status });

export async function POST(request: Request) {
  const ip = clientIp(request.headers);
  // Only failed checks count, and only after verifying: a valid delivery is never throttled, whoever shares its address.
  const failed = () => {
    allow(`zernio-webhook-fail:${ip}`, FAILURES_PER_MINUTE, 60_000);
    return used(`zernio-webhook-fail:${ip}`) >= FAILURES_PER_MINUTE ? reply(429, { ok: false }) : reply(401, { ok: false });
  };
  const body = await readBody(request);
  if (!body) return reply(413, { ok: false });
  const id = request.headers.get("webhook-id");
  if (!id || !ID.test(id)) return failed();
  const delivery = deliveryFrom(request.headers, body);
  const verified = async (fresh: boolean) => {
    const secret = await signingSecret(fresh);
    return Boolean(secret && verify(delivery, secret));
  };
  if (!(await verified(false)) && !(await verified(true))) return failed();

  // Signed by Zernio from here on: never answer 4xx (Zernio turns a failing webhook off), log what cannot be used.
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body).toString("utf8"));
  } catch {
    console.error(`zernio webhook ${id}: body is not JSON`);
    return reply(200);
  }
  // Recording the id and applying the event commit together: a failure rolls both back and Zernio's retry runs again.
  const followup = await withoutQueryValues(
    db.transaction(async (tx) => {
      const [fresh] = await tx.insert(zernioDelivery).values({ id, type: eventType(parsed) }).onConflictDoNothing().returning({ id: zernioDelivery.id });
      return fresh ? applyZernioEvent(tx, parsed) : null;
    }),
  );
  if (!followup) return reply(200, { ok: true, duplicate: true });
  // Speed-up only: the minute tick lists these connections anyway (they are marked due).
  if (followup.relist.length) after(async () => {
    for (const connectionId of followup.relist) await withoutQueryValues(relistNow(connectionId)).catch((error) => console.error("zernio webhook relist failed", error instanceof Error ? error.message : error));
  });
  return reply(200);
}

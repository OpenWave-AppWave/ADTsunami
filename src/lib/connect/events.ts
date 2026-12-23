import { z } from "zod";
import type { PeerApp } from "@/db/schema";
import { db, withoutQueryValues } from "@/lib/db";
import { CONNECTION_HEADER, CONTRACT_VERSION, errorBody, type EventReply, fileRequest, parseEvent } from "@/lib/ocean/contract";
import { type Delivery, deliveryFrom, readBody, verify } from "@/lib/ocean/signature";
import { readRange } from "@/lib/media-files";
import { allow, clientIp, secondsLeft } from "@/lib/rate-limit";
import { acceptPairing, closeConnection, incoming } from "./connections";
import { applyErased } from "./erasure";
import { applyRecordingStatus, recordingPart } from "./recordings";
import { applyStatus } from "./status";

// What the other Ocean apps send. Outside the proxy: each request proves itself here, with a pairing code or a signature.

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
const refuse = (status: number, code: string, headers?: Record<string, string>) => answer(status, errorBody(code, code), headers);
const reply = (status: EventReply["status"], result: unknown) => answer(200, { status, result } satisfies EventReply);

/** Runs a handler behind a limit per visitor; an error says nothing but that there was one. */
const guarded = (name: string, perMinute: number, handle: (request: Request) => Promise<Response>) => async (request: Request) => {
  const key = `${name}:${clientIp(request.headers)}`;
  if (!allow(key, perMinute, 60_000)) return refuse(429, "rate_limited", { "Retry-After": String(secondsLeft(key)) });
  try {
    return await withoutQueryValues(handle(request));
  } catch (error) {
    console.error(`${name}: failed (${error instanceof Error ? error.name : "unknown"})`);
    return refuse(500, "internal");
  }
};

function json(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return null;
  }
}

export const pairRoute = guarded("ocean-pair", 10, async (request) => {
  const body = await readBody(request, 4096);
  if (!body) return refuse(413, "too_large");
  const { status, body: result } = await acceptPairing(json(body));
  return answer(status, result);
});

type Signed = { id: string; app: PeerApp; baseUrl: string; state: "pending" | "active"; delivery: Delivery; body: unknown };

/** The connection a request proves it comes from, with its body; or the refusal. */
async function signed(request: Request, maxBytes?: number): Promise<Signed | Response> {
  const id = z.uuid().safeParse(request.headers.get(CONNECTION_HEADER));
  const connection = id.success ? await incoming(id.data.toLowerCase()) : null;
  if (!id.success || !connection) return refuse(401, "unauthorized");
  if (connection.state === "closed") return refuse(410, "closed");
  const bytes = await readBody(request, maxBytes);
  if (!bytes) return refuse(413, "too_large");
  const delivery = deliveryFrom(request.headers, bytes);
  if (!connection.secret || !verify(delivery, connection.secret)) return refuse(401, "unauthorized");
  return { id: id.data.toLowerCase(), app: connection.app, baseUrl: connection.baseUrl, state: connection.state, delivery, body: json(bytes) };
}

export const fileRoute = guarded("ocean-files", 600, async (request) => {
  const from = await signed(request, 4096);
  if (from instanceof Response) return from;
  if (from.state !== "active") return refuse(401, "unauthorized");
  const parsed = fileRequest.safeParse(from.body);
  if (!parsed.success) return refuse(400, "invalid");
  const part = await recordingPart(from, parsed.data);
  if (!part.ok) return refuse(part.status, part.code);
  const size = "bytes" in part ? part.bytes.length : part.end - part.start + 1;
  const headers = { "Content-Type": "application/octet-stream", "Content-Length": String(size), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  return new Response("bytes" in part ? new Uint8Array(part.bytes) : readRange(part.path, part.start, part.end), { headers });
});

export const eventRoute = guarded("ocean-events", 600, async (request) => {
  const from = await signed(request);
  if (from instanceof Response) return from;
  const parsed = parseEvent(from.body);
  if (!parsed.ok) return parsed.error === "unknown_type" ? reply("ignored", null) : refuse(400, "invalid");
  // The signed id is the event's own, and an app speaks only for itself.
  if (parsed.event.id !== from.delivery.id || parsed.event.origin !== from.app) return refuse(400, "invalid");
  if (parsed.type === "connection.verify") return reply("applied", { app: "adtsunami", contractVersion: CONTRACT_VERSION, baseUrl: from.baseUrl });
  if (from.state !== "active") return refuse(401, "unauthorized");
  if (parsed.type === "connection.closed") {
    await db.transaction((tx) => closeConnection(tx, from.id, null));
    return reply("applied", {});
  }
  if (parsed.type === "record.status" || parsed.type === "record.erased" || parsed.type === "recording.status") {
    const { id } = parsed.event;
    const outcome = parsed.type === "record.status" ? await applyStatus(from, id, parsed.event.data) : parsed.type === "record.erased" ? await applyErased(from, id, parsed.event.data) : await applyRecordingStatus(from, id, parsed.event.data);
    if (outcome.ok) return reply(outcome.replayed ? "duplicate" : "applied", outcome.value);
    // Disconnected since we checked the signature: the same answer as when it had been closed before.
    return refuse(outcome.code === "closed" ? 410 : outcome.status, outcome.code);
  }
  return reply("ignored", null);
});

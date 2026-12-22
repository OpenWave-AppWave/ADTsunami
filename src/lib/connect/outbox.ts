import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { externalRef, lead, oceanOutbox } from "@/db/schema";
import { db } from "@/lib/db";
import { type Origin, updateLead } from "@/lib/leads";
import { postEvent } from "@/lib/ocean/client";
import { buildEvent, type EventData, type EventResult } from "@/lib/ocean/contract";
import { classify, LEASE_MS, nextAttemptAt, type Outcome } from "@/lib/ocean/delivery";
import type { Tx } from "@/lib/team";
import { knownCode, noteOutcome, peerOf } from "./connections";
import { client } from "./peer";
import { actorOf, composeLeads, linkFrom } from "./records";

// Sends the events waiting in `ocean_outbox` (contract §4). A row is claimed with a lease and its attempt counted before
// anything is sent; what the answer changes here is stored together with the row's end.

type Row = typeof oceanOutbox.$inferSelect;
const PER_RUN = 100;

/** The next event due, one at a time per record: an earlier one that is not through yet holds the later ones back. */
async function claim(now: Date): Promise<Row | null> {
  const token = randomUUID();
  const { rows } = await db.execute<{ id: string }>(sql`
    update ocean_outbox set attempts = attempts + 1, lease_token = ${token}, lease_until = ${new Date(now.getTime() + LEASE_MS).toISOString()}::timestamp
    where id = (
      select o.id from ocean_outbox o
      where o.state = 'pending' and o.next_attempt_at <= ${now.toISOString()}::timestamp
        and (o.not_before is null or o.not_before <= ${now.toISOString()}::timestamp)
        and (o.lease_until is null or o.lease_until < ${now.toISOString()}::timestamp)
        and not exists (select 1 from ocean_outbox p where p.connection_id = o.connection_id and p.subject_id = o.subject_id and p.state = 'pending' and (p.occurred_at, p.id) < (o.occurred_at, o.id))
      order by o.next_attempt_at limit 1 for update skip locked
    ) returning id`);
  if (!rows[0]) return null;
  const [row] = await db.select().from(oceanOutbox).where(eq(oceanOutbox.id, rows[0].id));
  return row;
}

/** The event's data, or why there is nothing to send any more. */
async function compose(row: Row): Promise<{ ok: true; data: EventData<"record.send"> } | { ok: false; code: string }> {
  const composed = (await composeLeads([row.subjectId])).get(row.subjectId);
  return composed ? { ok: true, data: { ...composed, target: row.params.target as EventData<"record.send">["target"] } } : { ok: false, code: "erased" };
}

/**
 * Hydrophone has the lead: it keeps the stage from now on, and the lead is in the CRM with the deal's link. False when
 * the deal it names already belongs to another lead.
 */
async function sent(tx: Tx, row: Row, baseUrl: string, result: EventResult<"record.send">): Promise<boolean> {
  const [current] = await tx.select({ version: lead.version, erasedAt: lead.erasedAt }).from(lead).where(eq(lead.id, row.subjectId)).for("update");
  const here = current && !current.erasedAt;
  const link = { url: here ? linkFrom(result.deal.url, baseUrl) : null, erasedAt: null };
  const [kept] = await tx
    .insert(externalRef)
    .values({ connectionId: row.connectionId, remoteType: "deal", remoteId: result.deal.id, localType: "lead", localId: row.subjectId, ...link })
    .onConflictDoUpdate({ target: [externalRef.connectionId, externalRef.remoteType, externalRef.remoteId], set: link, setWhere: eq(externalRef.localId, row.subjectId) })
    .returning({ id: externalRef.localId });
  if (!kept) return false;
  if (here) {
    const who: Origin = { kind: "connection", id: row.connectionId, name: "Hydrophone" };
    const changed = await updateLead(row.subjectId, who, current.version, { inCrm: true, crmRef: link.url }, tx);
    if (!changed.ok) throw new Error(`cannot mark a sent lead: ${changed.error}`);
  }
  return true;
}

/** Still ours: not disconnected, and not claimed by another worker after our lease ran out. */
const held = (row: Row) => and(eq(oceanOutbox.id, row.id), eq(oceanOutbox.leaseToken, row.leaseToken as string), eq(oceanOutbox.state, "pending"));
const free = { leaseToken: null, leaseUntil: null };

async function finish(row: Row, baseUrl: string, outcome: Outcome<"record.send">, now: Date) {
  const mine = held(row);
  await db.transaction(async (tx) => {
    const [still] = await tx.select({ id: oceanOutbox.id }).from(oceanOutbox).where(mine).for("update");
    if (!still) return;
    if (outcome.kind === "delivered") {
      const { person, deal, created } = outcome.result;
      const end = (await sent(tx, row, baseUrl, outcome.result)) ? { state: "delivered" as const, errorCode: null, result: { personId: person.id, dealId: deal.id, created } } : { state: "rejected" as const, errorCode: "bad_reply" };
      await tx.update(oceanOutbox).set({ ...free, ...end, finishedAt: now }).where(mine);
    } else if (outcome.kind === "rejected") {
      await tx.update(oceanOutbox).set({ ...free, state: "rejected", errorCode: outcome.code, finishedAt: now }).where(mine);
    } else if (outcome.kind === "retry") {
      const next = nextAttemptAt(row.attempts, now, outcome.retryAfterS);
      const errorCode = knownCode(outcome.code);
      await tx.update(oceanOutbox).set({ ...free, errorCode, ...(next ? { nextAttemptAt: next } : { state: "dead" as const, finishedAt: now }) }).where(mine);
    }
  });
  // Also closes the connection when the other app says it is over, which ends every waiting event.
  await noteOutcome(row.connectionId, outcome);
}

async function deliver(row: Row): Promise<boolean> {
  const peer = await peerOf(row.connectionId);
  const composed = peer && (await compose(row));
  const end = (code: string) => db.update(oceanOutbox).set({ ...free, state: "rejected", errorCode: code, finishedAt: new Date() }).where(held(row));
  if (!peer || !composed) return (await end("disconnected"), false);
  if (!composed.ok) return (await end(composed.code), false);
  const event = buildEvent({ id: row.id, type: "record.send", origin: "adtsunami", actor: await actorOf(row.actorId), occurredAt: row.occurredAt, data: composed.data });
  if (!event.ok) return (await end("invalid"), false);
  const outcome = classify("record.send", await postEvent(client, peer, row.id, event.body));
  await finish(row, peer.baseUrl, outcome, new Date());
  return outcome.kind === "delivered";
}

/** Sends everything due, one after another. */
export async function runOutbox(signal?: AbortSignal): Promise<{ sent: number; delivered: number }> {
  const done = { sent: 0, delivered: 0 };
  while (done.sent < PER_RUN && !signal?.aborted) {
    const row = await claim(new Date());
    if (!row) break;
    done.sent += 1;
    try {
      if (await deliver(row)) done.delivered += 1;
    } catch (error) {
      // Counts as a failed attempt like any other, or this one would be sent again and again without an end.
      console.error(`ocean-events: ${row.type} failed (${error instanceof Error ? error.name : "unknown"})`);
      await finish(row, "", { kind: "retry", code: "internal", retryAfterS: null }, new Date());
    }
  }
  return done;
}


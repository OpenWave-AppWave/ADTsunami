import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { externalRef, lead, oceanOutbox } from "@/db/schema";
import { db } from "@/lib/db";
import { type Origin, updateLead } from "@/lib/leads";
import { postEvent } from "@/lib/ocean/client";
import { buildEvent, type EventData, type EventResult, type Ref } from "@/lib/ocean/contract";
import { classify, LEASE_MS, nextAttemptAt, type Outcome } from "@/lib/ocean/delivery";
import type { Tx } from "@/lib/team";
import { knownCode, noteOutcome, peerOf } from "./connections";
import { composeEnrolment, storeEnrolment } from "./enroll";
import { client } from "./peer";
import { composeRecording, queueRecordings } from "./recordings";
import { actorOf, composeLeads, erasedThere, linkFrom, refusal } from "./records";

// Sends the events waiting in `ocean_outbox` (contract §4). A row is claimed with a lease and its attempt counted before
// anything is sent; what the answer changes here is stored together with the row's end.

type Row = typeof oceanOutbox.$inferSelect;
const PER_RUN = 100;

/**
 * The next event due, one at a time per record: an earlier one that is not through yet holds the later ones back. An
 * erasure waits only for one that is on its way at this moment: the others have nothing to send any more.
 */
async function claim(now: Date): Promise<Row | null> {
  const token = randomUUID();
  const { rows } = await db.execute<{ id: string }>(sql`
    update ocean_outbox set attempts = attempts + 1, lease_token = ${token}, lease_until = ${new Date(now.getTime() + LEASE_MS).toISOString()}::timestamp
    where id = (
      select o.id from ocean_outbox o
      where o.state = 'pending' and o.next_attempt_at <= ${now.toISOString()}::timestamp
        and (o.not_before is null or o.not_before <= ${now.toISOString()}::timestamp)
        and (o.lease_until is null or o.lease_until < ${now.toISOString()}::timestamp)
        and not exists (select 1 from ocean_outbox p where p.connection_id = o.connection_id and p.subject_id = o.subject_id and p.state = 'pending' and (p.occurred_at, p.id) < (o.occurred_at, o.id)
          and (o.type <> 'record.erased' or p.lease_until > ${now.toISOString()}::timestamp))
      order by o.next_attempt_at limit 1 for update skip locked
    ) returning id`);
  if (!rows[0]) return null;
  const [row] = await db.select().from(oceanOutbox).where(eq(oceanOutbox.id, rows[0].id));
  return row;
}

/** How each type of event is composed when it is sent (a code: why it may not go any more) and what its answer changes. */
type Handler<T extends SentType> = {
  compose: (row: Row) => Promise<EventData<T> | string>;
  /** What to keep of the answer; null when it cannot be true. */
  store: (tx: Tx, row: Row, baseUrl: string, result: EventResult<T>) => Promise<Record<string, unknown> | null>;
};
type SentType = "record.send" | "campaign.enroll" | "recording.send" | "record.erased";
const HANDLERS: { [T in SentType]: Handler<T> } = {
  "record.send": {
    compose: async (row) => {
      const composed = (await composeLeads([row.subjectId])).get(row.subjectId);
      if (!composed) return "erased";
      // Hydrophone may have told us of an erasure since the member confirmed.
      return refusal((await erasedThere("hydrophone", [row.subjectId])).get(row.subjectId), row.params.erasedThere) ?? { ...composed, target: row.params.target as EventData<"record.send">["target"] };
    },
    store: async (tx, row, baseUrl, result) => {
      if (!(await sent(tx, row, baseUrl, result))) return null;
      // The recordings chosen with the lead: Hydrophone needs the person and the deal first.
      await queueRecordings(tx, row.connectionId, row.subjectId, z.array(z.string()).catch([]).parse(row.params.recordings), row.actorId);
      return { personId: result.person.id, dealId: result.deal.id, created: result.created };
    },
  },
  "campaign.enroll": { compose: composeEnrolment, store: storeEnrolment },
  "recording.send": {
    compose: (row) => composeRecording(row.subjectId),
    // `recording.status` may have come before this answer; what it said stays.
    store: async (tx, row) => (await tx.select({ result: oceanOutbox.result }).from(oceanOutbox).where(eq(oceanOutbox.id, row.id)))[0]?.result ?? {},
  },
  "record.erased": { compose: async (row) => ({ scope: row.subjectType === "recording" ? "recording" : "person", ref: { type: row.subjectType, id: row.subjectId }, peer: (row.params.peer ?? null) as Ref | null }), store: async () => ({}) },
};

/**
 * Hydrophone has the lead: it keeps the stage from now on, and the lead is in the CRM with the deal's link. False when
 * the deal it names already belongs to another lead.
 */
async function sent(tx: Tx, row: Row, baseUrl: string, result: EventResult<"record.send">): Promise<boolean> {
  const [current] = await tx.select({ version: lead.version, erasedAt: lead.erasedAt }).from(lead).where(eq(lead.id, row.subjectId)).for("update");
  const here = current && !current.erasedAt;
  const url = here ? linkFrom(result.deal.url, baseUrl) : null;
  const [kept] = await tx
    .insert(externalRef)
    .values({ connectionId: row.connectionId, remoteType: "deal", remoteId: result.deal.id, localType: "lead", localId: row.subjectId, url })
    .onConflictDoUpdate({ target: [externalRef.connectionId, externalRef.remoteType, externalRef.remoteId], set: { url: sql`case when ${externalRef.erasedAt} is null then excluded.url end` }, setWhere: eq(externalRef.localId, row.subjectId) })
    .returning({ erasedAt: externalRef.erasedAt });
  if (!kept) return false;
  // Deleted there, and the answer came late or again: the empty trace stays, and the lead stays ours.
  if (here && !kept.erasedAt) {
    const who: Origin = { kind: "connection", id: row.connectionId, name: "Hydrophone" };
    const changed = await updateLead(row.subjectId, who, current.version, { inCrm: true, crmRef: url }, tx);
    if (!changed.ok) throw new Error(`cannot mark a sent lead: ${changed.error}`);
  }
  return true;
}

/** Still ours: not disconnected, and not claimed by another worker after our lease ran out. */
const held = (row: Row) => and(eq(oceanOutbox.id, row.id), eq(oceanOutbox.leaseToken, row.leaseToken as string), eq(oceanOutbox.state, "pending"));
const free = { leaseToken: null, leaseUntil: null };

async function finish<T extends SentType>(type: T, row: Row, baseUrl: string, outcome: Outcome<T>, now: Date) {
  const mine = held(row);
  await db.transaction(async (tx) => {
    const [still] = await tx.select({ id: oceanOutbox.id }).from(oceanOutbox).where(mine).for("update");
    if (!still) return;
    if (outcome.kind === "delivered") {
      const result = await HANDLERS[type].store(tx, row, baseUrl, outcome.result);
      const end = result ? { state: "delivered" as const, errorCode: null, result } : { state: "rejected" as const, errorCode: "bad_reply" };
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

async function deliver<T extends SentType>(type: T, row: Row): Promise<boolean> {
  const peer = await peerOf(row.connectionId);
    const end = (code: string) => db.update(oceanOutbox).set({ ...free, state: "rejected", errorCode: code, finishedAt: new Date() }).where(held(row));
  if (!peer) return (await end("disconnected"), false);
  const data = await HANDLERS[type].compose(row);
  if (typeof data === "string") return (await end(data), false);
  const event = buildEvent({ id: row.id, type, origin: "adtsunami", actor: await actorOf(row.actorId), occurredAt: row.occurredAt, data });
  if (!event.ok) return (await end("invalid"), false);
  // Composing a big recording takes a while: disconnected, or taken by another worker, it is not ours to send any more.
  if (!(await db.select({ id: oceanOutbox.id }).from(oceanOutbox).where(held(row))).length) return false;
  const outcome = classify(type, await postEvent(client, peer, row.id, event.body));
  await finish(type, row, peer.baseUrl, outcome, new Date());
  return outcome.kind === "delivered";
}

/** Sends everything due, one after another. */
export async function runOutbox(signal?: AbortSignal): Promise<{ sent: number; delivered: number }> {
  const done = { sent: 0, delivered: 0 };
  while (done.sent < PER_RUN && !signal?.aborted) {
    const row = await claim(new Date());
    if (!row) break;
    done.sent += 1;
    const type = row.type as SentType;
    try {
      if (await deliver(type, row)) done.delivered += 1;
    } catch (error) {
      // Counts as a failed attempt like any other, or this one would be sent again and again without an end.
      console.error(`ocean-events: ${row.type} failed (${error instanceof Error ? error.name : "unknown"})`);
      await finish(type, row, "", { kind: "retry", code: "internal", retryAfterS: null }, new Date());
    }
  }
  return done;
}


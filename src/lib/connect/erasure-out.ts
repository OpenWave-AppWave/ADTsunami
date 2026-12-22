import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNotNull, or, sql } from "drizzle-orm";
import { appConnection, erasureRequest, externalRef, lead, oceanOutbox, PEER_APPS } from "@/db/schema";
import type { Ref } from "@/lib/ocean/contract";
import type { Tx } from "@/lib/team";

/** The record of each connected app that a sending told us stands for the person. */
const PERSON = { hydrophone: { type: "person", key: "personId" }, mailocean: { type: "contact", key: "contactId" } } as const;

/**
 * Tells every connected app that got this lead that its person was erased here; a member decides there. In the
 * transaction of the erasure. Not to an app that told us first.
 */
export async function queueErasure(tx: Tx, leadId: string, actorId: string | null) {
  for (const app of PEER_APPS) {
    const [connection] = await tx.select({ id: appConnection.id, baseUrl: appConnection.baseUrl }).from(appConnection).where(and(eq(appConnection.app, app), eq(appConnection.state, "active")));
    if (!connection) continue;
    // Also what went over an earlier connection with the same address; an attempt whose answer got lost may have arrived.
    const [sent] = await tx
      .select({ id: sql<string | null>`max(${oceanOutbox.result}->>${PERSON[app].key})`, count: sql<number>`count(*)::int` })
      .from(oceanOutbox)
      .innerJoin(appConnection, and(eq(appConnection.id, oceanOutbox.connectionId), eq(appConnection.app, app), eq(appConnection.baseUrl, connection.baseUrl)))
      .where(and(eq(oceanOutbox.subjectId, leadId), gt(oceanOutbox.attempts, 0), inArray(oceanOutbox.type, ["record.send", "campaign.enroll"])));
    const [linked] = await tx.select({ id: externalRef.remoteId }).from(externalRef).where(and(eq(externalRef.connectionId, connection.id), eq(externalRef.localId, leadId))).limit(1);
    if (!sent.count && !linked) continue;
    const [told] = await tx.select({ id: erasureRequest.id }).from(erasureRequest).where(and(eq(erasureRequest.app, app), eq(erasureRequest.leadId, leadId)));
    if (told) continue;
    const now = new Date();
    const peer: Ref | null = sent.id ? { type: PERSON[app].type, id: sent.id } : null;
    await tx.insert(oceanOutbox).values({ id: randomUUID(), connectionId: connection.id, type: "record.erased", subjectType: "lead", subjectId: leadId, params: { peer }, actorId, occurredAt: now, nextAttemptAt: now });
  }
}

/** After connecting again: the erasures the app at the same address was not told about. */
export async function queueMissedErasures(tx: Tx, connectionId: string, actorId: string | null) {
  const erased = await tx
    .selectDistinct({ id: lead.id })
    .from(lead)
    .innerJoin(oceanOutbox, eq(oceanOutbox.subjectId, lead.id))
    .innerJoin(appConnection, eq(appConnection.id, oceanOutbox.connectionId))
    .where(
      and(
        isNotNull(lead.erasedAt),
        sql`(${appConnection.app}, ${appConnection.baseUrl}) = (select app, base_url from app_connection where id = ${connectionId})`,
        sql`not exists (select 1 from ocean_outbox told where told.subject_id = ${lead.id} and told.type = 'record.erased' and (told.state = 'delivered' or told.connection_id = ${connectionId}))`,
      ),
    );
  for (const { id } of erased) await queueErasure(tx, id, actorId);
}

/** Tries again to tell the apps that could not be reached about an erasure. */
export async function requeueErasure(tx: Tx, leadId: string): Promise<number> {
  const rows = await tx
    .update(oceanOutbox)
    .set({ state: "pending", attempts: 0, nextAttemptAt: new Date(), errorCode: null, finishedAt: null })
    .where(and(eq(oceanOutbox.type, "record.erased"), eq(oceanOutbox.subjectId, leadId), or(eq(oceanOutbox.state, "dead"), eq(oceanOutbox.state, "rejected")), inArray(oceanOutbox.connectionId, tx.select({ id: appConnection.id }).from(appConnection).where(eq(appConnection.state, "active")))))
    .returning({ id: oceanOutbox.id });
  return rows.length;
}

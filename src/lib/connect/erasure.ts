import { and, asc, count, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { appConnection, erasureRequest, externalRef, lead, oceanOutbox, type PeerApp } from "@/db/schema";
import { db } from "@/lib/db";
import { queueOceanEvents } from "@/lib/jobs";
import { updateLead } from "@/lib/leads";
import type { EventData } from "@/lib/ocean/contract";
import { actorIsActive, type Result } from "@/lib/team";
import { requeueErasure } from "./erasure-out";
import { type Outcome, once } from "./inbox";

// Erasures between the apps: only ids travel, and nothing is erased here before a member says so.

type From = { id: string; app: PeerApp; baseUrl: string };

/** Applies `record.erased` once: a person waits for a member's decision, a deal gives the lead its stage back. */
export const applyErased = (from: From, eventId: string, data: EventData<"record.erased">): Promise<Outcome<Record<string, never>>> =>
  once(from.id, eventId, "event", null, async (tx) => {
    const [connection] = await tx.select({ id: appConnection.id }).from(appConnection).where(and(eq(appConnection.id, from.id), eq(appConnection.state, "active"))).for("share");
    if (!connection) return { ok: false, status: 409, code: "closed", message: "closed" };
    const remote = and(eq(externalRef.connectionId, from.id), eq(externalRef.remoteId, data.ref.id));

    if (data.scope === "deal") {
      if (data.ref.type !== "deal") return { ok: true, value: {} };
      const [link] = await tx.select({ leadId: externalRef.localId }).from(externalRef).where(and(remote, eq(externalRef.remoteType, "deal")));
      if (!link) return { ok: true, value: {} };
      // The lead before its link, as everywhere.
      const [current] = await tx.select({ version: lead.version }).from(lead).where(eq(lead.id, link.leadId)).for("update");
      await tx.update(externalRef).set({ erasedAt: new Date(), url: null, status: null }).where(and(remote, eq(externalRef.remoteType, "deal")));
      if (current) {
        const changed = await updateLead(link.leadId, { kind: "connection", id: from.id, name: "Hydrophone" }, current.version, { inCrm: false }, tx);
        if (!changed.ok) throw new Error(`cannot release a lead: ${changed.error}`);
      }
      return { ok: true, value: {} };
    }

    if (data.scope === "person" && (data.ref.type === "person" || data.ref.type === "contact")) {
      // Every lead we sent there as this person; their word about others counts for nothing.
      const sent = await tx
        .selectDistinct({ id: oceanOutbox.subjectId })
        .from(oceanOutbox)
        .innerJoin(appConnection, and(eq(appConnection.id, oceanOutbox.connectionId), eq(appConnection.app, from.app), eq(appConnection.baseUrl, from.baseUrl)))
        .where(
          and(
            gt(oceanOutbox.attempts, 0),
            inArray(oceanOutbox.type, ["record.send", "campaign.enroll"]),
            or(sql`${oceanOutbox.result}->>'personId' = ${data.ref.id}`, sql`${oceanOutbox.result}->>'contactId' = ${data.ref.id}`, data.peer?.type === "lead" ? sql`${oceanOutbox.subjectId}::text = ${data.peer.id.toLowerCase()}` : undefined),
          ),
        );
      const ids = sent.map((s) => s.id).sort();
      const open = ids.length ? await tx.select({ id: lead.id }).from(lead).where(and(inArray(lead.id, ids), isNull(lead.erasedAt))).orderBy(lead.id).for("update") : [];
      if (open.length) await tx.insert(erasureRequest).values(open.map((l) => ({ app: from.app, leadId: l.id }))).onConflictDoNothing();
      await tx.update(externalRef).set({ erasedAt: new Date(), url: null }).where(and(remote, eq(externalRef.remoteType, "contact")));
    }
    return { ok: true, value: {} };
  });

export type ErasureQuestion = { id: string; app: PeerApp; leadId: string; leadName: string | null; receivedAt: Date };
const undecided = and(isNull(erasureRequest.decidedAt), isNull(lead.erasedAt));

/** People erased in another app who are still here, the longest waiting first. */
export const listErasures = (): Promise<ErasureQuestion[]> =>
  db
    .select({ id: erasureRequest.id, app: erasureRequest.app, leadId: lead.id, leadName: sql<string | null>`coalesce(${lead.fullName}, ${lead.email}, ${lead.phone})`, receivedAt: erasureRequest.receivedAt })
    .from(erasureRequest)
    .innerJoin(lead, eq(lead.id, erasureRequest.leadId))
    .where(undecided)
    .orderBy(asc(erasureRequest.receivedAt))
    .limit(50);

export const waitingErasures = async () => (await db.select({ n: count() }).from(erasureRequest).innerJoin(lead, eq(lead.id, erasureRequest.leadId)).where(undecided))[0].n;

export type ErasureNotice = { app: PeerApp; state: "sending" | "told" | "failed" };

/** Which apps were told that this lead's data was erased here. */
export async function erasureNotices(leadId: string): Promise<ErasureNotice[]> {
  const rows = await db
    .selectDistinctOn([appConnection.app], { app: appConnection.app, state: oceanOutbox.state, error: oceanOutbox.errorCode })
    .from(oceanOutbox)
    .innerJoin(appConnection, eq(appConnection.id, oceanOutbox.connectionId))
    .where(and(eq(oceanOutbox.type, "record.erased"), eq(oceanOutbox.subjectId, leadId)))
    .orderBy(appConnection.app, desc(oceanOutbox.occurredAt));
  return rows.map((r) => ({ app: r.app, state: r.state === "pending" ? "sending" : r.state === "delivered" || r.error === "not_found" || r.error === "erased_here" ? "told" : "failed" }));
}

/** A member tries again to tell the other apps. */
export async function resendErasure(memberId: string, leadId: string): Promise<Result> {
  if (!z.uuid().safeParse(leadId).success) return { ok: false, error: "invalid" };
  const result = await db.transaction(async (tx): Promise<Result> => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    return (await requeueErasure(tx, leadId)) ? { ok: true } : { ok: false, error: "not_connected" };
  });
  if (result.ok) await queueOceanEvents();
  return result;
}

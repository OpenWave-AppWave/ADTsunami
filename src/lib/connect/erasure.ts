import { and, asc, count, desc, eq, gt, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { appConnection, erasureRequest, externalRef, lead, oceanOutbox, type PeerApp } from "@/db/schema";
import { db } from "@/lib/db";
import { queueOceanEvents } from "@/lib/jobs";
import { updateLead } from "@/lib/leads";
import type { EventData } from "@/lib/ocean/contract";
import { actorIsActive, type Result, type Tx } from "@/lib/team";
import { type Outcome, once } from "./inbox";
import { recordingGone } from "./recordings";

// Erasures between the apps: only ids travel, and nothing is erased here before a member says so.

type From = { id: string; app: PeerApp; baseUrl: string };

/** Leads that were sent to this app at this address and match; sorted, the order in which they are locked. */
const sentAs = async (tx: Tx, from: From, match: SQL | undefined) =>
  (
    await tx
      .selectDistinct({ id: oceanOutbox.subjectId })
      .from(oceanOutbox)
      .innerJoin(appConnection, and(eq(appConnection.id, oceanOutbox.connectionId), eq(appConnection.app, from.app), eq(appConnection.baseUrl, from.baseUrl)))
      // A sending tried again counts from the start: it may have got there before.
      .where(and(or(gt(oceanOutbox.attempts, 0), eq(oceanOutbox.state, "pending")), inArray(oceanOutbox.type, ["record.send", "campaign.enroll"]), match))
  )
    .map((s) => s.id)
    .sort();

/** Applies `record.erased` once: a person waits for a member's decision, a deal gives the lead its stage back. */
export const applyErased = (from: From, eventId: string, data: EventData<"record.erased">): Promise<Outcome<Record<string, never>>> =>
  once(from.id, eventId, "event", null, async (tx) => {
    const [connection] = await tx.select({ id: appConnection.id }).from(appConnection).where(and(eq(appConnection.id, from.id), eq(appConnection.state, "active"))).for("share");
    if (!connection) return { ok: false, status: 409, code: "closed", message: "closed" };
    const remote = and(eq(externalRef.connectionId, from.id), eq(externalRef.remoteId, data.ref.id));

    if (data.scope === "deal") {
      // Only Hydrophone keeps deals, and so the stage of a lead.
      if (from.app !== "hydrophone" || data.ref.type !== "deal") return { ok: true, value: {} };
      const dealLink = and(remote, eq(externalRef.remoteType, "deal"));
      const [known] = await tx.select({ leadId: externalRef.localId }).from(externalRef).where(dealLink);
      // The answer to our sending may have got lost, and come again later: the empty trace says the deal is gone.
      const leadId = known?.leadId ?? (data.peer?.type === "lead" ? (await sentAs(tx, from, sql`${oceanOutbox.subjectId}::text = ${data.peer.id.toLowerCase()}`))[0] : undefined);
      if (!leadId) return { ok: true, value: {} };
      // The lead before its link, as everywhere.
      const [current] = await tx.select({ version: lead.version }).from(lead).where(eq(lead.id, leadId)).for("update");
      const gone = { erasedAt: new Date(), url: null, status: null };
      const [closed] = await tx
        .insert(externalRef)
        .values({ connectionId: from.id, remoteType: "deal", remoteId: data.ref.id, localType: "lead", localId: leadId, ...gone })
        .onConflictDoUpdate({ target: [externalRef.connectionId, externalRef.remoteType, externalRef.remoteId], set: gone, setWhere: isNull(externalRef.erasedAt) })
        .returning({ leadId: externalRef.localId });
      const [other] = await tx.select({ id: externalRef.remoteId }).from(externalRef).where(and(eq(externalRef.connectionId, from.id), eq(externalRef.remoteType, "deal"), eq(externalRef.localId, leadId), isNull(externalRef.erasedAt)));
      // Without a link the lead was never marked as theirs.
      if (known && current && closed && !other) {
        const changed = await updateLead(leadId, { kind: "connection", id: from.id, name: "Hydrophone" }, current.version, { inCrm: false }, tx);
        if (!changed.ok) throw new Error(`cannot release a lead: ${changed.error}`);
      }
      return { ok: true, value: {} };
    }

    if (data.scope === "recording" && data.peer?.type === "recording") await recordingGone(from, data.peer.id, tx);

    if (data.scope === "person" && (data.ref.type === "person" || data.ref.type === "contact")) {
      // Every lead we sent there as this person; their word about others counts for nothing.
      const ids = await sentAs(tx, from, or(sql`${oceanOutbox.result}->>'personId' = ${data.ref.id}`, sql`${oceanOutbox.result}->>'contactId' = ${data.ref.id}`, data.peer?.type === "lead" ? sql`${oceanOutbox.subjectId}::text = ${data.peer.id.toLowerCase()}` : undefined));
      const open = ids.length ? await tx.select({ id: lead.id }).from(lead).where(and(inArray(lead.id, ids), isNull(lead.erasedAt))).orderBy(lead.id).for("update") : [];
      if (open.length) await tx.insert(erasureRequest).values(open.map((l) => ({ app: from.app, baseUrl: from.baseUrl, leadId: l.id }))).onConflictDoNothing();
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
    const again = await tx
      .update(oceanOutbox)
      .set({ state: "pending", attempts: 0, nextAttemptAt: new Date(), errorCode: null, finishedAt: null })
      .where(and(eq(oceanOutbox.type, "record.erased"), eq(oceanOutbox.subjectId, leadId), inArray(oceanOutbox.state, ["dead", "rejected"]), inArray(oceanOutbox.connectionId, tx.select({ id: appConnection.id }).from(appConnection).where(eq(appConnection.state, "active")))))
      .returning({ id: oceanOutbox.id });
    return again.length ? { ok: true } : { ok: false, error: "not_connected" };
  });
  if (result.ok) await queueOceanEvents();
  return result;
}

import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { appConnection, lead, leadEvent, oceanOutbox } from "@/db/schema";
import { db } from "@/lib/db";
import { queueOceanEvents } from "@/lib/jobs";
import { DATA, type EventData, type EventResult } from "@/lib/ocean/contract";
import { actorIsActive, type Result, type Tx } from "@/lib/team";
import { activeConnection, ask, noteOutcome, peerOf } from "./connections";
import { type Composed, composeLeads, type ErasedThere, erasedThere, printsOf, refusal, refusedForGood, type SendState, sendStates } from "./records";
import { type SendableRecording, sendableRecordings } from "./recordings";

// Sending leads to Hydrophone: a member picks them, sees exactly what leaves and where it goes, and confirms once.

export const MAX_SENT_AT_ONCE = 50;
const ids = z.array(z.uuid()).min(1).max(MAX_SENT_AT_ONCE).transform((list) => [...new Set(list)].sort());
/**
 * What a member confirmed: the connection and each lead as the preview showed them, by fingerprint, and for a person
 * Hydrophone erased the time of that, which only the member's own tick gives back.
 */
const confirmation = z.object({ connectionId: z.uuid(), leads: z.array(z.object({ id: z.uuid(), print: z.string().max(100), recordings: z.array(z.uuid()).max(50).default([]), erasedThere: z.iso.datetime().nullable().default(null) })).min(1).max(MAX_SENT_AT_ONCE), target: DATA["record.send"].shape.target });
export type Confirmation = z.input<typeof confirmation>;
const target = DATA["record.send"].shape.target;
export type Target = EventData<"record.send">["target"];
type Deals = Extract<EventResult<"options.get">, { kind: "deals" }>;

/** The active connection with Hydrophone and the target used last. */
export async function hydrophone(conn: Tx | typeof db = db): Promise<{ id: string; target: Target | null } | null> {
  const row = await activeConnection("hydrophone", conn);
  return row ? { id: row.id, target: target.safeParse(row.settings.target).data ?? null } : null;
}

export type Skipped = "erased" | "person_deleted" | "sent" | "sending" | "empty" | "deleted";
/** Why a lead cannot be sent now; null when it can. */
const skipped = (composed: Composed | undefined, state: SendState | undefined, gone: ErasedThere | undefined): Skipped | null =>
  !composed ? "erased" : gone?.own ? "person_deleted" : state?.state === "sent" ? "sent" : state?.state === "sending" ? "sending" : refusedForGood(state) ? "deleted" : composed.person.name || composed.person.email || composed.person.phone ? null : "empty";

export type SendPreview = { connectionId: string; leads: (Composed & { print: string; /** To choose from; none goes by itself. */ recordings: SendableRecording[]; /** When Hydrophone erased this person: goes only if the member says so. */ erasedThere: string | null })[]; left: { id: string; name: string | null; reason: Skipped; erasedThere: string | null }[]; pipelines: Deals["pipelines"]; members: Deals["members"]; target: Target | null };

/** What sending these leads would do, with Hydrophone's pipelines and members read now. */
export async function previewSend(input: unknown): Promise<Result<SendPreview>> {
  const parsed = ids.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const connection = await hydrophone();
  const peer = connection && (await peerOf(connection.id));
  if (!connection || !peer) return { ok: false, error: "not_connected" };
  const answer = await ask(peer, "options.get", { kind: "deals" });
  const error = await noteOutcome(connection.id, answer);
  if (answer.kind !== "delivered" || answer.result.kind !== "deals") return { ok: false, error: error ?? "bad_reply" };
  const [composed, states, recordings, gone] = await Promise.all([composeLeads(parsed.data), sendStates(parsed.data), sendableRecordings(parsed.data), erasedThere("hydrophone", parsed.data)]);
  const leads: SendPreview["leads"] = [];
  const left: SendPreview["left"] = [];
  for (const id of parsed.data) {
    const one = composed.get(id);
    const reason = skipped(one, states.get(id), gone.get(id));
    const at = gone.get(id)?.at.toISOString() ?? null;
    if (one && !reason) leads.push({ ...one, print: printsOf(one)[0], recordings: recordings.filter((r) => r.leadId === id), erasedThere: at });
    else left.push({ id, name: one?.person.name ?? one?.person.email ?? null, reason: reason ?? "erased", erasedThere: at });
  }
  return { ok: true, connectionId: connection.id, leads, left, pipelines: answer.result.pipelines, members: answer.result.members, target: connection.target };
}

/** Queues the leads for Hydrophone, each once however many members click; says how many went. */
export async function sendLeads(memberId: string, input: unknown): Promise<Result<{ sent: number }>> {
  const parsed = confirmation.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const seen = new Map(parsed.data.leads.map((l) => [l.id, l]));
  const leadIds = [...seen.keys()].sort();
  const result = await db.transaction(async (tx): Promise<Result<{ sent: number }>> => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    // Held until these events are stored, so that a disconnect ends them too. Not the full lock: storing a delivered
    // lead's link needs to refer to the connection while it holds that lead.
    await tx.select({ id: appConnection.id }).from(appConnection).where(eq(appConnection.id, parsed.data.connectionId)).for("no key update");
    const connection = await hydrophone(tx);
    if (connection?.id !== parsed.data.connectionId) return { ok: false, error: "not_connected" };
    // The rows order two members sending the same lead, and a sending with an erasure.
    await tx.select({ id: lead.id }).from(lead).where(inArray(lead.id, leadIds)).orderBy(lead.id).for("update");
    const [composed, states, gone] = await Promise.all([composeLeads(leadIds, tx), sendStates(leadIds, tx), erasedThere("hydrophone", leadIds, tx)]);
    const going = leadIds.filter((id) => !skipped(composed.get(id), states.get(id), gone.get(id)));
    if (!going.length) return { ok: false, error: leadIds.every((id) => gone.get(id)?.own) ? "erased_here" : "nothing_to_send" };
    if (going.some((id) => refusal(gone.get(id), seen.get(id)?.erasedThere))) return { ok: false, error: "erased_there" };
    if (going.some((id) => !printsOf(composed.get(id) as Composed).includes(seen.get(id)?.print as string))) return { ok: false, error: "changed_since" };
    const now = new Date();
    await tx.insert(oceanOutbox).values(going.map((id) => ({ id: randomUUID(), connectionId: connection.id, type: "record.send", subjectType: "lead" as const, subjectId: id, params: { target: parsed.data.target, recordings: seen.get(id)?.recordings, erasedThere: seen.get(id)?.erasedThere }, actorId: memberId, occurredAt: now, nextAttemptAt: now })));
    await tx.insert(leadEvent).values(going.map((id) => ({ leadId: id, type: "sent" as const, actorId: memberId, toValue: "hydrophone", createdAt: now })));
    await tx.update(appConnection).set({ settings: sql`${appConnection.settings} || ${JSON.stringify({ target: parsed.data.target })}::jsonb` }).where(eq(appConnection.id, connection.id));
    return { ok: true, sent: going.length };
  });
  if (result.ok) await queueOceanEvents();
  return result;
}

/**
 * Tries a sending again that failed every time; the same event, so Hydrophone knows it if one did arrive. Never for a
 * campaign: adding someone to one needs a new look and a new statement. The same for a person Hydrophone erased since:
 * the sending ends as refused, and the lead's page offers a new look where one can help.
 */
export async function resendLead(memberId: string, leadId: string): Promise<Result> {
  if (!z.uuid().safeParse(leadId).success) return { ok: false, error: "invalid" };
  const result = await db.transaction(async (tx): Promise<Result> => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    const connection = await hydrophone(tx);
    if (!connection) return { ok: false, error: "not_connected" };
    await tx.select({ id: lead.id }).from(lead).where(eq(lead.id, leadId)).for("update");
    const [last] = await tx.select({ id: oceanOutbox.id, state: oceanOutbox.state, params: oceanOutbox.params }).from(oceanOutbox).where(and(eq(oceanOutbox.connectionId, connection.id), eq(oceanOutbox.subjectId, leadId), eq(oceanOutbox.type, "record.send"))).orderBy(desc(oceanOutbox.occurredAt)).limit(1);
    if (last?.state !== "dead") return { ok: false, error: "not_found" };
    const refused = refusal((await erasedThere("hydrophone", [leadId], tx)).get(leadId), last.params.erasedThere);
    if (refused) {
      await tx.update(oceanOutbox).set({ state: "rejected", errorCode: refused }).where(eq(oceanOutbox.id, last.id));
      return { ok: false, error: refused };
    }
    await tx.update(oceanOutbox).set({ state: "pending", attempts: 0, nextAttemptAt: new Date(), errorCode: null, finishedAt: null }).where(eq(oceanOutbox.id, last.id));
    return { ok: true };
  });
  if (result.ok) await queueOceanEvents();
  return result;
}

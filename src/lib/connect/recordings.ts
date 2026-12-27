import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { appConnection, externalRef, lead, leadRecording, oceanOutbox } from "@/db/schema";
import { db } from "@/lib/db";
import { queueOceanEvents } from "@/lib/jobs";
import { type EventData, type EventResult, FILE_PART_BYTES, type FileRequest, MAX_TRANSCRIPT_BYTES } from "@/lib/ocean/contract";
import { cut } from "@/lib/ocean/contract";
import { FINAL_ERRORS, recordingFile, recordingHash } from "@/lib/recordings";
import { actorIsActive, type Result, type Tx } from "@/lib/team";
import { activeConnection } from "./connections";
import { type Outcome, once } from "./inbox";
import { erasedThere, line, linkFrom } from "./records";

// Call recordings for Hydrophone: the event says what there is, Hydrophone fetches the file in parts, and says when it
// has it. Only recordings a member sent leave.

/** A transcript up to this size travels in the event (256 KB with everything else); a longer one is fetched like the file. */
const INLINE_TRANSCRIPT_BYTES = 100_000;
/** What can be sent: complete, no longer being transcribed, and playable. */
const sendable = and(inArray(leadRecording.status, ["done", "failed"]), or(isNull(leadRecording.error), notInArray(leadRecording.error, [...FINAL_ERRORS])));

export type SendableRecording = { id: string; leadId: string; fileName: string; sizeBytes: number; durationMs: number | null; transcript: boolean; summary: boolean };

export async function sendableRecordings(leadIds: string[], conn: Tx | typeof db = db): Promise<SendableRecording[]> {
  if (!leadIds.length) return [];
  return conn
    .select({ id: leadRecording.id, leadId: leadRecording.leadId, fileName: leadRecording.fileName, sizeBytes: leadRecording.sizeBytes, durationMs: leadRecording.durationMs, transcript: sql<boolean>`${leadRecording.transcript} is not null`, summary: sql<boolean>`${leadRecording.summary} is not null` })
    .from(leadRecording)
    .where(and(inArray(leadRecording.leadId, leadIds), sendable))
    .orderBy(desc(leadRecording.createdAt));
}

const hasDeal = async (tx: Tx, connectionId: string, leadId: string) =>
  (await tx.select({ id: externalRef.remoteId }).from(externalRef).where(and(eq(externalRef.connectionId, connectionId), eq(externalRef.remoteType, "deal"), eq(externalRef.localId, leadId), isNull(externalRef.erasedAt)))).length > 0;

/** Queues recordings of a lead Hydrophone has; one that is on its way or there already is left out. Says how many go. */
export async function queueRecordings(tx: Tx, connectionId: string, leadId: string, ids: string[], actorId: string | null): Promise<number> {
  if (!ids.length || !(await hasDeal(tx, connectionId, leadId))) return 0;
  const possible = (await sendableRecordings([leadId], tx)).filter((r) => ids.includes(r.id));
  const states = await recordingStates(possible.map((r) => r.id), tx);
  const going = possible.filter((r) => {
    const state = states.get(r.id);
    return !state || (state.state === "failed" && !state.forGood);
  });
  const now = new Date();
  if (going.length) await tx.insert(oceanOutbox).values(going.map((r) => ({ id: randomUUID(), connectionId, type: "recording.send", subjectType: "recording" as const, subjectId: r.id, params: { leadId }, actorId, occurredAt: now, nextAttemptAt: now })));
  return going.length;
}

/** A member sends one recording of a lead that is in Hydrophone. */
export async function sendRecording(memberId: string, recordingId: string): Promise<Result> {
  if (!z.uuid().safeParse(recordingId).success) return { ok: false, error: "invalid" };
  const result = await db.transaction(async (tx): Promise<Result> => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    const active = await activeConnection("hydrophone", tx);
    if (!active) return { ok: false, error: "not_connected" };
    // Held like in `sendLeads`; the recording's row orders two members and a deletion.
    await tx.select({ id: appConnection.id }).from(appConnection).where(eq(appConnection.id, active.id)).for("no key update");
    const [row] = await tx.select({ leadId: leadRecording.leadId }).from(leadRecording).where(eq(leadRecording.id, recordingId)).for("update");
    if (!row) return { ok: false, error: "not_found" };
    if ((await erasedThere("hydrophone", [row.leadId], tx)).get(row.leadId)?.own) return { ok: false, error: "person_erased" };
    if (!(await hasDeal(tx, active.id, row.leadId))) return { ok: false, error: "lead_first" };
    return (await queueRecordings(tx, active.id, row.leadId, [recordingId], memberId)) ? { ok: true } : { ok: false, error: "already_sending" };
  });
  if (result.ok) await queueOceanEvents();
  return result;
}

const transcriptBytes = (r: { transcript: string; segments: { speaker: number | null; start: number; end: number; text: string }[] | null }) =>
  Buffer.from(JSON.stringify({ text: r.transcript, segments: r.segments?.map(({ speaker, start, end, text }) => ({ speaker, start, end, text })) ?? null }));

/** The event at each attempt, or why the recording may not go any more. */
export async function composeRecording(recordingId: string): Promise<EventData<"recording.send"> | string> {
  // First, because it may take a while: what is read below may be deleted by then.
  const sha256 = await recordingHash(recordingId);
  const [r] = await db.select({ recording: leadRecording }).from(leadRecording).innerJoin(lead, and(eq(lead.id, leadRecording.leadId), isNull(lead.erasedAt))).where(eq(leadRecording.id, recordingId));
  if (!r) return "erased";
  const { recording } = r;
  if ((await erasedThere("hydrophone", [recording.leadId])).get(recording.leadId)?.own) return "person_erased";
  const file = await recordingFile(recording.id);
  if (!file || !sha256) return "file_missing";
  const written = recording.transcript === null ? null : transcriptBytes({ transcript: recording.transcript, segments: recording.segments });
  const inline = written !== null && written.length <= INLINE_TRANSCRIPT_BYTES;
  const asFile = written !== null && !inline && written.length <= MAX_TRANSCRIPT_BYTES;
  const s = recording.summary;
  return {
    ref: { type: "lead", id: recording.leadId },
    recording: { id: recording.id, fileName: line(recording.fileName, 300) ?? "recording", mime: recording.mime, sizeBytes: file.size, durationMs: recording.durationMs || null, sha256, occurredAt: recording.createdAt.toISOString() },
    transcript: inline ? JSON.parse(written.toString("utf8")) : null,
    transcriptFile: asFile ? { sizeBytes: written.length, sha256: createHash("sha256").update(written).digest("hex") } : null,
    summary: s && { summary: cut(s.summary, 20_000), agreements: s.agreements.slice(0, 50).map((a) => cut(a, 1000)), nextSteps: s.nextSteps.slice(0, 50).map((a) => cut(a, 1000)) },
  };
}

type From = { id: string; app: string; baseUrl: string };
/** The newest sending of a recording to this app at this address that may have reached it. */
const sentTo = (from: From, recordingId: string, conn: Tx | typeof db = db) =>
  conn
    .select({ id: oceanOutbox.id, state: sql<string | null>`${oceanOutbox.result}->>'state'`, code: sql<string | null>`${oceanOutbox.result}->>'code'` })
    .from(oceanOutbox)
    .innerJoin(appConnection, and(eq(appConnection.id, oceanOutbox.connectionId), eq(appConnection.app, "hydrophone"), eq(appConnection.baseUrl, from.baseUrl)))
    .where(and(eq(oceanOutbox.type, "recording.send"), sql`${oceanOutbox.subjectId}::text = ${recordingId.toLowerCase()}`, gt(oceanOutbox.attempts, 0)))
    .orderBy(desc(oceanOutbox.occurredAt))
    .limit(1);

export type Part = { ok: true; path: string; start: number; end: number } | { ok: true; bytes: Buffer } | { ok: false; status: 400 | 404; code: string };

/** One part of a file for Hydrophone: only of a recording a member sent there, until it says it has it. */
export async function recordingPart(from: From, request: FileRequest): Promise<Part> {
  const missing = { ok: false, status: 404, code: "not_found" } as const;
  if (from.app !== "hydrophone" || !z.uuid().safeParse(request.recordingId).success) return missing;
  const [sent] = await sentTo(from, request.recordingId);
  // Asked again here: the apps may have been disconnected while the request was coming in.
  const active = await activeConnection("hydrophone");
  if (!sent || sent.state === "stored" || sent.code === "deleted_there" || active?.id !== from.id) return missing;
  const past = { ok: false, status: 400, code: "invalid" } as const;
  if (request.file === "transcript") {
    const [r] = await db.select({ transcript: leadRecording.transcript, segments: leadRecording.segments }).from(leadRecording).where(eq(leadRecording.id, request.recordingId));
    if (!r || r.transcript === null) return missing;
    const bytes = transcriptBytes({ transcript: r.transcript, segments: r.segments });
    return request.offset < bytes.length ? { ok: true, bytes: bytes.subarray(request.offset, request.offset + FILE_PART_BYTES) } : past;
  }
  const file = await recordingFile(request.recordingId);
  if (!file) return missing;
  return request.offset < file.size ? { ok: true, path: file.path, start: request.offset, end: Math.min(request.offset + FILE_PART_BYTES, file.size) - 1 } : past;
}

/** Applies `recording.status` once: Hydrophone has the file, or says why not. */
export const applyRecordingStatus = (from: From, eventId: string, data: EventData<"recording.status">): Promise<Outcome<EventResult<"recording.status">>> =>
  once(from.id, eventId, "event", null, async (tx) => {
    const [connection] = await tx.select({ id: appConnection.id }).from(appConnection).where(and(eq(appConnection.id, from.id), eq(appConnection.state, "active"))).for("share");
    if (!connection) return { ok: false, status: 409, code: "closed", message: "closed" };
    const [sent] = from.app === "hydrophone" ? await sentTo(from, data.recordingId, tx) : [];
    if (!sent) return { ok: false, status: 404, code: "not_found", message: "not_found" };
    // A file that is there does not become a failure by an older message.
    if (sent.state === "stored") return { ok: true, value: {} };
    await tx.update(oceanOutbox).set({ result: { state: data.state, code: data.state === "failed" ? (/^[a-z][a-z0-9_]{0,59}$/.test(data.code ?? "") ? data.code : "generic") : null } }).where(eq(oceanOutbox.id, sent.id));
    if (data.state === "stored") await tx.update(leadRecording).set({ remoteUrl: data.url && linkFrom(data.url, from.baseUrl) }).where(sql`${leadRecording.id}::text = ${data.recordingId.toLowerCase()}`);
    return { ok: true, value: {} };
  });

/** Hydrophone's copy was deleted there: it does not take the recording again. */
export async function recordingGone(from: From, recordingId: string, tx: Tx) {
  const [sent] = from.app === "hydrophone" ? await sentTo(from, recordingId, tx) : [];
  if (!sent) return;
  await tx.update(oceanOutbox).set({ result: { state: "failed", code: "deleted_there" } }).where(eq(oceanOutbox.id, sent.id));
  await tx.update(leadRecording).set({ remoteUrl: null }).where(sql`${leadRecording.id}::text = ${recordingId.toLowerCase()}`);
}

/** Where a recording stands with the Hydrophone connected now; missing when it was never sent there. */
export type RecordingState = { state: "sending" | "fetching" } | { state: "stored"; url: string | null } | { state: "failed"; error: string; /** Deleted in Hydrophone: sending it again would only be refused. */ forGood: boolean };

const failed = (error: string): RecordingState => ({ state: "failed", error, forGood: ["deleted_there", "person_erased"].includes(error) });

export async function recordingStates(ids: string[], conn: Tx | typeof db = db): Promise<Map<string, RecordingState>> {
  if (!ids.length) return new Map();
  const rows = await conn
    .selectDistinctOn([oceanOutbox.subjectId], { id: oceanOutbox.subjectId, state: oceanOutbox.state, error: oceanOutbox.errorCode, result: oceanOutbox.result, url: leadRecording.remoteUrl })
    .from(oceanOutbox)
    .innerJoin(leadRecording, eq(leadRecording.id, oceanOutbox.subjectId))
    .innerJoin(appConnection, eq(appConnection.id, oceanOutbox.connectionId))
    .where(
      and(
        eq(oceanOutbox.type, "recording.send"),
        inArray(oceanOutbox.subjectId, ids),
        sql`exists (select 1 from app_connection c where c.state = 'active' and c.app = ${appConnection.app} and c.base_url = ${appConnection.baseUrl})`,
      ),
    )
    .orderBy(oceanOutbox.subjectId, desc(oceanOutbox.occurredAt));
  return new Map(
    rows.map((r): [string, RecordingState] => {
      if (r.result?.state === "stored") return [r.id, { state: "stored", url: r.url }];
      if (r.result?.state === "failed") return [r.id, failed(String(r.result.code))];
      // Of a recording it says the same as a deletion we were told about.
      return [r.id, r.state === "pending" ? { state: "sending" } : r.state === "delivered" ? { state: "fetching" } : failed(r.error === "erased_here" ? "deleted_there" : (r.error ?? "generic"))];
    }),
  );
}

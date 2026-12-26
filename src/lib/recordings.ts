import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { and, desc, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, appSetting, lead, leadEvent, leadRecording, user } from "@/db/schema";
import { db } from "@/lib/db";
import { queueErasures } from "@/lib/connect/erasure-out";
import { queueOceanEvents, queueRecording } from "@/lib/jobs";
import { monthSpent } from "@/lib/ad-generator/service";
import { CHUNK_BYTES, freeSpace, hasRoom, judgedFile, only, receivePart, recordingsDir, runMedia, sizeOf, toolFailure } from "@/lib/media-files";
import * as openrouter from "@/lib/openrouter";
import { decryptSecret, encryptSecret, readable } from "@/lib/secrets";
import { type Result, type SignedIn, stillSignedIn, type Tx } from "@/lib/team";

// ---- OpenRouter key and models (Integrations)

const OPENROUTER_AAD = "app_setting:openrouter:key";
const KEY = /^[^\s\p{Cc}]{8,500}$/u;
/** Monthly OpenRouter budget for AI text (feature 019), USD; 0 stops it. Recordings are not metered (feature 018). */
export const DEFAULT_OPENROUTER_BUDGET_USD = 10;
const budgetSchema = z.number().min(0).max(10_000);
const stored = z.object({ key: z.string(), last4: z.string(), sttModel: z.string(), llmModel: z.string(), budgetUsd: z.number().default(DEFAULT_OPENROUTER_BUDGET_USD) });
const notConfigured = { ok: false, error: "openrouter_not_configured" } as const;

async function storedSetting() {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "openrouter"));
  return row ? stored.parse(JSON.parse(row.value)) : null;
}

/** The decrypted key, the models and the AI budget (server only). */
export async function openRouterSetting() {
  const setting = await storedSetting();
  return setting && { ...setting, key: decryptSecret(setting.key, OPENROUTER_AAD) };
}

const verifyFailure = (code: string) => (code === "openrouter_key_refused" ? "openrouter_key_refused" : "openrouter_unavailable");

/** Checks the key with OpenRouter, then stores it encrypted; models keep their saved values or the defaults. */
export async function saveOpenRouterKey(key: string, by: SignedIn, verify = openrouter.keyInfo): Promise<Result> {
  if (typeof key !== "string" || !KEY.test(key)) return { ok: false, error: "openrouter_key_refused" };
  const checked = await verify(key);
  if (!checked.ok) return { ok: false, error: verifyFailure(checked.error.code) };
  const previous = await storedSetting();
  return db.transaction(async (tx): Promise<Result> => {
    if (!(await stillSignedIn(tx, by.id, by.sessionId))) return { ok: false, error: "unauthorized" };
    const value = JSON.stringify({
      key: encryptSecret(key, OPENROUTER_AAD),
      last4: key.slice(-4),
      sttModel: previous?.sttModel ?? openrouter.DEFAULT_STT_MODEL,
      llmModel: previous?.llmModel ?? openrouter.DEFAULT_LLM_MODEL,
      budgetUsd: previous?.budgetUsd ?? DEFAULT_OPENROUTER_BUDGET_USD,
    } satisfies z.infer<typeof stored>);
    const row = { value, updatedById: by.id, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: "openrouter", ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "openrouter_key_saved", actorId: by.id, detail: `…${key.slice(-4)}` });
    return { ok: true };
  });
}

/** Changes the speech-to-text and summary model ids (OpenRouter's `vendor/model`). */
export async function setOpenRouterModels(sttModel: string, llmModel: string, memberId: string): Promise<Result> {
  if (![sttModel, llmModel].every((m) => typeof m === "string" && m.length <= 100 && openrouter.MODEL_ID.test(m))) return { ok: false, error: "invalid_model" };
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "openrouter")).for("update");
    if (!row) return notConfigured;
    const value = JSON.stringify({ ...stored.parse(JSON.parse(row.value)), sttModel, llmModel });
    await tx.update(appSetting).set({ value, updatedById: memberId, updatedAt: new Date() }).where(eq(appSetting.name, "openrouter"));
    await tx.insert(accountEvent).values({ type: "openrouter_models_set", actorId: memberId, detail: `${sttModel}, ${llmModel}` });
    return { ok: true };
  });
}

/** Changes the monthly AI budget (USD; 0 stops AI text through OpenRouter). */
export async function setOpenRouterBudget(budgetUsd: number, memberId: string): Promise<Result> {
  if (!budgetSchema.safeParse(budgetUsd).success) return { ok: false, error: "invalid" };
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "openrouter")).for("update");
    if (!row) return notConfigured;
    const value = JSON.stringify({ ...stored.parse(JSON.parse(row.value)), budgetUsd });
    await tx.update(appSetting).set({ value, updatedById: memberId, updatedAt: new Date() }).where(eq(appSetting.name, "openrouter"));
    await tx.insert(accountEvent).values({ type: "openrouter_budget_set", actorId: memberId, detail: `${budgetUsd} USD` });
    return { ok: true };
  });
}

export async function removeOpenRouterKey(memberId: string): Promise<Result> {
  return db.transaction(async (tx) => {
    const [removed] = await tx.delete(appSetting).where(eq(appSetting.name, "openrouter")).returning({ value: appSetting.value });
    if (!removed) return { ok: false, error: "not_found" };
    await tx.insert(accountEvent).values({ type: "openrouter_key_removed", actorId: memberId, detail: `…${stored.parse(JSON.parse(removed.value)).last4}` });
    return { ok: true };
  });
}

/** What the Integrations card shows; never the key. */
export async function openRouterStatus() {
  const [row] = await db
    .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(eq(appSetting.name, "openrouter"));
  if (!row) return null;
  const { last4, sttModel, llmModel, budgetUsd, key } = stored.parse(JSON.parse(row.value));
  return { last4, readable: readable(key, OPENROUTER_AAD), sttModel, llmModel, budgetUsd, monthSpentUsd: await monthSpent(db, "openrouter"), updatedAt: row.updatedAt, updatedBy: row.updatedBy };
}

/** Asks OpenRouter about the saved key: its credit limit (null: none) and what it has used, in USD. */
export async function testOpenRouterKey(info = openrouter.keyInfo): Promise<Result<{ limit: number | null; usage: number }>> {
  const setting = await openRouterSetting();
  if (!setting) return notConfigured;
  const result = await info(setting.key);
  return result.ok ? { ok: true, ...result.value } : { ok: false, error: verifyFailure(result.error.code) };
}

// ---- Files

export const MAX_BYTES = 1024 ** 3;
export const MAX_DURATION_MS = 2 * 3_600_000;
// OpenRouter's inline audio limit; 2 h of 24 kbit/s Opus is about 21 MB.
const MAX_STT_BYTES = 25 * 1024 ** 2;
/** Reasons a retry cannot change (the file itself). */
export const FINAL_ERRORS = ["too_long", "no_audio", "not_media"] as const;

const filePath = (id: string, suffix: "" | ".ogg" | ".part" = "") => join(recordingsDir(), `${id}${suffix}`);

/** An entry in the lead's history; the lead counts as changed for API clients. */
async function recordingEvent(tx: Tx, event: Omit<typeof leadEvent.$inferInsert, "type">) {
  await tx.insert(leadEvent).values({ ...event, type: "recording" });
  await tx.update(lead).set({ updatedAt: sql`clock_timestamp()` }).where(eq(lead.id, event.leadId));
}
/** First in every transaction that changes a recording and its lead's history: `eraseLead` locks the lead first too, and the other order would be a deadlock. */
const lockLead = (tx: Tx, leadId: string) => tx.select({ id: lead.id }).from(lead).where(eq(lead.id, leadId)).for("update");
const isId = (id: unknown): id is string => z.uuid().safeParse(id).success;

/** Deletes a recording's files (any that exist). */
export async function removeRecordingFiles(ids: string[]) {
  await Promise.all(ids.flatMap((id) => (["", ".ogg", ".part"] as const).map((suffix) => rm(filePath(id, suffix), { force: true }))));
}

/**
 * Asked after a file of a recording was written. Erasing and deleting take the row away first and the files after it: with
 * the row still there, the files go with it later; without it they may have been removed already, so they go here.
 */
async function stillThere(id: string): Promise<boolean> {
  const [row] = await db.select({ id: leadRecording.id }).from(leadRecording).where(eq(leadRecording.id, id));
  if (!row) await removeRecordingFiles([id]);
  return row !== undefined;
}

type Container = { test: (b: Buffer) => boolean; audio: string; video: string };
const ascii = (b: Buffer, from: number, to: number) => b.subarray(from, to).toString("latin1");
// Media containers by their first bytes; the stored type always comes from here, never from the browser.
const CONTAINERS: Container[] = [
  { test: (b) => ascii(b, 4, 8) === "ftyp", audio: "audio/mp4", video: "video/mp4" },
  { test: (b) => b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3, audio: "audio/webm", video: "video/webm" },
  { test: (b) => ascii(b, 0, 4) === "OggS", audio: "audio/ogg", video: "video/ogg" },
  { test: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WAVE", audio: "audio/wav", video: "audio/wav" },
  { test: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "AVI ", audio: "video/x-msvideo", video: "video/x-msvideo" },
  { test: (b) => ascii(b, 0, 4) === "fLaC", audio: "audio/flac", video: "audio/flac" },
  { test: (b) => ascii(b, 0, 5) === "#!AMR", audio: "audio/amr", video: "audio/amr" },
  { test: (b) => ascii(b, 0, 4) === "FORM" && ["AIFF", "AIFC"].includes(ascii(b, 8, 12)), audio: "audio/aiff", video: "audio/aiff" },
  { test: (b) => b.length >= 4 && b.readUInt32BE(0) === 0x3026b275, audio: "audio/x-ms-wma", video: "video/x-ms-wmv" },
  { test: (b) => b.length >= 4 && b.readUInt32BE(0) === 0x000001ba, audio: "video/mpeg", video: "video/mpeg" },
  // AAC in ADTS frames, then MP3 (an ID3 tag or a frame header).
  { test: (b) => b.length >= 2 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0, audio: "audio/aac", video: "audio/aac" },
  { test: (b) => ascii(b, 0, 3) === "ID3" || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0), audio: "audio/mpeg", video: "audio/mpeg" },
];

/** The media type of a file by its first bytes (`video`: it holds a picture), or null when it is no audio or video. */
export function sniffMedia(head: Buffer, video: boolean): string | null {
  const container = CONTAINERS.find((c) => c.test(head));
  return container ? (video ? container.video : container.audio) : null;
}

async function head(path: string) {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(64);
    const { bytesRead } = await file.read(buffer, 0, 64, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

// ---- Upload (route handlers under /api/uploads/recordings)

type StartInput = { leadId: string; memberId: string; fileName: string; size: number; type: string };

/** Bytes that unfinished uploads have declared and not sent yet. */
async function pendingBytes() {
  const open = await db.select({ id: leadRecording.id, sizeBytes: leadRecording.sizeBytes }).from(leadRecording).where(eq(leadRecording.status, "uploading"));
  const sent = await Promise.all(open.map(async (r) => (await sizeOf(filePath(r.id, ".part"))) ?? 0));
  return open.reduce((sum, r, i) => sum + Math.max(0, r.sizeBytes - sent[i]), 0);
}

/**
 * Opens an upload: the lead exists and is not erased, a key is saved, the size fits (1 GB) and the volume keeps 1 GB
 * free after it and the uploads still open. The row waits as `uploading` until the last part arrives.
 */
export async function startUpload(input: StartInput, freeBytes = freeSpace): Promise<Result<{ id: string; chunkBytes: number }>> {
  if (!isId(input.leadId)) return { ok: false, error: "not_found" };
  if (!Number.isSafeInteger(input.size) || input.size < 1) return { ok: false, error: "invalid" };
  if (input.size > MAX_BYTES) return { ok: false, error: "too_large" };
  if (input.type && !/^(audio|video)\//.test(input.type)) return { ok: false, error: "not_media" };
  if (!(await storedSetting())) return notConfigured;
  await mkdir(recordingsDir(), { recursive: true });
  if (!hasRoom(await freeBytes(), input.size, await pendingBytes())) return { ok: false, error: "disk_full" };
  const fileName = input.fileName.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 200).toWellFormed() || "recording";
  const created = await db.transaction(async (tx) => {
    const [current] = await tx.select({ erasedAt: lead.erasedAt }).from(lead).where(eq(lead.id, input.leadId)).for("update");
    if (!current) return { ok: false as const, error: "not_found" };
    if (current.erasedAt) return { ok: false as const, error: "erased" };
    const [row] = await tx
      .insert(leadRecording)
      .values({ leadId: input.leadId, fileName, mime: input.type.startsWith("video/") ? "video/*" : "audio/*", sizeBytes: input.size, createdById: input.memberId })
      .returning({ id: leadRecording.id });
    return { ok: true as const, id: row.id };
  });
  if (!created.ok) return created;
  await writeFile(filePath(created.id, ".part"), "");
  if (!(await stillThere(created.id))) return { ok: false, error: "erased" };
  return { ok: true, id: created.id, chunkBytes: CHUNK_BYTES };
}

/**
 * Appends one part at `offset` (`receivePart`). A part beyond the declared size or over CHUNK_BYTES ends the upload and
 * deletes it. The last part checks the first bytes (audio or video only), names the file by the recording id and queues
 * the transcription.
 */
export async function appendChunk(
  id: string,
  memberId: string,
  offset: number,
  body: ReadableStream<Uint8Array> | null,
  queue = queueRecording,
  freeBytes = freeSpace,
): Promise<Result<{ received: number; done: boolean }>> {
  if (!isId(id) || !Number.isSafeInteger(offset) || offset < 0 || !body) return { ok: false, error: "invalid" };
  const [row] = await db.select({ leadId: leadRecording.leadId, sizeBytes: leadRecording.sizeBytes, status: leadRecording.status, mime: leadRecording.mime, createdById: leadRecording.createdById }).from(leadRecording).where(eq(leadRecording.id, id));
  if (!row || row.createdById !== memberId || row.status !== "uploading") return { ok: false, error: "not_found" };
  const part = filePath(id, ".part");
  const taken = await receivePart(part, row.sizeBytes, offset, body, freeBytes);
  if (!(await stillThere(id))) return { ok: false, error: "not_found" };
  if ("error" in taken) {
    if (taken.error === "too_large") await deleteRecording(id);
    return { ok: false, error: taken.error };
  }
  const { received } = taken;
  if (received < row.sizeBytes) return { ok: true, received, done: false };
  const finished = await finishUpload({ id, ...row });
  if (finished === "not_media") {
    await deleteRecording(id);
    return { ok: false, error: "not_media" };
  }
  if (finished === "gone") return { ok: false, error: "not_found" };
  await queue(id);
  return { ok: true, received, done: true };
}

/** Takes a file that has arrived whole, by its first bytes, for the worker's queue; `gone`: deleted meanwhile. */
async function finishUpload(row: Pick<typeof leadRecording.$inferSelect, "id" | "leadId" | "mime" | "createdById">): Promise<"done" | "not_media" | "gone"> {
  const part = filePath(row.id, ".part");
  const arrived = (await sizeOf(part)) ? part : filePath(row.id);
  const mime = sniffMedia(await head(arrived), row.mime === "video/*");
  if (!mime) return "not_media";
  if (arrived === part) await rename(part, filePath(row.id));
  const finished = await db.transaction(async (tx) => {
    await lockLead(tx, row.leadId);
    const [updated] = await tx
      .update(leadRecording)
      .set({ status: "uploaded", mime })
      .where(and(eq(leadRecording.id, row.id), eq(leadRecording.status, "uploading")))
      .returning({ id: leadRecording.id });
    if (updated) await recordingEvent(tx, { leadId: row.leadId, actorId: row.createdById, toValue: "uploaded" });
    return updated ? "done" : "gone";
  });
  // Another request may have finished it: then the recording is there and keeps its file.
  if (finished === "gone") await stillThere(row.id);
  return finished;
}

// ---- Lead page

export type RecordingView = Pick<
  typeof leadRecording.$inferSelect,
  "id" | "fileName" | "mime" | "sizeBytes" | "durationMs" | "status" | "error" | "transcript" | "segments" | "summary" | "createdAt"
> & { createdBy: string | null; /** A failed one whose file is still on the volume, until a member deletes it. */ kept: boolean };

/** A lead's recordings, newest first, with their transcripts and summaries (personal data: shown to members only). */
export async function listRecordings(leadId: string): Promise<RecordingView[]> {
  if (!isId(leadId)) return [];
  const rows = await db
    .select({
      id: leadRecording.id,
      fileName: leadRecording.fileName,
      mime: leadRecording.mime,
      sizeBytes: leadRecording.sizeBytes,
      durationMs: leadRecording.durationMs,
      status: leadRecording.status,
      error: leadRecording.error,
      transcript: leadRecording.transcript,
      segments: leadRecording.segments,
      summary: leadRecording.summary,
      createdAt: leadRecording.createdAt,
      createdBy: user.name,
    })
    .from(leadRecording)
    .leftJoin(user, eq(user.id, leadRecording.createdById))
    .where(eq(leadRecording.leadId, leadId))
    .orderBy(desc(leadRecording.createdAt), desc(leadRecording.id));
  return Promise.all(rows.map(async (r) => ({ ...r, kept: r.status === "failed" && (await sizeOf(filePath(r.id))) !== undefined })));
}

/** The stored original for playback, once it is complete. */
export async function recordingFile(id: string) {
  if (!isId(id)) return null;
  const [row] = await db.select({ mime: leadRecording.mime, fileName: leadRecording.fileName, status: leadRecording.status }).from(leadRecording).where(eq(leadRecording.id, id));
  if (!row || row.status === "uploading") return null;
  const size = await sizeOf(filePath(id));
  return size === undefined ? null : { path: filePath(id), mime: row.mime, fileName: row.fileName, size };
}

/** SHA-256 of the original, read once; null without the file, or when the recording was deleted meanwhile. */
export async function recordingHash(id: string): Promise<string | null> {
  const [row] = await db.select({ sha256: leadRecording.sha256 }).from(leadRecording).where(eq(leadRecording.id, id));
  if (!row || row.sha256) return row?.sha256 ?? null;
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(filePath(id), { highWaterMark: 1024 ** 2 })) hash.update(chunk as Buffer);
  } catch {
    return null;
  }
  const sha256 = hash.digest("hex");
  const [kept] = await db.update(leadRecording).set({ sha256 }).where(eq(leadRecording.id, id)).returning({ id: leadRecording.id });
  return kept ? sha256 : null;
}

const vttTime = (seconds: number) => new Date(Math.max(0, seconds) * 1000).toISOString().slice(11, 23);

/** Captions (WebVTT) for a video's player, from the transcript's segments; null without segments. */
export async function recordingCaptions(id: string, speakerLabel: (n: number) => string) {
  if (!isId(id)) return null;
  const [row] = await db.select({ segments: leadRecording.segments }).from(leadRecording).where(eq(leadRecording.id, id));
  if (!row?.segments?.length) return null;
  const cues = row.segments.map((s) => `${vttTime(s.start)} --> ${vttTime(Math.max(s.end, s.start + 0.5))}\n${s.speaker ? `<v ${speakerLabel(s.speaker)}>` : ""}${s.text.replace(/-->/g, "→")}`);
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

/** Deletes the recording's row and its files. */
export async function deleteRecording(id: string): Promise<Result> {
  if (!isId(id)) return { ok: false, error: "not_found" };
  const removed = await db.transaction(async (tx) => {
    const [row] = await tx.delete(leadRecording).where(eq(leadRecording.id, id)).returning({ id: leadRecording.id });
    if (row) await queueErasures(tx, { recordingId: id });
    return row;
  });
  // Postgres takes an id in capitals too, the file's name does not.
  await removeRecordingFiles([id.toLowerCase()]);
  if (removed) await queueOceanEvents();
  return removed ? { ok: true } : { ok: false, error: "not_found" };
}

/** Transcribes again after a passing failure, or only summarises again when the transcript is there. */
export async function retryRecording(id: string, queue = queueRecording): Promise<Result> {
  if (!isId(id)) return { ok: false, error: "not_found" };
  const [row] = await db
    .update(leadRecording)
    .set({ status: "uploaded", error: null })
    .where(
      and(
        eq(leadRecording.id, id),
        or(and(eq(leadRecording.status, "failed"), notInArray(leadRecording.error, [...FINAL_ERRORS])), and(eq(leadRecording.status, "done"), isNull(leadRecording.summary))),
      ),
    )
    .returning({ id: leadRecording.id });
  if (!row) return { ok: false, error: "not_retryable" };
  await queue(id);
  return { ok: true };
}

// ---- Processing (worker, queue `recordings`)

// The containers sniffMedia accepts.
const INPUT = only("mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,wav,avi,flac,amr,aiff,asf,mpeg,aac,mp3");

export type Probe = { durationMs: number; audio: boolean; video: boolean };

/** Duration and streams from ffprobe; null when it is no media file ffprobe can read. Throws when ffprobe could not say (`judgedFile`). */
export async function probeMedia(path: string): Promise<Probe | null> {
  const answer = await runMedia("ffprobe", ["-v", "error", ...INPUT, "-print_format", "json", "-show_format", "-show_streams", path], { timeout: 120_000 }).catch((error) => {
    if (judgedFile(error)) return null;
    throw error;
  });
  if (!answer) return null;
  const { data: info } = z
    .object({ format: z.object({ duration: z.coerce.number() }), streams: z.array(z.object({ codec_type: z.string().optional(), disposition: z.object({ attached_pic: z.number().optional() }).optional() })) })
    .safeParse(JSON.parse(answer.stdout));
  if (!info) return null;
  return {
    durationMs: Math.round(info.format.duration * 1000),
    audio: info.streams.some((s) => s.codec_type === "audio"),
    // A cover picture in an audio file is no video.
    video: info.streams.some((s) => s.codec_type === "video" && !s.disposition?.attached_pic),
  };
}

/**
 * Mono 16 kHz Opus at 24 kbit/s: small enough to send inline, clear enough for speech. At most 2 hours and one byte
 * over the inline limit are written, whatever the input claims.
 */
export async function transcodeAudio(input: string, output: string) {
  await runMedia(
    "ffmpeg",
    ["-nostdin", "-v", "error", "-y", ...INPUT, "-i", input, "-t", String(MAX_DURATION_MS / 1000), "-fs", String(MAX_STT_BYTES + 1), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "24k", "-f", "ogg", output],
    { timeout: 30 * 60_000 },
  );
}

type ProcessDeps = {
  probe?: typeof probeMedia;
  transcode?: typeof transcodeAudio;
  transcribe?: typeof openrouter.transcribe;
  summarize?: typeof openrouter.summarize;
};

/**
 * Transcribes one recording (ffprobe → Opus → speech-to-text with speakers) and summarises it. A recording that has
 * its transcript is only summarised; a summary that fails keeps the transcript (done, summary null, the error code).
 * Whatever fails, the original stays: only a member deletes it.
 * Transcript and summary are personal data: nothing of them is logged.
 */
export async function processRecording(id: string, deps: ProcessDeps = {}): Promise<"done" | "failed" | "skipped"> {
  if (!isId(id)) return "skipped";
  const [row] = await db
    .update(leadRecording)
    .set({ status: "processing" })
    .where(and(eq(leadRecording.id, id), inArray(leadRecording.status, ["uploaded", "processing"])))
    .returning();
  if (!row) return "skipped";
  const fail = async (error: string, thrown?: unknown) => {
    console.error(`recordings: ${error}${thrown ? ` (${toolFailure(thrown) ?? "unknown"})` : ""}`);
    await db.transaction(async (tx) => {
      await lockLead(tx, row.leadId);
      const [failed] = await tx.update(leadRecording).set({ status: "failed", error }).where(eq(leadRecording.id, id)).returning({ id: leadRecording.id });
      if (failed) await recordingEvent(tx, { leadId: row.leadId, toValue: "failed", fromValue: error });
    });
    return "failed" as const;
  };
  const setting = await openRouterSetting();
  if (!setting) return fail("openrouter_not_configured");

  let { transcript, segments } = row;
  if (transcript === null) {
    let probe: Probe | null;
    try {
      probe = await (deps.probe ?? probeMedia)(filePath(id));
    } catch (error) {
      return fail("transcode_failed", error);
    }
    if (!probe) return fail("not_media");
    const mime = sniffMedia(await head(filePath(id)), probe.video) ?? row.mime;
    if (probe.durationMs > MAX_DURATION_MS) return fail("too_long");
    await db.update(leadRecording).set({ durationMs: probe.durationMs, mime }).where(eq(leadRecording.id, id));
    if (!probe.audio) return fail("no_audio");
    try {
      await (deps.transcode ?? transcodeAudio)(filePath(id), filePath(id, ".ogg"));
    } catch (error) {
      await rm(filePath(id, ".ogg"), { force: true });
      return fail("transcode_failed", error);
    }
    if (!(await stillThere(id))) return "skipped";
    if ((await stat(/* turbopackIgnore: true */ filePath(id, ".ogg"))).size > MAX_STT_BYTES) {
      await rm(filePath(id, ".ogg"), { force: true });
      return fail("audio_too_large");
    }
    const audio = await readFile(/* turbopackIgnore: true */ filePath(id, ".ogg"));
    const heard = await (deps.transcribe ?? openrouter.transcribe)(setting.key, setting.sttModel, audio.toString("base64"), () => stillThere(id));
    if (!heard.ok) return fail(heard.error.code);
    ({ text: transcript, segments } = heard.value);
    const saved = await db.transaction(async (tx) => {
      await lockLead(tx, row.leadId);
      const [updated] = await tx
        .update(leadRecording)
        .set({ transcript, segments, sttModel: setting.sttModel, transcribedAt: new Date() })
        .where(eq(leadRecording.id, id))
        .returning({ id: leadRecording.id });
      if (updated) await recordingEvent(tx, { leadId: row.leadId, toValue: "transcribed" });
      return Boolean(updated);
    });
    // Deleted (or its lead erased) meanwhile: its files go too.
    if (!saved) {
      await removeRecordingFiles([id]);
      return "skipped";
    }
    // Nothing reads the audio made for the transcription again.
    await rm(filePath(id, ".ogg"), { force: true });
  }

  const [author] = row.createdById ? await db.select({ locale: user.locale }).from(user).where(eq(user.id, row.createdById)) : [];
  const language = author?.locale === "en" ? "en" : "pl";
  const summary = transcript.trim()
    ? await (deps.summarize ?? openrouter.summarize)(setting.key, setting.llmModel, openrouter.summaryInput(transcript, segments), language)
    : ({ ok: false, error: { code: "no_speech" } } as const);
  await db
    .update(leadRecording)
    .set(summary.ok ? { status: "done", summary: summary.value, llmModel: setting.llmModel, error: null } : { status: "done", summary: null, error: summary.error.code })
    .where(eq(leadRecording.id, id));
  return "done";
}

/** Recordings waiting for the worker (a job lost before it ran is sent again). */
export async function pendingRecordings() {
  const rows = await db.select({ id: leadRecording.id }).from(leadRecording).where(inArray(leadRecording.status, ["uploaded", "processing"]));
  return rows.map((r) => r.id);
}

const HOUR = 3_600_000;
/** More files without a row than this are removed only while they are at most half of all. */
const MOST_ORPHANS = 20;

/**
 * Daily, before what waits for the worker is queued: an upload whose file is whole, because the server failed at its very
 * end, is finished. Uploads abandoned for a day are deleted, then every file without a row (`removeOrphans`).
 */
export async function sweepRecordings(now = new Date()): Promise<{ abandoned: number; orphans: number }> {
  const open = await db.select({ id: leadRecording.id, leadId: leadRecording.leadId, mime: leadRecording.mime, createdById: leadRecording.createdById, sizeBytes: leadRecording.sizeBytes }).from(leadRecording).where(and(eq(leadRecording.status, "uploading"), lt(leadRecording.createdAt, new Date(now.getTime() - HOUR))));
  for (const row of open) if (((await sizeOf(filePath(row.id))) ?? (await sizeOf(filePath(row.id, ".part")))) === row.sizeBytes) await finishUpload(row);
  const abandoned = await db
    .delete(leadRecording)
    .where(and(eq(leadRecording.status, "uploading"), lt(leadRecording.createdAt, new Date(now.getTime() - 24 * HOUR))))
    .returning({ id: leadRecording.id });
  await removeRecordingFiles(abandoned.map((r) => r.id));
  return { abandoned: abandoned.length, orphans: await removeOrphans() };
}

/**
 * Removes files without a row (a lead deleted with its recordings, a server that stopped between writing a file and asking
 * for its row), of those written after `since` (ms). A row is always there before its first file, so an upload in progress
 * is never touched. The audio made for a transcript that is there goes too. Nothing is removed on a database without a
 * lead (an erased one keeps its row) or one that does not know most of the files: it may not be restored yet, and they may
 * be in no backup.
 */
export async function removeOrphans(since = 0): Promise<number> {
  const names = await readdir(recordingsDir()).catch(() => [] as string[]);
  const byId = new Map<string, string[]>();
  for (const name of names) {
    const id = name.replace(/\.(ogg|part)$/, "");
    if (isId(id)) byId.set(id, [...(byId.get(id) ?? []), name]);
  }
  if (!byId.size) return 0;
  const known = new Map((await db.select({ id: leadRecording.id, transcribed: isNotNull(leadRecording.transcript).mapWith(Boolean) }).from(leadRecording).where(inArray(leadRecording.id, [...byId.keys()]))).map((r) => [r.id, r.transcribed]));
  const unknown = [...byId].reduce((sum, [id, files]) => sum + (known.has(id) ? 0 : files.length), 0);
  const strange = (unknown > MOST_ORPHANS && unknown > [...byId.values()].flat().length / 2) || !(await db.select({ id: lead.id }).from(lead).limit(1)).length;
  if (strange) {
    // Once a day is enough: the job of every 5 minutes says nothing.
    if (!since) console.error(`recordings-sweep: files without a recording kept: ${unknown} (is the database restored?)`);
    return 0;
  }
  let orphans = 0;
  for (const [id, files] of byId) {
    if (known.get(id)) await rm(filePath(id, ".ogg"), { force: true });
    if (known.has(id)) continue;
    for (const name of files) {
      const path = join(recordingsDir(), name);
      const info = await stat(path).catch(() => null);
      if (info && info.mtimeMs > since) {
        await rm(path, { force: true });
        orphans += 1;
      }
    }
  }
  return orphans;
}

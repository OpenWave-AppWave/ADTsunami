import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { open, stat, statfs } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { promisify } from "node:util";

// Files too large for Postgres, on one volume of web and worker: call recordings (feature 018) and members' own videos
// for ads (feature 022). They arrive in parts, go through ffmpeg in the worker and are read back in byte ranges.

export const recordingsDir = () => process.env.RECORDINGS_DIR ?? "/data/recordings";

/** One upload request carries at most this much (the browser sends the file in parts; resumable, short requests). */
export const CHUNK_BYTES = 16 * 1024 ** 2;
/** Free space that must remain on the volume after an upload. */
const RESERVE_BYTES = 1024 ** 3;

/** Bytes the volume can still take. */
export async function freeSpace() {
  const s = await statfs(recordingsDir());
  return s.bavail * s.bsize;
}

/** Whether `incoming` more bytes fit while 1 GB stays free, counting what open uploads still have to send. */
export const hasRoom = (freeBytes: number, incoming: number, pending = 0) => freeBytes - pending - incoming >= RESERVE_BYTES;

export const sizeOf = async (path: string) => (await stat(path).catch(() => null))?.size;

// One part at a time per file (single web container).
const receiving = new Set<string>();

/**
 * Appends one part of an upload of `size` bytes to the file `part` at `offset`, streamed to disk and never held in
 * memory; answers how much is there now. One the volume has no room for (1 GB stays free) is refused before it is read;
 * after a dropped connection the file is cut back to what arrived before, so that the browser can go on from there.
 */
export async function receivePart(part: string, size: number, offset: number, body: ReadableStream<Uint8Array>, freeBytes = freeSpace): Promise<{ received: number } | { error: string }> {
  if (receiving.has(part)) return { error: "busy" };
  receiving.add(part);
  try {
    const received = await sizeOf(part);
    if (received === undefined) return { error: "not_found" };
    if (received !== offset) return { error: "offset_mismatch" };
    let count = 0;
    const limit = Math.min(CHUNK_BYTES, size - offset);
    // Checked again for every part: other uploads may have used the space since this one started.
    if (!hasRoom(await freeBytes(), limit)) return { error: "disk_full" };
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        count += chunk.length;
        done(count > limit ? new Error("too_large") : null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(body as NodeReadableStream), counter, createWriteStream(part, { flags: "a" }));
    } catch (error) {
      if (error instanceof Error && error.message === "too_large") return { error: "too_large" };
      const file = await open(part, "r+");
      await file.truncate(offset).finally(() => file.close());
      return { error: "upload_interrupted" };
    }
    return { received: offset + count };
  } finally {
    receiving.delete(part);
  }
}

/**
 * Runs ffprobe or ffmpeg on an uploaded file with at most 2 GB of memory (a normal recording takes some 200 MB) and
 * nothing of our environment but the path to it. What it throws names the `tool`.
 */
export const runMedia = (tool: "ffprobe" | "ffmpeg", args: string[], options: { timeout: number }) =>
  promisify(execFile)("sh", ["-c", 'ulimit -v 2097152 2>/dev/null; exec "$0" "$@"', tool, ...args], { ...options, env: { PATH: process.env.PATH } as unknown as NodeJS.ProcessEnv, maxBuffer: 4 * 1024 ** 2, killSignal: "SIGKILL" }).catch((error) => Promise.reject(Object.assign(error, { tool })));

/** For the log: which tool failed and how it ended, never what it said; null when the error is no failed `runMedia`. */
export function toolFailure(error: unknown): string | null {
  const { tool, code, signal } = (error ?? {}) as { tool?: unknown; code?: unknown; signal?: unknown };
  if (tool !== "ffprobe" && tool !== "ffmpeg") return null;
  return `${tool}, ${signal ? `ended by ${signal}` : `exit ${code}`}`;
}

// What the tools print when the server let them down, in the words of glibc and musl; ffprobe ends with 1 whatever happened.
const SERVER_FAULT = /out of memory|cannot allocate memory|malloc of size|get_buffer\(\) failed|memory allocation failed|no space left|quota exceeded|(input\/output|i\/o) error|no such file|permission denied|too many open files|no file descriptors|temporarily unavailable|read-only file system|received signal/i;

/**
 * Whether a failed `runMedia` says something about the file: the tool ended by itself and refused it. False when it was
 * killed, ran out of time, memory or disk, or never started (126 and 127 are the shell's): the same file may pass later.
 */
export function judgedFile(error: unknown): boolean {
  const { code, signal, stderr } = (error ?? {}) as { code?: unknown; signal?: unknown; stderr?: unknown };
  return typeof code === "number" && code !== 126 && code !== 127 && !signal && !SERVER_FAULT.test(String(stderr));
}

/**
 * ffmpeg's options before an uploaded file: only the demuxers of the containers it may be, so it never reaches ffmpeg's
 * other parsers, and only that file: nothing in it can name an address or another file to read.
 */
export const only = (formats: string) => ["-protocol_whitelist", "file", "-format_whitelist", formats];

/** Bytes of a file from `start` to `end` (inclusive). */
export const readRange = (path: string, start: number, end: number) => Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>;

/** A file for a member's player: whole, or the byte range the request asks for (206), never kept by a shared cache. */
export function rangeAnswer(request: Request, file: { path: string; size: number; mime: string }, extra: Record<string, string> = {}): Response {
  const headers = new Headers({ "Content-Type": file.mime, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", ...extra });
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range")?.trim() ?? "");
  if (!range || (!range[1] && !range[2])) {
    headers.set("Content-Length", String(file.size));
    return new Response(readRange(file.path, 0, file.size - 1), { status: 200, headers });
  }
  // "bytes=-N" asks for the last N bytes.
  const start = range[1] ? Number(range[1]) : Math.max(0, file.size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), file.size - 1) : file.size - 1;
  if (start >= file.size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${file.size}` } });
  headers.set("Content-Range", `bytes ${start}-${end}/${file.size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(readRange(file.path, start, end), { status: 206, headers });
}

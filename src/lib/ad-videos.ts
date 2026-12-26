import { randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { adBrief, adImage, adVideo } from "@/db/schema";
import { MAX_VIDEO_BYTES, MAX_VIDEO_SECONDS, MIN_VIDEO_SECONDS, MIN_VIDEO_SIDE, type OwnVideo, TEAM_VIDEO_BYTES, UPLOAD, VIDEO_SHAPES, VIDEO_TYPES } from "@/lib/ad-generator/constants";
import { db } from "@/lib/db";
import { imageSize, withoutMetadata } from "@/lib/image-metadata";
import { queueVideo } from "@/lib/jobs";
import { CHUNK_BYTES, freeSpace, hasRoom, judgedFile, only, receivePart, recordingsDir, runMedia, sizeOf, toolFailure } from "@/lib/media-files";
import type { Result } from "@/lib/team";

// Feature 022, FR-10: a member's own video for an ad. It arrives in parts like a call recording, the worker checks what
// it is and makes a copy without metadata and a poster, and only that copy is kept, shown to members and sent to Meta.

const isId = (id: unknown): id is string => z.uuid().safeParse(id).success;
const videoDir = () => join(recordingsDir(), "ad-videos");
/** `.part`: still arriving, `.src`: as it was sent (also of a refused one, until its member removes it), `.out`: the copy being made, `.jpg`: its poster, `.mp4`: the copy that is kept. */
const SUFFIXES = [".part", ".src", ".out", ".jpg", ".mp4"] as const;
const filePath = (id: string, suffix: (typeof SUFFIXES)[number]) => join(videoDir(), `${id}${suffix}`);

export async function removeVideoFiles(ids: string[]) {
  await Promise.all(ids.flatMap((id) => SUFFIXES.map((suffix) => rm(filePath(id, suffix), { force: true }))));
}

// ---- Upload (route handlers under /api/uploads/videos)

/** Opens an upload for a new ad (`briefId`) or for one that runs: MP4 or MOV by its name, small enough, with room for it here and in the team's share. */
export async function startVideo(memberId: string, { briefId, size, type }: { briefId: string | null; size: number; type: string }, freeBytes = freeSpace): Promise<Result<{ id: string; chunkBytes: number }>> {
  if ((briefId !== null && !isId(briefId)) || !Number.isSafeInteger(size) || size < 1) return { ok: false, error: "invalid" };
  if (size > MAX_VIDEO_BYTES) return { ok: false, error: "video_too_large" };
  if (type && !VIDEO_TYPES.includes(type)) return { ok: false, error: "video_type" };
  await mkdir(videoDir(), { recursive: true });
  const free = await freeBytes();
  const started = await db.transaction(async (tx): Promise<Result<{ id: string }>> => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ad_video'))`);
    const [{ kept, open }] = await tx
      .select({ kept: sql`coalesce(sum(${adVideo.sizeBytes}), 0)`.mapWith(Number), open: sql`coalesce(sum(${adVideo.sizeBytes}) filter (where ${adVideo.status} in ('uploading', 'checking')), 0)`.mapWith(Number) })
      .from(adVideo);
    if (kept + size > TEAM_VIDEO_BYTES) return { ok: false, error: "videos_full" };
    // Twice: while a video is checked, it and its copy are there together.
    if (!hasRoom(free, 2 * size, 2 * open)) return { ok: false, error: "disk_full" };
    if (briefId && !(await tx.select({ id: adBrief.id }).from(adBrief).where(eq(adBrief.id, briefId)).for("key share")).length) return { ok: false, error: "not_found" };
    const [row] = await tx.insert(adVideo).values({ briefId, sizeBytes: size, createdById: memberId }).returning({ id: adVideo.id });
    return { ok: true, id: row.id };
  });
  if (!started.ok) return started;
  await writeFile(filePath(started.id, ".part"), "");
  return { ...started, chunkBytes: CHUNK_BYTES };
}

/** Appends one part at `offset` (`receivePart`); one beyond the declared size ends the upload. The last one hands the file to the worker. */
export async function appendVideo(id: string, memberId: string, offset: number, body: ReadableStream<Uint8Array> | null, queue = queueVideo, freeBytes = freeSpace): Promise<Result<{ received: number; done: boolean }>> {
  if (!isId(id) || !Number.isSafeInteger(offset) || offset < 0 || !body) return { ok: false, error: "invalid" };
  const [row] = await db.select({ sizeBytes: adVideo.sizeBytes }).from(adVideo).where(and(eq(adVideo.id, id), eq(adVideo.createdById, memberId), eq(adVideo.status, "uploading")));
  if (!row) return { ok: false, error: "not_found" };
  const taken = await receivePart(filePath(id, ".part"), row.sizeBytes, offset, body, freeBytes);
  if ("error" in taken) {
    if (taken.error === "too_large") await cancelVideo(id, memberId);
    return { ok: false, error: taken.error };
  }
  const { received } = taken;
  if (received < row.sizeBytes) return { ok: true, received, done: false };
  if (!(await finishUpload(id))) return { ok: false, error: "not_found" };
  await queue(id);
  return { ok: true, received, done: true };
}

/** Hands a file that has arrived whole to the worker's queue; false when its upload was taken back meanwhile. The last part and the hourly clean-up may both do it. */
async function finishUpload(id: string): Promise<boolean> {
  await rename(filePath(id, ".part"), filePath(id, ".src")).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  const [sent] = await db.update(adVideo).set({ status: "checking" }).where(and(eq(adVideo.id, id), eq(adVideo.status, "uploading"))).returning({ id: adVideo.id });
  if (sent || (await videoState(id))) return true;
  await removeVideoFiles([id]);
  return false;
}

/** Takes back a member's own upload while it arrives or is checked. A refused one holds the team's room, so anybody may remove it. */
export async function cancelVideo(id: string, memberId: string): Promise<Result> {
  if (!isId(id)) return { ok: false, error: "not_found" };
  const [gone] = await db.delete(adVideo).where(and(eq(adVideo.id, id), or(eq(adVideo.status, "refused"), and(eq(adVideo.createdById, memberId), inArray(adVideo.status, ["uploading", "checking"]))))).returning({ id: adVideo.id });
  if (!gone) return { ok: false, error: "not_found" };
  await removeVideoFiles([id]);
  return { ok: true };
}

/** Checks a video again that the server could not work on, whoever of the team it is from. */
export async function retryVideo(id: string, queue = queueVideo): Promise<Result> {
  if (!isId(id)) return { ok: false, error: "not_found" };
  const [again] = await db
    .update(adVideo)
    .set({ status: "checking", error: null })
    .where(and(eq(adVideo.id, id), eq(adVideo.status, "refused"), eq(adVideo.error, "video_failed")))
    .returning({ id: adVideo.id });
  if (!again) return { ok: false, error: "not_found" };
  await queue(id);
  return { ok: true };
}

// ---- What pages show

const shown = { id: adVideo.id, status: adVideo.status, error: adVideo.error, durationMs: adVideo.durationMs, coverId: adImage.id };
const videos = () => db.select(shown).from(adVideo).leftJoin(adImage, eq(adImage.videoId, adVideo.id));

/** The videos of one new ad, newest first; an upload that is not finished shows only where it runs. */
export const briefVideos = (briefId: string): Promise<OwnVideo[]> => videos().where(and(eq(adVideo.briefId, briefId), sql`${adVideo.status} <> 'uploading'`)).orderBy(desc(adVideo.createdAt));

/** For an ad that already runs: the team's refused videos, whose files wait to be removed, and its latest finished ones. */
export async function recentVideos(): Promise<OwnVideo[]> {
  const [refused, ready] = await Promise.all([
    videos().where(and(isNull(adVideo.briefId), eq(adVideo.status, "refused"))).orderBy(desc(adVideo.createdAt)),
    videos().where(eq(adVideo.status, "ready")).orderBy(desc(adVideo.createdAt)).limit(12),
  ]);
  return [...refused, ...ready];
}

export async function videoState(id: string): Promise<OwnVideo | null> {
  return isId(id) ? ((await videos().where(eq(adVideo.id, id)))[0] ?? null) : null;
}

/** A finished video with its poster, which an ad can take; null when there is none (any more). */
export async function readyVideo(id: string): Promise<{ id: string; durationMs: number; coverId: string } | null> {
  const video = await videoState(id);
  return video?.status === "ready" && video.durationMs !== null && video.coverId ? { id: video.id, durationMs: video.durationMs, coverId: video.coverId } : null;
}

/** The finished video's file for a member's player. */
export async function videoFile(id: string) {
  if ((await videoState(id))?.status !== "ready") return null;
  const path = filePath(id, ".mp4");
  const size = await sizeOf(path);
  return size === undefined ? null : { path, size, mime: "video/mp4" };
}

/** The finished video's file as a request body: read from the disk while it is sent, never whole in memory. */
export async function videoBlob(id: string): Promise<Blob | null> {
  const file = await videoFile(id);
  return file && openAsBlob(file.path, { type: file.mime });
}

// ---- Checking (worker, queue `ad-videos`)

type Stream = { codec: string; copy: boolean };
export type VideoProbe = { seconds: number; width: number; height: number; video: Stream; audio: Stream | null };

const stream = z.object({
  codec_type: z.string().optional(),
  codec_name: z.string().default(""),
  profile: z.union([z.string(), z.number()]).optional(),
  width: z.number().default(0),
  height: z.number().default(0),
  pix_fmt: z.string().default(""),
  avg_frame_rate: z.string().default(""),
  channels: z.number().default(0),
  disposition: z.object({ attached_pic: z.number().optional() }).optional(),
  side_data_list: z.array(z.looseObject({ rotation: z.number().optional() })).default([]),
});
const probed = z.object({ format: z.object({ duration: z.coerce.number() }), streams: z.array(stream) });
const INPUT = only("mov,mp4,m4a,3gp,3g2,mj2");

/** What ffprobe says of a file: `width` and `height` as it is seen, `copy`: Meta takes the stream as it is (H.264 4:2:0 of up to 60 frames a second, stereo AAC). Null when it is no MP4 or MOV; throws when ffprobe could not say (`judgedFile`). */
export async function probeVideo(path: string): Promise<VideoProbe | "no_picture" | null> {
  const answer = await runMedia("ffprobe", ["-v", "error", ...INPUT, "-print_format", "json", "-show_format", "-show_streams", path], { timeout: 120_000 }).catch((error) => {
    if (judgedFile(error)) return null;
    throw error;
  });
  if (!answer) return null;
  const { data } = probed.safeParse(JSON.parse(answer.stdout));
  if (!data) return null;
  // A cover picture is no video.
  const video = data.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!video) return "no_picture";
  const audio = data.streams.find((s) => s.codec_type === "audio");
  const turned = video.side_data_list.some((d) => Math.abs(d.rotation ?? 0) % 180 === 90);
  const [frames, per] = video.avg_frame_rate.split("/").map(Number);
  return {
    seconds: data.format.duration,
    width: turned ? video.height : video.width,
    height: turned ? video.width : video.height,
    video: { codec: video.codec_name, copy: video.codec_name === "h264" && /^yuvj?420p$/.test(video.pix_fmt) && !(frames / per > 60.5) },
    audio: audio ? { codec: audio.codec_name, copy: audio.codec_name === "aac" && audio.profile === "LC" && audio.channels <= 2 } : null,
  };
}

/** Why a video cannot be an ad's; null when it can. */
export function videoProblem(probe: VideoProbe | "no_picture" | null): string | null {
  if (!probe) return "video_type";
  if (probe === "no_picture") return "video_no_picture";
  const { seconds, width, height } = probe;
  if (seconds < MIN_VIDEO_SECONDS) return "video_too_short";
  // Containers count the last frame differently.
  if (seconds > MAX_VIDEO_SECONDS + 0.5) return "video_too_long";
  if (Math.min(width, height) < MIN_VIDEO_SIDE) return "video_too_small";
  const shape = width / height;
  return shape < VIDEO_SHAPES.narrowest || shape > VIDEO_SHAPES.widest ? "video_shape" : null;
}

const FIT = (side: number) => `scale=w='min(${side},iw)':h='min(${side},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
// At most 5.1 Mbit/s, so that the longest video stays under the size limit too; two threads keep a 4K phone video within
// the memory limit and leave the server something.
const ENCODE_VIDEO = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-maxrate", "5M", "-bufsize", "10M", "-pix_fmt", "yuv420p", "-fpsmax", "60", "-vf", FIT(1920), "-threads", "2"];
const ENCODE_AUDIO = ["-c:a", "aac", "-b:a", "128k", "-ac", "2"];

/**
 * The copy that is kept: the picture and the sound only, without any metadata (place, device, time, further tracks of a
 * phone or a camera) and without edit lists, which Meta does not want. A stream Meta takes is copied, only without the
 * notes inside it (H.264's SEI, type 6), where some cameras write the place and the time.
 */
export async function cleanVideo(input: string, output: string, { video, audio }: Pick<VideoProbe, "video" | "audio">) {
  await runMedia(
    "ffmpeg",
    // prettier-ignore
    [
      "-nostdin", "-v", "error", "-y", "-threads", "2", ...INPUT, "-i", input,
      "-map", "0:V:0", ...(audio ? ["-map", "0:a:0"] : []), "-sn", "-dn",
      "-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
      ...(video.copy ? ["-c:v", "copy", "-bsf:v", "filter_units=remove_types=6"] : ENCODE_VIDEO), ...(audio?.copy ? ["-c:a", "copy"] : audio ? ENCODE_AUDIO : []),
      "-t", String(MAX_VIDEO_SECONDS + 1), "-use_editlist", "0", "-movflags", "+faststart", "-f", "mp4", output,
    ],
    { timeout: (video.copy ? 10 : 60) * 60_000 },
  );
}

/** One frame of the finished video as a JPEG (its first second is often black); null when there is none to take. */
async function posterOf(id: string, seconds: number) {
  const path = filePath(id, ".jpg");
  await runMedia("ffmpeg", ["-nostdin", "-v", "error", "-y", "-threads", "2", ...INPUT, "-ss", String(Math.min(1, seconds / 2)), "-i", filePath(id, ".out"), "-frames:v", "1", "-vf", FIT(1440), "-q:v", "4", "-f", "image2", "-update", "1", path], { timeout: 120_000 });
  const image = (await sizeOf(path)) ? withoutMetadata(await readFile(path), "image/jpeg") : null;
  const size = image && imageSize(image, "image/jpeg");
  return size && { image, size };
}

/** Makes the copy and the poster of an uploaded video; answers why it cannot be an ad's instead. */
async function makeCopy(id: string) {
  const probe = await probeVideo(filePath(id, ".src"));
  const problem = videoProblem(probe);
  if (problem) return problem;
  const { seconds, video, audio } = probe as VideoProbe;
  await cleanVideo(filePath(id, ".src"), filePath(id, ".out"), { video, audio });
  const [copy, sizeBytes] = await Promise.all([probeVideo(filePath(id, ".out")), sizeOf(filePath(id, ".out"))]);
  // A damaged file ends where the damage is, and what was promised by its header is not there.
  if (videoProblem(copy) || (copy as VideoProbe).seconds < seconds - 2 || !sizeBytes) return "video_unreadable";
  // The sound of a file near the limit was made anew.
  if (sizeBytes > MAX_VIDEO_BYTES) return "video_too_large";
  const poster = await posterOf(id, seconds);
  return poster ? { seconds: (copy as VideoProbe).seconds, sizeBytes, ...poster } : "video_unreadable";
}

/**
 * Checks one uploaded video and keeps it without metadata, with its poster; or says why it cannot be an ad's, and leaves
 * the file to its member. When the server is at fault it throws, so that the job is tried again; the `last` try ends as
 * `video_failed`, which the member can have checked again.
 */
export async function checkVideo(id: string, last = false): Promise<"ready" | "refused" | "skipped"> {
  const [row] = isId(id) ? await db.select({ createdById: adVideo.createdById }).from(adVideo).where(and(eq(adVideo.id, id), eq(adVideo.status, "checking"))) : [];
  if (!row) return "skipped";
  const removeWork = () => Promise.all(([".out", ".jpg"] as const).map((suffix) => rm(filePath(id, suffix), { force: true })));
  const made = await makeCopy(id).catch(async (error) => {
    if (judgedFile(error)) return "video_unreadable";
    if (last) {
      console.error(`ad-videos: one failed (${toolFailure(error) ?? "unknown"})`);
      return "video_failed";
    }
    await removeWork();
    throw error;
  });
  if (typeof made === "string") {
    const [refused] = await db.update(adVideo).set({ status: "refused", error: made }).where(and(eq(adVideo.id, id), eq(adVideo.status, "checking"))).returning({ id: adVideo.id });
    // Cancelled meanwhile: nothing of it stays.
    await (refused ? removeWork() : removeVideoFiles([id]));
    return refused ? "refused" : "skipped";
  }
  await rename(filePath(id, ".out"), filePath(id, ".mp4"));
  const kept = await db.transaction(async (tx) => {
    const [ready] = await tx
      .update(adVideo)
      .set({ status: "ready", durationMs: Math.round(made.seconds * 1000), sizeBytes: made.sizeBytes })
      .where(and(eq(adVideo.id, id), eq(adVideo.status, "checking")))
      .returning({ id: adVideo.id });
    if (ready) await tx.insert(adImage).values({ videoId: id, ...made.size, model: UPLOAD, format: UPLOAD, prompt: "", taskUuid: randomUUID(), status: "done", image: made.image, imageType: "image/jpeg", createdById: row.createdById, doneAt: new Date() });
    return Boolean(ready);
  });
  // Cancelled, or its ad deleted, meanwhile.
  if (!kept) await removeVideoFiles([id]);
  else await Promise.all(([".src", ".jpg"] as const).map((suffix) => rm(filePath(id, suffix), { force: true })));
  return kept ? "ready" : "skipped";
}

/** Videos waiting for the worker (a job lost before it ran is sent again). */
export const pendingVideos = async () => (await db.select({ id: adVideo.id }).from(adVideo).where(eq(adVideo.status, "checking"))).map((r) => r.id);

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;

/** Uploads that got no part for two hours: they hold the team's share with their whole size. One that is whole, because the server failed at its very end, is finished instead. */
async function abandonedUploads(before: Date): Promise<string[]> {
  const started = await db.select({ id: adVideo.id, sizeBytes: adVideo.sizeBytes }).from(adVideo).where(and(eq(adVideo.status, "uploading"), lt(adVideo.createdAt, before)));
  const open: typeof started = [];
  for (const row of started) {
    if (((await sizeOf(filePath(row.id, ".src"))) ?? (await sizeOf(filePath(row.id, ".part")))) === row.sizeBytes) await finishUpload(row.id);
    else open.push(row);
  }
  const last = await Promise.all(open.map(async ({ id }) => (await stat(filePath(id, ".part")).catch(() => null))?.mtimeMs ?? 0));
  return open.filter((_, i) => last[i] < before.getTime()).map(({ id }) => id);
}

/**
 * Worker (hourly, which then queues what waits to be checked): deletes abandoned uploads, and videos of over 7 days that nothing uses: no unfinished publish of the
 * last 7 days waits for them, and no new ad has them picked. An ad that was created and then left alone for 7 days no
 * longer counts as one: it shows Meta's copy, and a next one from its texts starts at the picture. Then files without a
 * row, once they are an hour old. Returns how many videos went.
 */
export async function deleteUnusedVideos(now = new Date()): Promise<number> {
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const week = ago(WEEK);
  const abandoned = await abandonedUploads(ago(2 * HOUR));
  const gone = await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(adVideo)
      .where(
        or(
          and(eq(adVideo.status, "uploading"), inArray(adVideo.id, abandoned)),
          and(
            lt(adVideo.createdAt, week),
            sql`not exists (select 1 from ad_publish p where p.plan->'video'->>'id' = "ad_video"."id"::text and p.state in ('running', 'failed') and p.updated_at > ${week})`,
            sql`not exists (select 1 from ad_brief b where b.flow->>'videoId' = "ad_video"."id"::text and (b.updated_at > ${week}
              or not exists (select 1 from ad_publish p where p.brief_id = b.id and p.plan->'video'->>'id' = "ad_video"."id"::text and p.state = 'created')
              or exists (select 1 from ad_publish p where p.brief_id = b.id and p.state = 'created' and p.updated_at > ${week})))`,
          ),
        ),
      )
      .returning({ id: adVideo.id });
    const ids = deleted.map((r) => r.id);
    // The picture was the video's cover.
    if (ids.length) await tx.update(adBrief).set({ flow: sql`${adBrief.flow} || '{"videoId": null, "imageId": null}'` }).where(inArray(sql`${adBrief.flow}->>'videoId'`, ids));
    return deleted;
  });
  const names = (await readdir(videoDir()).catch(() => [] as string[])).filter((name) => isId(name.split(".")[0]));
  const known = new Set((await db.select({ id: adVideo.id }).from(adVideo)).map((r) => r.id));
  await removeVideoFiles(gone.map((r) => r.id));
  for (const name of names) {
    const path = join(videoDir(), name);
    if (!known.has(name.split(".")[0]) && ((await stat(path).catch(() => null))?.mtimeMs ?? Infinity) < ago(HOUR).getTime()) await rm(path, { force: true });
  }
  return gone.length;
}

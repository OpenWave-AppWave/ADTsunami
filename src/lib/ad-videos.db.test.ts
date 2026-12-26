import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adBrief, adImage, adPublish, adVideo } from "@/db/schema";
import { TEAM_VIDEO_BYTES } from "@/lib/ad-generator/constants";
import { deleteBrief, deleteUnusedPhotos, imageFile, recentPictures } from "@/lib/ad-generator/service";
import { appendVideo, briefVideos, cancelVideo, checkVideo, deleteUnusedVideos, pendingVideos, probeVideo, readyVideo, recentVideos, retryVideo, startVideo, type VideoProbe, videoProblem, videoState } from "@/lib/ad-videos";
import { db } from "@/lib/db";
import { createMember } from "@/lib/team";
import { sampleVideo } from "@/test/media-samples";

// Feature 022, FR-10. Files go to a temporary RECORDINGS_DIR; the videos are 1 to 2 seconds made by ffmpeg.
const dir = mkdtempSync(join(tmpdir(), "own-videos-"));
const kept = join(dir, "ad-videos");
const session = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock("@/lib/session", () => ({ getSession: async () => session.user && { user: session.user } }));
vi.mock("@/lib/jobs", async (original) => ({ ...(await original<object>()), queueVideo: async () => {} }));

const DAY = 86_400_000;
const plenty = async () => 100 * 1024 ** 3;
const body = (bytes: Buffer) => new Blob([new Uint8Array(bytes)]).stream();
const files = (id: string) => (existsSync(kept) ? readdirSync(kept) : []).filter((name) => name.startsWith(id)).map((name) => name.slice(id.length));
let memberId: string;
let other: string;
let phone: Buffer;

const newBrief = async () => (await db.insert(adBrief).values({ name: "Ogrody", brief: { offer: "Nawadnianie", language: "pl" } as never, createdById: memberId }).returning({ id: adBrief.id }))[0].id;
async function upload(bytes: Buffer, briefId: string | null = null) {
  const started = await startVideo(memberId, { briefId, size: bytes.length, type: "video/quicktime" }, plenty);
  if (!started.ok) throw new Error(started.error);
  expect(await appendVideo(started.id, memberId, 0, body(bytes), async () => {}, plenty)).toEqual({ ok: true, received: bytes.length, done: true });
  return started.id;
}
/** A video as the worker leaves it. */
async function ready(briefId: string | null = null) {
  const id = await upload(phone, briefId);
  expect(await checkVideo(id)).toBe("ready");
  return id;
}
const made = (name: string, options: Parameters<typeof sampleVideo>[1]) => readFileSync(sampleVideo(join(dir, name), options));

beforeAll(async () => {
  process.env.RECORDINGS_DIR = dir;
  mkdirSync(kept, { recursive: true });
  const [a, b] = await Promise.all(["Video Tester", "Other Tester"].map((name) => createMember(`video.${randomBytes(4).toString("hex")}@db-test.example`, name, "db-test-password-1234")));
  if (!a.ok || !b.ok) throw new Error("member");
  [memberId, other] = [a.userId, b.userId];
  phone = made("phone.mov", { place: true });
});
beforeEach(async () => {
  await db.delete(adVideo);
  session.user = null;
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await db.delete(adBrief).where(eq(adBrief.createdById, memberId));
  await db.delete(adVideo);
  rmSync(dir, { recursive: true, force: true });
  await db.$client.end();
});

describe("what a video may be", () => {
  it("refuses, with its reason, what Meta or the app cannot use", () => {
    const good: VideoProbe = { seconds: 30, width: 1080, height: 1920, video: { codec: "h264", copy: true }, audio: null };
    const problems = (change: Partial<VideoProbe>) => videoProblem({ ...good, ...change });
    expect(problems({})).toBeNull();
    expect([problems({ seconds: 240.4 }), problems({ seconds: 241 }), problems({ seconds: 0.4 })]).toEqual([null, "video_too_long", "video_too_short"]);
    expect([problems({ width: 120, height: 120 }), problems({ width: 118, height: 200 })]).toEqual([null, "video_too_small"]);
    // Vertical, square, horizontal and the widest link shape; not a phone's full screen or a cinema's.
    expect([[1080, 1920], [1080, 1080], [1920, 1080], [1200, 628]].map(([width, height]) => problems({ width, height }))).toEqual([null, null, null, null]);
    expect([[1080, 2340], [2560, 1080]].map(([width, height]) => problems({ width, height }))).toEqual(["video_shape", "video_shape"]);
    expect([videoProblem(null), videoProblem("no_picture")]).toEqual(["video_type", "video_no_picture"]);
  });
});

describe("from the member's file to an ad's video", () => {
  it("keeps the same picture and sound without the place and the device, with a poster, and says how long it is", async () => {
    for (const secret of ["+52.2297", "secret-phone", "secret-inside"]) expect(phone.toString("latin1")).toContain(secret);
    const id = await upload(phone);
    expect(await videoState(id)).toEqual({ id, status: "checking", error: null, durationMs: null, coverId: null });
    expect(await pendingVideos()).toEqual([id]);
    expect(await checkVideo(id)).toBe("ready");
    expect(files(id)).toEqual([".mp4"]);

    const path = join(kept, `${id}.mp4`);
    const file = readFileSync(path).toString("latin1");
    for (const secret of ["+52.2297", "secret-phone", "secret-inside", "2026-05-01"]) expect(file).not.toContain(secret);
    // Ready to play before it is whole.
    expect(file.indexOf("moov")).toBeLessThan(file.indexOf("mdat"));
    expect(file).not.toContain("elst");
    const frames = (input: string) => execFileSync("ffmpeg", ["-v", "error", "-i", input, "-map", "0:v", "-fps_mode", "passthrough", "-f", "md5", "-"]).toString();
    expect(frames(path)).toBe(frames(join(dir, "phone.mov")));

    const video = await readyVideo(id);
    expect(video?.durationMs).toBeGreaterThan(1800);
    expect(video?.durationMs).toBeLessThan(2300);
    const poster = await imageFile(video?.coverId ?? "");
    expect(poster).toMatchObject({ type: "image/jpeg" });
    expect(poster?.bytes.includes("Lavc")).toBe(false);
    // A poster is no picture to choose by itself.
    expect((await recentPictures()).map((p) => p.id)).not.toContain(video?.coverId);
    expect((await recentVideos()).map((v) => v.id)).toEqual([id]);
    // A job that comes twice does nothing.
    expect(await checkVideo(id)).toBe("skipped");
  });

  it("makes H.264 with AAC of what is not, small enough for an ad, and turns what a phone recorded on its side", async () => {
    const id = await upload(made("old.mov", { codec: "mpeg4", audio: "pcm_s16le" }));
    expect(await checkVideo(id)).toBe("ready");
    expect(await probeVideo(join(kept, `${id}.mp4`))).toMatchObject({ width: 160, height: 160, video: { codec: "h264", copy: true }, audio: { codec: "aac", copy: true } });

    const turned = await upload(made("turned.mov", { size: "320x180", turn: 90 }));
    expect(await probeVideo(join(kept, `${turned}.src`))).toMatchObject({ width: 180, height: 320 });
    expect(await checkVideo(turned)).toBe("ready");
    expect(await probeVideo(join(kept, `${turned}.mp4`))).toMatchObject({ width: 180, height: 320 });
    const [poster] = await db.select({ width: adImage.width, height: adImage.height }).from(adImage).where(eq(adImage.videoId, turned));
    expect(poster).toEqual({ width: 180, height: 320 });
  });

  it("goes by what the file is, never by its name, and leaves a refused one to its member", async () => {
    const cut = phone.subarray(0, Math.floor(phone.length * 0.6));
    const cases: [Buffer, string][] = [
      [Buffer.from("%PDF-1.7 not a video"), "video_type"],
      [readFileSync(sampleVideo(join(dir, "web.webm"), { codec: "libvpx", audio: null })), "video_type"],
      [Buffer.from("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n"), "video_type"],
      [made("sound.mov", { codec: null }), "video_no_picture"],
      [made("tiny.mov", { size: "100x100" }), "video_too_small"],
      [made("wide.mov", { size: "480x160" }), "video_shape"],
      [cut, "video_type"],
    ];
    for (const [bytes, error] of cases) {
      const id = await upload(bytes);
      expect(await checkVideo(id), error).toBe("refused");
      expect(await videoState(id)).toMatchObject({ status: "refused", error });
      expect(files(id)).toEqual([".src"]);
      // It takes the team's room, so anybody finds it and may remove it.
      expect((await recentVideos()).map((v) => v.id)).toEqual([id]);
      expect(await retryVideo(id)).toEqual({ ok: false, error: "not_found" });
      expect(await cancelVideo(id, other)).toEqual({ ok: true });
      expect(files(id)).toEqual([]);
    }
  });

  it("does not blame a good film for the server: it is tried again, then said so, and can be checked later", async () => {
    const tools = join(dir, "tools");
    mkdirSync(tools, { recursive: true });
    for (const [tool, script] of [["ffprobe", "kill -9 $$"], ["ffmpeg", "echo 'x: No space left on device' >&2; exit 228"]]) {
      const id = await upload(phone);
      writeFileSync(join(tools, tool), `#!/bin/sh\n${script}\n`);
      chmodSync(join(tools, tool), 0o755);
      vi.stubEnv("PATH", `${tools}:${process.env.PATH}`);
      await expect(checkVideo(id)).rejects.toThrow();
      expect(await pendingVideos()).toEqual([id]);
      expect(await checkVideo(id, true)).toBe("refused");
      expect(await videoState(id)).toMatchObject({ status: "refused", error: "video_failed" });
      expect(files(id)).toEqual([".src"]);
      vi.unstubAllEnvs();
      rmSync(join(tools, tool));

      const queue = vi.fn(async () => {});
      expect(await retryVideo(id, queue)).toEqual({ ok: true });
      expect(queue).toHaveBeenCalledExactlyOnceWith(id);
      expect(await checkVideo(id)).toBe("ready");
      expect(files(id)).toEqual([".mp4"]);
      await db.delete(adVideo).where(eq(adVideo.id, id));
    }
  });

  it("refuses too much before anything arrives: the file, the team's share, the disk", async () => {
    const start = (change: object = {}, free = plenty) => startVideo(memberId, { briefId: null, size: 1000, type: "video/mp4", ...change }, free);
    expect(await start({ size: 200 * 1024 ** 2 + 1 })).toEqual({ ok: false, error: "video_too_large" });
    expect(await start({ type: "video/webm" })).toEqual({ ok: false, error: "video_type" });
    expect(await start({ briefId: randomUUID() })).toEqual({ ok: false, error: "not_found" });
    // 1 GB stays free, and a video is there twice while it is checked.
    expect(await start({}, async () => 1024 ** 3 + 1999)).toEqual({ ok: false, error: "disk_full" });
    expect(await start({}, async () => 1024 ** 3 + 2000)).toMatchObject({ ok: true });
    await db.insert(adVideo).values({ status: "ready", sizeBytes: TEAM_VIDEO_BYTES - 1999, durationMs: 1000, createdById: other });
    expect(await start()).toEqual({ ok: false, error: "videos_full" });
    // One that was refused is still there, until its member removes it.
    await db.update(adVideo).set({ status: "refused", error: "video_shape", durationMs: null }).where(eq(adVideo.status, "ready"));
    expect(await start()).toEqual({ ok: false, error: "videos_full" });
    await db.delete(adVideo).where(eq(adVideo.createdById, other));
    expect(await start()).toMatchObject({ ok: true });
  });

  it("goes on after a lost part, takes nobody else's, and ends one longer than it said", async () => {
    const started = await startVideo(memberId, { briefId: null, size: 100, type: "" }, plenty);
    if (!started.ok) throw new Error(started.error);
    const part = (offset: number, size: number, who = memberId) => appendVideo(started.id, who, offset, body(Buffer.alloc(size)), async () => {}, plenty);
    expect(await part(0, 60, other)).toEqual({ ok: false, error: "not_found" });
    expect(await part(0, 60)).toEqual({ ok: true, received: 60, done: false });
    expect(await part(0, 60)).toEqual({ ok: false, error: "offset_mismatch" });
    expect(await part(60, 41)).toEqual({ ok: false, error: "too_large" });
    expect(await videoState(started.id)).toBeNull();
    expect(files(started.id)).toEqual([]);
  });

  it("is taken back only by its member and only until it is ready, also while the worker checks it", async () => {
    const id = await upload(phone);
    expect(await cancelVideo(id, other)).toEqual({ ok: false, error: "not_found" });
    expect(await cancelVideo(id, memberId)).toEqual({ ok: true });
    expect(await checkVideo(id)).toBe("skipped");
    expect(files(id)).toEqual([]);

    const late = await upload(phone);
    const checking = checkVideo(late);
    await vi.waitUntil(() => files(late).includes(".out"), { timeout: 10_000, interval: 5 });
    await db.delete(adVideo).where(eq(adVideo.id, late));
    expect(await checking).toBe("skipped");
    expect(files(late)).toEqual([]);
    const done = await ready();
    expect(await cancelVideo(done, memberId)).toEqual({ ok: false, error: "not_found" });
  });
});

describe("how long it stays", () => {
  it("survives the last part and the clean-up finishing it at the same moment", async () => {
    const started = await startVideo(memberId, { briefId: null, size: phone.length, type: "video/quicktime" }, plenty);
    if (!started.ok) throw new Error(started.error);
    const later = new Date(Date.now() + 3 * 3_600_000);
    // The clean-up finishes it after the part was written and before its request does the same.
    const slow = await db.transaction(async (tx) => {
      await tx.select().from(adVideo).where(eq(adVideo.id, started.id)).for("update");
      const last = appendVideo(started.id, memberId, 0, body(phone), async () => {}, plenty);
      await vi.waitUntil(() => files(started.id).includes(".src"), { timeout: 10_000, interval: 5 });
      await tx.update(adVideo).set({ status: "checking" }).where(eq(adVideo.id, started.id));
      return { last };
    });
    expect(await slow.last).toEqual({ ok: true, received: phone.length, done: true });
    expect(await deleteUnusedVideos(later)).toBe(0);
    expect(files(started.id)).toEqual([".src"]);
    expect(await checkVideo(started.id)).toBe("ready");
  });

  it("is finished, not deleted, when the server failed after its last byte", async () => {
    const whole = async (suffix: ".src" | ".part") => {
      const started = await startVideo(memberId, { briefId: null, size: phone.length, type: "video/quicktime" }, plenty);
      if (!started.ok) throw new Error(started.error);
      writeFileSync(join(kept, `${started.id}.part`), phone);
      if (suffix === ".src") renameSync(join(kept, `${started.id}.part`), join(kept, `${started.id}.src`));
      return started.id;
    };
    const ids = [await whole(".src"), await whole(".part")];
    expect(await deleteUnusedVideos(new Date(Date.now() + 3 * 3_600_000))).toBe(0);
    expect((await pendingVideos()).sort()).toEqual(ids.sort());
    for (const id of ids) expect(await checkVideo(id)).toBe("ready");
  });

  it("goes with its new ad, and after 7 days when nothing uses it", async () => {
    const [kept1, drafted] = [await newBrief(), await newBrief()];
    const [mine, picked, unused] = [await ready(kept1), await ready(drafted), await ready()];
    expect((await briefVideos(kept1)).map((v) => v.id)).toEqual([mine]);
    await db.update(adBrief).set({ flow: { videoId: picked } as never }).where(eq(adBrief.id, drafted));
    expect(await deleteBrief(kept1)).toMatchObject({ ok: true });
    expect(files(mine)).toEqual([]);

    // Photos nobody used go by their own rule, which leaves the posters alone.
    await deleteUnusedPhotos(new Date(Date.now() + 8 * DAY));
    expect((await readyVideo(unused))?.id).toBe(unused);
    expect(await deleteUnusedVideos(new Date(Date.now() + 6 * DAY))).toBe(0);
    expect(await deleteUnusedVideos(new Date(Date.now() + 8 * DAY))).toBe(1);
    expect([files(unused), files(picked)]).toEqual([[], [".mp4"]]);
    expect(await db.select({ id: adImage.id }).from(adImage).where(inArray(adImage.videoId, [mine, unused]))).toEqual([]);
  });

  it("goes 7 days after its ad was created and left alone, which loses the pick, and stays while anything is unfinished", async () => {
    const [created, touched, waiting, recent] = [await newBrief(), await newBrief(), await newBrief(), await newBrief()];
    const videos = new Map<string, string>();
    const publish = (briefId: string, state: "created" | "failed", updatedAt: Date) =>
      db.insert(adPublish).values({ id: randomUUID(), briefId, source: "native", adAccountId: "1001", connectionId: randomUUID(), plan: { video: { id: videos.get(briefId), durationMs: 1000 } } as never, state, createdById: memberId, updatedAt });
    const [now, old] = [new Date(Date.now() + 8 * DAY), new Date()];
    const late = new Date(now.getTime() - DAY);
    for (const id of [created, touched, waiting, recent]) {
      videos.set(id, await ready(id));
      const flow = { videoId: videos.get(id), imageId: (await readyVideo(videos.get(id) as string))?.coverId, accountId: "1001" };
      await db.update(adBrief).set({ flow: flow as never, updatedAt: id === touched ? late : old }).where(eq(adBrief.id, id));
      await publish(id, "created", id === recent ? late : old);
    }
    await publish(waiting, "failed", late);
    expect(await deleteUnusedVideos(now)).toBe(1);
    expect([created, touched, waiting, recent].map((id) => files(videos.get(id) as string).length)).toEqual([0, 1, 1, 1]);
    const flows = await db.select({ id: adBrief.id, flow: adBrief.flow }).from(adBrief).where(inArray(adBrief.id, [created, touched]));
    // Only the pick goes: the rest of the ad stays as it was.
    expect(flows.find((b) => b.id === created)?.flow).toEqual({ videoId: null, imageId: null, accountId: "1001" });
    expect(flows.find((b) => b.id === touched)?.flow).toMatchObject({ videoId: videos.get(touched) });
  });

  it("an upload without a new part goes after two hours and frees the team's share, and a file without a row after an hour", async () => {
    const open = await startVideo(memberId, { briefId: null, size: 100, type: "" }, plenty);
    if (!open.ok) throw new Error(open.error);
    const [old, fresh] = [randomUUID(), randomUUID()].map((id) => join(kept, `${id}.mp4`));
    for (const path of [old, fresh, join(dir, "call.ogg")]) writeFileSync(path, "x");
    utimesSync(old, new Date(Date.now() - 2 * 3_600_000), new Date(Date.now() - 2 * 3_600_000));
    expect(await deleteUnusedVideos()).toBe(0);
    expect([existsSync(old), existsSync(fresh), existsSync(join(dir, "call.ogg"))]).toEqual([false, true, true]);
    const hours = (n: number) => new Date(Date.now() + n * 3_600_000);
    expect(await deleteUnusedVideos(hours(1.9))).toBe(0);
    // Opened long ago, with a part that came just now: a slow line.
    const part = join(kept, `${open.id}.part`);
    utimesSync(part, hours(2), hours(2));
    expect(await deleteUnusedVideos(hours(3))).toBe(0);
    await db.insert(adVideo).values({ status: "ready", sizeBytes: TEAM_VIDEO_BYTES - 100, durationMs: 1000, createdById: other });
    const next = () => startVideo(memberId, { briefId: null, size: 100, type: "" }, plenty);
    expect(await next()).toEqual({ ok: false, error: "videos_full" });
    expect(await deleteUnusedVideos(hours(4.1))).toBe(1);
    expect(files(open.id)).toEqual([]);
    expect(await next()).toMatchObject({ ok: true });
  });
});

describe("the routes", () => {
  const origin = "https://ads.example";
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const from = (path: string, init: RequestInit = {}, headers: Record<string, string> = { origin }) => new Request(`${origin}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) } });

  it("take an upload only from a member of this site, and show the video only to members, in ranges", async () => {
    vi.stubEnv("BETTER_AUTH_URL", origin);
    const [opening, parts, media, status] = await Promise.all([import("@/app/api/uploads/videos/route"), import("@/app/api/uploads/videos/[id]/route"), import("@/app/api/generator/videos/[id]/route"), import("@/app/api/generator/videos/[id]/status/route")]);
    const open = (init = {}, headers?: Record<string, string>) => opening.POST(from(`/api/uploads/videos?size=${phone.length}&type=video/quicktime`, { method: "POST", ...init }, headers));
    const id = await ready();
    const show = (range?: string, headers: Record<string, string> = {}) => media.GET(from(`/api/generator/videos/${id}`, { headers: { ...headers, ...(range && { range }) } }, {}), params(id));

    expect([await open(), await show(), await status.GET(from("/"), params(id)), await parts.PUT(from("/?offset=0", { method: "PUT" }), params(id)), await parts.DELETE(from("/", { method: "DELETE" }), params(id))].map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
    session.user = { id: memberId };
    expect([(await open({}, { origin: "https://evil.example" })).status, (await open({}, {})).status, (await show(undefined, { "sec-fetch-site": "cross-site" })).status]).toEqual([401, 401, 401]);

    const size = statSync(join(kept, `${id}.mp4`)).size;
    const whole = await show();
    expect([whole.status, whole.headers.get("content-type"), whole.headers.get("content-length"), whole.headers.get("cache-control")]).toEqual([200, "video/mp4", String(size), "private, no-store"]);
    const bytes = Buffer.from(await whole.arrayBuffer());
    const part = await show("bytes=10-19");
    expect([part.status, part.headers.get("content-range")]).toEqual([206, `bytes 10-19/${size}`]);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(bytes.subarray(10, 20));
    expect((await show(`bytes=${size}-`)).status).toBe(416);
    expect((await media.GET(from("/", {}, {}), params("../../etc/passwd"))).status).toBe(404);
    expect(await (await status.GET(from("/", {}, {}), params(id))).json()).toMatchObject({ id, status: "ready", coverId: expect.any(String) });

    const opened = await (await open()).json();
    expect(opened).toMatchObject({ ok: true, chunkBytes: 16 * 1024 ** 2 });
    expect((await media.GET(from("/", {}, {}), params(opened.id))).status).toBe(404);
    const cancelled = await parts.DELETE(from("/", { method: "DELETE" }), params(opened.id));
    expect(await cancelled.json()).toEqual({ ok: true });
    expect((await opening.POST(from("/api/uploads/videos?size=-1&type=", { method: "POST" }))).status).toBe(400);
    expect((await opening.POST(from(`/api/uploads/videos?size=${300 * 1024 ** 2}&type=`, { method: "POST" }))).status).toBe(413);
    const limited = [];
    for (let i = 0; i < 20; i++) limited.push((await opening.POST(from("/api/uploads/videos?size=1&type=video/webm", { method: "POST" }))).status);
    expect(limited.at(-1)).toBe(429);
  });
});

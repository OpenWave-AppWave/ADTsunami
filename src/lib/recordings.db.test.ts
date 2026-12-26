import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { signedIn } from "@/test/signed-in";
import { accountEvent, appSetting, lead, leadEvent, leadRecording } from "@/db/schema";
import { db } from "@/lib/db";
import { eraseLead } from "@/lib/leads";
import type { OpenRouterOutcome } from "@/lib/openrouter";
import { createMember } from "@/lib/team";
import {
  appendChunk,
  deleteRecording,
  listRecordings,
  openRouterStatus,
  pendingRecordings,
  processRecording,
  removeOpenRouterKey,
  removeOrphans,
  retryRecording,
  saveOpenRouterKey,
  setOpenRouterModels,
  startUpload,
  sweepRecordings,
  testOpenRouterKey,
} from "./recordings";

// Lets a test do something at the moment a file is about to be renamed or created.
const before = vi.hoisted(() => ({ rename: null as ((from: string) => Promise<void>) | null, writeFile: null as (() => Promise<void>) | null }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    rename: async (from: string, to: string) => (await before.rename?.(from), fs.rename(from, to)),
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => (await before.writeFile?.(), fs.writeFile(...args)),
  };
});

// These tests own the lead_recording table and the `openrouter` setting; stop the compose worker first (it would
// transcribe the recordings made here). Files go to a temporary RECORDINGS_DIR; the audio is a 2 s sine made by ffmpeg.
const tag = randomBytes(4).toString("hex");
const KEY = "sk-or-v1-db-test-key-0001";
const dir = mkdtempSync(join(tmpdir(), "recordings-"));
const sine = join(dir, "sine.ogg");
let memberId: string;
let leadId: string;

const goodKey = vi.fn(async (): Promise<OpenRouterOutcome<{ limit: number | null; usage: number }>> => ({ ok: true, value: { limit: 10, usage: 0.5 } }));
const plenty = async () => 100 * 1024 ** 3;
const body = (bytes: Buffer) => new Blob([new Uint8Array(bytes)]).stream();
const twoSpeakers = vi.fn(async () => ({
  ok: true as const,
  value: {
    text: "Dzień dobry. Dzień dobry, słucham.",
    segments: [
      { speaker: 1, start: 0, end: 1, text: "Dzień dobry." },
      { speaker: 2, start: 1, end: 2, text: "Dzień dobry, słucham." },
    ],
  },
}));
const summary = vi.fn(async () => ({ ok: true as const, value: { summary: "Rozmowa testowa.", agreements: ["Spotkanie w piątek"], nextSteps: ["Wysłać ofertę"] } }));

/** Uploads `bytes` in one part; answers the recording id. */
async function upload(bytes: Buffer, queue = vi.fn(async () => {})) {
  const started = await startUpload({ leadId, memberId, fileName: "rozmowa\u202e.ogg", size: bytes.length, type: "audio/ogg" }, plenty);
  if (!started.ok) throw new Error(started.error);
  const done = await appendChunk(started.id, memberId, 0, body(bytes), queue, plenty);
  return { id: started.id, done, queue };
}

const files = (id: string) => ["", ".ogg", ".part"].filter((s) => existsSync(join(dir, `${id}${s}`)));

beforeAll(async () => {
  process.env.RECORDINGS_DIR = dir;
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-ac", "1", "-c:a", "libopus", "-b:a", "16k", sine]);
  const member = await createMember(`recordings.${tag}@db-test.example`, "Recording Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
});

afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await db.delete(appSetting).where(eq(appSetting.name, "openrouter"));
  const [row] = await db.insert(lead).values({ metaLeadId: `rec-${tag}-${randomBytes(4).toString("hex")}`, source: "native", organic: true, createdTime: new Date(), fullName: "Jan Test", intakeAt: new Date() }).returning({ id: lead.id });
  leadId = row.id;
  await saveOpenRouterKey(KEY, await signedIn(memberId), goodKey);
});

afterAll(async () => {
  await db.delete(lead).where(like(lead.metaLeadId, `rec-${tag}-%`));
  await db.delete(appSetting).where(eq(appSetting.name, "openrouter"));
  rmSync(dir, { recursive: true, force: true });
  await db.$client.end();
});

describe("OpenRouter setting", () => {
  it("saves the key encrypted after OpenRouter accepts it, changes models, tests and removes it, each with an account event", async () => {
    const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "openrouter"));
    expect(row.value).not.toContain(KEY);
    expect(await openRouterStatus()).toMatchObject({ last4: "0001", sttModel: "elevenlabs/scribe-v2", llmModel: "google/gemini-3.8-flash" });

    expect(await saveOpenRouterKey("sk-or-v1-refused-0002", await signedIn(memberId), async () => ({ ok: false, error: { code: "openrouter_key_refused" } }))).toEqual({ ok: false, error: "openrouter_key_refused" });
    expect(await setOpenRouterModels("Not A Model", "x", memberId)).toEqual({ ok: false, error: "invalid_model" });
    expect(await setOpenRouterModels("openai/whisper-1", "anthropic/claude-haiku-4.5:beta", memberId)).toEqual({ ok: true });
    // A new key keeps the chosen models.
    await saveOpenRouterKey("sk-or-v1-db-test-key-0003", await signedIn(memberId), goodKey);
    expect(await openRouterStatus()).toMatchObject({ last4: "0003", sttModel: "openai/whisper-1", llmModel: "anthropic/claude-haiku-4.5:beta" });

    const seen = vi.fn(goodKey);
    expect(await testOpenRouterKey(seen)).toEqual({ ok: true, limit: 10, usage: 0.5 });
    expect(seen).toHaveBeenCalledWith("sk-or-v1-db-test-key-0003");
    expect(await removeOpenRouterKey(memberId)).toEqual({ ok: true });
    expect(await openRouterStatus()).toBeNull();
    expect(await testOpenRouterKey(seen)).toEqual({ ok: false, error: "openrouter_not_configured" });

    const events = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, memberId));
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["openrouter_key_saved", "openrouter_models_set", "openrouter_key_removed"]));
    expect(events.every((e) => !e.detail?.includes("db-test-key"))).toBe(true);
  });
});

describe("recording lifecycle", () => {
  it("uploads, transcribes with speakers and summarises a real audio file", async () => {
    const { id, done, queue } = await upload(readFileSync(sine));
    expect(done).toEqual({ ok: true, received: readFileSync(sine).length, done: true });
    expect(queue).toHaveBeenCalledWith(id);
    expect(files(id)).toEqual([""]);

    expect(await processRecording(id, { transcribe: twoSpeakers, summarize: summary })).toBe("done");
    expect(twoSpeakers).toHaveBeenCalledWith(KEY, "elevenlabs/scribe-v2", expect.any(String), expect.any(Function));
    expect(summary).toHaveBeenCalledWith(KEY, "google/gemini-3.8-flash", "Speaker 1: Dzień dobry.\nSpeaker 2: Dzień dobry, słucham.", "pl");
    const [r] = await listRecordings(leadId);
    expect(r).toMatchObject({ id, status: "done", mime: "audio/ogg", fileName: "rozmowa.ogg", error: null, summary: { agreements: ["Spotkanie w piątek"] }, createdBy: "Recording Tester" });
    expect(r.durationMs).toBeGreaterThan(1500);
    expect(r.segments?.map((s) => s.speaker)).toEqual([1, 2]);
    expect(files(id)).toEqual([""]);
    const history = await db.select({ toValue: leadEvent.toValue }).from(leadEvent).where(and(eq(leadEvent.leadId, leadId), eq(leadEvent.type, "recording")));
    expect(history.map((h) => h.toValue)).toEqual(["uploaded", "transcribed"]);

    expect(await deleteRecording(id)).toEqual({ ok: true });
    expect(files(id)).toEqual([]);
    expect(await listRecordings(leadId)).toEqual([]);
  });

  it("keeps the transcript when the summary fails, and summarises again on retry without transcribing again", async () => {
    const { id } = await upload(readFileSync(sine));
    expect(await processRecording(id, { transcribe: twoSpeakers, summarize: async () => ({ ok: false, error: { code: "openrouter_unavailable" } }) })).toBe("done");
    expect((await listRecordings(leadId))[0]).toMatchObject({ status: "done", summary: null, error: "openrouter_unavailable", transcript: "Dzień dobry. Dzień dobry, słucham." });
    const queue = vi.fn(async () => {});
    expect(await retryRecording(id, queue)).toEqual({ ok: true });
    expect(queue).toHaveBeenCalledWith(id);
    const transcribeAgain = vi.fn(async () => ({ ok: false as const, error: { code: "should_not_run" } }));
    expect(await processRecording(id, { transcribe: transcribeAgain, summarize: summary })).toBe("done");
    expect(transcribeAgain).not.toHaveBeenCalled();
    expect((await listRecordings(leadId))[0]).toMatchObject({ status: "done", error: null, summary: { summary: "Rozmowa testowa." } });
  });

  it("fails passing errors with a retry, and final ones (too long, not media) without", async () => {
    const { id } = await upload(readFileSync(sine));
    expect(await processRecording(id, { transcribe: async () => ({ ok: false, error: { code: "openrouter_unavailable" } }) })).toBe("failed");
    expect((await listRecordings(leadId))[0]).toMatchObject({ status: "failed", error: "openrouter_unavailable", transcript: null });
    expect(await retryRecording(id, async () => {})).toEqual({ ok: true });

    expect(await processRecording(id, { probe: async () => ({ durationMs: 3 * 3_600_000, audio: true, video: false }) })).toBe("failed");
    expect((await listRecordings(leadId))[0]).toMatchObject({ status: "failed", error: "too_long" });
    expect(await retryRecording(id, async () => {})).toEqual({ ok: false, error: "not_retryable" });
    const history = await db.select({ toValue: leadEvent.toValue, fromValue: leadEvent.fromValue }).from(leadEvent).where(and(eq(leadEvent.leadId, leadId), eq(leadEvent.toValue, "failed")));
    expect(history.map((h) => h.fromValue)).toEqual(["openrouter_unavailable", "too_long"]);

    // Looks like Ogg, is not: ffprobe refuses it, and only a member deletes the file.
    const fake = await upload(Buffer.concat([Buffer.from("OggS"), randomBytes(2000)]));
    expect(await processRecording(fake.id)).toBe("failed");
    expect((await listRecordings(leadId))[0]).toMatchObject({ id: fake.id, status: "failed", error: "not_media", kept: true });
    expect(files(fake.id)).toEqual([""]);
    expect(await retryRecording(fake.id, async () => {})).toEqual({ ok: false, error: "not_retryable" });
    expect(await deleteRecording(fake.id)).toEqual({ ok: true });
    expect(files(fake.id)).toEqual([]);
  });

  it("keeps a good recording for another try when the server kills ffprobe or has no room for ffmpeg", async () => {
    const { id } = await upload(readFileSync(sine));
    const tools = join(dir, "tools");
    mkdirSync(tools, { recursive: true });
    for (const [tool, script] of [["ffprobe", "kill -9 $$"], ["ffmpeg", "echo 'x: No space left on device' >&2; exit 228"]]) {
      writeFileSync(join(tools, tool), `#!/bin/sh\n${script}\n`);
      chmodSync(join(tools, tool), 0o755);
      vi.stubEnv("PATH", `${tools}:${process.env.PATH}`);
      expect(await processRecording(id, { transcribe: twoSpeakers, summarize: summary })).toBe("failed");
      expect((await listRecordings(leadId))[0]).toMatchObject({ status: "failed", error: "transcode_failed", kept: true });
      expect(files(id)).toEqual([""]);
      expect(await retryRecording(id, async () => {})).toEqual({ ok: true });
      vi.unstubAllEnvs();
      rmSync(join(tools, tool));
    }
    expect(await processRecording(id, { transcribe: twoSpeakers, summarize: summary })).toBe("done");
  });

  it("refuses an upload without a key, and files that are no media or grow past their size, deleting them", async () => {
    await removeOpenRouterKey(memberId);
    expect(await startUpload({ leadId, memberId, fileName: "a.mp3", size: 10, type: "audio/mpeg" }, plenty)).toEqual({ ok: false, error: "openrouter_not_configured" });
    await saveOpenRouterKey(KEY, await signedIn(memberId), goodKey);
    expect(await startUpload({ leadId, memberId, fileName: "a.mp3", size: 10, type: "audio/mpeg" }, async () => 1024 ** 3)).toEqual({ ok: false, error: "disk_full" });
    // Uploads still open count with what they have not sent yet.
    await db.delete(leadRecording).where(eq(leadRecording.status, "uploading"));
    const open = await startUpload({ leadId, memberId, fileName: "open.ogg", size: 500, type: "" }, plenty);
    if (!open.ok) throw new Error(open.error);
    expect(await startUpload({ leadId, memberId, fileName: "a.mp3", size: 10, type: "audio/mpeg" }, async () => 1024 ** 3 + 509)).toEqual({ ok: false, error: "disk_full" });
    expect(await startUpload({ leadId, memberId, fileName: "a.mp3", size: 10, type: "audio/mpeg" }, async () => 1024 ** 3 + 510)).toMatchObject({ ok: true });
    await deleteRecording(open.id);

    const pdf = await upload(Buffer.from("%PDF-1.7 not audio"));
    expect(pdf.done).toEqual({ ok: false, error: "not_media" });
    expect(pdf.queue).not.toHaveBeenCalled();
    expect(files(pdf.id)).toEqual([]);

    const started = await startUpload({ leadId, memberId, fileName: "b.ogg", size: 100, type: "" }, plenty);
    if (!started.ok) throw new Error(started.error);
    const queue = async () => {};
    expect(await appendChunk(started.id, "someone-else", 0, body(Buffer.alloc(10)), queue, plenty)).toEqual({ ok: false, error: "not_found" });
    expect(await appendChunk(started.id, memberId, 0, body(Buffer.from("OggS".padEnd(60, "x"))), queue, plenty)).toEqual({ ok: true, received: 60, done: false });
    expect(await appendChunk(started.id, memberId, 0, body(Buffer.alloc(10)), queue, plenty)).toEqual({ ok: false, error: "offset_mismatch" });
    // The volume filled up since the upload started: the part is refused before it is read, the upload can go on later.
    expect(await appendChunk(started.id, memberId, 60, body(Buffer.alloc(40)), queue, async () => 1024 ** 3 + 39)).toEqual({ ok: false, error: "disk_full" });
    expect(await appendChunk(started.id, memberId, 60, body(Buffer.alloc(41)), queue, plenty)).toEqual({ ok: false, error: "too_large" });
    expect(files(started.id)).toEqual([]);
    expect(await db.select().from(leadRecording).where(eq(leadRecording.id, started.id))).toEqual([]);
  });

  it("erasing the lead deletes its recordings and their files", async () => {
    const { id } = await upload(readFileSync(sine));
    await processRecording(id, { transcribe: twoSpeakers, summarize: summary });
    expect(files(id)).toEqual([""]);
    expect(await eraseLead(leadId, memberId)).toEqual({ ok: true });
    expect(await listRecordings(leadId)).toEqual([]);
    expect(files(id)).toEqual([]);
  });

  describe("a file written while the lead is erased goes at once", () => {
    const erase = async () => expect(await eraseLead(leadId, memberId)).toEqual({ ok: true });
    const start = async (size: number) => {
      const started = await startUpload({ leadId, memberId, fileName: "e.ogg", size, type: "audio/ogg" }, plenty);
      if (!started.ok) throw new Error(started.error);
      return started.id;
    };
    afterEach(() => Object.assign(before, { rename: null, writeFile: null }));

    it("as an upload starts", async () => {
      const all = () => readdirSync(dir).sort();
      const had = all();
      before.writeFile = erase;
      expect(await startUpload({ leadId, memberId, fileName: "e.ogg", size: 100, type: "audio/ogg" }, plenty)).toEqual({ ok: false, error: "erased" });
      expect(all()).toEqual(had);
    });

    it("as a part arrives", async () => {
      const id = await start(100);
      // `freeBytes` is asked right before the part's file is opened, which creates it anew.
      expect(await appendChunk(id, memberId, 0, body(Buffer.from("OggS".padEnd(60, "x"))), async () => {}, async () => (await erase(), plenty()))).toEqual({ ok: false, error: "not_found" });
      expect(files(id)).toEqual([]);
    });

    it("as the last part gives the file its name", async () => {
      const bytes = readFileSync(sine);
      const id = await start(bytes.length);
      // The erasure looked for the named file before the renaming, and for the part after it.
      before.rename = async (from) => {
        await erase();
        writeFileSync(from, bytes);
      };
      const queue = vi.fn(async () => {});
      expect(await appendChunk(id, memberId, 0, body(bytes), queue, plenty)).toEqual({ ok: false, error: "not_found" });
      expect(queue).not.toHaveBeenCalled();
      expect(files(id)).toEqual([]);
    });

    it("as ffmpeg makes the copy, which is not sent any more", async () => {
      const { id } = await upload(readFileSync(sine));
      const transcribe = vi.fn(async () => ({ ok: false as const, error: { code: "openrouter_unavailable" } }));
      const transcode = async (_input: string, output: string) => {
        await erase();
        writeFileSync(output, "OggS");
      };
      expect(await processRecording(id, { transcode, transcribe, summarize: summary })).toBe("skipped");
      expect(transcribe).not.toHaveBeenCalled();
      expect(files(id)).toEqual([]);
    });

    it("as a refused transcription would be sent once more", async () => {
      const { id } = await upload(readFileSync(sine));
      const again: boolean[] = [];
      const transcribe = async (_key: string, _model: string, _audio: string, stillWanted: () => Promise<boolean>) => {
        again.push(await stillWanted());
        await erase();
        again.push(await stillWanted());
        return { ok: false as const, error: { code: "openrouter_refused" } };
      };
      expect(await processRecording(id, { transcribe, summarize: summary })).toBe("failed");
      expect(again).toEqual([true, false]);
      expect(files(id)).toEqual([]);
    });

    it("or within minutes when the server stopped right after the writing; what has a recording stays, and so do older files until the daily sweep", async () => {
      const [gone, older] = [randomUUID(), randomUUID()];
      for (const name of [`${gone}.part`, `${gone}.ogg`, gone, older]) writeFileSync(join(dir, name), "x");
      const old = new Date(Date.now() - 2 * 3_600_000);
      utimesSync(join(dir, older), old, old);
      const open = await start(100);
      const kept = await upload(readFileSync(sine));
      expect(await removeOrphans(Date.now() - 3_600_000)).toBe(3);
      expect([files(gone), files(open), files(kept.id), files(older)]).toEqual([[], [".part"], [""], [""]]);
    });
  });

  it("waits for an erasure under way instead of getting in its way", async () => {
    const bytes = readFileSync(sine);
    const refused = async () => ({ ok: false as const, error: { code: "openrouter_unavailable" } });
    const started = await startUpload({ leadId, memberId, fileName: "h.ogg", size: bytes.length, type: "audio/ogg" }, plenty);
    if (!started.ok) throw new Error(started.error);
    const steps = [
      { id: started.id, run: () => appendChunk(started.id, memberId, 0, body(bytes), async () => {}, plenty), says: { ok: false, error: "not_found" } },
      ...(await Promise.all([{ transcribe: twoSpeakers, says: "skipped" }, { transcribe: refused, says: "failed" }].map(async ({ transcribe, says }) => {
        const { id } = await upload(bytes);
        return { id, run: () => processRecording(id, { transcribe, summarize: summary }), says };
      }))),
    ];
    const said: unknown[] = [];
    for (const { id, run } of steps) {
      let running: Promise<unknown> | undefined;
      // As `eraseLead` does: the lead first, then its recordings.
      await db.transaction(async (tx) => {
        await tx.select({ id: lead.id }).from(lead).where(eq(lead.id, leadId)).for("update");
        running = run().catch((error) => error.cause?.code);
        await vi.waitFor(async () => expect((await db.execute(sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows).toHaveLength(1), { timeout: 5000 });
        await tx.delete(leadRecording).where(eq(leadRecording.id, id));
      });
      said.push(await running);
    }
    expect(said).toEqual(steps.map((s) => s.says));
  });

  it("deletes the file also when its id comes in capitals", async () => {
    const { id } = await upload(readFileSync(sine));
    expect(await deleteRecording(id.toUpperCase())).toEqual({ ok: true });
    expect(files(id)).toEqual([]);
  });

  describe("cleaning a volume whose recordings the database does not know", () => {
    /** Adds this many recordings that have no row and that have one to `volume`, then says how many of each are left after `clean`. */
    const left = async (unknown: number, known: number, clean: () => Promise<unknown>, volume = mkdtempSync(join(dir, "volume-"))) => {
      vi.stubEnv("RECORDINGS_DIR", volume);
      const rows = known ? await db.insert(leadRecording).values(Array.from({ length: known }, () => ({ leadId, fileName: "g.ogg", mime: "audio/ogg", sizeBytes: 1, status: "done" as const }))).returning({ id: leadRecording.id }) : [];
      for (const id of rows.map((r) => r.id)) writeFileSync(join(volume, id), "x");
      // With all its files, one recording counts once.
      for (let n = 0; n < unknown; n++) {
        const id = randomUUID();
        for (const suffix of ["", ".ogg", ".part"]) writeFileSync(join(volume, `${id}${suffix}`), "x");
      }
      await clean();
      const ids = new Set(readdirSync(volume).map((name) => name.slice(0, 36)));
      const stayed = rows.filter((r) => ids.has(r.id)).length;
      return [ids.size - stayed, stayed];
    };
    const lastHour = () => removeOrphans(Date.now() - 3_600_000);
    const kept = (n: number) => [`recordings-sweep: recordings without a row kept: ${n} (is the database restored?)`];
    let logged: MockInstance<typeof console.error>;
    beforeEach(() => void (logged = vi.spyOn(console, "error").mockImplementation(() => {})));
    afterEach(() => logged.mockRestore());

    it("cleans up as many as 20 as always, also when they are all there is", async () => {
      expect(await left(20, 5, () => sweepRecordings())).toEqual([0, 5]);
      expect(await left(20, 0, () => sweepRecordings())).toEqual([0, 0]);
      expect(await left(20, 0, lastHour)).toEqual([0, 0]);
      expect(logged).not.toHaveBeenCalled();
    });

    it("keeps 21, and says once a day how many", async () => {
      expect(await left(21, 0, () => sweepRecordings())).toEqual([21, 0]);
      expect(logged.mock.calls).toEqual([kept(21)]);
      // Copied back without their times, every file looks new to the job of every 5 minutes.
      expect(await left(21, 0, lastHour)).toEqual([21, 0]);
      expect(logged).toHaveBeenCalledTimes(1);
    });

    it("keeps those made after the backup that was restored, however many it knows", async () => {
      for (const clean of [() => sweepRecordings(), lastHour]) expect(await left(21, 300, clean)).toEqual([21, 300]);
    });

    it("keeps every one on a database without a lead, night after night", async () => {
      await db.delete(lead);
      const volume = mkdtempSync(join(dir, "volume-"));
      for (const n of [1, 2, 3]) {
        expect(await left(8, 0, () => sweepRecordings(), volume)).toEqual([8 * n, 0]);
        expect(await left(0, 0, lastHour, volume)).toEqual([8 * n, 0]);
      }
      expect(logged.mock.calls).toEqual([kept(8), kept(16), kept(24)]);
    });
  });

  it("two requests that finish the same upload keep its file", async () => {
    const bytes = readFileSync(sine);
    const started = await startUpload({ leadId, memberId, fileName: "f.ogg", size: bytes.length, type: "audio/ogg" }, plenty);
    if (!started.ok) throw new Error(started.error);
    // The sweep finished it at the same moment.
    before.rename = async () => void (await db.update(leadRecording).set({ status: "uploaded" }).where(eq(leadRecording.id, started.id)));
    expect(await appendChunk(started.id, memberId, 0, body(bytes), async () => {}, plenty)).toEqual({ ok: false, error: "not_found" });
    before.rename = null;
    expect(files(started.id)).toEqual([""]);
  });

  it("the sweep finishes an upload whose file is whole, because the server failed at its very end", async () => {
    const bytes = readFileSync(sine);
    const ids = [];
    for (const suffix of ["", ".part"]) {
      const started = await startUpload({ leadId, memberId, fileName: "d.ogg", size: bytes.length, type: "audio/ogg" }, plenty);
      if (!started.ok) throw new Error(started.error);
      rmSync(join(dir, `${started.id}.part`));
      writeFileSync(join(dir, `${started.id}${suffix}`), bytes);
      ids.push(started.id);
    }
    await db.update(leadRecording).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(inArray(leadRecording.id, ids));
    await sweepRecordings();
    expect((await listRecordings(leadId)).map((r) => [r.status, r.mime])).toEqual([["uploaded", "audio/ogg"], ["uploaded", "audio/ogg"]]);
    expect(await pendingRecordings()).toEqual(expect.arrayContaining(ids));
    for (const id of ids) expect(await processRecording(id, { transcribe: twoSpeakers, summarize: summary })).toBe("done");
  });

  it("the sweep removes files without a recording and day-old unfinished uploads, and keeps the rest", async () => {
    const kept = await upload(readFileSync(sine));
    const orphan = "0b7e4d4c-9a8e-4c1f-8e3a-6f1d2c3b4a5e";
    for (const name of [orphan, `${orphan}.ogg`, "notes.txt"]) writeFileSync(join(dir, name), "x");
    const old = new Date(Date.now() - 2 * 3_600_000);
    for (const name of [orphan, `${orphan}.ogg`, "notes.txt"]) utimesSync(join(dir, name), old, old);
    utimesSync(join(dir, kept.id), old, old);
    // Audio left from before it was deleted with the transcript; one that is still transcribed keeps it.
    const done = await upload(readFileSync(sine));
    await db.update(leadRecording).set({ status: "done", transcript: "Dzień dobry." }).where(eq(leadRecording.id, done.id));
    for (const id of [kept.id, done.id]) writeFileSync(join(dir, `${id}.ogg`), "x");
    const started = await startUpload({ leadId, memberId, fileName: "c.ogg", size: 100, type: "" }, plenty);
    if (!started.ok) throw new Error(started.error);
    await db.update(leadRecording).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(leadRecording.id, started.id));

    const swept = await sweepRecordings();
    expect(swept.orphans).toBeGreaterThanOrEqual(2);
    expect(swept.abandoned).toBeGreaterThanOrEqual(1);
    expect(files(orphan)).toEqual([]);
    expect([files(kept.id), files(done.id)]).toEqual([["", ".ogg"], [""]]);
    expect(files(started.id)).toEqual([]);
    expect(existsSync(join(dir, "notes.txt"))).toBe(true);
    expect(await db.select({ id: leadRecording.id }).from(leadRecording).where(inArray(leadRecording.id, [kept.id, started.id]))).toEqual([{ id: kept.id }]);
  });
});

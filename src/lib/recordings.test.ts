import { describe, expect, it } from "vitest";
import { hasRoom } from "./media-files";
import { MAX_BYTES, sniffMedia, startUpload } from "./recordings";

const bytes = (...parts: (string | number[])[]) => Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))));

describe("sniffMedia", () => {
  it("names audio and video containers by their first bytes, never by what the browser said", () => {
    expect(sniffMedia(bytes([0, 0, 0, 0x20], "ftypisom"), true)).toBe("video/mp4");
    expect(sniffMedia(bytes([0, 0, 0, 0x20], "ftypM4A "), false)).toBe("audio/mp4");
    expect(sniffMedia(bytes("OggS", [0, 2]), false)).toBe("audio/ogg");
    expect(sniffMedia(bytes([0x1a, 0x45, 0xdf, 0xa3]), true)).toBe("video/webm");
    expect(sniffMedia(bytes("RIFF", [0, 0, 0, 0], "WAVE"), true)).toBe("audio/wav");
    expect(sniffMedia(bytes("ID3", [4, 0]), false)).toBe("audio/mpeg");
    expect(sniffMedia(bytes([0xff, 0xfb, 0x90]), false)).toBe("audio/mpeg");
    expect(sniffMedia(bytes([0xff, 0xf1, 0x50]), false)).toBe("audio/aac");
  });

  it("refuses anything that is no audio or video", () => {
    for (const head of [bytes("%PDF-1.7"), bytes("<html>"), bytes([0x89], "PNG"), bytes("PK", [3, 4]), bytes("MZ"), Buffer.alloc(0)]) expect(sniffMedia(head, false)).toBeNull();
  });
});

describe("hasRoom", () => {
  it("keeps 1 GB free after the incoming bytes and what open uploads still have to send", () => {
    const GB = 1024 ** 3;
    expect(hasRoom(2 * GB, GB)).toBe(true);
    expect(hasRoom(2 * GB, GB + 1)).toBe(false);
    expect(hasRoom(3 * GB, GB, GB)).toBe(true);
    expect(hasRoom(3 * GB, GB, GB + 1)).toBe(false);
    expect(hasRoom(GB - 1, 0)).toBe(false);
  });
});

describe("startUpload size guard", () => {
  it("refuses files over 1 GB, empty files and other types before touching the database or the disk", async () => {
    const input = { leadId: "6f0c4a2e-1b7d-4c35-9a51-2f7e8d9c0b1a", memberId: "m", fileName: "call.mp3", type: "audio/mpeg" };
    const noDisk = async () => {
      throw new Error("disk read");
    };
    expect(await startUpload({ ...input, size: MAX_BYTES + 1 }, noDisk)).toEqual({ ok: false, error: "too_large" });
    expect(await startUpload({ ...input, size: 0 }, noDisk)).toEqual({ ok: false, error: "invalid" });
    expect(await startUpload({ ...input, size: 10, type: "application/pdf" }, noDisk)).toEqual({ ok: false, error: "not_media" });
  });
});

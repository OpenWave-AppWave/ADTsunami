import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { sampleJpeg, samplePng, sampleWebp } from "@/test/media-samples";
import { smallPicture } from "./small-picture";

// Needs no database, but ffmpeg, which only the runner of these tests has.

/** A grey PNG that says it is this large; `rows`: how many of its rows are really there. */
function png(width: number, height: number, rows = height): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * rows))), chunk("IEND", Buffer.alloc(0))]);
}

/** Width and height from a JPEG's frame header. */
function sizeOf(jpeg: Buffer) {
  const at = jpeg.findIndex((byte, i) => byte === 0xff && (jpeg[i + 1] === 0xc0 || jpeg[i + 1] === 0xc2));
  return [jpeg.readUInt16BE(at + 7), jpeg.readUInt16BE(at + 5)];
}

describe("smallPicture", () => {
  it.each([[1080, 1080], [1200, 628], [100, 400], [30_000, 2]])("makes a square of 240 px of %i × %i", async (width, height) => {
    expect(sizeOf((await smallPicture(png(width, height))) as Buffer)).toEqual([240, 240]);
  });

  it.each(["jpg", "gif", "png"])("makes one of an ordinary %s as well", async (type) => {
    const made = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x200:duration=1:rate=1", "-frames:v", "1", "-metadata", "comment=words", "-f", type === "gif" ? "gif" : "image2pipe", ...(type === "gif" ? [] : ["-c:v", type === "png" ? "png" : "mjpeg"]), "-"]);
    expect(sizeOf((await smallPicture(made)) as Buffer)).toEqual([240, 240]);
  });

  it("gives ffmpeg a picture without its metadata, or not at all", async () => {
    const dir = mkdtempSync(join(tmpdir(), "picture-tools-"));
    // A tool that hands back what it was given.
    writeFileSync(join(dir, "ffmpeg"), '#!/bin/sh\nwhile [ "$1" != -i ]; do shift; done\ngiven=$2\nfor last; do :; done\ncp "$given" "$last"\n');
    chmodSync(join(dir, "ffmpeg"), 0o755);
    vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
    try {
      for (const file of [sampleJpeg(), samplePng(), sampleWebp()]) {
        const given = await smallPicture(file);
        expect([file.includes("secret-gps"), given?.includes("secret-gps")]).toEqual([true, false]);
      }
      // Cut off before its end: it cannot be cleaned, and a list shows it as it is.
      expect(await smallPicture(sampleJpeg().subarray(0, -2))).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses what is no picture, and one that claims a size nobody needs", async () => {
    expect(await smallPicture(Buffer.from("no picture"))).toBeNull();
    // A GIF of 1 × 1 that ends before its first frame.
    expect(await smallPicture(Buffer.concat([Buffer.from("GIF89a"), Buffer.from([1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255, 0x3b])]))).toBeNull();
    expect(await smallPicture(png(16_000, 16_000, 1))).toBeNull();
  });
});

import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { only, runMedia } from "@/lib/media-files";

/** Pixels of a side: 40 px in a list on a dense screen, 2 cm in print at 300 dots an inch. */
const SIDE = 240;

/** A picture as a small square JPEG, cut like `object-cover`; null when ffmpeg cannot read it. */
export async function smallPicture(bytes: Uint8Array): Promise<Buffer | null> {
  const [source, small] = ["src", "jpg"].map((end) => join(tmpdir(), `picture-${randomUUID()}.${end}`));
  try {
    await writeFile(/* turbopackIgnore: true */ source, bytes);
    const scale = `scale=w='max(${SIDE},iw*${SIDE}/min(iw,ih))':h='max(${SIDE},ih*${SIDE}/min(iw,ih))',crop=${SIDE}:${SIDE}`;
    await runMedia("ffmpeg", ["-nostdin", "-v", "error", "-y", "-threads", "1", ...only("png_pipe,jpeg_pipe,webp_pipe,gif"), "-i", source, "-frames:v", "1", "-vf", scale, "-map_metadata", "-1", "-q:v", "3", "-pix_fmt", "yuvj420p", "-f", "image2", "-update", "1", small], { timeout: 20_000 });
    return await readFile(/* turbopackIgnore: true */ small);
  } catch {
    return null;
  } finally {
    await Promise.all([rm(source, { force: true }), rm(small, { force: true })]);
  }
}

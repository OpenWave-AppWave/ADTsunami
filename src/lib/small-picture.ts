import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sniffImage, withoutMetadata } from "@/lib/image-metadata";
import { judgedFile, only, runMedia } from "@/lib/media-files";

/** Pixels of a side: 40 px in a list on a dense screen, 2 cm in print at 300 dots an inch. */
const SIDE = 240;
/** More than any ad's picture has: a small file can claim a size that takes a gigabyte to open. */
const MAX_PIXELS = "40000000";

/**
 * A picture as a small square JPEG, cut like `object-cover`; null when ffmpeg cannot read it, finds
 * no picture in it, or should not read it: a PNG, JPEG or WEBP goes to it only without its metadata. Throws when the server let it down (`judgedFile`).
 */
export async function smallPicture(bytes: Uint8Array): Promise<Buffer | null> {
  const picture = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = sniffImage(picture);
  // The rest can only be a GIF, whose metadata ffmpeg does not read into anything.
  const clean = type ? withoutMetadata(picture, type) : picture;
  if (!clean) return null;
  const [source, small] = ["src", "jpg"].map((end) => join(tmpdir(), `picture-${randomUUID()}.${end}`));
  try {
    await writeFile(/* turbopackIgnore: true */ source, clean);
    // Cut first: the other way round a picture of 30000 × 2 pixels would grow to 3.6 million × 240.
    const scale = `crop='min(iw,ih)':'min(iw,ih)',scale=${SIDE}:${SIDE}`;
    await runMedia("ffmpeg", ["-nostdin", "-v", "error", "-y", "-threads", "1", ...only(type ? "png_pipe,jpeg_pipe,webp_pipe" : "gif"), "-max_pixels", MAX_PIXELS, "-i", source, "-frames:v", "1", "-vf", scale, "-map_metadata", "-1", "-q:v", "3", "-pix_fmt", "yuvj420p", "-f", "image2", "-update", "1", small], { timeout: 20_000 });
    // A file without a frame is no error for ffmpeg: it just writes nothing.
    return await readFile(/* turbopackIgnore: true */ small).catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? null : Promise.reject(error)));
  } catch (error) {
    if (judgedFile(error)) return null;
    throw error;
  } finally {
    await Promise.all([rm(source, { force: true }), rm(small, { force: true })]);
  }
}

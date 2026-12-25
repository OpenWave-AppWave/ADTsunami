import { inflateSync } from "node:zlib";
import { imageSize, sniffImage, withoutMetadata } from "@/lib/image-metadata";

/** What one picture may weigh and measure; the logo is held to less when it is stored (`report-brand.ts`). */
const MAX_BYTES = 2_000_000;
const MAX_PIXELS = 5_000_000;
/** Pictures of one report together: the file is sent by email. */
export const MAX_ALL_BYTES = 8_000_000;

// Adam7: where each pass of an interlaced PNG starts and how far its pixels are apart.
const PASSES = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Whether every row of a cleaned PNG is there and can be unpacked: one that is cut or damaged would end the whole PDF. */
function completePng(b: Buffer, width: number, height: number) {
  const [depth, colour, interlaced] = [b[24], b[25], b[28]];
  const bits = depth * (CHANNELS[colour] ?? 0);
  const parts: Buffer[] = [];
  let palette = false;
  for (let i = 8; i < b.length; i += 12 + b.readUInt32BE(i)) {
    const type = b.toString("latin1", i + 4, i + 8);
    if (type === "IDAT") parts.push(b.subarray(i + 8, i + 8 + b.readUInt32BE(i)));
    palette ||= type === "PLTE";
  }
  if (!bits || ![1, 2, 4, 8, 16].includes(depth) || (colour === 3 && !palette)) return false;
  const passes = (interlaced ? PASSES : [[0, 0, 1, 1]])
    .map(([x, y, dx, dy]) => ({ columns: Math.ceil((width - x) / dx), rows: Math.ceil((height - y) / dy) }))
    .filter((pass) => pass.columns > 0 && pass.rows > 0)
    .map((pass) => ({ rows: pass.rows, bytes: 1 + Math.ceil((pass.columns * bits) / 8) }));
  const size = passes.reduce((sum, pass) => sum + pass.rows * pass.bytes, 0);
  let data;
  try {
    data = inflateSync(Buffer.concat(parts), { maxOutputLength: size });
  } catch {
    return false;
  }
  if (data.length !== size) return false;
  let at = 0;
  for (const pass of passes) for (let row = 0; row < pass.rows; row++, at += pass.bytes) if (data[at] > 4) return false;
  return true;
}

/**
 * Whether the tables of a cleaned JPEG fill their segments exactly. The library reads whole ones whatever the length says, and
 * after a cut one it loses the picture or the whole PDF; ffmpeg lets such a file pass.
 */
function wholeTables(b: Buffer) {
  for (let i = 2; i + 4 <= b.length && b[i] === 0xff && b[i + 1] !== 0xda; ) {
    const [marker, end] = [b[i + 1], i + 2 + b.readUInt16BE(i + 2)];
    let at = i + 4;
    if (marker === 0xdb) {
      // Tables of 16 bits are allowed, but the library cannot read them and leaves the picture out.
      for (; at < end; at += 65) if (b[at] >> 4) return false;
    }
    if (marker === 0xc4) while (at < end) at += 17 + (at + 17 <= end ? b.subarray(at + 1, at + 17).reduce((all, n) => all + n, 0) : 0);
    if (marker !== 0xdb && marker !== 0xc4) at = end;
    if (at !== end) return false;
    i = end;
  }
  return true;
}

/** A picture the PDF can hold, or null: the bytes decide, so a WEBP, an SVG or a broken file is never drawn. */
export function drawable(bytes: Uint8Array | null): { data: Buffer; format: "png" | "jpg" } | null {
  if (!bytes || bytes.length > MAX_BYTES) return null;
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = sniffImage(file);
  if (type !== "image/png" && type !== "image/jpeg") return null;
  const data = withoutMetadata(file, type);
  const size = data && imageSize(data, type);
  if (!size || !size.width || !size.height || size.width * size.height > MAX_PIXELS) return null;
  if (type === "image/png" ? !completePng(data, size.width, size.height) : !wholeTables(data)) return null;
  return { data, format: type === "image/png" ? "png" : "jpg" };
}

/**
 * Uploaded images lose their metadata before they are stored or sent to an AI provider: EXIF can carry GPS positions
 * and camera serials. The JPEG and PNG rules are the same as the Ocean suite's other apps.
 */

export type UploadImageType = "image/png" | "image/jpeg" | "image/webp";

/** The image type by its first bytes: PNG, JPEG or WEBP, else null. */
export function sniffImage(bytes: Buffer): UploadImageType | null {
  if (bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** Where a scan's image data ends: the next marker that is not a stuffed FF00, a restart or a fill byte. */
function endOfScan(b: Buffer, from: number) {
  for (let i = from; i + 1 < b.length; i++) if (b[i] === 0xff && b[i + 1] !== 0 && b[i + 1] !== 0xff && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7)) return i;
  return -1;
}

const startsWith = (b: Buffer, at: number, text: string) => b.toString("latin1", at, at + text.length) === text;

/**
 * Copies the JPEG without EXIF/XMP (APP1), other application segments, comments and anything after the end of
 * the image (phone trailers, motion-photo videos); keeps JFIF, ICC profiles and the Adobe colour marker.
 */
function cleanJpeg(b: Buffer): Buffer | null {
  const out = [b.subarray(0, 2)];
  let frame = false;
  let scanned = false;
  let i = 2;
  while (i + 2 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    // End of image: nothing after it is kept.
    if (marker === 0xd9) return scanned ? Buffer.concat([...out, b.subarray(i, i + 2)]) : null;
    if (i + 4 > b.length) return null;
    const length = b.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > b.length) return null;
    // Start of frame (not DHT, JPG or DAC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 7) frame = true;
    // Start of scan: its image data follows. A progressive JPEG has several, with further segments between them.
    if (marker === 0xda) {
      const end = endOfScan(b, i + 2 + length);
      if (!frame || end < 0) return null;
      out.push(b.subarray(i, end));
      scanned = true;
      i = end;
      continue;
    }
    const keep =
      marker >= 0xe0 && marker <= 0xef
        ? (marker === 0xe0 && startsWith(b, i + 4, "JFIF")) || (marker === 0xe2 && startsWith(b, i + 4, "ICC_PROFILE\0")) || (marker === 0xee && startsWith(b, i + 4, "Adobe"))
        : marker !== 0xfe;
    if (keep) out.push(b.subarray(i, i + 2 + length));
    i += 2 + length;
  }
  return null;
}

// Image data and how to show it (including animation); text, EXIF, time and unknown chunks go.
const PNG_KEEP = ["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "pHYs", "bKGD", "acTL", "fcTL", "fdAT"];

/** Copies the PNG with only the chunks it needs to be shown. */
function cleanPng(b: Buffer): Buffer | null {
  if (b.length < 33 || b.toString("latin1", 12, 16) !== "IHDR") return null;
  const out = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const end = i + 12 + b.readUInt32BE(i);
    if (end > b.length) return null;
    const type = b.toString("latin1", i + 4, i + 8);
    if (PNG_KEEP.includes(type)) out.push(b.subarray(i, end));
    if (type === "IEND") return Buffer.concat(out);
    i = end;
  }
  return null;
}

// Image data, alpha, animation and the colour profile; EXIF, XMP and unknown chunks go.
const WEBP_KEEP = ["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"];
const WEBP_IMAGE = ["VP8 ", "VP8L", "ANMF"];
// VP8X flag bits that announce EXIF (0x08) and XMP (0x04) chunks.
const VP8X_METADATA_FLAGS = 0x0c;

/** Copies the WEBP with only the chunks it needs to be shown; anything after the RIFF container goes too. */
function cleanWebp(b: Buffer): Buffer | null {
  if (b.length < 20 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WEBP") return null;
  const end = 8 + b.readUInt32LE(4);
  if (end > b.length) return null;
  const out = [Buffer.from("RIFF\0\0\0\0WEBP", "latin1")];
  let image = false;
  let i = 12;
  while (i + 8 <= end) {
    const type = b.toString("latin1", i, i + 4);
    const size = b.readUInt32LE(i + 4);
    if (i + 8 + size > end) return null;
    // Chunks are padded to an even length; the last pad byte may be missing.
    const next = Math.min(i + 8 + size + (size & 1), end);
    if (WEBP_KEEP.includes(type)) {
      const chunk = Buffer.from(b.subarray(i, next));
      if (type === "VP8X" && size >= 1) chunk[8] &= ~VP8X_METADATA_FLAGS;
      out.push(chunk);
      image ||= WEBP_IMAGE.includes(type);
    }
    i = next;
  }
  if (i !== end || !image) return null;
  const data = Buffer.concat(out);
  data.writeUInt32LE(data.length - 8, 4);
  return data;
}

/** Width and height of a PNG or JPEG that `withoutMetadata` accepted; null when it does not say. */
export function imageSize(b: Buffer, type: "image/png" | "image/jpeg"): { width: number; height: number } | null {
  if (type === "image/png") return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  for (let i = 2; i + 9 <= b.length; i += 2 + b.readUInt16BE(i + 2)) {
    if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(b[i + 1])) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
  }
  return null;
}

/** The image without its metadata, or null when the bytes are not a well-formed file of that type. */
export function withoutMetadata(bytes: Buffer, type: UploadImageType): Buffer | null {
  return type === "image/png" ? cleanPng(bytes) : type === "image/jpeg" ? cleanJpeg(bytes) : cleanWebp(bytes);
}

/** Tiny, structurally valid image files with metadata that uploads must strip (tests only). */

const chunk = (type: string, data: Buffer) => {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4, "latin1");
  data.copy(b, 8);
  return b;
};

/** A PNG with a tEXt chunk naming a secret place. */
export function samplePng(width = 2, height = 1) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("tEXt", Buffer.from("Location\0secret-gps")),
    chunk("caBX", Buffer.from("secret-c2pa")),
    chunk("IDAT", Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x00])),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const segment = (marker: number, data: Buffer) => {
  const b = Buffer.alloc(4 + data.length);
  b.writeUInt16BE(0xff00 | marker, 0);
  b.writeUInt16BE(data.length + 2, 2);
  data.copy(b, 4);
  return b;
};


/** A JPEG with an EXIF segment and a comment, both holding a secret. */
export function sampleJpeg(width = 3, height = 2) {
  const sof = Buffer.alloc(15);
  sof[0] = 8;
  sof.writeUInt16BE(height, 1);
  sof.writeUInt16BE(width, 3);
  sof[5] = 3;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")),
    segment(0xe1, Buffer.from("Exif\0\0secret-gps", "latin1")),
    segment(0xfe, Buffer.from("secret-comment")),
    segment(0xc0, sof),
    segment(0xda, Buffer.alloc(10)),
    Buffer.from([0x12, 0x34, 0xff, 0xd9]),
  ]);
}

const riffChunk = (type: string, data: Buffer) => {
  const b = Buffer.alloc(8 + data.length + (data.length & 1));
  b.write(type, 0, "latin1");
  b.writeUInt32LE(data.length, 4);
  data.copy(b, 8);
  return b;
};

/** An extended WEBP that announces and carries EXIF and XMP chunks, both holding a secret. */
export function sampleWebp() {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x0c;
  const body = Buffer.concat([
    Buffer.from("WEBP"),
    riffChunk("VP8X", vp8x),
    riffChunk("VP8L", Buffer.from([0x2f, 0, 0, 0, 0x10, 0x07])),
    riffChunk("EXIF", Buffer.from("Exif\0\0secret-gps", "latin1")),
    riffChunk("XMP ", Buffer.from("<x:xmpmeta>secret-xmp</x:xmpmeta>")),
  ]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

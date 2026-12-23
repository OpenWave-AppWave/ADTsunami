import { describe, expect, it } from "vitest";
import { sampleJpeg, samplePng, sampleWebp } from "@/test/media-samples";
import { imageSize, withoutMetadata } from "./image-metadata";

const hasAny = (data: Buffer | null, secrets: string[]) => secrets.some((s) => data?.includes(s));

describe("imageSize", () => {
  it("reads width and height in that order from both types, and nothing from a broken file", () => {
    expect(imageSize(samplePng(640, 480), "image/png")).toEqual({ width: 640, height: 480 });
    expect(imageSize(sampleJpeg(1200, 628), "image/jpeg")).toEqual({ width: 1200, height: 628 });
    expect(imageSize(sampleJpeg().subarray(0, 30), "image/jpeg")).toBeNull();
  });
});

describe("withoutMetadata", () => {
  it("strips PNG text and provenance chunks and keeps the image", () => {
    const png = withoutMetadata(samplePng(640, 480), "image/png");
    expect(hasAny(png, ["secret-gps", "secret-c2pa"])).toBe(false);
    expect(png?.includes("IHDR") && png.includes("IDAT") && png.includes("IEND")).toBe(true);
  });

  it("strips JPEG EXIF, comments and trailers and keeps JFIF", () => {
    const jpeg = withoutMetadata(Buffer.concat([sampleJpeg(), Buffer.from("secret-trailer")]), "image/jpeg");
    expect(hasAny(jpeg, ["secret-gps", "secret-comment", "secret-trailer"])).toBe(false);
    expect(jpeg?.includes("JFIF") && jpeg.subarray(-2).equals(Buffer.from([0xff, 0xd9]))).toBe(true);
  });

  it("strips metadata between the scans of a progressive JPEG and keeps every scan", () => {
    const segment = (marker: number, text: string) => Buffer.concat([Buffer.from([0xff, marker, 0, text.length + 2]), Buffer.from(text, "latin1")]);
    const file = sampleJpeg();
    // A stuffed FF00 and a restart marker are image data; the second scan comes after its own Huffman table.
    const first = Buffer.concat([file.subarray(0, -2), Buffer.from([0xff, 0x00, 0x56, 0xff, 0xd3, 0x57])]);
    const second = Buffer.concat([segment(0xda, "scan-two-x"), Buffer.from([0x78, 0x9a])]);
    const jpeg = withoutMetadata(Buffer.concat([first, segment(0xe1, "Exif\0\0secret-gps"), segment(0xfe, "secret-comment"), segment(0xc4, "huffman"), second, Buffer.from([0xff, 0xd9])]), "image/jpeg");
    expect(hasAny(jpeg, ["secret-gps", "secret-comment"])).toBe(false);
    expect(jpeg?.includes(Buffer.concat([Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd3, 0x57]), segment(0xc4, "huffman"), second, Buffer.from([0xff, 0xd9])]))).toBe(true);
    expect(withoutMetadata(Buffer.concat([first, second]), "image/jpeg")).toBeNull();
  });

  it("strips WEBP EXIF and XMP chunks, clears their flags and keeps a valid container", () => {
    const webp = withoutMetadata(Buffer.concat([sampleWebp(), Buffer.from("secret-trailer")]), "image/webp");
    expect(webp).not.toBeNull();
    expect(hasAny(webp, ["secret-gps", "secret-xmp", "secret-trailer", "EXIF", "XMP "])).toBe(false);
    expect(webp!.readUInt32LE(4)).toBe(webp!.length - 8);
    expect(webp!.toString("latin1", 12, 16)).toBe("VP8X");
    expect(webp![20] & 0x0c).toBe(0);
    expect(webp!.includes("VP8L")).toBe(true);
  });

  it("refuses broken or mislabelled files", () => {
    expect(withoutMetadata(samplePng().subarray(0, 40), "image/png")).toBeNull();
    expect(withoutMetadata(sampleJpeg().subarray(0, 30), "image/jpeg")).toBeNull();
    expect(withoutMetadata(sampleWebp().subarray(0, 30), "image/webp")).toBeNull();
    expect(withoutMetadata(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]), "image/webp")).toBeNull();
    expect(withoutMetadata(samplePng(), "image/jpeg")).toBeNull();
  });
});

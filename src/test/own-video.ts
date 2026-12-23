import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adImage, adVideo } from "@/db/schema";
import { db } from "@/lib/db";
import { sampleJpeg } from "@/test/media-samples";

/** A member's own video as the worker leaves it (`checkVideo`), with `bytes` in place of a real film. */
export async function storeVideo(memberId: string, briefId: string | null, bytes = "0123456789") {
  process.env.RECORDINGS_DIR ??= mkdtempSync(join(tmpdir(), "own-video-"));
  mkdirSync(join(process.env.RECORDINGS_DIR, "ad-videos"), { recursive: true });
  const [{ id }] = await db.insert(adVideo).values({ briefId, status: "ready", sizeBytes: bytes.length, durationMs: 12_000, createdById: memberId }).returning({ id: adVideo.id });
  writeFileSync(join(process.env.RECORDINGS_DIR, "ad-videos", `${id}.mp4`), bytes);
  const [{ coverId }] = await db
    .insert(adImage)
    .values({ videoId: id, width: 1080, height: 1920, model: "upload", format: "upload", prompt: "", taskUuid: randomUUID(), status: "done", image: sampleJpeg(1080, 1920), imageType: "image/jpeg", createdById: memberId, doneAt: new Date() })
    .returning({ coverId: adImage.id });
  return { id, coverId };
}

/** A stubbed request's body as text; a form with files as the fields of a plain one. */
export async function sentText(body: RequestInit["body"]): Promise<string> {
  if (body instanceof Blob) return body.text();
  if (!(body instanceof FormData)) return String(body ?? "");
  const fields = await Promise.all([...body].map(async ([key, value]) => [key, typeof value === "string" ? value : await value.text()]));
  return new URLSearchParams(fields).toString();
}

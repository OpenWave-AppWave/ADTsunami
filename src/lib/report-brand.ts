import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, appSetting, user } from "@/db/schema";
import { db } from "@/lib/db";
import { imageSize, sniffImage, withoutMetadata } from "@/lib/image-metadata";
import { writeSetting } from "@/lib/lead-alerts";
import { only, runMedia } from "@/lib/media-files";
import { MAX_LOGO, MAX_LOGO_SIDE, MIN_LOGO_SIDE } from "@/lib/report/limits";
import { drawable } from "@/lib/report/picture";
import type { Result, Tx } from "@/lib/team";

/** The team's look in PDF reports (feature 028): one logo and one colour, which any member may change. */

const NAME = "report_brand";
const stored = z.object({
  color: z.string().nullable(),
  logo: z.object({ type: z.enum(["image/png", "image/jpeg"]), data: z.string(), width: z.number(), height: z.number() }).nullable(),
});
type Stored = z.infer<typeof stored>;
const NOTHING: Stored = { color: null, logo: null };

/** The colour, the logo with its bytes, and who changed them last. */
export async function reportBrand() {
  const [row] = await db
    .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(eq(appSetting.name, NAME));
  const { color, logo } = row ? stored.parse(JSON.parse(row.value)) : NOTHING;
  return { color, logo: logo && { ...logo, data: Buffer.from(logo.data, "base64") }, updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null };
}

/** Changes one half and keeps the other, also when two members save at once. */
async function change(tx: Tx, memberId: string, next: Partial<Stored>) {
  await tx.insert(appSetting).values({ name: NAME, value: JSON.stringify(NOTHING) }).onConflictDoNothing();
  const [row] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, NAME)).for("update");
  const before = stored.parse(JSON.parse(row.value));
  await writeSetting(tx, NAME, { ...before, ...next } satisfies Stored, memberId);
  return before;
}

/** Whether a JPEG can be read to its last row; a damaged one would be missing from every report. */
async function readable(image: Buffer): Promise<boolean> {
  const dir = await mkdtemp(join(tmpdir(), "logo-"));
  try {
    const file = join(dir, "logo");
    await writeFile(file, image);
    await runMedia("ffmpeg", ["-nostdin", "-v", "error", "-xerror", "-err_detect", "explode", "-threads", "1", ...only("jpeg_pipe"), "-i", file, "-frames:v", "1", "-f", "null", "-"], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Stores a logo without its metadata; the bytes decide its type, and only one a report can draw is taken. */
export async function saveReportLogo(memberId: string, upload: Buffer): Promise<Result> {
  if (upload.length > MAX_LOGO) return { ok: false, error: "logo_too_large" };
  const type = sniffImage(upload);
  if (type !== "image/png" && type !== "image/jpeg") return { ok: false, error: "logo_invalid" };
  const image = withoutMetadata(upload, type);
  const size = image && imageSize(image, type);
  if (!size) return { ok: false, error: "logo_invalid" };
  if (Math.max(size.width, size.height) > MAX_LOGO_SIDE) return { ok: false, error: "logo_too_large" };
  if (Math.max(size.width, size.height) < MIN_LOGO_SIDE) return { ok: false, error: "logo_too_small" };
  if (!drawable(image) || (type === "image/jpeg" && !(await readable(image)))) return { ok: false, error: "logo_invalid" };
  await db.transaction(async (tx) => {
    await change(tx, memberId, { logo: { type, data: image.toString("base64"), ...size } });
    await tx.insert(accountEvent).values({ type: "report_logo_saved", actorId: memberId, detail: `${size.width} × ${size.height}` });
  });
  return { ok: true };
}

export async function removeReportLogo(memberId: string): Promise<Result> {
  return db.transaction(async (tx) => {
    const before = await change(tx, memberId, { logo: null });
    if (before.logo) await tx.insert(accountEvent).values({ type: "report_logo_removed", actorId: memberId });
    return { ok: true };
  });
}

/** `#rrggbb`, or null for the colour reports have by themselves. */
export async function setReportColor(memberId: string, color: string | null): Promise<Result> {
  await db.transaction(async (tx) => {
    await change(tx, memberId, { color });
    await tx.insert(accountEvent).values({ type: "report_color_set", actorId: memberId, detail: color });
  });
  return { ok: true };
}

"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { FORMATS, type Format, IMAGE_MODELS } from "@/lib/ad-generator/constants";
import { briefSchema } from "@/lib/ad-generator/schema";
import {
  createBrief,
  deleteBrief,
  generateCopy,
  saveEditedCopy,
  setReferenceCopy,
  setWinnerReference,
  startImages,
  updateBrief,
} from "@/lib/ad-generator/service";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";

const id = z.uuid();
const invalid = { ok: false, error: "invalid" } as const;
const briefInput = briefSchema.extend({ name: z.string().trim().min(1).max(200) });
export type BriefInput = z.input<typeof briefInput>;

const refresh = () => revalidatePath("/generator", "layout");

/** A new brief; `referenceAdId` starts it with a winner ad as the reference (the winners page hand-off). */
export async function createBriefAction(input: BriefInput, referenceAdId?: string) {
  const { user } = await requireMember();
  const parsed = z.object({ input: briefInput, referenceAdId: z.string().regex(/^\d{1,32}$/).optional() }).safeParse({ input, referenceAdId });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(createBrief(parsed.data.input, user.id, parsed.data.referenceAdId ?? null));
  if (result.ok) refresh();
  return result;
}

export async function updateBriefAction(briefId: string, input: BriefInput) {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, input: briefInput }).safeParse({ briefId, input });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(updateBrief(parsed.data.briefId, parsed.data.input, user.id));
  if (result.ok) refresh();
  return result;
}

export async function deleteBriefAction(briefId: string) {
  await requireMember();
  const parsed = id.safeParse(briefId);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(deleteBrief(parsed.data));
  if (result.ok) refresh();
  return result;
}

/** A known ad as the brief's reference, or none (also clears an uploaded image). */
export async function setWinnerReferenceAction(briefId: string, adId: string | null) {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, adId: z.string().min(1).max(100).nullable() }).safeParse({ briefId, adId });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(setWinnerReference(parsed.data.briefId, parsed.data.adId, user.id));
  if (result.ok) refresh();
  return result;
}

export async function setReferenceCopyAction(briefId: string, text: string) {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, text: z.string().trim().max(5000) }).safeParse({ briefId, text });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(setReferenceCopy(parsed.data.briefId, parsed.data.text || null, user.id));
  if (result.ok) refresh();
  return result;
}

/** One copy package from the brief through Runware (up to a minute); stored as a new version. */
export async function generateCopyAction(briefId: string, focus?: string) {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, focus: z.string().trim().max(500).optional() }).safeParse({ briefId, focus });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(generateCopy(parsed.data.briefId, user.id, parsed.data.focus || undefined));
  refresh();
  return result;
}

/** Edited texts become a new version (validated and length-limited by the service). */
export async function saveEditedCopyAction(versionId: string, pkg: unknown) {
  const { user } = await requireMember();
  const parsed = id.safeParse(versionId);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(saveEditedCopy(parsed.data, pkg, user.id));
  if (result.ok) refresh();
  return result;
}

const imagesInput = z.object({
  versionId: id,
  adIndex: z.number().int().min(0).max(4),
  modelId: z.enum(IMAGE_MODELS.map((m) => m.id) as [string, ...string[]]),
  format: z.enum(Object.keys(FORMATS) as [Format, ...Format[]]),
  count: z.number().int().min(1).max(4),
});

/** Queues 1–4 images for one ad of a version at Runware; they arrive later (polled through `/status`). */
export async function startImagesAction(versionId: string, adIndex: number, modelId: string, format: string, count: number) {
  const { user } = await requireMember();
  const parsed = imagesInput.safeParse({ versionId, adIndex, modelId, format, count });
  if (!parsed.success) return invalid;
  const { data } = parsed;
  const result = await withoutQueryValues(startImages(data.versionId, data.adIndex, data.modelId, data.format, data.count, user.id));
  refresh();
  return result;
}

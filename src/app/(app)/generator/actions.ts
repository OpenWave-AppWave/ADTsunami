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
import { PREVIEW_FORMATS } from "@/lib/ad-preview";
import { continuePublish, deleteCreated, previewPublish, publishPreview, publishTargets, startPublish } from "@/lib/ad-publish";
import { type PreviewInput, previewInput, type PublishInput, publishInput } from "@/lib/ad-publish-plan";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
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

// ---- Publishing to Meta (feature 015): reads through `runLong`, creates only after the member confirmed the preview

const adAccountId = z.string().regex(/^\d{1,32}$/);

/** The Pages (with Instagram and forms) and lead campaigns of an ad account, read live (30 per minute per member). */
export async function publishTargetsAction(accountId: string) {
  const { user } = await requireMember();
  const parsed = adAccountId.safeParse(accountId);
  if (!parsed.success) return invalid;
  if (!allow(`publish-read:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(publishTargets(parsed.data));
}

/** Meta's preview of the ad before it exists (a read; 30 per minute per member). */
export async function publishPreviewAction(input: PreviewInput, format: string) {
  const { user } = await requireMember();
  const parsed = z.object({ input: previewInput, format: z.enum(PREVIEW_FORMATS) }).safeParse({ input, format });
  if (!parsed.success) return invalid;
  if (!allow(`publish-read:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(publishPreview(parsed.data.input, parsed.data.format));
}

/** The summary the confirmation shows, checked and recorded on the server (nothing is created; 30 per minute per member). */
export async function publishSummaryAction(input: PublishInput) {
  const { user } = await requireMember();
  const parsed = publishInput.safeParse(input);
  if (!parsed.success) return invalid;
  if (!allow(`publish-read:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(previewPublish(user.id, parsed.data));
}

/** Creates the confirmed ad in Meta, paused (10 publishes per member per hour); answers the publish to show. */
export async function publishAction(input: PublishInput) {
  const { user } = await requireMember();
  const parsed = publishInput.safeParse(input);
  if (!parsed.success) return invalid;
  if (!allow(`publish:${user.id}`, 10, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(startPublish(user.id, parsed.data));
  revalidatePath("/", "layout");
  return result;
}

/** "Spróbuj dalej": continues a publish after its last finished step. */
export async function continuePublishAction(publishId: string) {
  const { user } = await requireMember();
  const parsed = id.safeParse(publishId);
  if (!parsed.success) return invalid;
  if (!allow(`publish-again:${user.id}`, 20, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(continuePublish(user.id, parsed.data));
  revalidatePath("/", "layout");
  return result;
}

/** "Usuń utworzone": deletes what a publish created while it is all still paused. */
export async function deletePublishedAction(publishId: string) {
  const { user } = await requireMember();
  const parsed = id.safeParse(publishId);
  if (!parsed.success) return invalid;
  if (!allow(`publish-again:${user.id}`, 20, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(deleteCreated(user.id, parsed.data));
  revalidatePath("/", "layout");
  return result;
}

"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { choosePicture, chooseText, chooseVideo, createAd, metaPreview, orderPictures, pictureOrder, placeChoice, readJoin, savePlace, takeAdPicture, textChoice, writeTexts } from "@/lib/ad-generator/flow";
import { type BriefInput, briefInput, deleteBrief, duplicateBrief, saveBrief } from "@/lib/ad-generator/service";
import { type Goal, GOALS } from "@/lib/ad-goals";
import { PREVIEW_FORMATS } from "@/lib/ad-preview";
import { continuePublish, deleteCreated, type RunOptions } from "@/lib/ad-publish";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";

// A new ad (feature 024): one action per step, each keeping its choice; what waits for a provider goes through `runLong`.

const id = z.uuid();
const invalid = { ok: false, error: "invalid" } as const;
const refresh = () => revalidatePath("/generator", "layout");

/** The first step: a new ad without `briefId`. */
export async function saveBriefAction(briefId: string | null, input: BriefInput): ReturnType<typeof saveBrief> {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id.nullable(), input: briefInput }).safeParse({ briefId, input });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(saveBrief(parsed.data.briefId, parsed.data.input, user.id));
  if (result.ok) refresh();
  return result;
}

/** The same offer as a new ad ("Duplikuj"). */
export async function duplicateBriefAction(briefId: string): ReturnType<typeof duplicateBrief> {
  const { user } = await requireMember();
  const parsed = id.safeParse(briefId);
  if (!parsed.success) return invalid;
  const t = await getTranslations("newAd.menu");
  const result = await withoutQueryValues(duplicateBrief(parsed.data, (name) => t("copyOf", { name }), user.id));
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

/** New texts for an ad by the AI (up to a minute); `hint`: what they should be like. */
export async function writeTextsAction(briefId: string, hint?: string): ReturnType<typeof writeTexts> {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, hint: z.string().trim().max(500).optional() }).safeParse({ briefId, hint });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(writeTexts(parsed.data.briefId, user.id, parsed.data.hint));
  refresh();
  return result;
}

/** The second step: the picked text with the member's corrections, or a text of their own. */
export async function chooseTextAction(briefId: string, choice: z.input<typeof textChoice>): ReturnType<typeof chooseText> {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, choice: textChoice }).safeParse({ briefId, choice });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(chooseText(parsed.data.briefId, user.id, parsed.data.choice));
  if (result.ok) refresh();
  return result;
}

/** Orders 1–4 pictures for the picked text at Runware; they arrive later (polled through `/status`). */
export async function orderPicturesAction(briefId: string, order: z.input<typeof pictureOrder>): ReturnType<typeof orderPictures> {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, order: pictureOrder }).safeParse({ briefId, order });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(orderPictures(parsed.data.briefId, user.id, parsed.data.order));
  refresh();
  return result;
}

/** The picture of one of the team's ads for this one (it counts as an upload: 30 an hour). */
export async function takeAdPictureAction(briefId: string, adId: string): ReturnType<typeof takeAdPicture> {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, adId: z.string().regex(/^\d{1,32}$/) }).safeParse({ briefId, adId });
  if (!parsed.success) return invalid;
  if (!allow(`photo-upload:${user.id}`, 30, 60 * 60_000)) return { ok: false, error: "rate_limited" };
  const result = await withoutQueryValues(takeAdPicture(parsed.data.briefId, user.id, parsed.data.adId));
  if (result.ok) refresh();
  return result;
}

/** The third step: the picture the ad goes on with. */
export async function choosePictureAction(briefId: string, imageId: string): ReturnType<typeof choosePicture> {
  const { user } = await requireMember();
  const result = await withoutQueryValues(choosePicture(briefId, user.id, imageId));
  if (result.ok) refresh();
  return result;
}

/** The third step with a video: the one the ad goes on with. */
export async function chooseVideoAction(briefId: string, videoId: string): ReturnType<typeof chooseVideo> {
  const { user } = await requireMember();
  const result = await withoutQueryValues(chooseVideo(briefId, user.id, videoId));
  if (result.ok) refresh();
  return result;
}

/** The fourth step: where the ad goes and for how much. */
export async function savePlaceAction(briefId: string, choice: z.input<typeof placeChoice>): ReturnType<typeof savePlace> {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, choice: placeChoice }).safeParse({ briefId, choice });
  if (!parsed.success) return invalid;
  // Without a refresh: it would read the step it leaves live from Meta once more.
  return withoutQueryValues(savePlace(parsed.data.briefId, user.id, parsed.data.choice));
}

const graphId = z.string().regex(/^\d{1,32}$/);
/** What an existing ad set decides for an ad that joins it, or why it takes none (a live read; 30 per minute per member). */
export async function readJoinAction(ad: { accountId: string; campaignId: string; adsetId: string; goal: Goal }): ReturnType<typeof readJoin> {
  const { user } = await requireMember();
  const parsed = z.object({ accountId: graphId, campaignId: graphId, adsetId: graphId, goal: z.enum(GOALS) }).safeParse(ad);
  if (!parsed.success) return invalid;
  if (!allow(`publish-read:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(readJoin(parsed.data.accountId, parsed.data));
}

// ---- Creating it in Meta (feature 015)

/** A video takes minutes to send: the server goes on after its answer, and the publish's page shows how far it is. */
const later: RunOptions["later"] = (work) => after(() => withoutQueryValues(work()));

/** Meta's preview of the ad before it exists (a read; 30 per minute per member). */
export async function publishPreviewAction(briefId: string, format: string): ReturnType<typeof metaPreview> {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, format: z.enum(PREVIEW_FORMATS) }).safeParse({ briefId, format });
  if (!parsed.success) return invalid;
  if (!allow(`publish-read:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(metaPreview(parsed.data.briefId, parsed.data.format));
}

/** Creates the ad the member confirmed under `key` in Meta, paused (10 per member per hour); answers the publish to show. */
export async function createAdAction(briefId: string, key: string, acknowledged: number[]): ReturnType<typeof createAd> {
  const { user } = await requireMember();
  const parsed = z.object({ briefId: id, key: id, acknowledged: z.array(z.number().int().min(0).max(20)).max(20) }).safeParse({ briefId, key, acknowledged });
  if (!parsed.success) return invalid;
  if (!allow(`publish:${user.id}`, 10, 3_600_000)) return { ok: false, error: "rate_limited" };
  const result = await withoutQueryValues(createAd(parsed.data.briefId, user.id, parsed.data.key, parsed.data.acknowledged, { later }));
  revalidatePath("/", "layout");
  return result;
}

/** "Spróbuj dalej": continues a publish after its last finished step. */
export async function continuePublishAction(publishId: string) {
  const { user } = await requireMember();
  const parsed = id.safeParse(publishId);
  if (!parsed.success) return invalid;
  if (!allow(`publish-again:${user.id}`, 20, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(continuePublish(user.id, parsed.data, { later }));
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

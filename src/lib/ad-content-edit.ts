import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ACCESS_ENDED } from "@/lib/ad-change-text";
import { byKey, type ChangeOutcome, reachable, readError, recordChange, recordPreview, type Refused, refusalDetail, send, shownPreview, type Source, writeAuth, writeError } from "@/lib/ad-changes";
import { type AdShape, adShape, type AdValues, type ContentValues, hasRetiredEnhancements, planContent, tidyText } from "@/lib/ad-content";
import { remember } from "@/lib/ad-copy";
import { canonical, changesBetween, type EditChange, type LeadForm, type Recorded } from "@/lib/ad-edit-text";
import { MAX_PHOTO, type OwnVideo } from "@/lib/ad-generator/constants";
import { imageFile, pictureBytes, recentPictures } from "@/lib/ad-generator/service";
import type { EditableAd } from "@/lib/ad-object";
import type { AdCreative } from "@/lib/ad-preview";
import { adForTeam, lookAgain, mediaPositions } from "@/lib/ad-previews";
import { created } from "@/lib/ad-publish";
import { videoInLibrary } from "@/lib/ad-video-library";
import { readyVideo, recentVideos } from "@/lib/ad-videos";
import { type AdEditStep, adsWrite, type ChangeRow, ForbiddenCall, validateEdit } from "@/lib/ads-http";
import type { Outcome } from "@/lib/ads-types";
import { db } from "@/lib/db";
import * as graph from "@/lib/meta-graph";
import { allow } from "@/lib/rate-limit";
import { actorIsActive, type Allowed, confirmed } from "@/lib/team";
import * as zernio from "@/lib/zernio";

// Feature 022, slice D: a member edits what an ad shows. Meta's creatives never change, so one `ad_change` row covers the
// new picture's upload, a new creative like the ad's own, and the ad set to it; natively these are writes of this app
// (kept in `made`), Zernio makes the creative and changes the ad itself. The ad keeps its old creative until the last one.
// A new video goes to the ad account's library first, as a change of its own (`ad-video-library.ts`): Meta may take longer
// to process it than a confirmed edit may wait, and the member then confirms the same edit once more.

/** How long one confirmation waits for Meta to process a video. */
const VIDEO_WAIT_MS = 60_000;

export type AdEditForm = {
  id: string;
  name: string;
  status: "active" | "paused";
  account: { id: string; name: string };
  campaign: string;
  adset: string | null;
  /** Read live. */
  shape: AdShape;
  /** The instant forms of the ad's Page, for a lead ad; null when they could not be read. */
  forms: LeadForm[] | null;
  /** How the ad looks now, from our copy (read again when Meta shows another creative). */
  look: { creative: AdCreative | null; media: number[]; hasThumbnail: boolean; version: Date | null };
  /** The team's latest pictures and videos, to choose from. */
  pictures: { id: string }[];
  videos: OwnVideo[];
  source: Source["kind"];
};

const text = z.string().max(20_000).nullable();
export const adValues = z.strictObject({
  name: z.string().max(1000),
  text,
  headline: text,
  description: text,
  button: z.string().regex(/^[A-Z_]{2,50}$/).nullable(),
  link: z.string().max(4000).nullable(),
  form: z.string().regex(/^\d{1,32}$/).nullable(),
  picture: z.uuid().nullable(),
  video: z.uuid().nullable(),
});
export const adEditRequest = z.strictObject({ key: z.uuid(), id: z.string().regex(/^\d{1,32}$/) });

/** An ad with its whole creative, read now. */
export const readLive = (source: Source, id: string): Promise<Outcome<EditableAd>> => (source.kind === "native" ? graph.readEditableAd(source.credentials, id) : zernio.readEditableAd(source.key, source.accountId, id));

/** The ad read now, on the account it should be on and with a switch (an archived one keeps its creative). */
async function open(id: string) {
  const reached = await reachable({ type: "ad", id });
  if ("error" in reached) return reached;
  const live = await readLive(reached.source, id);
  if (!live.ok) return { error: readError(live.error, reached.source.kind) };
  if (live.value.accountId !== reached.found.adAccountId) return { error: "not_found" };
  if (live.value.status === "other") return { error: "not_changeable" };
  return { ...reached, live: live.value, status: live.value.status };
}

/** The instant forms of one Page, read live. */
async function pageForms(source: Source, pageId: string): Promise<Outcome<LeadForm[]>> {
  if (source.kind === "zernio") return zernio.pageLeadForms(source.key, source.accountId, pageId);
  const pages = await graph.publishPages(source.credentials);
  if (!pages.ok) return pages;
  const token = pages.value.find((p) => p.id === pageId)?.token;
  return token ? graph.leadForms(source.credentials.appSecret, token, pageId) : { ok: false, error: { kind: "auth", scope: "account", code: "page_not_found" } };
}

/** Everything the edit form of an ad shows, read from Meta now; it counts against the member's 30 live previews a minute. */
export async function loadAdEdit(memberId: string, id: string): Promise<{ ok: true; form: AdEditForm } | Refused> {
  if (!allow(`ad-change-preview:${memberId}`, 30, 60_000)) return { ok: false, error: "rate_limited" };
  const opened = await open(id);
  if ("error" in opened) return { ok: false, error: opened.error };
  const { found, source, live, status } = opened;
  const shape = adShape(live.creative, source.kind);
  const { values, can, pageId } = shape;
  const current = values.form;
  const [forms, pictures, videos, stored] = await Promise.all([current && pageId ? pageForms(source, pageId) : null, can.picture ? recentPictures() : [], can.video ? recentVideos() : [], adForTeam(id)]);
  const outdated = live.creative !== null && (stored?.creativeId !== live.creative.id || !stored.creativeFetchedAt);
  if (outdated) await lookAgain(id, live.creative?.id ?? null);
  const [look, media] = await Promise.all([outdated ? adForTeam(id) : stored, mediaPositions(id)]);
  return {
    ok: true,
    form: {
      id,
      name: live.name ?? found.name,
      status,
      account: { id: found.adAccountId, name: found.accountName },
      campaign: live.campaignName ?? found.campaignId,
      adset: live.adsetName,
      shape,
      forms: forms?.ok ? [...(forms.value.some((f) => f.id === current) || !current ? [] : [{ id: current, name: current }]), ...forms.value] : null,
      look: { creative: look?.creative ?? null, media, hasThumbnail: look?.hasThumbnail ?? false, version: look?.creativeFetchedAt ?? null },
      pictures,
      videos,
      source: source.kind,
    },
  };
}

/**
 * What Meta would say to an edit: natively to the new creative (with the ad's present picture or video, as a new one is
 * not at Meta yet), and to the name. Zernio checks a new creative only once it exists, so there Meta says it at the write.
 */
async function check(source: Source, draft: ChangeRow, { name, ...content }: Recorded): Promise<Refused | null> {
  const checks: { after: Recorded; step?: "creative" }[] = [];
  if (source.kind === "native" && Object.keys(content).length) checks.push({ after: content, step: "creative" });
  if (name !== undefined) checks.push({ after: { name } });
  for (const { after, step } of checks) {
    const result = await validateEdit({ ...draft, after: JSON.stringify(after) }, { ...writeAuth(source), step });
    const error = result && writeError(source.kind, result, "edit");
    if (!error) continue;
    const detail = error === "edit_refused" && result.ok ? refusalDetail(result.body) : undefined;
    return { ok: false, error, ...(detail && { detail }) };
  }
  return null;
}

/** What an edit of an ad would change, after Meta said it would take it; kept under a key for 10 minutes, exactly as it will be written. */
export async function previewAdEdit(memberId: string, id: string, values: AdValues): Promise<{ ok: true; key: string; name: string; changes: EditChange[]; content: boolean; enhancements: boolean } | Refused> {
  const opened = await open(id);
  if ("error" in opened) return { ok: false, error: opened.error };
  const { found, source, live } = opened;
  const shape = adShape(live.creative, source.kind);
  let forms: LeadForm[] = [];
  if (shape.pageId && shape.can.form && values.form !== shape.values.form) {
    const read = await pageForms(source, shape.pageId);
    if (!read.ok) return { ok: false, error: readError(read.error, source.kind) };
    forms = read.value;
  }
  const own = values.video ? await readyVideo(values.video) : null;
  if (values.video && !own) return { ok: false, error: "video_gone" };
  // A new video brings its own cover, unless the member chose another.
  const picture = values.picture ?? (source.kind === "native" ? (own?.coverId ?? null) : null);
  const planned = planContent(live, { ...values, picture }, forms, source.kind);
  if ("error" in planned) return { ok: false, error: planned.error ?? "invalid" };
  const { before, after } = planned;
  if (after.picture) {
    const bytes = await pictureBytes(after.picture);
    if (!bytes) return { ok: false, error: "picture_gone" };
    if (source.kind === "zernio" && bytes > MAX_PHOTO) return { ok: false, error: "photo_too_large" };
  }

  const key = randomUUID();
  const draft: ChangeRow = { source: source.kind, adAccountId: found.adAccountId, objectType: "ad", objectId: id, field: "edit", before: canonical(before), after: JSON.stringify(after), currency: found.currency, idempotencyKey: key };
  try {
    const refused = await check(source, draft, after);
    if (refused) return refused;
  } catch (error) {
    // A creative Meta had but our own list of writes does not take: said now, not at the confirmation.
    if (error instanceof ForbiddenCall) return { ok: false, error: "edit_unreadable" };
    throw error;
  }
  const name = live.name ?? found.name;
  await recordPreview([{ key, field: "edit", memberId, objectType: "ad", objectId: id, value: JSON.stringify([draft.before, draft.after, source.kind]), name }]);
  // Through Zernio only the changed parts are sent, so nothing else of the ad is made again here.
  const enhancements = source.kind === "native" && before.creative !== undefined && hasRetiredEnhancements(before.creative);
  return { ok: true, key, name, changes: changesBetween(before, after), content: before.creative !== undefined, enhancements };
}

type Part = { id?: string; url?: string };
/** One write that comes before the ad's own; whatever it answers, the ad still has its old creative. */
async function makePart(changeId: string, source: Source, step: AdEditStep): Promise<Part | Refused> {
  const result = await adsWrite(changeId, { ...writeAuth(source), step });
  const problem = writeError(source.kind, result, "edit");
  const made = problem === null && result.ok ? created(source.kind, step, result.body) : null;
  if (made?.id) return made;
  const detail = problem === "edit_refused" && result.ok ? refusalDetail(result.body) : undefined;
  return { ok: false, error: problem === "edit_refused" ? "creative_refused" : problem === null || problem.endsWith("_unavailable") ? "creative_not_made" : problem, ...(detail && { detail }) };
}

/** The picture and, natively, the creative of a confirmed edit, each kept in its row as soon as it exists; null when the ad can be changed. */
async function makeParts(changeId: string, source: Source, { creative: edited }: Recorded, { picture }: Recorded, video: string | null, ended: () => Promise<string | null>): Promise<Refused | null> {
  const stopped = await ended();
  if (stopped) return { ok: false, error: stopped };
  if (video) await remember(changeId, "video", video);
  if (picture) {
    if (!(await pictureBytes(picture))) return { ok: false, error: "picture_gone" };
    const image = await makePart(changeId, source, "image");
    if ("error" in image) return image;
    await remember(changeId, "image", image.id as string);
    await remember(changeId, "imageUrl", image.url as string);
  }
  if (source.kind === "native" && edited) {
    const late = await ended();
    if (late) return { ok: false, error: late };
    const creative = await makePart(changeId, source, "creative");
    if ("error" in creative) return creative;
    await remember(changeId, "creative", creative.id as string);
  }
  return null;
}

type Shown = { name: string; creative: string | null } & ContentValues;
/** Whether the ad shows what was asked for; a picture shows only as another creative. */
function shows(now: Shown, before: Recorded, after: Recorded): boolean {
  if (after.name !== undefined && now.name.trim() !== after.name) return false;
  if (before.creative && now.creative === before.creative.id) return false;
  return (["text", "headline", "description", "button", "link"] as const).every((field) => after[field] === undefined || tidyText(now[field]) === tidyText(after[field])) && (!after.form || now.form === after.form.id);
}

/** Confirms a previewed edit of an ad: only while Meta still has the creative and the name the member saw. */
export async function applyAdEdit(memberId: string, { key, id }: z.infer<typeof adEditRequest>, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<ChangeOutcome> {
  const known = await byKey(key, { id, field: "edit" }, memberId);
  if (known) return known;
  const shown = await shownPreview(key, "edit", memberId, "ad", id);
  if (!shown?.value) return { ok: false, error: "preview_expired" };
  const [before, after, way] = JSON.parse(shown.value) as [string, string, Source["kind"]];
  const reached = await reachable({ type: "ad", id });
  if ("error" in reached) return { ok: false, error: reached.error };
  const { found, source } = reached;
  // It was planned and checked for one of the two services: another way in needs another look.
  if (source.kind !== way) return { ok: false, error: "preview_expired" };
  const request = { type: "ad" as const, id, field: "edit" as const, after };
  const name = shown.name ?? id;
  const [was, asked] = [JSON.parse(before) as Recorded, JSON.parse(after) as Recorded];
  // What the member confirms here goes in several writes, and a video takes minutes before the ad is touched.
  const stands = await db.transaction((tx) => confirmed(tx, memberId, allowed));
  if (!stands) return { ok: false, error: "unauthorized" };
  const ended = async () => ((await db.transaction(stands)) ? null : ACCESS_ENDED);
  let video: string | null = null;
  if (asked.video) {
    if (!allow(`ad-video-edit:${memberId}`, 20, 3_600_000)) return { ok: false, error: "rate_limited" };
    const sent = await videoInLibrary({ source, connectionId: (found.connection as NonNullable<typeof found.connection>).id, adAccountId: found.adAccountId, campaignId: found.campaignId, memberId }, asked.video, { waitMs: VIDEO_WAIT_MS, stands });
    // One that was stopped is recorded all the same, and closed below: the team is told what was not done.
    if ("error" in sent && sent.error !== ACCESS_ENDED) return sent;
    video = "id" in sent ? sent.id : null;
  }
  const recorded = await recordChange(memberId, { found, source, key, request, before, name, currency: found.currency }, asked.video ? async () => true : allowed);
  if ("ok" in recorded) return recorded;

  let detail: string | undefined;
  let creativeId: string | null = null;
  const result = await send(
    recorded.id,
    source,
    {
      found,
      request,
      before,
      name,
      memberId,
      look: async () => {
        const live = await readLive(source, id);
        if (!live.ok) return live;
        const { creative } = live.value;
        creativeId = creative?.id ?? null;
        const same = (was.name === undefined || was.name === (live.value.name ?? "")) && (!was.creative || was.creative.id === creativeId);
        const now: Shown = { name: live.value.name ?? "", creative: creativeId, ...adShape(creative).values };
        return { ok: true, value: { object: live.value, value: same ? before : canonical(now) } };
      },
      reached: (value) => value !== before && shows(JSON.parse(value) as Shown, was, asked),
      again: was.creative !== undefined,
      stands,
      // Natively the creative is there by now; it stays in the account's library and spends nothing.
      ...(source.kind === "native" && was.creative && { failed: "creative_not_set" }),
    },
    async () => {
      const stopped = await makeParts(recorded.id, source, was, asked, video, ended);
      detail = stopped?.detail;
      return stopped && stopped.error;
    },
  );
  if (was.creative && (result.ok || result.error === "edit_not_kept")) await lookAgain(id, creativeId, asked.picture && result.ok ? await imageFile(asked.picture) : null);
  return !result.ok && detail ? { ...result, detail } : result;
}

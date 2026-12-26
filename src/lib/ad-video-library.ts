import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { adChange, adVideo } from "@/db/schema";
import { ACCESS_ENDED } from "@/lib/ad-change-text";
import { closeChange, readError, type Refused, refusalDetail, type Source, writeAuth, writeError } from "@/lib/ad-changes";
import { remember } from "@/lib/ad-copy";
import { videoFile } from "@/lib/ad-videos";
import { adsWrite, ForbiddenCall, type HttpResult, type VideoStep, WORKER_TIMEOUT_MS } from "@/lib/ads-http";
import type { Outcome, VideoState } from "@/lib/ads-types";
import { db } from "@/lib/db";
import * as graph from "@/lib/meta-graph";
import { type Allowed, isUniqueViolation } from "@/lib/team";
import * as zernio from "@/lib/zernio";

// Feature 022 (constitution IV): a member's own video in the library of an ad account, where an ad can take it. It is one
// `ad_change` row (`create`, object `<ad account>:<ad_video id>`) of a publish or an edit the member confirmed; sending
// the file is several writes of that row. The row stays pending while Meta processes the video, so whoever asks next
// goes on from there. What is ready is kept with the video and never sent to that account again.

/** Longer than 200 MB take at 3.5 Mbit/s, and shorter than the time `adsWrite` gives a confirmed video. */
const UPLOAD_MS = 8 * 60_000;
// Both ask for a read every 5 to 10 seconds.
const POLL_MS = 5000;

export type VideoHome = { source: Source; connectionId: string; adAccountId: string; campaignId: string | null; memberId: string };
/** `waitMs`: how long to wait for Meta; `stands`: asked before each write whether it may still go (`confirmed`); `onChange`: told which change sends the video, before the first write. */
type Options = { waitMs: number; stands: Allowed; onChange?: (changeId: string) => Promise<unknown> };

const numeric = z.union([z.string().regex(/^\d{1,32}$/), z.number().int().nonnegative()]).transform(String);
const offsets = { start_offset: numeric.transform(Number), end_offset: numeric.transform(Number) };
const nativeStart = z.object({ upload_session_id: numeric, video_id: numeric, ...offsets });
const zernioId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const zernioStart = z.object({ id: zernioId, uploadUrl: z.string().max(8000), url: z.string().max(2000) });

type Sent = { video: string } | { job: string };

/** Sends the file of a pending change; Meta's id of the video, or Zernio's job that has it. */
async function upload(changeId: string, videoId: string, source: Source, stands: Allowed): Promise<Sent | Refused> {
  const until = Date.now() + UPLOAD_MS;
  const write = async (step: VideoStep, retry = false): Promise<{ body: unknown } | Refused> => {
    const left = until - Date.now();
    if (left <= 0) return { ok: false, error: "video_slow" };
    if (!(await db.transaction(stands))) return { ok: false, error: ACCESS_ENDED };
    const file = step.video === "part" || step.video === "file";
    let result: HttpResult;
    try {
      result = await adsWrite(changeId, { ...writeAuth(source), step }, file ? left : Math.min(left, WORKER_TIMEOUT_MS));
    } catch (error) {
      if (!(error instanceof ForbiddenCall)) throw error;
      // The file went with its ad meanwhile, or the service asked for something we do not send, as to an unknown address.
      return { ok: false, error: (await videoFile(videoId)) ? "video_not_sent" : "video_gone" };
    }
    const problem = writeError(source.kind, result, "create");
    if (problem === null && result.ok) return { body: result.body };
    // The same part of the same upload: sending it again changes nothing.
    if (retry && problem?.endsWith("_unavailable")) return write(step);
    const refused = problem === "form_refused";
    const detail = refused && result.ok ? refusalDetail(result.body) : undefined;
    return { ok: false, error: refused ? "video_refused" : (problem ?? "video_refused"), ...(detail && { detail }) };
  };
  const unreadable: Refused = { ok: false, error: source.kind === "native" ? "meta_unavailable" : "zernio_unavailable" };

  const started = await write({ video: "start" });
  if ("error" in started) return started;
  if (source.kind === "zernio") {
    const { data: place } = zernioStart.safeParse(started.body);
    if (!place) return unreadable;
    for (const step of [{ video: "file", at: place.uploadUrl }, { video: "there", upload: place.id }] as const) {
      const sent = await write(step, true);
      if ("error" in sent) return sent;
    }
    const added = await write({ video: "add", url: place.url }, true);
    if ("error" in added) return added;
    const { data: job } = z.object({ id: zernioId }).safeParse(added.body);
    return job ? { job: job.id } : unreadable;
  }
  const { data: session } = nativeStart.safeParse(started.body);
  if (!session) return unreadable;
  let { start_offset: from, end_offset: to } = session;
  while (from < to) {
    const sent = await write({ video: "part", session: session.upload_session_id, from, to }, true);
    if ("error" in sent) return sent;
    const { data: next } = z.object(offsets).safeParse(sent.body);
    // An upload that does not move on would go round for ever.
    if (!next || next.start_offset <= from) return unreadable;
    ({ start_offset: from, end_offset: to } = next);
  }
  const finished = await write({ video: "finish", session: session.upload_session_id });
  return "error" in finished ? finished : { video: session.video_id };
}

const statusOf = ({ source, adAccountId }: VideoHome, id: string): Promise<Outcome<VideoState>> =>
  source.kind === "native" ? graph.videoStatus(source.credentials, id) : zernio.videoStatus(source.key, source.accountId, adAccountId, id);

/** Waits until Meta has processed what a change sent; `video_processing` when it takes longer: the change stays open. */
async function follow(changeId: string, home: VideoHome, videoId: string, made: Partial<Record<"video" | "job", string>>, waitMs: number): Promise<{ id: string } | Refused> {
  const { source } = home;
  const until = Date.now() + waitMs;
  for (;;) {
    let seen: Outcome<{ state: VideoState; id: string | null }>;
    if (made.job && source.kind === "zernio") seen = await zernio.videoJob(source.key, made.job);
    else {
      const id = made.video ?? "";
      const status = await statusOf(home, id);
      seen = status.ok ? { ok: true, value: { state: status.value, id } } : status;
    }
    if (seen.ok && seen.value.state === "ready" && seen.value.id) {
      const { id } = seen.value;
      await db.update(adVideo).set({ libraries: sql`${adVideo.libraries} || ${JSON.stringify({ [home.adAccountId]: id })}::jsonb` }).where(eq(adVideo.id, videoId));
      await closeChange(changeId, { readBack: id });
      return { id };
    }
    if (seen.ok ? seen.value.state === "error" : seen.error.kind === "invalid") {
      await closeChange(changeId, { errorCode: "video_refused" });
      return { ok: false, error: "video_refused" };
    }
    // A read that failed says nothing about the video: it is asked again while there is time.
    if (Date.now() + POLL_MS > until || (!seen.ok && seen.error.kind !== "transient")) return { ok: false, error: seen.ok ? "video_processing" : readError(seen.error, source.kind) };
    await sleep(POLL_MS);
  }
}

/** Meta's id of a stored video in an ad account's library, ready for an ad: sent there now, unless it is there or on its way. */
export async function videoInLibrary(home: VideoHome, videoId: string, { waitMs, stands, onChange }: Options): Promise<{ id: string } | Refused> {
  const { source, connectionId, adAccountId, campaignId, memberId } = home;
  const [stored] = await db.select({ libraries: adVideo.libraries }).from(adVideo).where(eq(adVideo.id, videoId));
  if (!stored) return { ok: false, error: "video_gone" };
  const known = stored.libraries[adAccountId];
  if (known) {
    const status = await statusOf(home, known);
    if (status.ok && status.value === "ready") return { id: known };
    // Somebody removed it from the library: it is sent anew.
    if (!status.ok && status.error.kind !== "invalid") return { ok: false, error: readError(status.error, source.kind) };
  }

  const objectId = `${adAccountId}:${videoId}`;
  const [open] = await db
    .select({ id: adChange.id, connectionId: adChange.connectionId, made: adChange.made, sending: sql<boolean>`${adChange.requestedAt} > now() - interval '10 minutes'`, stuck: sql<boolean>`${adChange.requestedAt} < now() - interval '6 hours'` })
    .from(adChange)
    .where(and(eq(adChange.objectId, objectId), eq(adChange.state, "pending")))
    .orderBy(desc(adChange.requestedAt));
  if (open?.made && open.connectionId === connectionId) {
    await onChange?.(open.id);
    // Asked once also after a long time: Meta may have finished while nobody looked. Only one still processed is given up.
    const followed = await follow(open.id, home, videoId, open.made, open.stuck ? 0 : waitMs);
    if (!open.stuck || !("error" in followed) || followed.error !== "video_processing") return followed;
  }
  if (open && !open.made && open.sending) return { ok: false, error: "change_in_progress" };
  if (open) await closeChange(open.id, { errorCode: "interrupted" });

  if (!(await videoFile(videoId))) return { ok: false, error: "video_gone" };
  let changeId: string;
  try {
    const [row] = await db
      .insert(adChange)
      .values({ connectionId, source: source.kind, adAccountId, campaignId, objectType: "video", objectId, objectName: `adtsunami-${videoId.slice(0, 8)}`, field: "create", before: "", after: JSON.stringify({ video: videoId }), requestedBy: memberId, idempotencyKey: randomUUID() })
      .returning({ id: adChange.id });
    changeId = row.id;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return { ok: false, error: "change_in_progress" };
  }
  await onChange?.(changeId);
  const sent = await upload(changeId, videoId, source, stands);
  if ("error" in sent) {
    await closeChange(changeId, { errorCode: sent.error.endsWith("_unavailable") ? "change_unknown" : sent.error });
    return sent;
  }
  const [kind, id] = "video" in sent ? (["video", sent.video] as const) : (["job", sent.job] as const);
  await remember(changeId, kind, id);
  return follow(changeId, home, videoId, { [kind]: id }, waitMs);
}

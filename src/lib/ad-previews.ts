import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { ad, adAccount, adMedia, adset, campaign, lead, metaConnection } from "@/db/schema";
import { dayRead, missingDays } from "@/lib/ad-backfill";
import { type CreativeRead, type PreviewFormat, storedCreative } from "@/lib/ad-preview";
import { fetchThumbnail, isThumbnailType, MAX_MEDIA_IMAGE, MEMBER_TIMEOUT_MS, WORKER_TIMEOUT_MS } from "@/lib/ads-http";
import { isNotFound, type Outcome } from "@/lib/ads-types";
import { backoffMs, later, syncWindow } from "@/lib/ads-sync";
import { nativeCredentials, zernioSetting } from "@/lib/connections";
import { counted, otherObjective } from "@/lib/counted";
import { db } from "@/lib/db";
import { leadsOf } from "@/lib/lead-access";
import * as graph from "@/lib/meta-graph";
import { allow } from "@/lib/rate-limit";
import { toolFailure } from "@/lib/media-files";
import { smallPicture } from "@/lib/small-picture";
import { toStorable } from "@/lib/storable";
import * as zernio from "@/lib/zernio";

/**
 * Ad previews (feature 008): the worker reads what tracked accounts' ads look like and stores their images; members
 * see them on the ad account page, the ad page, statistics, leads and the generator. Meta is reached only through
 * the ad account's own connection (native Graph or its Zernio login). Creative texts are never logged.
 */

const CREATIVES_PER_TICK = 20;
const STALE_MS = 24 * 60 * 60_000;
// An archived or deleted ad that failed this often, the last time because Meta does not know it, is given up. Any other
// failure stops counting one short of it: an ad must not be lost to a login that is broken for a weekend. Nor to one that
// may no longer see the ad account, for which Meta answers the same: such an account is not asked about its ads.
const GONE_TRIES = 8;

/** How one ad account's ads are read: its connection, native or through Zernio (that login's account id). */
type Source = { kind: "native"; credentials: graph.NativeCredentials } | { kind: "zernio"; key: string; accountId: string };

async function sourceFor(adAccountId: string): Promise<Source | null> {
  const [row] = await db
    .select({ id: metaConnection.id, kind: metaConnection.kind, appId: metaConnection.appId, secret: metaConnection.secret, zernioAccountId: metaConnection.zernioAccountId })
    .from(adAccount)
    .innerJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(and(eq(adAccount.id, adAccountId), eq(metaConnection.status, "ok")));
  if (!row) return null;
  if (row.kind === "native") return { kind: "native", credentials: nativeCredentials(row) };
  const setting = await zernioSetting();
  return setting && row.zernioAccountId ? { kind: "zernio", key: setting.key, accountId: row.zernioAccountId } : null;
}

function readCreative(source: Source, adId: string, timeoutMs: number): Promise<Outcome<CreativeRead | null>> {
  return source.kind === "native" ? graph.readAdCreative(source.credentials, adId, { timeoutMs }) : zernio.readAdCreative(source.key, adId, source.accountId, { timeoutMs });
}

type Image = { bytes: Buffer; type: string } | null;
export type PreviewDeps = { read?: (adId: string, adAccountId: string) => Promise<Outcome<CreativeRead | null>>; image?: (url: string) => Promise<Image> };

/** Stores a read creative and its images: positions not in this read are dropped; a failed download keeps the old image. */
async function store(adId: string, read: CreativeRead, now: Date, image: (url: string) => Promise<Image>) {
  const images = await Promise.all(read.media.map((url) => (url ? image(url) : Promise.resolve(null))));
  await db.transaction(async (tx) => {
    await tx
      .update(ad)
      .set({ status: read.status, creative: read.creative, creativeFetchedAt: now, creativeFailures: 0, creativeRetryAt: null, updatedAt: now })
      .where(eq(ad.id, adId));
    await tx.delete(adMedia).where(and(eq(adMedia.adId, adId), gte(adMedia.position, read.media.length)));
    for (const [position, got] of images.entries()) {
      if (!got) continue;
      await tx
        .insert(adMedia)
        .values({ adId, position, bytes: got.bytes, type: got.type, fetchedAt: now })
        // Read every day and nearly always the same: written again only when it is another picture.
        .onConflictDoUpdate({ target: [adMedia.adId, adMedia.position], set: { bytes: got.bytes, type: got.type, fetchedAt: now }, setWhere: sql`${adMedia.bytes} <> excluded.bytes` });
    }
  });
}

const fetchImage = (url: string) => fetchThumbnail(url, MAX_MEDIA_IMAGE);

/**
 * One tick: up to 20 ads of tracked accounts whose creative is missing or older than 24 h; failures back off 5 min … 6 h.
 * Ads that run or have results come before the rest. An archived or deleted one is read only until two days after its last
 * results, the time `leadKnowledge` asks its creative for: it changes no more. Nothing is asked of an ad account that waits
 * for Meta's or Zernio's limits, or whose connection does.
 */
export async function refreshCreatives(now = new Date(), deps: PreviewDeps = {}, signal?: AbortSignal) {
  const hasDay = sql`exists (select 1 from ad_day d where d.ad_id = "ad"."id")`;
  const due = await db
    .select({ id: ad.id, adAccountId: adAccount.id, failures: ad.creativeFailures })
    .from(ad)
    .innerJoin(adAccount, eq(adAccount.id, ad.adAccountId))
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(
      and(
        eq(adAccount.tracked, true),
        eq(adAccount.access, "ok"),
        or(isNull(adAccount.waitUntil), lt(adAccount.waitUntil, now)),
        or(isNull(metaConnection.waitUntil), lt(metaConnection.waitUntil, now)),
        or(isNull(ad.creativeFetchedAt), lt(ad.creativeFetchedAt, new Date(now.getTime() - STALE_MS))),
        or(isNull(ad.creativeRetryAt), lt(ad.creativeRetryAt, now)),
        sql`(coalesce(${ad.ownStatus}, '') not in ('archived', 'deleted') or (${ad.creativeFailures} < ${GONE_TRIES} and exists (
          select 1 from ad_day d where d.ad_id = "ad"."id" and (${ad.creativeFetchedAt} is null or d.day + 2 > ${ad.creativeFetchedAt}))))`,
      ),
    )
    .orderBy(sql`(coalesce(${ad.effectiveStatus}, '') = 'ACTIVE' or ${hasDay}) desc`, sql`${ad.creativeFetchedAt} asc nulls first`, asc(ad.id))
    .limit(CREATIVES_PER_TICK);
  const sources = new Map<string, Source | null>();
  const limited = new Set<string>();
  let read = 0;
  for (const row of due) {
    signal?.throwIfAborted();
    if (limited.has(row.adAccountId)) continue;
    let result: Outcome<CreativeRead | null>;
    if (deps.read) result = await deps.read(row.id, row.adAccountId);
    else {
      if (!sources.has(row.adAccountId)) sources.set(row.adAccountId, await sourceFor(row.adAccountId));
      const source = sources.get(row.adAccountId);
      result = source ? await readCreative(source, row.id, WORKER_TIMEOUT_MS) : { ok: false, error: { kind: "auth", scope: "connection", code: "no_connection" } };
    }
    if (result.ok && result.value) {
      await store(row.id, result.value, now, deps.image ?? fetchImage);
      read++;
    } else if (!result.ok && result.error.kind === "rate_limited") {
      // As everywhere: the whole account waits, and this ad is due again with it.
      limited.add(row.adAccountId);
      if (!result.error.local) await db.update(adAccount).set({ waitUntil: later(adAccount.waitUntil, result.error.until) }).where(eq(adAccount.id, row.adAccountId));
    } else {
      const failures = result.ok || isNotFound(result.error) ? row.failures + 1 : Math.min(row.failures + 1, GONE_TRIES - 1);
      await db
        .update(ad)
        .set({ creativeFailures: failures, creativeRetryAt: new Date(now.getTime() + backoffMs(failures)), updatedAt: now })
        .where(eq(ad.id, row.id));
    }
  }
  await makeSmall(signal);
  return { due: due.length, read };
}

const SMALL_PER_TICK = 60;

/**
 * The small copies of main pictures that have none yet: a list of 50 ads would load 10 MB of whole ones. In no order, so
 * that one the server fails at every time does not keep the others waiting.
 */
export async function makeSmall(signal?: AbortSignal, small = smallPicture) {
  const rows = await db.select({ adId: adMedia.adId }).from(adMedia).where(and(eq(adMedia.position, 0), isNull(adMedia.small))).orderBy(sql`random()`).limit(SMALL_PER_TICK);
  for (const { adId } of rows) {
    signal?.throwIfAborted();
    const mine = and(eq(adMedia.adId, adId), eq(adMedia.position, 0));
    const [row] = await db.select({ bytes: adMedia.bytes }).from(adMedia).where(mine);
    if (!row) continue;
    let made: Buffer | null;
    try {
      made = await small(row.bytes);
    } catch (error) {
      // The server's fault (no disk or memory, killed), not the picture's: all of them are tried again in the next tick.
      console.error(`ad-previews: a small picture was not made (${toolFailure(error) ?? "unknown"})`);
      return;
    }
    // One that cannot be made smaller stands for itself, or it would be tried every minute.
    await db.update(adMedia).set({ small: made ?? row.bytes }).where(and(mine, eq(adMedia.bytes, row.bytes)));
  }
}

/**
 * An ad a member may see: its ad account is one the team has (a stored ad account); null otherwise (routes answer 404,
 * so ids of ads elsewhere reveal nothing).
 */
export async function adForTeam(adId: string) {
  if (!/^\d{1,32}$/.test(adId)) return null;
  const [row] = await db
    .select({
      id: ad.id,
      name: ad.name,
      adAccountId: adAccount.id,
      adAccountName: adAccount.name,
      currency: adAccount.currency,
      timeZone: adAccount.timeZone,
      tracked: adAccount.tracked,
      campaignId: ad.campaignId,
      campaignName: sql<string | null>`coalesce(${campaign.name}, ${ad.campaignName})`,
      adsetId: ad.adsetId,
      adsetName: ad.adsetName,
      status: ad.status,
      aboveOff: sql<boolean>`coalesce(${campaign.status} = 'paused', false) or coalesce(${adset.ownStatus} = 'paused', false)`,
      creative: ad.creative,
      creativeId: ad.creativeId,
      creativeFetchedAt: ad.creativeFetchedAt,
      hasThumbnail: sql<boolean>`${ad.thumbnail} is not null`,
      connectionKind: metaConnection.kind,
    })
    .from(ad)
    .innerJoin(adAccount, eq(adAccount.id, ad.adAccountId))
    .leftJoin(campaign, eq(campaign.id, ad.campaignId))
    .leftJoin(adset, eq(adset.id, ad.adsetId))
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(ad.id, adId));
  return row ? { ...row, creative: storedCreative(row.creative) } : null;
}

/** An ad of the team as its pages show it. */
export type TeamAd = NonNullable<Awaited<ReturnType<typeof adForTeam>>>;

/** Stored image positions of an ad (0 main or poster, 1..10 cards). */
export async function mediaPositions(adId: string): Promise<number[]> {
  const rows = await db.select({ position: adMedia.position }).from(adMedia).where(eq(adMedia.adId, adId)).orderBy(asc(adMedia.position));
  return rows.map((r) => r.position);
}

/** One stored image of an ad the team has, or null; `small`: its small copy, the whole one until there is one. */
export async function mediaFor(adId: string, position: number, small = false) {
  if (!Number.isInteger(position) || position < 0 || position > 10 || !(await adForTeam(adId))) return null;
  const picked = small ? sql<Buffer>`coalesce(${adMedia.small}, ${adMedia.bytes})` : adMedia.bytes;
  const [row] = await db.select({ bytes: picked, type: small ? sql<string>`case when ${adMedia.small} is null or ${adMedia.small} = ${adMedia.bytes} then ${adMedia.type} else 'image/jpeg' end` : adMedia.type }).from(adMedia).where(and(eq(adMedia.adId, adId), eq(adMedia.position, position)));
  return row && isThumbnailType(row.type) ? { bytes: row.bytes, type: row.type } : null;
}

export const REFRESHES_PER_MINUTE = 10;

/** "Refresh preview": reads the creative now (10 per minute per member). */
export async function refreshCreativeNow(adId: string, memberId: string, deps: PreviewDeps = {}): Promise<{ ok: true } | { ok: false; error: "not_found" | "rate_limited" | "meta_unavailable" }> {
  const found = await adForTeam(adId);
  if (!found) return { ok: false, error: "not_found" };
  if (!allow(`ad-preview:${memberId}`, REFRESHES_PER_MINUTE, 60_000)) return { ok: false, error: "rate_limited" };
  let result: Outcome<CreativeRead | null>;
  if (deps.read) result = await deps.read(adId, found.adAccountId);
  else {
    const source = await sourceFor(found.adAccountId);
    if (!source) return { ok: false, error: "meta_unavailable" };
    result = await readCreative(source, adId, MEMBER_TIMEOUT_MS);
  }
  if (!result.ok || !result.value) return { ok: false, error: "meta_unavailable" };
  await store(adId, result.value, new Date(), deps.image ?? fetchImage);
  return { ok: true };
}

/**
 * Reads what an ad looks like and its thumbnail again because it has another creative now (feature 022: an edit here or
 * in Ads Manager), so that every list shows it. `picture`: the image just put into the ad, which Meta may not serve yet.
 * What cannot be read now is due for the worker's next tick.
 */
export async function lookAgain(adId: string, creativeId: string | null, picture: Image = null) {
  const found = await adForTeam(adId);
  const source = found && (await sourceFor(found.adAccountId));
  if (!source) return;
  const [look, info] = await Promise.all([
    readCreative(source, adId, MEMBER_TIMEOUT_MS),
    source.kind === "native" ? graph.readAd(source.credentials, adId) : zernio.readAd(source.key, adId, source.accountId),
  ]);
  const now = new Date();
  if (look.ok && look.value) await store(adId, look.value, now, fetchImage);
  else await db.update(ad).set({ creativeFetchedAt: null, creativeRetryAt: null }).where(eq(ad.id, adId));
  if (picture) {
    const image = { bytes: picture.bytes, type: picture.type, fetchedAt: now };
    await db.insert(adMedia).values({ adId, position: 0, ...image }).onConflictDoUpdate({ target: [adMedia.adId, adMedia.position], set: image });
  }
  const url = info.ok ? info.value?.thumbnailUrl : null;
  const thumbnail = url ? await fetchThumbnail(url) : null;
  await db
    .update(ad)
    .set({
      creativeId,
      ...(url && { thumbnailUrl: toStorable(url, 4000) }),
      // An old thumbnail goes with the picture it shows; the lists then take the image stored above.
      ...((thumbnail || picture) && { thumbnail: thumbnail?.bytes ?? null, thumbnailType: thumbnail?.type ?? null, thumbnailFetchedAt: now }),
      updatedAt: now,
    })
    .where(eq(ad.id, adId));
}

// A video plays as many range requests: the source address read at Play is reused for 5 minutes (in memory only); a
// failed read is remembered for a minute, so retries do not reach Meta or Zernio on every request.
const VIDEO_URL_MS = 5 * 60_000;
const VIDEO_MISS_MS = 60_000;
const videoUrls = new Map<string, { url: string | null; until: number }>();

type VideoDeps = { read?: (adId: string, adAccountId: string, videoId: string | null) => Promise<string | null> };

/** A fresh video address of an ad the team has (read when Play is pressed, never stored), or null. */
export async function videoUrlFor(adId: string, now = Date.now(), deps: VideoDeps = {}): Promise<string | null> {
  const found = await adForTeam(adId);
  if (!found || found.creative?.format !== "video") return null;
  const cached = videoUrls.get(adId);
  if (cached && cached.until > now) return cached.url;
  const url = await (deps.read ?? readVideoUrl)(adId, found.adAccountId, found.creative.videoId);
  if (videoUrls.size > 500) videoUrls.clear();
  videoUrls.set(adId, { url, until: now + (url ? VIDEO_URL_MS : VIDEO_MISS_MS) });
  return url;
}

async function readVideoUrl(adId: string, adAccountId: string, videoId: string | null): Promise<string | null> {
  const source = await sourceFor(adAccountId);
  if (!source) return null;
  if (source.kind === "zernio") {
    const media = await zernio.adMedia(source.key, adId, source.accountId);
    return media.ok ? (media.value?.videoUrl ?? null) : null;
  }
  if (!videoId) return null;
  const video = await graph.videoSource(source.credentials, videoId);
  return video.ok ? video.value : null;
}

/** Meta's own preview of an ad the team has, in one format: Meta's public iframe address, or null. */
export async function metaPreviewFor(adId: string, format: PreviewFormat): Promise<{ ok: true; src: string | null } | { ok: false; error: "not_found" | "unavailable" }> {
  const found = await adForTeam(adId);
  if (!found) return { ok: false, error: "not_found" };
  const source = await sourceFor(found.adAccountId);
  if (!source) return { ok: false, error: "unavailable" };
  const result = source.kind === "native" ? await graph.adPreview(source.credentials, adId, format) : await zernio.adPreview(source.key, adId, source.accountId, format);
  return result.ok ? { ok: true, src: result.value } : { ok: false, error: "unavailable" };
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const orNull = (v: string | null) => (v === null ? null : Number(v));

/** The ad page's 30-day results (FR: spend … revenue), its daily trend and its last 10 leads. */
export async function adResults(found: { id: string; adAccountId: string; timeZone: string; currency: string }) {
  const { since, until } = syncWindow(found.timeZone);
  const [[ads], [leads], trend, recent, known, missing] = await Promise.all([
    db
      .execute<Record<string, string | null> & { other_goal: boolean | null }>(
        // Feature 020: figures stored before they were read are null; their ratios count only days that carry them.
        sql`select bool_or(exists (select 1 from campaign g where g.id = ad_day.campaign_id and ${otherObjective("g")})) other_goal, coalesce(sum(spend), 0) spend, coalesce(sum(impressions), 0) impressions, coalesce(sum(clicks), 0) clicks, case when count(distinct result_type) < 2 then sum(results) end results, case when count(distinct result_type) = 1 then max(result_type) end result_type,
          sum(link_clicks) link_clicks, sum(impressions) filter (where link_clicks is not null) link_impressions, sum(landing_page_views) landing_page_views,
          sum(video_plays) video_plays, sum(impressions) filter (where video_plays is not null) video_impressions,
          sum(thruplays) thruplays, sum(video_plays) filter (where thruplays is not null) hold_plays
          from ad_day where ad_id = ${found.id} and day between ${since} and ${until}`,
      )
      .then((r) => r.rows),
    db
      .execute<Record<string, string | null>>(
        sql`select count(*) leads, count(*) filter (where l.meeting_booked_at is not null) meetings, count(*) filter (where l.qualified_at is not null) qualified,
          count(*) filter (where l.stage = 'won') won, sum(l.value) filter (where l.stage = 'won' and l.currency = ${found.currency}) revenue
          from lead l join ad_account a on a.id = l.ad_account_id
          where l.ad_id = ${found.id} and ${counted} and (l.created_time at time zone 'UTC' at time zone a.time_zone)::date between ${since} and ${until}`,
      )
      .then((r) => r.rows),
    db
      .execute<{ day: string; spend: string; leads: string }>(
        sql`select g.day::date::text as day,
          coalesce((select sum(spend) from ad_day d where d.ad_id = ${found.id} and d.day = g.day::date), 0) spend,
          (select count(*) from lead l join ad_account a on a.id = l.ad_account_id
            where l.ad_id = ${found.id} and ${counted} and (l.created_time at time zone 'UTC' at time zone a.time_zone)::date = g.day::date) leads
          from generate_series(${since}::date, ${until}::date, interval '1 day') g(day)
          where exists (select 1 from ad_account a where a.id = ${found.adAccountId} and ${dayRead(sql`g.day::date`)}) order by 1`,
      )
      .then((r) => r.rows.map((d) => ({ day: d.day, spend: num(d.spend), leads: num(d.leads) }))),
    db
      .select({ id: lead.id, createdTime: lead.createdTime, fullName: lead.fullName, email: lead.email, stage: lead.stage, erasedAt: lead.erasedAt, excludedAt: lead.excludedAt, contentMissing: lead.contentMissing })
      .from(lead)
      .where(and(eq(lead.adId, found.id), eq(lead.adAccountId, found.adAccountId)))
      .orderBy(desc(lead.createdTime))
      .limit(10),
    leadsOf(found.adAccountId, { since, until }),
    missingDays([found.adAccountId], { since, until }),
  ]);
  return {
    since,
    until,
    /** The account when days of the period are missing. */
    missing,
    /** A lead of it has a cost: it is for leads of forms, and every day was read. */
    costs: !missing.length && !ads.other_goal && !known.elsewhere.ad.has(found.id),
    totals: {
      spend: num(ads.spend),
      impressions: num(ads.impressions),
      clicks: num(ads.clicks),
      results: ads.results === null ? null : Number(ads.results),
      resultType: ads.result_type,
      linkClicks: orNull(ads.link_clicks),
      linkImpressions: orNull(ads.link_impressions),
      landingPageViews: orNull(ads.landing_page_views),
      videoPlays: orNull(ads.video_plays),
      videoImpressions: orNull(ads.video_impressions),
      thruplays: orNull(ads.thruplays),
      holdPlays: orNull(ads.hold_plays),
      leads: num(leads.leads),
      meetings: num(leads.meetings),
      qualified: num(leads.qualified),
      won: num(leads.won),
      revenue: leads.revenue === null ? null : Number(leads.revenue),
    },
    trend,
    recent,
  };
}

/** Which of these ids are ads the team has (statistics rows link only those to the ad page). */
export async function adsWithPreview(adIds: string[]): Promise<Set<string>> {
  if (!adIds.length) return new Set();
  const rows = await db.select({ id: ad.id }).from(ad).innerJoin(adAccount, eq(adAccount.id, ad.adAccountId)).where(inArray(ad.id, adIds));
  return new Set(rows.map((r) => r.id));
}

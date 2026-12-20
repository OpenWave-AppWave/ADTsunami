import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { ad, adAccount, adMedia, campaign, lead, metaConnection } from "@/db/schema";
import { type AdStatus, type CreativeRead, type PreviewFormat, storedCreative } from "@/lib/ad-preview";
import { fetchThumbnail, isThumbnailType, MAX_MEDIA_IMAGE, MEMBER_TIMEOUT_MS, WORKER_TIMEOUT_MS } from "@/lib/ads-http";
import type { Outcome } from "@/lib/ads-types";
import { backoffMs, syncWindow } from "@/lib/ads-sync";
import { nativeCredentials, zernioSetting } from "@/lib/connections";
import { db } from "@/lib/db";
import * as graph from "@/lib/meta-graph";
import { allow } from "@/lib/rate-limit";
import * as zernio from "@/lib/zernio";

/**
 * Ad previews (feature 008): the worker reads what tracked accounts' ads look like and stores their images; members
 * see them on the ad account page, the ad page, statistics, leads and the generator. Meta is reached only through
 * the ad account's own connection (native Graph or its Zernio login). Creative texts are never logged.
 */

const CREATIVES_PER_TICK = 20;
const STALE_MS = 24 * 60 * 60_000;
export const GALLERY_PAGE_SIZE = 24;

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
        .onConflictDoUpdate({ target: [adMedia.adId, adMedia.position], set: { bytes: got.bytes, type: got.type, fetchedAt: now } });
    }
  });
}

const fetchImage = (url: string) => fetchThumbnail(url, MAX_MEDIA_IMAGE);

/** One tick: up to 20 ads of tracked accounts whose creative is missing or older than 24 h; failures back off 5 min … 6 h. */
export async function refreshCreatives(now = new Date(), deps: PreviewDeps = {}, signal?: AbortSignal) {
  const due = await db
    .select({ id: ad.id, adAccountId: adAccount.id, failures: ad.creativeFailures })
    .from(ad)
    .innerJoin(adAccount, eq(adAccount.id, ad.adAccountId))
    .where(
      and(
        eq(adAccount.tracked, true),
        or(isNull(ad.creativeFetchedAt), lt(ad.creativeFetchedAt, new Date(now.getTime() - STALE_MS))),
        or(isNull(ad.creativeRetryAt), lt(ad.creativeRetryAt, now)),
      ),
    )
    .orderBy(sql`${ad.creativeFetchedAt} asc nulls first`, asc(ad.id))
    .limit(CREATIVES_PER_TICK);
  const sources = new Map<string, Source | null>();
  let read = 0;
  for (const row of due) {
    signal?.throwIfAborted();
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
    } else {
      await db
        .update(ad)
        .set({ creativeFailures: row.failures + 1, creativeRetryAt: new Date(now.getTime() + backoffMs(row.failures + 1)), updatedAt: now })
        .where(eq(ad.id, row.id));
    }
  }
  return { due: due.length, read };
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
      adsetName: ad.adsetName,
      status: ad.status,
      creative: ad.creative,
      creativeFetchedAt: ad.creativeFetchedAt,
      hasThumbnail: sql<boolean>`${ad.thumbnail} is not null`,
      connectionKind: metaConnection.kind,
    })
    .from(ad)
    .innerJoin(adAccount, eq(adAccount.id, ad.adAccountId))
    .leftJoin(campaign, eq(campaign.id, ad.campaignId))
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

/** One stored image of an ad the team has, or null. */
export async function mediaFor(adId: string, position: number) {
  if (!Number.isInteger(position) || position < 0 || position > 10 || !(await adForTeam(adId))) return null;
  const [row] = await db.select({ bytes: adMedia.bytes, type: adMedia.type }).from(adMedia).where(and(eq(adMedia.adId, adId), eq(adMedia.position, position)));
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

export type GalleryFilters = { campaign?: string; status?: "active" | "paused" | "other"; q?: string };

/** Gallery filters from the URL, validated. */
export function parseGalleryFilters(params: Record<string, string | string[] | undefined>): GalleryFilters & { page: number } {
  const one = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : "");
  const status = one("status");
  return {
    campaign: /^\d{1,32}$/.test(one("campaign")) ? one("campaign") : undefined,
    status: status === "active" || status === "paused" || status === "other" ? status : undefined,
    q: one("q").trim().slice(0, 200) || undefined,
    page: Math.min(Math.max(1, Math.floor(Number(one("page"))) || 1), 10_000),
  };
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const orNull = (v: string | null) => (v === null ? null : Number(v));

/**
 * The ads of one ad account with results in its 30-day window or with leads, newest activity first, 24 per page:
 * spend and leads (cohort: created in the window, the account's time zone) per ad.
 */
export async function adGallery(account: { id: string; timeZone: string }, filters: GalleryFilters, page: number) {
  const { since, until } = syncWindow(account.timeZone);
  const like = filters.q ? `%${filters.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const where = sql.join(
    [
      sql`ad.ad_account_id = ${account.id}`,
      filters.campaign ? sql`ad.campaign_id = ${filters.campaign}` : null,
      filters.status === "active" ? sql`ad.status = 'active'` : filters.status === "paused" ? sql`ad.status = 'paused'` : filters.status === "other" ? sql`(ad.status is null or ad.status not in ('active', 'paused'))` : null,
      like ? sql`ad.name ilike ${like}` : null,
      sql`(s.ad_id is not null or le.ad_id is not null)`,
    ].filter((p) => p !== null),
    sql` and `,
  );
  const { rows } = await db.execute<Record<string, string | boolean | null>>(sql`
    with s as (
      select ad_id, sum(spend) spend, max(day) last_day from ad_day where ad_account_id = ${account.id} and day between ${since} and ${until} group by 1
    ), le as (
      select l.ad_id, count(*) leads, count(*) filter (where l.qualified_at is not null) qualified, max(l.created_time) last_lead
      from lead l join ad_account a on a.id = l.ad_account_id
      where l.ad_account_id = ${account.id} and l.ad_id is not null
        and (l.created_time at time zone 'UTC' at time zone a.time_zone)::date between ${since} and ${until}
      group by 1
    )
    select ad.id, ad.name, ad.status, coalesce(c.name, ad.campaign_name) campaign_name, ad.thumbnail is not null has_thumbnail,
      exists (select 1 from ad_media m where m.ad_id = ad.id and m.position = 0) has_media,
      s.spend, le.leads, le.qualified, count(*) over () total
    from ad left join s on s.ad_id = ad.id left join le on le.ad_id = ad.id left join campaign c on c.id = ad.campaign_id
    where ${where}
    order by greatest(s.last_day::timestamp, le.last_lead) desc nulls last, ad.id desc
    limit ${GALLERY_PAGE_SIZE} offset ${(page - 1) * GALLERY_PAGE_SIZE}`);
  return {
    total: rows.length ? num(rows[0].total) : 0,
    ads: rows.map((r) => {
      const spend = num(r.spend);
      const leads = num(r.leads);
      return {
        id: r.id as string,
        name: (r.name as string | null) ?? (r.id as string),
        status: (r.status as AdStatus | null) ?? null,
        campaignName: r.campaign_name as string | null,
        image: r.has_media ? ("media" as const) : r.has_thumbnail ? ("thumbnail" as const) : null,
        spend,
        leads,
        qualified: num(r.qualified),
        cpl: leads > 0 ? spend / leads : null,
      };
    }),
  };
}

/** Campaigns the gallery can filter by: those of the account's ads. */
export async function galleryCampaigns(accountId: string) {
  return db
    .selectDistinct({ id: ad.campaignId, name: sql<string>`coalesce(${campaign.name}, ${ad.campaignName}, ${ad.campaignId})` })
    .from(ad)
    .leftJoin(campaign, eq(campaign.id, ad.campaignId))
    .where(and(eq(ad.adAccountId, accountId), sql`${ad.campaignId} is not null`))
    .orderBy(sql`2`);
}

/** The ad page's 30-day results (FR: spend … revenue), its daily trend and its last 10 leads. */
export async function adResults(found: { id: string; adAccountId: string; timeZone: string; currency: string }) {
  const { since, until } = syncWindow(found.timeZone);
  const [[ads], [leads], trend, recent] = await Promise.all([
    db
      .execute<Record<string, string | null>>(
        // Feature 020: figures stored before they were read are null; their ratios count only days that carry them.
        sql`select coalesce(sum(spend), 0) spend, coalesce(sum(impressions), 0) impressions, coalesce(sum(clicks), 0) clicks, sum(results) results, max(result_type) result_type,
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
          where l.ad_id = ${found.id} and (l.created_time at time zone 'UTC' at time zone a.time_zone)::date between ${since} and ${until}`,
      )
      .then((r) => r.rows),
    db
      .execute<{ day: string; spend: string; leads: string }>(
        sql`select g.day::date::text as day,
          coalesce((select sum(spend) from ad_day d where d.ad_id = ${found.id} and d.day = g.day::date), 0) spend,
          (select count(*) from lead l join ad_account a on a.id = l.ad_account_id
            where l.ad_id = ${found.id} and (l.created_time at time zone 'UTC' at time zone a.time_zone)::date = g.day::date) leads
          from generate_series(${since}::date, ${until}::date, interval '1 day') g(day) order by 1`,
      )
      .then((r) => r.rows.map((d) => ({ day: d.day, spend: num(d.spend), leads: num(d.leads) }))),
    db
      .select({ id: lead.id, createdTime: lead.createdTime, fullName: lead.fullName, email: lead.email, stage: lead.stage, erasedAt: lead.erasedAt, contentMissing: lead.contentMissing })
      .from(lead)
      .where(and(eq(lead.adId, found.id), eq(lead.adAccountId, found.adAccountId)))
      .orderBy(desc(lead.createdTime))
      .limit(10),
  ]);
  return {
    since,
    until,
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

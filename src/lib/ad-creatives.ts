import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { ad, adAccount, lead, metaConnection } from "@/db/schema";
import { fetchThumbnail, MEMBER_TIMEOUT_MS } from "@/lib/ads-http";
import type { AdInfo, Outcome } from "@/lib/ads-types";
import { backoffMs, later } from "@/lib/ads-sync";
import { nativeCredentials, zernioSetting } from "@/lib/connections";
import { db } from "@/lib/db";
import { leadIntake } from "@/lib/lead-alerts";
import * as graph from "@/lib/meta-graph";
import { toStorable } from "@/lib/storable";
import * as zernio from "@/lib/zernio";

const ADS_PER_TICK = 20;
/** One way to read an ad, with the connection whose limits it uses. */
export type AdSource = { connectionId: string | null; read: (adId: string) => Promise<Outcome<AdInfo | null>> };
export type CreativeDeps = { sources?: AdSource[]; thumbnail?: typeof fetchThumbnail; signal?: AbortSignal; deadline?: number };

/** Who can read an ad: the native connection first (its `account_id` is Meta's own), then Zernio. One that waits for its limits is left out; then not `all` are there. */
async function adSources(now: Date): Promise<{ sources: AdSource[]; all: boolean }> {
  // Shorter than the worker's other calls: while one source gives no answer, the other still gets its time.
  const options = { timeoutMs: MEMBER_TIMEOUT_MS };
  const free = (c: { waitUntil: Date | null }) => !c.waitUntil || c.waitUntil < now;
  const sources: AdSource[] = [];
  const [native] = await db.select().from(metaConnection).where(and(eq(metaConnection.kind, "native"), eq(metaConnection.status, "ok")));
  let all = !native || free(native);
  if (native && all) {
    const credentials = nativeCredentials(native);
    sources.push({ connectionId: native.id, read: (id) => graph.readAd(credentials, id, options) });
  }
  const setting = await zernioSetting();
  if (setting) {
    const logins = await db.select({ id: metaConnection.id, accountId: metaConnection.zernioAccountId, waitUntil: metaConnection.waitUntil }).from(metaConnection).where(and(eq(metaConnection.kind, "zernio"), eq(metaConnection.status, "ok")));
    const login = logins.find(free);
    if (login || !logins.length) sources.push({ connectionId: login?.id ?? null, read: (id) => zernio.readAd(setting.key, id, login?.accountId ?? null, options) });
    else all = false;
  }
  return { sources, all };
}

/**
 * Stores a read ad and settles its waiting leads (FR-002): an ad of an ad account we reach links them to it; any
 * other ad account means the leads are not ours and they are deleted.
 */
export async function applyAd(info: AdInfo, now = new Date()) {
  await db.transaction(async (tx) => {
    await tx
      .update(ad)
      .set({
        adAccountId: info.adAccountId,
        campaignId: info.campaignId,
        adsetId: info.adsetId,
        name: info.name,
        adsetName: info.adsetName,
        campaignName: info.campaignName,
        creativeId: info.creativeId,
        thumbnailUrl: info.thumbnailUrl && toStorable(info.thumbnailUrl, 4000),
        fetchedAt: now,
        failures: 0,
        retryAt: null,
        updatedAt: now,
      })
      .where(eq(ad.id, info.id));
    const [ours] = await tx.select({ id: adAccount.id }).from(adAccount).where(eq(adAccount.id, info.adAccountId));
    const waiting = and(eq(lead.adId, info.id), isNull(lead.adAccountId));
    if (!ours) {
      await tx.delete(lead).where(waiting);
      return;
    }
    const linked = await tx
      .update(lead)
      .set({ adAccountId: info.adAccountId, campaignId: sql`coalesce(${lead.campaignId}, ${info.campaignId})`, adsetId: sql`coalesce(${lead.adsetId}, ${info.adsetId})` })
      .where(waiting)
      .returning({ id: lead.id });
    await leadIntake(
      tx,
      linked.map((l) => l.id),
      now,
    );
  });
}

/**
 * One tick: reads up to 20 unknown ads with a lead or results (failures back off 5 min … 6 h; those with a lead first,
 * because the lead waits for the answer), then downloads their missing thumbnails. Nothing begins after `deadline`. A
 * source that gives no answer in time or says to wait is not asked again in this tick; an ad that not
 * every source could be asked about has not failed and is due again in 5 minutes.
 */
export async function resolveAds(now = new Date(), deps: CreativeDeps = {}) {
  const hasLead = sql`exists (select 1 from lead l where l.ad_id = "ad"."id")`;
  const pending = await db
    .select({ id: ad.id, failures: ad.failures, adAccountId: ad.adAccountId })
    .from(ad)
    .leftJoin(adAccount, eq(adAccount.id, ad.adAccountId))
    .where(and(isNull(ad.fetchedAt), or(isNull(adAccount.waitUntil), lt(adAccount.waitUntil, now)), or(isNull(ad.retryAt), lt(ad.retryAt, now)), sql`(${hasLead} or exists (select 1 from ad_day d where d.ad_id = "ad"."id"))`))
    .orderBy(sql`${hasLead} desc`, asc(ad.updatedAt))
    .limit(ADS_PER_TICK);
  let { sources, all } = deps.sources ? { sources: deps.sources, all: true } : pending.length ? await adSources(now) : { sources: [], all: true };
  const late = () => {
    deps.signal?.throwIfAborted();
    return deps.deadline !== undefined && Date.now() > deps.deadline;
  };
  let resolved = 0;
  for (const row of pending) {
    if (!sources.length || late()) break;
    let info: AdInfo | null = null;
    let asked = all;
    for (const source of sources) {
      if (late()) {
        asked = false;
        break;
      }
      const result = await source.read(row.id);
      if (result.ok && result.value) {
        info = result.value;
        break;
      }
      if (result.ok || (result.error.kind !== "rate_limited" && !(result.error.kind === "transient" && result.error.code === "timeout"))) continue;
      sources = sources.filter((s) => s !== source);
      all = false;
      if (result.error.kind !== "rate_limited") continue;
      asked = false;
      if (result.error.local) continue;
      // The ad's own account waits; of an ad nobody knows yet, only the connection can.
      if (row.adAccountId) await db.update(adAccount).set({ waitUntil: later(adAccount.waitUntil, result.error.until) }).where(eq(adAccount.id, row.adAccountId));
      else if (source.connectionId) await db.update(metaConnection).set({ waitUntil: later(metaConnection.waitUntil, result.error.until) }).where(eq(metaConnection.id, source.connectionId));
    }
    // One that cannot be stored waits like one that cannot be read: first in line, it would hold up the others for ever.
    const stored = info && (await applyAd({ ...info, id: row.id }, now).then(() => true, () => false));
    if (stored) resolved++;
    else if (!info && !asked) await db.update(ad).set({ retryAt: new Date(now.getTime() + backoffMs(1)), updatedAt: now }).where(eq(ad.id, row.id));
    else {
      await db.update(ad).set({ failures: row.failures + 1, retryAt: new Date(now.getTime() + backoffMs(row.failures + 1)), updatedAt: now }).where(eq(ad.id, row.id));
    }
  }
  const thumbnails = await db
    .select({ id: ad.id, url: ad.thumbnailUrl })
    .from(ad)
    .where(and(isNotNull(ad.fetchedAt), isNull(ad.thumbnailFetchedAt), isNotNull(ad.thumbnailUrl), inArray(ad.adAccountId, db.select({ id: adAccount.id }).from(adAccount))))
    .limit(ADS_PER_TICK);
  let images = 0;
  for (const row of thumbnails) {
    if (late()) break;
    // One attempt: Meta's address expires, so a failure leaves the placeholder.
    const image = row.url ? await (deps.thumbnail ?? fetchThumbnail)(row.url, undefined, MEMBER_TIMEOUT_MS) : null;
    await db
      .update(ad)
      .set({ thumbnail: image?.bytes ?? null, thumbnailType: image?.type ?? null, thumbnailFetchedAt: now, updatedAt: now })
      .where(eq(ad.id, row.id));
    if (image) images++;
  }
  return { ads: resolved, thumbnails: images };
}

import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { ad, adAccount, lead, metaConnection } from "@/db/schema";
import { fetchThumbnail, WORKER_TIMEOUT_MS } from "@/lib/ads-http";
import type { AdInfo, Outcome } from "@/lib/ads-types";
import { backoffMs } from "@/lib/ads-sync";
import { nativeCredentials, zernioSetting } from "@/lib/connections";
import { db } from "@/lib/db";
import { leadIntake } from "@/lib/lead-alerts";
import * as graph from "@/lib/meta-graph";
import { toStorable } from "@/lib/storable";
import * as zernio from "@/lib/zernio";

const ADS_PER_TICK = 20;
type ReadAd = (adId: string) => Promise<Outcome<AdInfo | null>>;
export type CreativeDeps = { readers?: ReadAd[]; thumbnail?: typeof fetchThumbnail };

/** Who can read an ad: the native connection first (its `account_id` is Meta's own), then Zernio. */
async function adReaders(): Promise<ReadAd[]> {
  const options = { timeoutMs: WORKER_TIMEOUT_MS };
  const readers: ReadAd[] = [];
  const [native] = await db.select().from(metaConnection).where(and(eq(metaConnection.kind, "native"), eq(metaConnection.status, "ok")));
  if (native) {
    const credentials = nativeCredentials(native);
    readers.push((id) => graph.readAd(credentials, id, options));
  }
  const setting = await zernioSetting();
  if (setting) {
    const [connection] = await db.select({ accountId: metaConnection.zernioAccountId }).from(metaConnection).where(and(eq(metaConnection.kind, "zernio"), eq(metaConnection.status, "ok")));
    readers.push((id) => zernio.readAd(setting.key, id, connection?.accountId ?? null, options));
  }
  return readers;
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
 * because the lead waits for the answer), then downloads their missing thumbnails.
 */
export async function resolveAds(now = new Date(), deps: CreativeDeps = {}) {
  const hasLead = sql`exists (select 1 from lead l where l.ad_id = "ad"."id")`;
  const pending = await db
    .select({ id: ad.id, failures: ad.failures })
    .from(ad)
    .where(and(isNull(ad.fetchedAt), or(isNull(ad.retryAt), lt(ad.retryAt, now)), sql`(${hasLead} or exists (select 1 from ad_day d where d.ad_id = "ad"."id"))`))
    .orderBy(sql`${hasLead} desc`, asc(ad.updatedAt))
    .limit(ADS_PER_TICK);
  const readers = pending.length ? (deps.readers ?? (await adReaders())) : [];
  let resolved = 0;
  for (const row of pending) {
    let info: AdInfo | null = null;
    for (const read of readers) {
      const result = await read(row.id);
      if (result.ok && result.value) {
        info = result.value;
        break;
      }
    }
    // One that cannot be stored waits like one that cannot be read: first in line, it would hold up the others for ever.
    const stored = info && (await applyAd({ ...info, id: row.id }, now).then(() => true, () => false));
    if (stored) resolved++;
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
    // One attempt: Meta's address expires, so a failure leaves the placeholder.
    const image = row.url ? await (deps.thumbnail ?? fetchThumbnail)(row.url) : null;
    await db
      .update(ad)
      .set({ thumbnail: image?.bytes ?? null, thumbnailType: image?.type ?? null, thumbnailFetchedAt: now, updatedAt: now })
      .where(eq(ad.id, row.id));
    if (image) images++;
  }
  return { ads: resolved, thumbnails: images };
}

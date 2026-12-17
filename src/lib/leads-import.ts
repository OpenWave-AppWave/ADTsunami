import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { ad, adAccount, appSetting, campaign, lead, leadEvent, type LeadConsent, metaConnection } from "@/db/schema";
import { resolveAds } from "@/lib/ad-creatives";
import { WORKER_TIMEOUT_MS } from "@/lib/ads-http";
import type { Outcome } from "@/lib/ads-types";
import { nativeCredentials, zernioSetting } from "@/lib/connections";
import { db, withoutQueryValues } from "@/lib/db";
import { leadIntake } from "@/lib/lead-alerts";
import { type LeadContent, mapConsents, mapLeadFields } from "@/lib/lead-fields";
import * as graph from "@/lib/meta-graph";
import { toStorable } from "@/lib/storable";
import type { Tx } from "@/lib/team";
import * as zernio from "@/lib/zernio";

const POLL_EVERY_MS = 5 * 60_000;
// The first poll of a source reaches this far back; later polls start at the newest lead seen.
const BACKFILL_S = 30 * 86_400;
// Leads can be stored at the source a little after their created time: each poll overlaps the last one.
const OVERLAP_S = 60;

/** A lead from either source, already mapped; `adNames` are the names a native lead carries. */
type Incoming = {
  metaLeadId: string;
  source: "zernio" | "native";
  connectionId: string | null;
  pageId: string | null;
  formId: string | null;
  formName: string | null;
  adId: string | null;
  adsetId: string | null;
  campaignId: string | null;
  organic: boolean;
  platform: "facebook" | "instagram" | null;
  createdTime: Date;
  content: LeadContent | null;
  consents: LeadConsent[] | null;
  adNames?: { name: string | null; adsetName: string | null; campaignName: string | null };
};

/**
 * Stores one lead once by its Meta id (FR-001, FR-002). A paid lead is dropped when its known ad belongs to an ad
 * account no connection reaches; an unknown ad is queued for the worker, which drops the lead then if it is not ours.
 * Organic leads are filtered by the caller (the Page or Zernio account must be ours). A re-import fills only what is
 * missing, and never touches an erased lead (FR-011).
 */
export async function storeLead(tx: Tx, input: Incoming, now = new Date()): Promise<"stored" | "updated" | "dropped"> {
  let adAccountId: string | null = null;
  if (input.adId) {
    const [known] = await tx.select({ adAccountId: ad.adAccountId, fetchedAt: ad.fetchedAt, ours: adAccount.id }).from(ad).leftJoin(adAccount, eq(adAccount.id, ad.adAccountId)).where(eq(ad.id, input.adId));
    if (known?.fetchedAt && !known.ours) return "dropped";
    adAccountId = known?.ours ?? null;
    if (!adAccountId && input.campaignId) {
      const [found] = await tx.select({ adAccountId: campaign.adAccountId }).from(campaign).where(eq(campaign.id, input.campaignId));
      adAccountId = found?.adAccountId ?? null;
    }
    if (!known) {
      const names = input.adNames;
      await tx
        .insert(ad)
        .values({ id: input.adId, campaignId: input.campaignId, adsetId: input.adsetId, name: names?.name ?? null, adsetName: names?.adsetName ?? null, campaignName: names?.campaignName ?? null })
        .onConflictDoNothing();
    }
  }
  const content = input.content;
  const [row] = await tx
    .insert(lead)
    .values({
      metaLeadId: input.metaLeadId,
      source: input.source,
      connectionId: input.connectionId,
      pageId: input.pageId,
      formId: input.formId,
      formName: input.formName,
      adId: input.adId,
      adsetId: input.adsetId,
      campaignId: input.campaignId,
      adAccountId,
      organic: input.organic,
      platform: input.platform,
      createdTime: input.createdTime,
      fullName: content?.fullName ?? null,
      email: content?.email ?? null,
      phone: content?.phone ?? null,
      answers: content?.answers ?? [],
      consents: input.consents,
      contentMissing: !content,
    })
    .onConflictDoUpdate({
      target: lead.metaLeadId,
      set: {
        connectionId: sql`coalesce(${lead.connectionId}, excluded.connection_id)`,
        pageId: sql`coalesce(${lead.pageId}, excluded.page_id)`,
        formId: sql`coalesce(${lead.formId}, excluded.form_id)`,
        formName: sql`coalesce(${lead.formName}, excluded.form_name)`,
        adId: sql`coalesce(${lead.adId}, excluded.ad_id)`,
        adsetId: sql`coalesce(${lead.adsetId}, excluded.adset_id)`,
        campaignId: sql`coalesce(${lead.campaignId}, excluded.campaign_id)`,
        adAccountId: sql`coalesce(${lead.adAccountId}, excluded.ad_account_id)`,
        platform: sql`coalesce(${lead.platform}, excluded.platform)`,
        fullName: sql`coalesce(${lead.fullName}, excluded.full_name)`,
        email: sql`coalesce(${lead.email}, excluded.email)`,
        phone: sql`coalesce(${lead.phone}, excluded.phone)`,
        answers: sql`case when ${lead.answers} = '[]'::jsonb then excluded.answers else ${lead.answers} end`,
        consents: sql`coalesce(${lead.consents}, excluded.consents)`,
        contentMissing: sql`${lead.contentMissing} and excluded.content_missing`,
      },
      setWhere: sql`${lead.erasedAt} is null`,
    })
    .returning({ id: lead.id, inserted: sql<boolean>`xmax = 0` });
  if (!row) return "updated";
  if (row.inserted) await tx.insert(leadEvent).values({ leadId: row.id, type: "imported", toValue: input.source });
  // Routing and the new-lead alert, once the lead is known to be ours (a re-import or redelivery finds it handled).
  await leadIntake(tx, [row.id], now);
  return row.inserted ? "stored" : "updated";
}

const createdAt = (value: string | null | undefined, now: Date) => {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? now : new Date(Math.min(time, now.getTime()));
};

/** One Zernio lead (poll or `lead.received`): Meta only; organic only through a Zernio account of ours. */
export async function importZernioLead(tx: Tx, raw: zernio.ZernioLead, now = new Date()): Promise<"stored" | "updated" | "dropped"> {
  if (raw.platform !== "meta") return "dropped";
  const [connection] = raw.accountId
    ? await tx.select({ id: metaConnection.id }).from(metaConnection).where(and(eq(metaConnection.kind, "zernio"), eq(metaConnection.zernioAccountId, raw.accountId)))
    : [];
  const organic = Boolean(raw.isOrganic) || !raw.adId;
  if (organic && !connection) return "dropped";
  const fieldData = Array.isArray(raw.fieldData) && raw.fieldData.length ? raw.fieldData : raw.fields;
  return storeLead(tx, {
    metaLeadId: raw.leadgenId,
    source: "zernio",
    connectionId: connection?.id ?? null,
    pageId: null,
    formId: raw.formId ?? null,
    formName: raw.formName ? toStorable(raw.formName) : null,
    adId: organic ? null : (raw.adId ?? null),
    adsetId: organic ? null : (raw.adsetId ?? null),
    campaignId: organic ? null : (raw.campaignId ?? null),
    organic,
    platform: raw.publisherPlatform ?? null,
    createdTime: createdAt(raw.createdTime, now),
    content: raw.contentNotRetained ? null : mapLeadFields(fieldData),
    consents: raw.contentNotRetained ? null : mapConsents(raw.consents),
  }, now);
}

/** A `lead.received` whose object came without the lead: the next tick polls Zernio instead of waiting 5 minutes. */
export async function pollZernioSoon(tx: Tx) {
  await tx.update(appSetting).set({ value: sql`jsonb_set(${appSetting.value}::jsonb, '{polledAt}', '0')::text` }).where(eq(appSetting.name, "leads_cursor_zernio"));
}

const zernioCursor = z.object({ since: z.number(), polledAt: z.number() });
const nativeCursor = z.object({ polledAt: z.number(), forms: z.record(z.string(), z.number()) });

async function readCursor<T>(name: "leads_cursor_zernio" | "leads_cursor_native", schema: z.ZodType<T>): Promise<T | null> {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, name));
  return row ? (schema.safeParse(JSON.parse(row.value)).data ?? null) : null;
}

async function writeCursor(name: "leads_cursor_zernio" | "leads_cursor_native", value: object) {
  const row = { value: JSON.stringify(value), updatedAt: new Date() };
  await db.insert(appSetting).values({ name, ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
}

const unix = (date: Date) => Math.floor(date.getTime() / 1000);
const due = (cursor: { polledAt: number } | null, now: Date) => !cursor || now.getTime() - cursor.polledAt >= POLL_EVERY_MS;

/** Polls Zernio's `GET /leads` when due (every 5 minutes, backfill to the webhook); the number of leads read, or null. */
export async function pollZernioLeads(now = new Date(), api: Pick<typeof zernio, "listLeads"> = zernio): Promise<number | null> {
  const setting = await zernioSetting();
  const cursor = await readCursor("leads_cursor_zernio", zernioCursor);
  if (!setting || !due(cursor, now)) return null;
  let newest = cursor?.since ?? unix(now) - BACKFILL_S;
  const result = await api.listLeads(setting.key, Math.max(1, newest - OVERLAP_S), { timeoutMs: WORKER_TIMEOUT_MS });
  if (result.ok) {
    for (const raw of result.value) {
      await db.transaction((tx) => importZernioLead(tx, raw, now));
      newest = Math.max(newest, unix(createdAt(raw.createdTime, now)));
    }
  } else console.warn(`leads: Zernio poll failed (${result.error.kind === "rate_limited" ? "rate_limited" : result.error.code})`);
  await writeCursor("leads_cursor_zernio", { since: newest, polledAt: now.getTime() });
  return result.ok ? result.value.length : 0;
}

const PLATFORMS: Record<string, "facebook" | "instagram"> = { fb: "facebook", facebook: "facebook", ig: "instagram", instagram: "instagram" };

/** A native lead of one of our Pages' forms. */
function nativeIncoming(raw: graph.GraphLead, connectionId: string, pageId: string, form: { id: string; name: string }, now: Date): Incoming {
  const organic = Boolean(raw.is_organic) || !raw.ad_id;
  return {
    metaLeadId: raw.id,
    source: "native",
    connectionId,
    pageId,
    formId: raw.form_id ?? form.id,
    formName: form.name,
    adId: organic ? null : (raw.ad_id ?? null),
    adsetId: organic ? null : (raw.adset_id ?? null),
    campaignId: organic ? null : (raw.campaign_id ?? null),
    organic,
    platform: (raw.platform && PLATFORMS[raw.platform.toLowerCase()]) || null,
    createdTime: createdAt(raw.created_time, now),
    content: mapLeadFields(raw.field_data),
    consents: mapConsents(raw.custom_disclaimer_responses),
    adNames: { name: raw.ad_name ? toStorable(raw.ad_name) : null, adsetName: raw.adset_name ? toStorable(raw.adset_name) : null, campaignName: raw.campaign_name ? toStorable(raw.campaign_name) : null },
  };
}

type GraphApi = Pick<typeof graph, "listPages" | "leadForms" | "formLeads">;

/**
 * Polls the native connection's Pages when due: Page tokens, their forms, each form's leads since its cursor. A Page
 * without a token or whose forms cannot be read is skipped quietly and shown as not readable (`lead_pages`).
 */
export async function pollNativeLeads(now = new Date(), api: GraphApi = graph): Promise<number | null> {
  const [connection] = await db.select().from(metaConnection).where(and(eq(metaConnection.kind, "native"), eq(metaConnection.status, "ok")));
  const cursor = await readCursor("leads_cursor_native", nativeCursor);
  if (!connection || connection.leadScopesOk === false || !due(cursor, now)) return null;
  const credentials = nativeCredentials(connection);
  const forms = { ...cursor?.forms };
  const options = { timeoutMs: WORKER_TIMEOUT_MS };
  let read = 0;
  const pages = await api.listPages(credentials, options);
  if (pages.ok) {
    const leadPages: { id: string; name: string; readable: boolean }[] = [];
    let limited = false;
    for (const page of pages.value) {
      const listed: Outcome<{ id: string; name: string }[]> | null = page.token && !limited ? await api.leadForms(credentials.appSecret, page.token, page.id, options) : null;
      leadPages.push({ id: page.id, name: page.name, readable: Boolean(listed?.ok) });
      if (!listed?.ok || !page.token) {
        limited ||= listed?.ok === false && listed.error.kind === "rate_limited";
        continue;
      }
      for (const form of listed.value) {
        if (limited) break;
        let newest = forms[form.id] ?? unix(now) - BACKFILL_S;
        const leads = await api.formLeads(credentials.appSecret, page.token, form.id, Math.max(0, newest - OVERLAP_S), options);
        if (!leads.ok) {
          limited = leads.error.kind === "rate_limited";
          continue;
        }
        for (const raw of leads.value) {
          await db.transaction((tx) => storeLead(tx, nativeIncoming(raw, connection.id, page.id, form, now), now));
          newest = Math.max(newest, unix(createdAt(raw.created_time, now)));
        }
        forms[form.id] = newest;
        read += leads.value.length;
      }
    }
    await db.update(metaConnection).set({ leadPages }).where(eq(metaConnection.id, connection.id));
  } else console.warn(`leads: native Pages not listed (${pages.error.kind === "rate_limited" ? "rate_limited" : pages.error.code})`);
  await writeCursor("leads_cursor_native", { polledAt: now.getTime(), forms });
  return read;
}

/** One worker tick: due polls of both sources, then ads and thumbnails of new leads. */
export async function runLeadsSync(now = new Date()) {
  const zernioRead = await withoutQueryValues(pollZernioLeads(now));
  const nativeRead = await withoutQueryValues(pollNativeLeads(now));
  const ads = await withoutQueryValues(resolveAds(now));
  // A paid lead whose ad could not be resolved in 2 days cannot be shown to be ours (FR-002): its data is not kept.
  await db.delete(lead).where(and(eq(lead.organic, false), isNull(lead.adAccountId), lt(lead.receivedAt, new Date(now.getTime() - 2 * 86_400_000))));
  return { zernio: zernioRead, native: nativeRead, ...ads };
}

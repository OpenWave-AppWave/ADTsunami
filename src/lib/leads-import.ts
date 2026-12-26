import { and, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { ad, adAccount, appSetting, campaign, lead, leadEvent, type LeadConsent, metaConnection } from "@/db/schema";
import { resolveAds } from "@/lib/ad-creatives";
import { WORKER_TIMEOUT_MS } from "@/lib/ads-http";
import type { ProviderError, Outcome } from "@/lib/ads-types";
import { nativeCredentials, zernioSetting } from "@/lib/connections";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { formWords } from "@/lib/form-words";
import { BACKFILL_S, type Cursor, FORM_FRESH_MS, readCursor, saveCursor, startCursor } from "@/lib/lead-cursors";
import { leadIntake } from "@/lib/lead-alerts";
import { type LeadContent, mapConsents, mapLeadFields } from "@/lib/lead-fields";
import * as graph from "@/lib/meta-graph";
import { toStorable } from "@/lib/storable";
import type { Tx } from "@/lib/team";
import * as zernio from "@/lib/zernio";

const POLL_EVERY_MS = 5 * 60_000;
// Zernio's lead Pages: whether each login can read them, and their forms' leads read one by one.
const PAGES_EVERY_MS = 15 * 60_000;
const LEAD_OBJECTIVES = ["OUTCOME_LEADS", "LEAD_GENERATION"];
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
  // What an answer gives away is judged by its question, and a key may end before the question says what it asks for.
  const words = content?.answers.length ? await formWords(input.formId, tx) : null;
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
      answers: content?.answers.map((a) => ({ ...a, question: words?.questions.get(a.key)?.text ?? a.question })) ?? [],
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

// Meta had no lead ads before: an earlier time is not one, and Postgres cannot store every year a source may send.
const EARLIEST = Date.UTC(2010, 0);
const createdAt = (value: string | null | undefined, now: Date) => {
  const time = value ? Date.parse(value) : Number.NaN;
  return !(time >= EARLIEST) ? now : new Date(Math.min(time, now.getTime()));
};

/** One Zernio lead (poll, a form read on `pageId`, or `lead.received`): Meta only; organic only through a Zernio account of ours. */
export async function importZernioLead(tx: Tx, raw: zernio.ZernioLead, now = new Date(), pageId: string | null = null): Promise<"stored" | "updated" | "dropped"> {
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
    pageId,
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

const unix = (date: Date) => Math.floor(date.getTime() / 1000);

/** Stores one lead by itself; false for one that Postgres cannot hold, which is left out. Anything else stops the read, which is then repeated. */
async function storeAlone(store: (tx: Tx) => Promise<unknown>): Promise<boolean> {
  try {
    await db.transaction(store);
    return true;
  } catch (error) {
    const code = String((error as { cause?: { code?: unknown } }).cause?.code);
    if (!code.startsWith("22")) throw error;
    console.error(`leads: a lead was not stored (${code})`);
    return false;
  }
}

/** One source's part of a tick, however many forms and slow answers it has: all of them, each with a last slow answer, end before the job does (10 minutes). */
const limits = (minutes: number) => ({ timeoutMs: WORKER_TIMEOUT_MS, deadline: Date.now() + minutes * 60_000 });

type Window = { since: number; until?: number };
type ReadWindow = Window & { read: number; whole: boolean; dropped: boolean };

/**
 * Reads and stores the leads of one window and answers where the next one starts. A window that holds more than one read
 * gives is halved until a read gets all of it; what a cut read did bring is stored too (each lead once). `whole`: this
 * read brought everything up to now; not when it says it may lack some (`unsure`) or a lead could not be read or stored
 * (`dropped`).
 */
async function readWindow<L>(
  at: Window,
  now: Date,
  read: (window: Window) => Promise<Outcome<{ leads: L[]; more?: boolean; skipped?: number; unsure?: boolean }>>,
  created: (lead: L) => string | null | undefined,
  store: (tx: Tx, lead: L) => Promise<unknown>,
  signal?: AbortSignal,
): Promise<Outcome<ReadWindow>> {
  const result = await read(at.until ? at : { since: Math.max(1, at.since - OVERLAP_S) });
  if (!result.ok) return result;
  const { leads, more, skipped, unsure } = result.value;
  let dropped = Boolean(skipped);
  if (skipped) console.warn(`leads: ${skipped} came in a shape we do not know`);
  let newest = at.since;
  for (const lead of leads) {
    signal?.throwIfAborted();
    dropped = !(await storeAlone((tx) => store(tx, lead))) || dropped;
    newest = Math.max(newest, unix(createdAt(created(lead), now)));
  }
  const end = at.until ?? unix(now);
  const half = Math.floor((at.since + end) / 2);
  if (more) console.warn(`leads: more than one read gives, ${leads.length} read`);
  const next = !more ? { since: at.until ?? newest } : half > at.since ? { since: at.since, until: half } : { since: Math.max(at.since, end) };
  return { ok: true, value: { ...next, read: leads.length, dropped, whole: !dropped && !unsure && !more && at.until === undefined } };
}

const withUntil = (all: Record<string, number> | undefined, key: string, until: number | undefined) => {
  const next = { ...all };
  if (until) next[key] = until;
  else delete next[key];
  return next;
};

/** When a source was asked last, so that the next poll waits as long as it told us to. */
const askedAt = (now: Date, every: number, error?: ProviderError) => (error?.kind === "rate_limited" ? Math.max(now.getTime(), error.until.getTime() - every) : now.getTime());
const due = (cursor: { polledAt: number }, now: Date) => now.getTime() - cursor.polledAt >= POLL_EVERY_MS;

/** Polls Zernio's `GET /leads` when due (every 5 minutes, backfill to the webhook); the number of leads read, or null. */
export async function pollZernioLeads(now = new Date(), api: Pick<typeof zernio, "listLeads"> = zernio, signal?: AbortSignal): Promise<number | null> {
  const setting = await zernioSetting();
  if (!setting) return null;
  const cursor = await startCursor("leads_cursor_zernio", { since: unix(now) - BACKFILL_S, polledAt: 0 });
  if (!due(cursor, now)) return null;
  const at = { since: cursor.since, until: cursor.until?.all };
  const result = await readWindow(at, now, (window) => api.listLeads(setting.key, window, limits(1)), (raw) => raw.createdTime, (tx, raw) => importZernioLead(tx, raw, now), signal);
  if (!result.ok) console.warn(`leads: Zernio poll failed (${result.error.kind === "rate_limited" ? "rate_limited" : result.error.code})`);
  const next = result.ok ? result.value : at;
  await saveCursor("leads_cursor_zernio", cursor, { since: next.since, until: withUntil(cursor.until, "all", next.until), polledAt: askedAt(now, POLL_EVERY_MS, result.ok ? undefined : result.error) });
  return result.ok ? result.value.read : 0;
}

type LeadPage = { id: string; name: string; readable: boolean; campaign?: string | null };
type PagesApi = Pick<typeof zernio, "pageLeadForms" | "formLeads" | "adIdentities">;

/** Every form an ad that spent in the last 30 days opens, or its leads of that time came through: what is judged by leads needs these read whole. */
async function formsInUse(): Promise<Set<string>> {
  const { rows } = await db.execute<{ id: string }>(sql`
    with a as (select distinct d.ad_id from ad_day d where d.day > current_date - 31 and d.spend > 0)
    select x.creative->>'leadFormId' id from a join ad x on x.id = a.ad_id where x.creative->>'leadFormId' is not null
    union select jsonb_array_elements_text(coalesce(x.creative->'otherFormIds', '[]'::jsonb)) from a join ad x on x.id = a.ad_id
    union select l.form_id from a join lead l on l.ad_id = a.ad_id where l.form_id is not null and l.created_time > now() - interval '31 days'`);
  return new Set(rows.map((r) => r.id));
}

/** What a poll keeps of each form between its ticks, from the cursor it started with. */
function formReads(cursor: Partial<Cursor<"leads_cursor_native">>, used: Set<string>) {
  const [forms, readAt, seenAt, pageOf, ended, listedAt] = [{ ...cursor.forms }, { ...cursor.readAt }, { ...cursor.seenAt }, { ...cursor.pageOf }, { ...cursor.ended }, { ...cursor.listedAt }];
  let until = cursor.until;
  return {
    used,
    seenAt,
    /** The Pages listed the longest ago first: listing gets half the time, so the forms of those it got to are read too. */
    pagesInTurn: <P extends { id: string }>(pages: P[]) => [...pages].sort((a, b) => (listedAt[a.id] ?? 0) - (listedAt[b.id] ?? 0)),
    asked: (pageId: string, now: Date) => void (listedAt[pageId] = now.getTime()),
    /** Whether a Page the time did not reach was not listed within the interval either: the round then goes on at the next tick. */
    waits: (pageId: string, now: Date, every: number) => now.getTime() - (listedAt[pageId] ?? 0) >= every,
    /** A Page's whole list: a form it no longer has was deleted. An empty one says nothing: it may be an answer that failed. */
    listed(pageId: string, list: { id: string }[], now: Date) {
      if (!list.length) return;
      const there = new Set(list.map((f) => f.id));
      for (const [id, page] of Object.entries(pageOf)) if (page === pageId && !there.has(id) && now.getTime() - (readAt[id] ?? 0) < FORM_FRESH_MS) ended[id] ??= now.getTime();
      for (const id of there) {
        pageOf[id] = pageId;
        delete ended[id];
      }
    },
    /** The forms in use first, then those not asked for the longest: a short tick gets to every one in turn. */
    inTurn: <T extends { form: { id: string } }>(found: T[]) => found.sort((a, b) => Number(used.has(b.form.id)) - Number(used.has(a.form.id)) || (seenAt[a.form.id] ?? 0) - (seenAt[b.form.id] ?? 0)),
    window: (id: string, now: Date): Window => ({ since: forms[id] ?? unix(now) - BACKFILL_S, until: until?.[id] }),
    /** Keeps where a form's next read starts; the number of leads read. */
    done(id: string, result: Outcome<ReadWindow>, now: Date) {
      seenAt[id] = now.getTime();
      if (!result.ok) return 0;
      const { since, dropped } = result.value;
      // A lead that could not be read or stored is asked for again for the 30 days it could be judged by: until then the form is not read whole.
      forms[id] = dropped && !result.value.until ? Math.min(since, Math.max(forms[id] ?? 0, unix(now) - 30 * 86_400)) : since;
      if (result.value.whole) readAt[id] = now.getTime();
      until = withUntil(until, id, result.value.until);
      return result.value.read;
    },
    cursor: () => ({ forms, readAt, seenAt, pageOf, ended, listedAt, until }),
  };
}

/**
 * Zernio keeps a Meta lead only from a Page its login was granted, so for each working Zernio connection: the Pages
 * its tracked accounts' lead ads collect on, whether the login can read them (`lead_pages`, shown in the panel), and
 * each readable Page's forms read one by one. Zernio reads a form live from Meta when it stored nothing in the window,
 * which brings the leads from before the Page reached Zernio (first read: 90 days) and any its webhook missed. When the
 * time is up the rest of the forms wait for the next tick.
 */
export async function checkZernioLeadPages(now = new Date(), api: PagesApi = zernio, signal?: AbortSignal): Promise<number | null> {
  const setting = await zernioSetting();
  const cursor = await readCursor("leads_cursor_zernio");
  if (!setting || !cursor || now.getTime() - (cursor.pagesAt ?? 0) < PAGES_EVERY_MS) return null;
  const options = limits(2.5);
  const reads = formReads(cursor, await formsInUse());
  const listing = { ...options, deadline: Date.now() + (options.deadline - Date.now()) / 2 };
  let read = 0;
  let stopped = false;
  let limited: ProviderError | undefined;
  const found: { accountId: string; page: LeadPage; form: { id: string } }[] = [];
  const connections = await db
    .select({ id: metaConnection.id, accountId: metaConnection.zernioAccountId, leadPages: metaConnection.leadPages })
    .from(metaConnection)
    .where(and(eq(metaConnection.kind, "zernio"), eq(metaConnection.status, "ok"), isNotNull(metaConnection.zernioAccountId)));
  for (const connection of connections) {
    if (limited) break;
    const accountId = connection.accountId as string;
    const pageId = sql<string>`${ad.creative}->>'pageId'`;
    const used = await db
      .select({ pageId, adAccountId: adAccount.id, campaign: sql<string | null>`min(${campaign.name})` })
      .from(ad)
      .innerJoin(adAccount, eq(adAccount.id, ad.adAccountId))
      .leftJoin(campaign, eq(campaign.id, ad.campaignId))
      .where(
        and(
          eq(adAccount.connectionId, connection.id),
          eq(adAccount.tracked, true),
          sql`${pageId} ~ '^[0-9]{1,32}$'`,
          or(sql`${ad.creative}->>'leadFormId' is not null`, sql`upper(${campaign.objective}) in (${sql.join(LEAD_OBJECTIVES.map((o) => sql`${o}`), sql`, `)})`),
        ),
      )
      .groupBy(pageId, adAccount.id);
    const before = new Map((connection.leadPages ?? []).map((p) => [p.id, p]));
    const pages = new Map<string, LeadPage>();
    for (const u of used) pages.set(u.pageId, { id: u.pageId, name: before.get(u.pageId)?.name ?? "", readable: before.get(u.pageId)?.readable ?? true, campaign: pages.get(u.pageId)?.campaign ?? u.campaign });
    for (const page of reads.pagesInTurn([...pages.values()])) {
      if (limited) break;
      if (Date.now() > listing.deadline) {
        // The rest was listed later than this one.
        stopped ||= reads.waits(page.id, now, PAGES_EVERY_MS);
        break;
      }
      signal?.throwIfAborted();
      reads.asked(page.id, now);
      const listed = await api.pageLeadForms(setting.key, accountId, page.id, listing);
      if (!listed.ok) {
        if (listed.error.kind === "rate_limited") limited = listed.error;
        // Refused because the login was not granted this Page; anything else leaves the last answer.
        if (listed.error.kind === "invalid" && listed.error.code.startsWith("zernio_invalid_field_value")) page.readable = false;
        continue;
      }
      page.readable = true;
      reads.listed(page.id, listed.value, now);
      for (const form of listed.value) found.push({ accountId, page, form });
    }
    // Page names the ad accounts can run as (a Page the login was not granted is not among them); after the lists, whose time slow answers must not take.
    for (const adAccountId of new Set(used.filter((u) => !pages.get(u.pageId)?.name).map((u) => u.adAccountId))) {
      const identities = await api.adIdentities(setting.key, accountId, adAccountId, listing);
      if (identities.ok) for (const p of identities.value) if (pages.has(p.id)) pages.get(p.id)!.name = p.name;
    }
    await db.update(metaConnection).set({ leadPages: [...pages.values()] }).where(eq(metaConnection.id, connection.id));
  }
  for (const { accountId, page, form } of reads.inTurn(found)) {
    if (limited) break;
    if (Date.now() > options.deadline) {
      stopped = true;
      break;
    }
    // Asked for a moment ago, before the time was up.
    if (now.getTime() - (reads.seenAt[form.id] ?? 0) < PAGES_EVERY_MS - 60_000) continue;
    signal?.throwIfAborted();
    const result = await readWindow(
      reads.window(form.id, now),
      now,
      (window) => readForm(api, setting.key, accountId, page.id, form.id, window, reads.used.has(form.id), now, options),
      (raw) => raw.createdTime,
      (tx, raw) => importZernioLead(tx, raw, now, page.id),
      signal,
    );
    if (!result.ok && result.error.kind === "rate_limited") limited = result.error;
    else read += reads.done(form.id, result, now);
  }
  await saveCursor("leads_cursor_zernio", cursor, { ...reads.cursor(), ...((!stopped || limited) && { pagesAt: askedAt(now, PAGES_EVERY_MS, limited) }) });
  return read;
}

/**
 * One form's leads of a window. Zernio answers what it stored, and reads live only a window of which it stored nothing: so
 * the time before the oldest stored lead (from before the Page reached Zernio) and, for a form in use, the time after the
 * newest one (its webhook may have stopped) are read again. Without the latter the answer may lack leads (`unsure`). A
 * window starts a minute before a lead we have, so what comes back with it leaves no time before the oldest. An answer that
 * says neither that it is live nor what is stored is no proof that there are no leads.
 */
async function readForm(
  api: PagesApi,
  key: string,
  accountId: string,
  pageId: string,
  formId: string,
  window: Window,
  used: boolean,
  now: Date,
  options: ReturnType<typeof limits>,
): Promise<Outcome<{ leads: zernio.ZernioLead[]; more?: boolean; skipped?: number; unsure?: boolean }>> {
  const result = await api.formLeads(key, accountId, pageId, formId, window, options);
  if (!result.ok || result.value.live || result.value.more) return result;
  if (!result.value.leads.length) return { ok: true, value: { ...result.value, unsure: true } };
  const times = result.value.leads.map((l) => unix(createdAt(l.createdTime, now)));
  const [oldest, newest] = [Math.min(...times), Math.max(...times)];
  const after = newest < (window.until ?? unix(now));
  const gaps: Window[] = [
    ...(oldest > window.since + (window.until ? 0 : OVERLAP_S) ? [{ since: window.since, until: oldest - 1 }] : []),
    ...(used && after ? [{ since: newest + 1, ...(window.until && { until: window.until }) }] : []),
  ];
  const all = { leads: [...result.value.leads], more: false, skipped: result.value.skipped ?? 0, unsure: after && !used };
  for (const gap of gaps) {
    const live = await api.formLeads(key, accountId, pageId, formId, gap, options);
    if (!live.ok) return live;
    all.leads.push(...live.value.leads);
    all.more ||= live.value.more ?? false;
    all.skipped += live.value.skipped ?? 0;
    all.unsure ||= !live.value.live;
  }
  return { ok: true, value: all };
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
 * without a token, or whose forms or leads Meta refuses, is skipped quietly and shown as not readable (`lead_pages`);
 * a limit or an outage leaves the last answer. When the time is up the rest of the forms wait for the next tick.
 */
export async function pollNativeLeads(now = new Date(), api: GraphApi = graph, signal?: AbortSignal): Promise<number | null> {
  const [connection] = await db.select().from(metaConnection).where(and(eq(metaConnection.kind, "native"), eq(metaConnection.status, "ok")));
  if (!connection || connection.leadScopesOk === false) return null;
  const cursor = await startCursor("leads_cursor_native", { polledAt: 0, forms: {} });
  if (!due(cursor, now)) return null;
  const credentials = nativeCredentials(connection);
  const reads = formReads(cursor, await formsInUse());
  let limited: ProviderError | undefined;
  const options = limits(2.5);
  const listing = { ...options, deadline: Date.now() + (options.deadline - Date.now()) / 2 };
  let read = 0;
  let stopped = false;
  const pages = await api.listPages(credentials, listing);
  if (pages.ok) {
    const leadPages: LeadPage[] = [];
    const found: { token: string; page: LeadPage; form: { id: string; name: string } }[] = [];
    const before = new Map((connection.leadPages ?? []).map((p) => [p.id, p.readable]));
    for (const page of reads.pagesInTurn(pages.value)) {
      signal?.throwIfAborted();
      const late = Date.now() > listing.deadline;
      if (page.token && late) stopped ||= reads.waits(page.id, now, POLL_EVERY_MS);
      if (page.token && !limited && !late) reads.asked(page.id, now);
      const listed: Outcome<{ id: string; name: string }[]> | null = page.token && !limited && !late ? await api.leadForms(credentials.appSecret, page.token, page.id, listing) : null;
      const waits = page.token !== null && (!listed || (!listed.ok && (listed.error.kind === "rate_limited" || listed.error.kind === "transient")));
      const shown = { id: page.id, name: page.name, readable: waits ? (before.get(page.id) ?? false) : Boolean(listed?.ok) };
      leadPages.push(shown);
      if (!listed?.ok || !page.token) {
        if (listed?.ok === false && listed.error.kind === "rate_limited") limited = listed.error;
        continue;
      }
      reads.listed(page.id, listed.value, now);
      for (const form of listed.value) found.push({ token: page.token, page: shown, form });
    }
    for (const { token, page, form } of reads.inTurn(found)) {
      if (limited) break;
      if (Date.now() > options.deadline) {
        stopped = true;
        break;
      }
      // Asked for a moment ago, before the time was up: whether its Page gives leads stays as it was found then.
      if (now.getTime() - (reads.seenAt[form.id] ?? 0) < POLL_EVERY_MS - 60_000) {
        if (before.get(page.id) === false) page.readable = false;
        continue;
      }
      signal?.throwIfAborted();
      const result = await readWindow(
        reads.window(form.id, now),
        now,
        (window) => api.formLeads(credentials.appSecret, token, form.id, window, options),
        (raw) => raw.created_time,
        (tx, raw) => storeLead(tx, nativeIncoming(raw, connection.id, page.id, form, now), now),
        signal,
      );
      if (!result.ok && result.error.kind === "rate_limited") {
        limited = result.error;
        continue;
      }
      // The Page may list its forms and still keep their leads from this login.
      if (!result.ok && result.error.kind === "auth") page.readable = false;
      read += reads.done(form.id, result, now);
    }
    // As the login lists them, whichever were asked first.
    const order = pages.value.map((p) => p.id);
    leadPages.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    await db.update(metaConnection).set({ leadPages }).where(eq(metaConnection.id, connection.id));
  } else {
    limited = pages.error;
    console.warn(`leads: native Pages not listed (${pages.error.kind === "rate_limited" ? "rate_limited" : pages.error.code})`);
  }
  await saveCursor("leads_cursor_native", cursor, { ...reads.cursor(), polledAt: stopped && !limited ? 0 : askedAt(now, POLL_EVERY_MS, limited) });
  return read;
}

/** One worker tick: due polls of both sources, then ads and thumbnails of new leads; an aborted `signal` stops it between leads. */
export async function runLeadsSync(now = new Date(), signal?: AbortSignal) {
  let [polled, fromForms, nativeRead]: (number | null)[] = [null, null, null];
  let ads = { ads: 0, thumbnails: 0 };
  // A source that fails does not hold up the other one.
  const steps = [
    async () => (polled = await pollZernioLeads(now, undefined, signal)),
    async () => (fromForms = await checkZernioLeadPages(now, undefined, signal)),
    async () => (nativeRead = await pollNativeLeads(now, undefined, signal)),
    async () => (ads = await resolveAds(now, { signal, deadline: limits(1).deadline })),
  ];
  await eachAlone("leads-sync: a source", steps, (step) => step(), signal);
  // A paid lead whose ad could not be resolved in 2 days cannot be shown to be ours (FR-002): its data is not kept.
  await db.delete(lead).where(and(eq(lead.organic, false), isNull(lead.adAccountId), lt(lead.receivedAt, new Date(now.getTime() - 2 * 86_400_000))));
  const zernioRead = polled === null && fromForms === null ? null : (polled ?? 0) + (fromForms ?? 0);
  return { zernio: zernioRead, native: nativeRead, ...ads };
}

import { and, eq, inArray, lt, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { ad, adAccount, adDay, adset, adWindow, campaign, campaignDay, campaignReach as campaignReachTable, metaConnection, type PeriodLevel, zernioConnect } from "@/db/schema";
import { applyListing } from "@/lib/ad-accounts";
import { MEMBER_TIMEOUT_MS, WORKER_TIMEOUT_MS } from "@/lib/ads-http";
import type { AdAccountInfo, AdList, AdsetInfo, Breakdown, BreakdownLevel, CampaignDayRow, CampaignInfo, PeriodAnswer, PeriodById, ReachById, Outcome, ProviderError, Window } from "@/lib/ads-types";
import { markBroken, nativeCredentials, zernioSetting } from "@/lib/connections";
import { db, withoutQueryValues } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import * as graph from "@/lib/meta-graph";
import type { Dimension } from "@/lib/meta-insights";
import { addDays } from "@/lib/report-period";
import * as zernio from "@/lib/zernio";

const WINDOW_DAYS = 30;
const LEASE_MS = 10 * 60_000;
// Each sync stops before its lease ends, so a lease can only expire on a crashed worker.
const DEADLINE_MS = 8 * 60_000;
const SYNC_EVERY_MS = 60 * 60_000;
const ACCOUNTS_PER_TICK = 5;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;
// Usage close to Meta's limits (headers ≥ 75 %): pause after the sync instead of running into a block.
export const PRESSURE_PAUSE_MS = 15 * 60_000;

/** A wait column moved to `until` unless it already waits longer (timestamps are stored as UTC). */
export const later = (column: AnyPgColumn, until: Date) => sql`greatest(${column}, ${until.toISOString()}::timestamp)`;

export type Connection = typeof metaConnection.$inferSelect;
export type Provider = {
  list: () => Promise<Outcome<AdAccountInfo[]>>;
  days: (accountId: string, since: string, until: string, deadline: number) => Promise<Outcome<Window>>;
  campaigns: (accountId: string, currency: string, deadline: number) => Promise<Outcome<CampaignInfo[]>>;
  adsets: (accountId: string, currency: string, deadline: number) => Promise<Outcome<AdsetInfo[]>>;
  ads: (accountId: string, deadline: number) => Promise<Outcome<AdList>>;
  /** What Meta counts over the whole period, of the account or of each object of a level. */
  reach: (level: PeriodLevel, accountId: string, since: string, until: string) => Promise<Outcome<PeriodAnswer>>;
  /** `pressure`: Meta's usage headers asked to slow down (Zernio passes none). */
  breakdown: (accountId: string, level: BreakdownLevel, objectId: string | null, dimension: Dimension, since: string, until: string) => Promise<Outcome<Breakdown & { pressure?: Window["pressure"] }>>;
};

/** A stand-in for the calls of a connection (tests). */
export type ProviderDeps = { provider?: (c: Connection) => Promise<Provider | null> };

/** Usage close to Meta's limits pauses the ad account, or its whole connection, as the sync does. */
export async function pauseFor(pressure: Window["pressure"] | undefined, adAccountId: string, connectionId: string, now = new Date()) {
  const pause = new Date(now.getTime() + PRESSURE_PAUSE_MS);
  if (pressure === "account") await db.update(adAccount).set({ waitUntil: later(adAccount.waitUntil, pause) }).where(eq(adAccount.id, adAccountId));
  if (pressure === "connection") await db.update(metaConnection).set({ waitUntil: later(metaConnection.waitUntil, pause) }).where(eq(metaConnection.id, connectionId));
}

/** One period read of an ad account; null when it failed, or while the account or its connection waits for the source's limits. */
async function periodOf(provider: Provider | null, connection: Connection, level: PeriodLevel, adAccountId: string, since: string, until: string): Promise<PeriodById | null> {
  const [account] = await db.select({ waitUntil: adAccount.waitUntil }).from(adAccount).where(eq(adAccount.id, adAccountId));
  if ([account?.waitUntil, connection.waitUntil].some((wait) => wait && wait > new Date())) return null;
  const result = provider ? await withoutQueryValues(provider.reach(level, adAccountId, since, until)) : null;
  if (result?.ok === false && result.error.kind === "rate_limited" && !result.error.local) await db.update(adAccount).set({ waitUntil: later(adAccount.waitUntil, result.error.until) }).where(eq(adAccount.id, adAccountId));
  if (!result?.ok) return null;
  await pauseFor(result.value.pressure, adAccountId, connection.id);
  return result.value.objects;
}

/**
 * Whether a range is read in parts from the start: what is stored of it is near what one read may bring, or a read of the
 * account (its sync, or "Fetch older data") ran out of time, as the first one of a very large account does.
 */
async function manyDays(accountId: string, since: string, until: string): Promise<boolean> {
  const { rows } = await db.execute<{ many: boolean }>(sql`
    select exists (select 1 from ad_account where id = ${accountId} and parts_from is not null)
      or exists (select 1 from ad_day where ad_account_id = ${accountId} and day between ${since} and ${until} offset ${graph.MANY_DAYS}) many`);
  return rows[0].many;
}

/** After a read of an account's days ran out of time: from now on they are read in parts. */
export async function outOfTime(accountId: string, kind: Connection["kind"], read: "sync" | "older data") {
  console.warn(`ads-sync: a read of days ran out of time (${kind}, ${read})`);
  await db.update(adAccount).set({ partsFrom: 0 }).where(eq(adAccount.id, accountId));
}

/**
 * After a sync that worked: an account read in parts stays so until its window has less than half the rows it had after a
 * read ran out of time. That the parts fit says nothing of a whole read, which would only fail again.
 */
const partsFrom = (rows: number) => sql`case when ${adAccount.partsFrom} = 0 then ${Math.max(1, Math.ceil(rows / 2))}::int when ${adAccount.partsFrom} > ${rows}::int then null else ${adAccount.partsFrom} end`;

/** The calls for one connection, with its credentials; null when a Zernio connection has no team key any more. */
export async function providerFor(connection: Connection, timeoutMs = WORKER_TIMEOUT_MS): Promise<Provider | null> {
  // However many pages: done before the lease of the job that asks ends.
  const options = (deadline = Date.now() + DEADLINE_MS) => ({ timeoutMs, deadline });
  if (connection.kind === "native") {
    const credentials = nativeCredentials(connection);
    return {
      list: () => graph.listAdAccounts(credentials, options()),
      days: async (id, since, until, deadline) => graph.campaignDays(credentials, id, since, until, { ...options(deadline), many: await manyDays(id, since, until) }),
      campaigns: (id, currency, deadline) => graph.campaigns(credentials, id, currency, options(deadline)),
      adsets: (id, currency, deadline) => graph.adsets(credentials, id, currency, options(deadline)),
      ads: (id, deadline) => graph.ads(credentials, id, options(deadline)),
      reach: (level, id, since, until) => graph.insightsReach(credentials, id, level, since, until, options()),
      breakdown: (id, level, objectId, dimension, since, until) => graph.insightsBreakdown(credentials, id, level, objectId, dimension, since, until, options()),
    };
  }
  const setting = await zernioSetting();
  if (!setting || !connection.zernioAccountId) return null;
  const accountId = connection.zernioAccountId;
  return {
    list: () => zernio.listAdAccounts(setting.key, connection.zernioProfileId ?? setting.profileId, accountId, options()),
    days: (id, since, until, deadline) => zernio.campaignDays(setting.key, accountId, id, since, until, options(deadline)),
    campaigns: (id, _currency, deadline) => zernio.liveCampaigns(setting.key, accountId, id, options(deadline)),
    adsets: (id, _currency, deadline) => zernio.liveAdsets(setting.key, accountId, id, options(deadline)),
    ads: (id, deadline) => zernio.storedAds(setting.key, accountId, id, options(deadline)),
    reach: (level, id, since, until) => zernio.insightsReach(setting.key, accountId, id, level, since, until, options()),
    breakdown: (id, level, objectId, dimension, since, until) => zernio.insightsBreakdown(setting.key, accountId, id, level, objectId, dimension, since, until, options()),
  };
}

const chunks = <T>(items: T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** The last `WINDOW_DAYS` days ending today in the ad account's time zone (YYYY-MM-DD, inclusive). */
export function syncWindow(timeZone: string, now = new Date()): { since: string; until: string } {
  const until = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const since = new Date(Date.parse(`${until}T00:00:00Z`) - (WINDOW_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  return { since, until };
}

/** Wait after the n-th failure in a row: 5, 10, 20 … minutes, at most 6 hours. */
export const backoffMs = (failures: number) => Math.min(5 * 60_000 * 2 ** Math.max(0, failures - 1), MAX_BACKOFF_MS);

type Claim = { id: string; lease: string; claimedAt: Date };

/** Claims up to `limit` due accounts with a fenced lease; ticks never overlap on an account. */
export async function claimDue(limit = ACCOUNTS_PER_TICK, now = new Date(), only: string | null = null): Promise<Claim[]> {
  const result = await db.execute<{ id: string; sync_lease: string }>(sql`
    update ad_account set sync_locked_until = ${new Date(now.getTime() + LEASE_MS)}, sync_lease = gen_random_uuid(), last_attempt_at = ${now}
    where id in (
      select a.id from ad_account a join meta_connection c on c.id = a.connection_id
      where a.tracked and a.access = 'ok' and c.status = 'ok' ${only ? sql`and a.id = ${only}` : sql``}
        and (c.wait_until is null or c.wait_until < ${now})
        and (a.sync_locked_until is null or a.sync_locked_until < ${now})
        and (a.wait_until is null or a.wait_until < ${now})
        and (a.sync_requested_at is not null or a.last_synced_at is null or a.last_synced_at < ${new Date(now.getTime() - SYNC_EVERY_MS)})
      order by a.sync_requested_at nulls last, a.last_attempt_at nulls first
      limit ${limit}
      for update of a skip locked
    )
    returning id, sync_lease`);
  return result.rows.map((r) => ({ id: r.id, lease: r.sync_lease, claimedAt: now }));
}

/** Ends a claim without new data: the fields given, lease released, only while the lease is still ours. */
async function release(claim: Claim, values: Partial<typeof adAccount.$inferInsert>) {
  await db
    .update(adAccount)
    .set({ ...values, syncLockedUntil: null, syncLease: null, updatedAt: new Date() })
    .where(and(eq(adAccount.id, claim.id), eq(adAccount.syncLease, claim.lease)));
}

async function failed(claim: Claim, connection: Connection, error: ProviderError, failures: number) {
  if (error.kind === "auth" && error.scope === "connection") {
    await markBroken(connection.id, connection.secretVersion, error.code);
    return release(claim, { lastSyncError: error.code });
  }
  if (error.kind === "auth") return release(claim, { access: "no_access", lastSyncError: error.code });
  if (error.kind === "rate_limited") return release(claim, { waitUntil: error.until, lastSyncError: "rate_limited" });
  return release(claim, { failures: failures + 1, waitUntil: new Date(Date.now() + backoffMs(failures + 1)), lastSyncError: error.code });
}

/** Syncs one claimed account: the whole window is rewritten in one transaction, or nothing changes. */
export async function syncAccount(claim: Claim, deps: { provider?: (c: Connection) => Promise<Provider | null> } = {}): Promise<"synced" | "failed"> {
  const [row] = await db.select({ account: adAccount, connection: metaConnection }).from(adAccount).innerJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId)).where(eq(adAccount.id, claim.id));
  if (!row) return "failed";
  const { account, connection } = row;
  const provider = await (deps.provider ?? ((c: Connection) => providerFor(c)))(connection);
  if (!provider) {
    await failed(claim, connection, { kind: "auth", scope: "connection", code: "zernio_key_removed" }, account.failures);
    return "failed";
  }
  const { since, until } = syncWindow(account.timeZone, claim.claimedAt);
  // The day of the last sync was read in part: unless this window reads it again, what is stored has a hole there.
  const unbroken = account.lastSyncedAt !== null && syncWindow(account.timeZone, account.lastSyncedAt).until >= since;
  const deadline = claim.claimedAt.getTime() + DEADLINE_MS;
  const result = await provider.days(account.id, since, until, deadline);
  if (!result.ok) {
    if (result.error.kind === "transient" && result.error.code === "deadline") await outOfTime(account.id, connection.kind, "sync");
    await failed(claim, connection, result.error, account.failures);
    return "failed";
  }
  const { rows, pressure } = result.value;
  // After the results, or an ad made meanwhile would have results and be missing here, which means deleted. Together:
  // a member may be waiting, and each takes seconds.
  const [listed, adsets, ads] = await Promise.all([provider.campaigns(account.id, account.currency, deadline), provider.adsets(account.id, account.currency, deadline), provider.ads(account.id, deadline)]);
  // Statuses are side reads: when one fails the results still land and the stored statuses stay as they were.
  const statuses = listed.ok ? listed.value : [];
  for (const [what, read] of [["campaigns", listed], ["ad sets", adsets], ["ads", ads]] as const) {
    if (!read.ok) console.warn(`ads-sync: the states of ${what} were not read: ${read.error.kind === "rate_limited" ? "rate_limited" : read.error.code}`);
  }
  const pause = new Date(Date.now() + PRESSURE_PAUSE_MS);
  if (pressure === "connection") await db.update(metaConnection).set({ waitUntil: pause }).where(eq(metaConnection.id, connection.id));
  const written = await db.transaction(async (tx) => {
    const now = new Date();
    const [still] = await tx
      .update(adAccount)
      .set({
        lastSyncedAt: now,
        storedSince: unbroken ? sql`least(${adAccount.storedSince}, ${since}::date)` : since,
        lastSyncError: null,
        partsFrom: partsFrom(rows.length),
        failures: 0,
        waitUntil: pressure === "account" ? pause : null,
        syncLockedUntil: null,
        syncLease: null,
        // A refresh asked for after this claim started stays for the next tick.
        syncRequestedAt: sql`case when ${adAccount.syncRequestedAt} <= ${claim.claimedAt} then null else ${adAccount.syncRequestedAt} end`,
        // Zernio synced it again: its earlier "cannot sync" report is over.
        ...(connection.kind === "zernio" && { zernioSyncProblem: null }),
        updatedAt: now,
      })
      .where(and(eq(adAccount.id, claim.id), eq(adAccount.syncLease, claim.lease)))
      .returning({ id: adAccount.id });
    // The lease expired and another worker took over: leave the window to it.
    if (!still) return false;
    await storeObjects(tx, account.id, rows, statuses, claim.claimedAt, now, { ...(adsets.ok && { adsets: adsets.value }), ...(ads.ok && { ads: ads.value }) });
    await rewriteDays(tx, account.id, since, until, rows, now);
    return true;
  }).catch(async (error) => {
    // Figures the tables refuse: this account waits longer each time, with the reason shown.
    await failed(claim, connection, { kind: "invalid", code: "invalid_response" }, account.failures);
    throw error;
  });
  return written ? "synced" : "failed";
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Whether an incoming status is at least as new as the stored one (rows without a status never are). */
const newer = (table: typeof adset | typeof ad) => sql`(excluded.status_at is not null and (${table.statusAt} is null or excluded.status_at >= ${table.statusAt}))`;

/** When somebody else changed an object: its switch was turned, or its budget moved, between two reads (a change of ours is in the row already). One that held no budget got it from the level that lost it. */
const changedAt = (table: typeof campaign | typeof adset | typeof ad, moved: SQL) => sql`case when ${table.statusAt} < excluded.status_at and (${moved}) then excluded.status_at else ${table.changedAt} end`;
const turned = (table: typeof adset | typeof ad) => sql`excluded.own_status <> ${table.ownStatus} and 'active' in (excluded.own_status, ${table.ownStatus})`;

/** Ad sets or ads of the account that a complete list, asked for at `readAt`, no longer names (`alive`): they were deleted. */
async function markDeleted(tx: Tx, table: typeof adset | typeof ad, accountId: string, alive: Set<string>, readAt: Date, now: Date) {
  await tx
    .update(table)
    .set({ ownStatus: "deleted", effectiveStatus: "DELETED", statusAt: readAt, updatedAt: now })
    .where(
      and(
        eq(table.adAccountId, accountId),
        sql`${table.ownStatus} is distinct from 'deleted'`,
        // Not what was published or changed while the list was being read.
        sql`(${table.statusAt} is null or ${table.statusAt} <= ${readAt.toISOString()}::timestamp) and ${table.updatedAt} <= ${readAt.toISOString()}::timestamp`,
        sql`${table.id} not in (select jsonb_array_elements_text(${JSON.stringify([...alive])}::jsonb))`,
      ),
    );
}

/**
 * Campaigns, ad sets and ads named in synced rows, and those the side reads listed (statuses and budgets, asked for at
 * `readAt`), shared by the sync and the backfill (feature 020). `states`: only the lists that could be read.
 */
export async function storeObjects(tx: Tx, accountId: string, rows: CampaignDayRow[], statuses: CampaignInfo[], readAt: Date, now: Date, states: { adsets?: AdsetInfo[]; ads?: AdList } = {}) {
  // What the lists name. An empty list deletes nothing, however whole it says it is (a provider's bad answer looks the
  // same), and neither does a list that leaves out what a living ad set or ad of another list belongs to.
  const adList = states.ads?.complete ? states.ads.ads : [];
  const parents = [...(states.adsets ?? []), ...adList].filter((o) => o.ownStatus !== "archived" && o.ownStatus !== "deleted");
  const alive = {
    campaigns: new Set([...statuses.map((c) => c.id), ...parents.flatMap((o) => o.campaignId ?? [])]),
    adsets: new Set([...(states.adsets ?? []).map((s) => s.id), ...parents.flatMap((o) => ("adsetId" in o && o.adsetId) || [])]),
    ads: new Set(adList.map((a) => a.id)),
  };
  // Campaigns from the results and from the status read, one row each; an older status source never wins.
  const campaigns = new Map<string, typeof campaign.$inferInsert>();
  for (const r of rows) campaigns.set(r.campaignId, { id: r.campaignId, adAccountId: accountId, name: r.campaignName, objective: r.objective, updatedAt: now });
  for (const c of statuses) {
    const known = campaigns.get(c.id);
    campaigns.set(c.id, { id: c.id, adAccountId: accountId, name: known?.name ?? c.name, objective: known?.objective ?? c.objective, status: c.status, statusAt: c.status ? readAt : null, updatedAt: now });
  }
  if (campaigns.size) {
    await tx
      .insert(campaign)
      .values([...campaigns.values()])
      .onConflictDoUpdate({
        target: campaign.id,
        set: {
          name: sql`excluded.name`,
          objective: sql`coalesce(excluded.objective, ${campaign.objective})`,
          status: sql`case when excluded.status is not null and (${campaign.statusAt} is null or excluded.status_at >= ${campaign.statusAt}) then excluded.status else ${campaign.status} end`,
          statusAt: sql`case when excluded.status is not null and (${campaign.statusAt} is null or excluded.status_at >= ${campaign.statusAt}) then excluded.status_at else ${campaign.statusAt} end`,
          // Meta tells a campaign's delivery, of which only "paused" is surely its switch.
          changedAt: changedAt(campaign, sql`excluded.status <> ${campaign.status} and 'paused' in (excluded.status, ${campaign.status})`),
          updatedAt: now,
        },
      });
    // Budgets come only with the status read: a campaign seen only in the results keeps what it had.
    if (statuses.length) {
      await tx.execute(sql`
        update campaign c set daily_budget = v.daily::numeric, lifetime_budget = v.lifetime::numeric, budget_remaining = v.remaining::numeric,
          changed_at = case when coalesce(c.daily_budget, c.lifetime_budget) is not null and (round(v.daily::numeric, 2) is distinct from c.daily_budget or round(v.lifetime::numeric, 2) is distinct from c.lifetime_budget) then ${readAt.toISOString()}::timestamp else c.changed_at end
        from jsonb_to_recordset(${JSON.stringify(statuses.map((s) => ({ id: s.id, daily: s.dailyBudget, lifetime: s.lifetimeBudget, remaining: s.budgetRemaining })))}::jsonb)
          as v(id text, daily text, lifetime text, remaining text)
        where c.id = v.id and c.ad_account_id = ${accountId} and (c.status_at is null or c.status_at <= ${readAt.toISOString()}::timestamp)`);
      // The list is whole (an error otherwise): a campaign it leaves out was deleted, unless it was made while it was read.
      await tx.execute(sql`
        update campaign set status = 'deleted', status_at = ${readAt.toISOString()}::timestamp, updated_at = ${now.toISOString()}::timestamp
        where ad_account_id = ${accountId} and status is distinct from 'deleted'
          and (status_at is null or status_at <= ${readAt.toISOString()}::timestamp)
          and (updated_at <= ${readAt.toISOString()}::timestamp or id in (select jsonb_array_elements_text(${JSON.stringify([...new Set(rows.map((r) => r.campaignId))])}::jsonb)))
          and id not in (select jsonb_array_elements_text(${JSON.stringify([...alive.campaigns])}::jsonb))`);
    }
  }
  // Ad sets and ads by name (the worker reads an ad's creative and thumbnail later, see ad-creatives.ts). One with
  // results that a complete list leaves out was deleted.
  const gone = { ownStatus: "deleted", effectiveStatus: "DELETED", statusAt: readAt } as const;
  const adsets = new Map<string, typeof adset.$inferInsert>();
  for (const r of rows) if (r.adsetId) adsets.set(r.adsetId, { id: r.adsetId, campaignId: r.campaignId, adAccountId: accountId, name: r.adsetName ?? r.adsetId, ...(states.adsets?.length && !alive.adsets.has(r.adsetId) && gone), updatedAt: now });
  for (const { id, campaignId, ownStatus, effectiveStatus, dailyBudget, lifetimeBudget, endTime, name } of states.adsets ?? []) {
    adsets.set(id, { id, campaignId, adAccountId: accountId, name: adsets.get(id)?.name ?? name, ownStatus, effectiveStatus, dailyBudget, lifetimeBudget, endTime, statusAt: readAt, updatedAt: now });
  }
  for (const chunk of chunks([...adsets.values()], 1000)) {
    await tx
      .insert(adset)
      .values(chunk)
      .onConflictDoUpdate({
        target: adset.id,
        set: {
          name: sql`excluded.name`,
          campaignId: sql`excluded.campaign_id`,
          ownStatus: sql`case when ${newer(adset)} then excluded.own_status else ${adset.ownStatus} end`,
          effectiveStatus: sql`case when ${newer(adset)} then excluded.effective_status else ${adset.effectiveStatus} end`,
          dailyBudget: sql`case when ${newer(adset)} then excluded.daily_budget else ${adset.dailyBudget} end`,
          lifetimeBudget: sql`case when ${newer(adset)} then excluded.lifetime_budget else ${adset.lifetimeBudget} end`,
          endTime: sql`case when ${newer(adset)} then excluded.end_time else ${adset.endTime} end`,
          changedAt: changedAt(adset, sql`${turned(adset)} or (coalesce(${adset.dailyBudget}, ${adset.lifetimeBudget}) is not null and (excluded.daily_budget is distinct from ${adset.dailyBudget} or excluded.lifetime_budget is distinct from ${adset.lifetimeBudget}))`),
          statusAt: sql`case when ${newer(adset)} then excluded.status_at else ${adset.statusAt} end`,
          updatedAt: now,
        },
      });
  }
  if (states.adsets?.length) await markDeleted(tx, adset, accountId, alive.adsets, readAt, now);
  const ads = new Map<string, typeof ad.$inferInsert>();
  for (const r of rows) ads.set(r.adId, { id: r.adId, adAccountId: accountId, campaignId: r.campaignId, adsetId: r.adsetId, name: r.adName, adsetName: r.adsetName, campaignName: r.campaignName, ...(adList.length && gone), updatedAt: now });
  for (const a of states.ads?.ads ?? []) {
    const known = ads.get(a.id);
    const parent = a.adsetId ? adsets.get(a.adsetId) : undefined;
    const campaignId = known?.campaignId ?? a.campaignId ?? parent?.campaignId ?? null;
    ads.set(a.id, {
      id: a.id,
      adAccountId: accountId,
      campaignId,
      adsetId: known?.adsetId ?? a.adsetId,
      name: known?.name ?? a.name,
      adsetName: known?.adsetName ?? parent?.name ?? null,
      campaignName: known?.campaignName ?? (campaignId ? campaigns.get(campaignId)?.name : null) ?? null,
      ownStatus: a.ownStatus,
      effectiveStatus: a.effectiveStatus,
      statusAt: a.readAt ?? readAt,
      updatedAt: now,
    });
  }
  for (const chunk of chunks([...ads.values()], 1000)) {
    await tx
      .insert(ad)
      .values(chunk)
      .onConflictDoUpdate({
        target: ad.id,
        set: {
          adAccountId: sql`excluded.ad_account_id`,
          campaignId: sql`coalesce(excluded.campaign_id, ${ad.campaignId})`,
          adsetId: sql`coalesce(excluded.adset_id, ${ad.adsetId})`,
          name: sql`excluded.name`,
          adsetName: sql`coalesce(excluded.adset_name, ${ad.adsetName})`,
          campaignName: sql`coalesce(excluded.campaign_name, ${ad.campaignName})`,
          ownStatus: sql`case when ${newer(ad)} then excluded.own_status else ${ad.ownStatus} end`,
          effectiveStatus: sql`case when ${newer(ad)} then excluded.effective_status else ${ad.effectiveStatus} end`,
          changedAt: changedAt(ad, turned(ad)),
          statusAt: sql`case when ${newer(ad)} then excluded.status_at else ${ad.statusAt} end`,
          updatedAt: now,
        },
      });
  }
  if (adList.length) await markDeleted(tx, ad, accountId, alive.ads, readAt, now);
}

/** Replaces an account's ad days and campaign days in `since`..`until` with `rows` (the sync's window, a backfill's month). */
export async function rewriteDays(tx: Tx, accountId: string, since: string, until: string, rows: CampaignDayRow[], now: Date) {
  const inWindow = (table: typeof adDay | typeof campaignDay) => and(eq(table.adAccountId, accountId), sql`${table.day} between ${since} and ${until}`);
  await tx.delete(adDay).where(inWindow(adDay));
  // A row outside the range would stay next to a later rewrite of its own day: only the range is written.
  for (const chunk of chunks(rows.filter((r) => r.day >= since && r.day <= until), 1000)) {
    await tx.insert(adDay).values(
      chunk.map((r) => ({
        adId: r.adId,
        day: r.day,
        adAccountId: accountId,
        campaignId: r.campaignId,
        adsetId: r.adsetId,
        spend: r.spend,
        impressions: r.impressions,
        clicks: r.clicks,
        results: r.results,
        resultType: r.resultType,
        linkClicks: r.linkClicks,
        landingPageViews: r.landingPageViews,
        videoPlays: r.videoPlays,
        thruplays: r.thruplays,
        outboundClicks: r.outboundClicks,
        purchases: r.purchases,
        purchaseValue: r.purchaseValue,
        fetchedAt: now,
      })),
    );
  }
  // Campaign days are the sums of their ads' days (the account page reads them).
  await tx.delete(campaignDay).where(inWindow(campaignDay));
  await tx.execute(sql`
    insert into campaign_day (campaign_id, day, ad_account_id, spend, impressions, clicks, results, result_type, fetched_at)
    select campaign_id, day, ad_account_id, sum(spend), sum(impressions), sum(clicks), sum(results), max(result_type), ${now}
    from ad_day where ad_account_id = ${accountId} and day between ${since} and ${until}
    group by campaign_id, day, ad_account_id`);
}

/** Lists one claimed connection's ad accounts and stores them; auth failures mark it, limits pause it. */
async function relist(connection: Connection, timeoutMs: number): Promise<string | null> {
  const provider = await providerFor(connection, timeoutMs);
  const listing = provider ? await provider.list() : ({ ok: false, error: { kind: "auth", scope: "connection", code: "zernio_key_removed" } } as const);
  if (listing.ok) await db.transaction((tx) => applyListing(tx, connection.id, listing.value));
  else if (listing.error.kind === "auth") await markBroken(connection.id, connection.secretVersion, listing.error.code);
  else if (listing.error.kind === "rate_limited") await db.update(metaConnection).set({ waitUntil: listing.error.until }).where(eq(metaConnection.id, connection.id));
  const failures = listing.ok ? 0 : connection.listFailures + 1;
  // Not after an exception: a listing that cannot be stored is asked for again when the lease ends, not every minute.
  await db.update(metaConnection).set({ listLockedUntil: null, listFailures: failures, listRetryAt: failures ? new Date(Date.now() + backoffMs(failures)) : null }).where(eq(metaConnection.id, connection.id));
  if (listing.ok) return null;
  return listing.error.kind === "rate_limited" ? "rate_limited" : listing.error.kind === "transient" ? "service_unavailable" : listing.error.code;
}

/** Claims connections for listing (each under its own lease): stale ones for the worker, or one by id for a member. */
async function claimListing(where: ReturnType<typeof sql>, limit: number, now: Date) {
  return db
    .update(metaConnection)
    .set({ listLockedUntil: new Date(now.getTime() + LEASE_MS) })
    .where(
      inArray(
        metaConnection.id,
        db
          .select({ id: metaConnection.id })
          .from(metaConnection)
          .where(sql`${metaConnection.status} = 'ok' and (${metaConnection.listLockedUntil} is null or ${metaConnection.listLockedUntil} < ${now}) and ${where}`)
          .limit(limit),
      ),
    )
    .returning();
}

/** Re-lists the ad accounts of connections not listed for an hour (names, status, no-access). */
async function relistDue(limit: number, now: Date, signal?: AbortSignal): Promise<number> {
  const claimed = await claimListing(
    sql`(${metaConnection.waitUntil} is null or ${metaConnection.waitUntil} < ${now}) and (${metaConnection.listRetryAt} is null or ${metaConnection.listRetryAt} < ${now}) and (${metaConnection.accountsListedAt} is null or ${metaConnection.accountsListedAt} < ${new Date(now.getTime() - SYNC_EVERY_MS)})`,
    limit,
    now,
  );
  await eachAlone("ads-sync: listing a connection", claimed, (connection) => relist(connection, WORKER_TIMEOUT_MS), signal);
  return claimed.length;
}

/** A member's "Refresh accounts": lists one connection now (30 s calls); null when it worked, else an error code. */
export async function relistNow(connectionId: string, now = new Date()): Promise<string | null> {
  const [connection] = await claimListing(sql`${metaConnection.id} = ${connectionId}`, 1, now);
  if (!connection) return "busy";
  return relist(connection, MEMBER_TIMEOUT_MS);
}

/** Syncs the one account a member asked for, unless it is being synced already or has to wait. */
export async function refreshAccount(id: string, deps: ProviderDeps = {}): Promise<boolean> {
  const [claim] = await claimDue(1, new Date(), id);
  return claim !== undefined && (await syncAccount(claim, deps)) === "synced";
}

/**
 * One worker tick: re-list stale connections, sync due accounts one after another, drop expired Zernio logins. An
 * aborted `signal` (the job expired or the worker stops) stops it between connections and accounts.
 */
export async function runAdsSync(now = new Date(), signal?: AbortSignal) {
  const listed = await withoutQueryValues(relistDue(2, now, signal));
  // Listing may take minutes: claims get a fresh clock, so their lease and deadline are whole.
  // Claimed one by one: an account that only waits for its turn stays free for a member's refresh.
  let [claimed, synced] = [0, 0];
  for (; claimed < ACCOUNTS_PER_TICK; claimed++) {
    const claims = await withoutQueryValues(claimDue(1, new Date()));
    if (!claims.length) break;
    await eachAlone("ads-sync: an account", claims, async (claim) => ((await syncAccount(claim)) === "synced" ? synced++ : 0), signal);
  }
  await db.delete(zernioConnect).where(lt(zernioConnect.expiresAt, now));
  return { listed, claimed, synced };
}

const CAMPAIGN_REACH_TTL_MS = 60 * 60_000;

/**
 * Reach and impressions of an ad account's campaigns over an alert window ending on `day` (feature 010): read live with
 * one call per account and kept an hour, so frequency alerts read Meta at most hourly. Null when unknown (no working
 * connection or the source refused); an older reading of the same window is used then.
 */
export async function campaignReach(
  adAccountId: string,
  windowDays: number,
  since: string,
  day: string,
  deps: { provider?: (c: Connection) => Promise<Provider | null>; now?: Date } = {},
): Promise<ReachById | null> {
  const now = deps.now ?? new Date();
  const key = and(eq(campaignReachTable.adAccountId, adAccountId), eq(campaignReachTable.windowDays, windowDays), eq(campaignReachTable.day, day));
  const [cached] = await db.select().from(campaignReachTable).where(key);
  if (cached && now.getTime() - cached.fetchedAt.getTime() < CAMPAIGN_REACH_TTL_MS) return cached.campaigns;
  const [row] = await db.select({ connection: metaConnection }).from(adAccount).innerJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId)).where(and(eq(adAccount.id, adAccountId), eq(metaConnection.status, "ok")));
  if (!row) return cached?.campaigns ?? null;
  const provider = await (deps.provider ?? ((c: Connection) => providerFor(c)))(row.connection);
  const read = await periodOf(provider, row.connection, "campaign", adAccountId, since, day);
  if (!read) return cached?.campaigns ?? null;
  const values = { adAccountId, windowDays, day, campaigns: read, fetchedAt: now };
  await db.insert(campaignReachTable).values(values).onConflictDoUpdate({ target: [campaignReachTable.adAccountId, campaignReachTable.windowDays, campaignReachTable.day], set: { campaigns: read, fetchedAt: now } });
  // Older windows are never read again.
  await db.delete(campaignReachTable).where(and(eq(campaignReachTable.adAccountId, adAccountId), lt(campaignReachTable.day, since)));
  return read;
}

/**
 * Reach and impressions of each ad of an ad account over the 7 days ending `today` (its time zone; feature 012,
 * fatigue): read once per sync day with one call per account and kept in `ad_window`. When the read fails, yesterday's
 * reading stands in; null when there is none.
 * shortcut: a read that returns no ad stores nothing and is repeated at the next sync; store a marker if that gets costly.
 */
export async function adWindowReach(adAccountId: string, today: string, deps: ProviderDeps = {}): Promise<ReachById | null> {
  const stored = await db.select().from(adWindow).where(eq(adWindow.adAccountId, adAccountId));
  const byKey = (key: string) => {
    const rows = stored.filter((r) => r.windowKey === key);
    return rows.length ? Object.fromEntries(rows.map((r) => [r.adId, { reach: r.reach, impressions: r.impressions }])) : null;
  };
  const key = `last7:${today}`;
  const cached = byKey(key);
  if (cached) return cached;
  const fallback = byKey(`last7:${addDays(today, -1)}`);
  const [row] = await db.select({ connection: metaConnection }).from(adAccount).innerJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId)).where(and(eq(adAccount.id, adAccountId), eq(metaConnection.status, "ok")));
  if (!row) return fallback;
  const provider = await (deps.provider ?? ((c: Connection) => providerFor(c)))(row.connection);
  const read = await periodOf(provider, row.connection, "ad", adAccountId, addDays(today, -6), today);
  if (!read) return fallback;
  const readAt = new Date();
  await db.transaction(async (tx) => {
    // Older windows are never read again.
    await tx.delete(adWindow).where(eq(adWindow.adAccountId, adAccountId));
    const values = Object.entries(read).map(([adId, r]) => ({ adId, windowKey: key, adAccountId, reach: r.reach, impressions: r.impressions, readAt }));
    for (const chunk of chunks(values, 1000)) {
      await tx
        .insert(adWindow)
        .values(chunk)
        .onConflictDoUpdate({ target: [adWindow.adId, adWindow.windowKey], set: { adAccountId, reach: sql`excluded.reach`, impressions: sql`excluded.impressions`, readAt } });
    }
  });
  return read;
}

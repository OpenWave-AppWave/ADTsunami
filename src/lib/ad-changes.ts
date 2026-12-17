import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  accountEvent,
  ad,
  adAccount,
  adChange,
  type AdChangeField,
  type AdChangeObject,
  type AdObject,
  adDay,
  adset,
  appSetting,
  campaign,
  metaConnection,
  notification,
  user,
} from "@/db/schema";
import type { LiveObject } from "@/lib/ad-object";
import { adStatus } from "@/lib/ad-preview";
import { campaignStatus } from "@/lib/ad-status";
import { needsNameConfirmation, sameName } from "@/lib/ad-change-text";
import { adsWrite, type HttpResult } from "@/lib/ads-http";
import { syncWindow } from "@/lib/ads-sync";
import type { Outcome, ProviderError } from "@/lib/ads-types";
import { nativeCredentials, zernioSetting } from "@/lib/connections";
import { db } from "@/lib/db";
import { readSetting, writeSetting } from "@/lib/lead-alerts";
import * as graph from "@/lib/meta-graph";
import { metaAmountToMajor } from "@/lib/meta-currency";
import { isUniqueViolation, type Result } from "@/lib/team";
import * as zernio from "@/lib/zernio";

// Feature 014 (constitution IV): pausing and resuming campaigns, ad sets and ads, and changing budgets, only after a
// member confirmed a preview read live from Meta, with one append-only `ad_change` row per change.

export const CHANGES_PER_WINDOW = 20;
const WINDOW = "10 minutes";
// Longer than a write and its read-back can take (two 30 s calls): an older pending change was interrupted.
const STALE = "5 minutes";

export type ChangeTarget = { type: AdObject; id: string };
export type Connection = { id: string; kind: "native" | "zernio"; status: "ok" | "needs_reconnect"; canWrite: boolean | null; appId: string | null; secret: string | null; zernioAccountId: string | null };
export type Source = { kind: "native"; credentials: graph.NativeCredentials } | { kind: "zernio"; key: string; accountId: string };

/** Whether members may change this ad account's objects: `read_only` (a native token without ads_management), `unavailable` (no working connection). */
export type ChangeAccess = "ok" | "read_only" | "unavailable";
export function changeAccess(connection: { kind: "native" | "zernio" | null; status: "ok" | "needs_reconnect" | null; canWrite: boolean | null }): ChangeAccess {
  if (!connection.kind || connection.status !== "ok") return "unavailable";
  return connection.kind === "native" && !connection.canWrite ? "read_only" : "ok";
}

export const connectionColumns = {
  id: metaConnection.id,
  kind: metaConnection.kind,
  status: metaConnection.status,
  canWrite: metaConnection.canWrite,
  appId: metaConnection.appId,
  secret: metaConnection.secret,
  zernioAccountId: metaConnection.zernioAccountId,
};
const accountColumns = { adAccountId: adAccount.id, accountName: adAccount.name, currency: adAccount.currency, timeZone: adAccount.timeZone };

/** The object, its ad account and the account's connection; null when it is not one of the team's ad accounts. */
async function objectFor({ type, id }: ChangeTarget) {
  if (!/^\d{1,32}$/.test(id)) return null;
  const table = type === "campaign" ? campaign : type === "adset" ? adset : ad;
  const [row] = await db
    .select({
      name: sql<string | null>`${table.name}`,
      campaignId: type === "campaign" ? campaign.id : type === "adset" ? adset.campaignId : ad.campaignId,
      ...accountColumns,
      connection: connectionColumns,
    })
    .from(table)
    .innerJoin(adAccount, eq(adAccount.id, table.adAccountId))
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(table.id, id));
  if (!row?.campaignId) return null;
  return { ...row, campaignId: row.campaignId, name: row.name ?? id, connection: row.connection as Connection | null };
}
type Found = NonNullable<Awaited<ReturnType<typeof objectFor>>>;

/** How the object is read: its account's working connection; null when there is none. */
async function sourceOf(connection: Connection | null): Promise<Source | null> {
  if (!connection || connection.status !== "ok") return null;
  if (connection.kind === "native") return { kind: "native", credentials: nativeCredentials(connection) };
  const setting = await zernioSetting();
  return setting && connection.zernioAccountId ? { kind: "zernio", key: setting.key, accountId: connection.zernioAccountId } : null;
}

/** The source of a change: also refused for a native token without ads_management. */
export async function sourceFor(connection: Connection | null): Promise<Source | { error: string }> {
  if (connection?.kind === "native" && connection.status === "ok" && !connection.canWrite) return { error: "write_not_allowed" };
  return (await sourceOf(connection)) ?? { error: "reconnect_required" };
}

export function read(source: Source, { type, id }: ChangeTarget): Promise<Outcome<LiveObject>> {
  return source.kind === "native" ? graph.readObject(source.credentials, type, id) : zernio.readObject(source.key, source.accountId, type, id);
}

/** A failed read as a code members see. */
export function readError(error: ProviderError, source: Source["kind"]): string {
  if (error.kind === "rate_limited") return "rate_limited";
  if (error.kind === "transient") return source === "native" ? "meta_unavailable" : "zernio_unavailable";
  if (error.kind === "auth") return error.scope === "connection" ? "reconnect_required" : "no_access";
  return "change_read_failed";
}

/** The live value a change compares and writes: the switch, or the budget the object holds; null when it cannot change. */
function liveValue(object: LiveObject, field: AdChangeField): string | null {
  if (field === "status") return object.status === "other" ? null : object.status;
  const value = field === "daily_budget" ? object.dailyBudget : object.lifetimeBudget;
  return value === null ? null : value.toString();
}

/** Spent today so far in the account's time zone, from the last sync (major units). */
async function spendToday(target: ChangeTarget, found: Found) {
  const column = target.type === "campaign" ? adDay.campaignId : target.type === "adset" ? adDay.adsetId : adDay.adId;
  const [row] = await db
    .select({ spend: sql<string | null>`sum(${adDay.spend})::text` })
    .from(adDay)
    .where(and(eq(adDay.adAccountId, found.adAccountId), eq(column, target.id), eq(adDay.day, syncWindow(found.timeZone).until)));
  return Number(row?.spend ?? 0);
}

export type ChangePreview = {
  /** The idempotency key of this dialog: confirming twice with it changes the object once. */
  key: string;
  name: string;
  currency: string;
  status: LiveObject["status"];
  /** Offset units as strings (JSON has no bigint); null when the object holds no such budget. */
  dailyBudget: string | null;
  lifetimeBudget: string | null;
  budgetRemaining: string | null;
  spendToday: number;
};

/** What the dialog shows: the object as Meta has it right now (not our copy), today's spend and a fresh key. */
export async function previewChange(target: ChangeTarget): Promise<Result<{ preview: ChangePreview }>> {
  const found = await objectFor(target);
  if (!found) return { ok: false, error: "not_found" };
  const source = await sourceFor(found.connection);
  if ("error" in source) return { ok: false, error: source.error };
  const [live, spend] = await Promise.all([read(source, target), spendToday(target, found)]);
  if (!live.ok) return { ok: false, error: readError(live.error, source.kind) };
  if (live.value.accountId && live.value.accountId !== found.adAccountId) return { ok: false, error: "not_found" };
  const { status, dailyBudget, lifetimeBudget, budgetRemaining } = live.value;
  return {
    ok: true,
    preview: {
      key: randomUUID(),
      name: live.value.name ?? found.name,
      currency: found.currency,
      status,
      dailyBudget: dailyBudget?.toString() ?? null,
      lifetimeBudget: lifetimeBudget?.toString() ?? null,
      budgetRemaining: budgetRemaining?.toString() ?? null,
      spendToday: spend,
    },
  };
}

export const changeRequest = z
  .object({
    key: z.uuid(),
    type: z.enum(["campaign", "adset", "ad"]),
    id: z.string().regex(/^\d{1,32}$/),
    field: z.enum(["status", "daily_budget", "lifetime_budget"]),
    before: z.string().max(20),
    after: z.string().max(20),
    confirmName: z.string().max(500).optional(),
  })
  .refine((r) => (r.field === "status" ? r.after === "active" || r.after === "paused" : r.type !== "ad" && /^[1-9]\d{0,17}$/.test(r.after)));
export type ChangeRequest = z.infer<typeof changeRequest>;
export type ChangeOutcome = { ok: true; readBack: string | null } | { ok: false; error: string };

type Row = typeof adChange.$inferSelect;
const outcome = (row: Pick<Row, "state" | "errorCode" | "readBack">): ChangeOutcome =>
  row.state === "applied" ? { ok: true, readBack: row.readBack } : row.state === "failed" ? { ok: false, error: row.errorCode ?? "change_refused" } : { ok: false, error: "change_in_progress" };

async function byKey(key: string, request: ChangeRequest, memberId: string): Promise<ChangeOutcome | null> {
  const [row] = await db.select().from(adChange).where(eq(adChange.idempotencyKey, key));
  if (!row) return null;
  // A key belongs to one member's one dialog: anything else is not a retry of it.
  if (row.requestedBy !== memberId || row.objectId !== request.id || row.field !== request.field || row.after !== request.after) return { ok: false, error: "invalid" };
  return outcome(row);
}

/** A failed write as a code members see (null: Meta took it). Zernio's 403 is a missing right to change, not a broken login. */
function writeError(source: Source["kind"], result: HttpResult, field: AdChangeField): string | null {
  if (result.ok && result.status >= 200 && result.status < 300) return null;
  if (source === "zernio" && result.ok && result.status === 403) return "no_write_permission";
  if (source === "zernio" && result.ok && result.status === 409 && field !== "status") return "budget_not_here";
  const error = source === "native" ? graph.classifyGraphError(result, false) : zernio.classifyZernioError(result);
  if (error.kind === "rate_limited") return "rate_limited";
  if (error.kind === "transient") return source === "native" ? "meta_unavailable" : "zernio_unavailable";
  if (error.kind === "auth") return /^meta_(10|2\d\d)$/.test(error.code) || error.code === "zernio_key_scope" ? "no_write_permission" : "reconnect_required";
  return field === "status" ? "change_refused" : "budget_refused";
}

type Applied = { found: Found; request: ChangeRequest; before: string; name: string; memberId: string };

/**
 * Confirms a previewed change: checks the member's limit (20 per 10 minutes), reads the object live again (a value
 * that moved since the preview is not overwritten), records the pending row (its key makes a retry find it instead of
 * writing again; one pending change per object), sends the one write through `adsWrite`, reads the value back and
 * records the outcome with the team history, our cached status and budget, and the team's notification.
 */
export async function applyChange(memberId: string, request: ChangeRequest): Promise<ChangeOutcome> {
  const known = await byKey(request.key, request, memberId);
  if (known) return known;
  const [{ recent }] = await db
    .select({ recent: sql<number>`count(*)::int` })
    .from(adChange)
    .where(and(eq(adChange.requestedBy, memberId), sql`${adChange.requestedAt} > now() - ${WINDOW}::interval`));
  if (recent >= CHANGES_PER_WINDOW) return { ok: false, error: "rate_limited" };
  const found = await objectFor(request);
  if (!found) return { ok: false, error: "not_found" };
  const source = await sourceFor(found.connection);
  if ("error" in source) return { ok: false, error: source.error };
  const live = await read(source, request);
  if (!live.ok) return { ok: false, error: readError(live.error, source.kind) };
  if (live.value.accountId && live.value.accountId !== found.adAccountId) return { ok: false, error: "not_found" };
  const before = liveValue(live.value, request.field);
  if (before === null) return { ok: false, error: request.field === "status" ? "not_changeable" : "budget_not_here" };
  if (before !== request.before) return { ok: false, error: "changed_meanwhile" };
  if (request.after === before) return { ok: false, error: "already_set" };
  const name = live.value.name ?? found.name;
  if (request.field !== "status" && needsNameConfirmation(BigInt(before), BigInt(request.after)) && !sameName(request.confirmName, name)) return { ok: false, error: "name_mismatch" };

  let changeId: string;
  try {
    changeId = await db.transaction(async (tx) => {
      // A change left pending by a crash is closed first: its outcome is unknown (the history says so), the object free.
      await tx
        .update(adChange)
        .set({ state: "failed", errorCode: "interrupted" })
        .where(and(eq(adChange.objectId, request.id), eq(adChange.state, "pending"), sql`${adChange.requestedAt} < now() - ${STALE}::interval`));
      const [row] = await tx
        .insert(adChange)
        .values({
          connectionId: (found.connection as Connection).id,
          source: source.kind,
          adAccountId: found.adAccountId,
          campaignId: found.campaignId,
          objectType: request.type,
          objectId: request.id,
          objectName: name,
          field: request.field,
          before,
          after: request.after,
          currency: request.field === "status" ? null : found.currency,
          requestedBy: memberId,
          idempotencyKey: request.key,
        })
        .returning({ id: adChange.id });
      return row.id;
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return (await byKey(request.key, request, memberId)) ?? { ok: false, error: "change_in_progress" };
  }

  const auth = source.kind === "native" ? { bearer: source.credentials.token, appsecretProof: graph.appsecretProof(source.credentials.token, source.credentials.appSecret) } : { bearer: source.key };
  const problem = writeError(source.kind, await adsWrite(changeId, auth), request.field);
  const back = await read(source, request);
  const readBack = back.ok ? liveValue(back.value, request.field) : null;
  // A write that timed out may still have landed: the value read back decides.
  const applied = problem === null || (problem.endsWith("_unavailable") && readBack === request.after);
  await finish(changeId, applied ? null : problem, readBack, back.ok ? back.value : null, { found, request, before, name, memberId });
  return applied ? { ok: true, readBack } : { ok: false, error: problem ?? "change_refused" };
}

const major = (units: bigint | null, currency: string) => (units === null ? null : metaAmountToMajor(units, currency));
const shown = (field: AdChangeField, value: string, currency: string) => (field === "status" ? value : `${metaAmountToMajor(BigInt(value), currency)} ${currency}`);

/** Records the outcome once, with the team history, our cached copy (from the read-back) and the team's notification. */
async function finish(changeId: string, problem: string | null, readBack: string | null, live: LiveObject | null, { found, request, before, name, memberId }: Applied) {
  const notify = problem === null && (await changeNotificationsOn());
  await db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(adChange)
      .set({ state: problem ? "failed" : "applied", appliedAt: problem ? null : now, errorCode: problem, readBack })
      .where(and(eq(adChange.id, changeId), eq(adChange.state, "pending")))
      .returning({ id: adChange.id });
    if (!row) return;
    if (live && request.type === "campaign") {
      const delivery = campaignStatus(live.delivery);
      await tx
        .update(campaign)
        .set({
          ...(delivery && { status: delivery, statusAt: now }),
          dailyBudget: major(live.dailyBudget, found.currency),
          lifetimeBudget: major(live.lifetimeBudget, found.currency),
          budgetRemaining: major(live.budgetRemaining, found.currency),
          updatedAt: now,
        })
        .where(eq(campaign.id, request.id));
    }
    if (live?.delivery && request.type === "ad") await tx.update(ad).set({ status: adStatus(live.delivery), updatedAt: now }).where(eq(ad.id, request.id));
    const detail = `${request.type} ${request.id} ${name.replace(/[\r\n]+/g, " ").slice(0, 120)} · ${request.field}: ${shown(request.field, before, found.currency)} → ${shown(request.field, request.after, found.currency)}${problem ? ` · ${problem}` : ""}`;
    await tx.insert(accountEvent).values({ type: problem ? "ad_change_failed" : "ad_change_applied", actorId: memberId, detail });
    if (!notify) return;
    const [slack] = await tx.select({ name: appSetting.name }).from(appSetting).where(eq(appSetting.name, "slack"));
    await tx.insert(notification).values((slack ? (["email", "slack"] as const) : (["email"] as const)).map((channel) => ({ kind: "ad_change" as const, channel, subjectId: changeId })));
  });
}

// ---- The team setting: email and Slack about changes (default on)

const notifyStored = z.object({ enabled: z.boolean() });

export async function changeNotificationsOn() {
  return (await readSetting("change_notifications", notifyStored))?.enabled ?? true;
}

export async function saveChangeNotifications(memberId: string, enabled: boolean): Promise<Result> {
  await db.transaction(async (tx) => {
    await writeSetting(tx, "change_notifications", { enabled }, memberId);
    await tx.insert(accountEvent).values({ type: "change_notifications_saved", actorId: memberId, detail: enabled ? "on" : "off" });
  });
  return { ok: true };
}

// ---- History

export type HistoryFilters = { accountId?: string; memberId?: string; objectType?: AdChangeObject; campaignId?: string; objectId?: string };

/** Changes, newest first (100 at most): every one, or one account's, member's, kind of object's, campaign's or object's. */
export async function changeHistory(filters: HistoryFilters, limit = 100) {
  return db
    .select({
      id: adChange.id,
      objectType: adChange.objectType,
      objectId: adChange.objectId,
      objectName: adChange.objectName,
      campaignId: adChange.campaignId,
      adAccountId: adChange.adAccountId,
      accountName: adAccount.name,
      field: adChange.field,
      before: adChange.before,
      after: adChange.after,
      currency: adChange.currency,
      state: adChange.state,
      errorCode: adChange.errorCode,
      readBack: adChange.readBack,
      requestedAt: adChange.requestedAt,
      memberName: user.name,
    })
    .from(adChange)
    .innerJoin(user, eq(user.id, adChange.requestedBy))
    .leftJoin(adAccount, eq(adAccount.id, adChange.adAccountId))
    .where(
      and(
        filters.accountId ? eq(adChange.adAccountId, filters.accountId) : undefined,
        filters.memberId ? eq(adChange.requestedBy, filters.memberId) : undefined,
        filters.objectType ? eq(adChange.objectType, filters.objectType) : undefined,
        filters.campaignId ? eq(adChange.campaignId, filters.campaignId) : undefined,
        filters.objectId ? eq(adChange.objectId, filters.objectId) : undefined,
      ),
    )
    .orderBy(desc(adChange.requestedAt))
    .limit(limit);
}
export type HistoryRow = Awaited<ReturnType<typeof changeHistory>>[number];

/** The ad accounts and members that appear in the history (the filters' choices). */
export async function historyChoices() {
  const [accounts, members] = await Promise.all([
    db
      .selectDistinct({ id: adChange.adAccountId, name: sql<string>`coalesce(${adAccount.name}, ${adChange.adAccountId})` })
      .from(adChange)
      .leftJoin(adAccount, eq(adAccount.id, adChange.adAccountId))
      .orderBy(sql`2`),
    db.selectDistinct({ id: user.id, name: user.name }).from(adChange).innerJoin(user, eq(user.id, adChange.requestedBy)).orderBy(user.name),
  ]);
  return { accounts, members };
}

// ---- The campaign page

/** A campaign of one of the team's ad accounts with what its page shows from our copy; null otherwise. */
export async function campaignForPage(id: string) {
  if (!/^\d{1,32}$/.test(id)) return null;
  const [row] = await db
    .select({
      id: campaign.id,
      name: campaign.name,
      status: campaign.status,
      dailyBudget: campaign.dailyBudget,
      lifetimeBudget: campaign.lifetimeBudget,
      ...accountColumns,
      kind: metaConnection.kind,
      connectionStatus: metaConnection.status,
      canWrite: metaConnection.canWrite,
    })
    .from(campaign)
    .innerJoin(adAccount, eq(adAccount.id, campaign.adAccountId))
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(campaign.id, id));
  if (!row) return null;
  const [adsets, ads] = await Promise.all([
    db.select({ id: adset.id, name: adset.name }).from(adset).where(eq(adset.campaignId, id)).orderBy(adset.name),
    db.select({ id: ad.id, name: ad.name, status: ad.status, adsetId: ad.adsetId }).from(ad).where(eq(ad.campaignId, id)).orderBy(ad.name),
  ]);
  return { ...row, access: changeAccess({ kind: row.kind, status: row.connectionStatus, canWrite: row.canWrite }), adsets, ads };
}

/** The campaign and its ad sets as Meta has them now, for the campaign page; null when they cannot be read. */
export async function liveCampaign(id: string): Promise<LiveObject | null> {
  const found = await objectFor({ type: "campaign", id });
  const source = found && (await sourceOf(found.connection));
  if (!found || !source) return null;
  const live = await read(source, { type: "campaign", id });
  return live.ok && (!live.value.accountId || live.value.accountId === found.adAccountId) ? live.value : null;
}

/** Whether an ad account's objects may be changed, for the account and ad pages. */
export async function accessFor(adAccountId: string): Promise<ChangeAccess> {
  const [row] = await db
    .select({ kind: metaConnection.kind, status: metaConnection.status, canWrite: metaConnection.canWrite })
    .from(adAccount)
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adAccount.id, adAccountId));
  return row ? changeAccess(row) : "unavailable";
}

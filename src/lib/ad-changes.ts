import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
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
  changePreview,
  metaConnection,
  notification,
  user,
} from "@/db/schema";
import type { LiveObject, ObjectSetup } from "@/lib/ad-object";
import { adStatus } from "@/lib/ad-preview";
import { campaignStatus } from "@/lib/ad-status";
import { needsNameConfirmation, sameName } from "@/lib/ad-change-text";
import { adsWrite, type HttpResult } from "@/lib/ads-http";
import { syncWindow } from "@/lib/ads-sync";
import { type Outcome, ownStatus, type ProviderError } from "@/lib/ads-types";
import { nativeCredentials, zernioSetting } from "@/lib/connections";
import { db } from "@/lib/db";
import { readSetting, writeSetting } from "@/lib/lead-alerts";
import * as graph from "@/lib/meta-graph";
import { metaAmountToMajor } from "@/lib/meta-currency";
import { allow } from "@/lib/rate-limit";
import { isUniqueViolation, type Result, type Tx } from "@/lib/team";
import * as zernio from "@/lib/zernio";

// Feature 014 (constitution IV): pausing and resuming campaigns, ad sets and ads, and changing budgets, only after a
// member confirmed a preview read live from Meta, with one append-only `ad_change` row per change.

export const CHANGES_PER_WINDOW = 20;
const WINDOW = "10 minutes";
// Longer than a write and its read-back can take (two 30 s calls): an older pending change was interrupted.
export const STALE = "5 minutes";
// How long a dialog's preview may be confirmed (constitution IV: the member saw these values).
const PREVIEW_FOR = "10 minutes";
const BUDGET_FIELDS = ["daily_budget", "lifetime_budget"] as const;

/** Records what a member was shown under a dialog's key (expired previews are dropped on the way). */
export async function recordPreview(rows: Omit<typeof changePreview.$inferInsert, "expiresAt">[]) {
  await db.transaction(async (tx) => {
    await tx.delete(changePreview).where(lt(changePreview.expiresAt, sql`now()`));
    await tx
      .insert(changePreview)
      .values(rows.map((r) => ({ ...r, expiresAt: sql`now() + ${PREVIEW_FOR}::interval` })))
      .onConflictDoUpdate({
        target: [changePreview.key, changePreview.field],
        set: { value: sql`excluded.value`, name: sql`excluded.name`, expiresAt: sql`excluded.expires_at` },
        // A key belongs to the member who previewed with it.
        setWhere: sql`${changePreview.memberId} = excluded.member_id`,
      });
  });
}

/** What a member was shown under a key for one field of one object, while it may still be confirmed; null otherwise. */
export async function shownPreview(key: string, field: string, memberId: string, objectType: string, objectId: string) {
  const [row] = await db
    .select({ value: changePreview.value, name: changePreview.name })
    .from(changePreview)
    .where(
      and(
        eq(changePreview.key, key),
        eq(changePreview.field, field),
        eq(changePreview.memberId, memberId),
        eq(changePreview.objectType, objectType),
        eq(changePreview.objectId, objectId),
        gt(changePreview.expiresAt, sql`now()`),
      ),
    );
  return row ?? null;
}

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

/**
 * What the dialog shows: the object as Meta has it right now (not our copy), today's spend and a fresh key; the values
 * are recorded under the key, so only a change of what the member saw can be confirmed with it.
 */
export async function previewChange(memberId: string, target: ChangeTarget): Promise<Result<{ preview: ChangePreview }>> {
  const found = await objectFor(target);
  if (!found) return { ok: false, error: "not_found" };
  const source = await sourceFor(found.connection);
  if ("error" in source) return { ok: false, error: source.error };
  const [live, spend] = await Promise.all([read(source, target), spendToday(target, found)]);
  if (!live.ok) return { ok: false, error: readError(live.error, source.kind) };
  if (live.value.accountId && live.value.accountId !== found.adAccountId) return { ok: false, error: "not_found" };
  const { status, dailyBudget, lifetimeBudget, budgetRemaining } = live.value;
  const key = randomUUID();
  const name = live.value.name ?? found.name;
  await recordPreview((["status", ...BUDGET_FIELDS] as const).map((field) => ({ key, field, memberId, objectType: target.type, objectId: target.id, value: liveValue(live.value, field), name })));
  return {
    ok: true,
    preview: {
      key,
      name,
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

/** One change on its way: `memberId` null for autopilot (feature 019), which always notifies the team. */
type Applied = { found: Found; request: ChangeRequest; before: string; name: string; memberId: string | null };

/**
 * Confirms a previewed change: needs the preview the member saw under the dialog's key (the value before is the one it
 * showed), checks a Zernio budget's currency live, records the pending row while holding the member's limit (20 per 10
 * minutes, counted under a lock; its key makes a retry find it instead of writing again; one pending change per
 * object), reads the object live again (a value that moved since the preview is not overwritten: the row closes
 * `changed_meanwhile`), sends the one write through `adsWrite`, reads the value back and records the outcome with the
 * team history, our cached status and budget, and the team's notification.
 */
export async function applyChange(memberId: string, request: ChangeRequest): Promise<ChangeOutcome> {
  const known = await byKey(request.key, request, memberId);
  if (known) return known;
  const shown = await shownPreview(request.key, request.field, memberId, request.type, request.id);
  if (!shown) return { ok: false, error: "preview_expired" };
  if (shown.value === null) return { ok: false, error: request.field === "status" ? "not_changeable" : "budget_not_here" };
  if (shown.value !== request.before) return { ok: false, error: "invalid" };
  const { before } = request;
  if (request.after === before) return { ok: false, error: "already_set" };
  const name = shown.name ?? request.id;
  if (request.field !== "status" && needsNameConfirmation(BigInt(before), BigInt(request.after)) && !sameName(request.confirmName, name)) return { ok: false, error: "name_mismatch" };
  const found = await objectFor(request);
  if (!found) return { ok: false, error: "not_found" };
  const source = await sourceFor(found.connection);
  if ("error" in source) return { ok: false, error: source.error };
  if (source.kind === "zernio" && request.field !== "status") {
    // Zernio takes budgets in whole units: converted only with the currency the account really has.
    const currency = await zernio.adAccountCurrency(source.key, found.adAccountId);
    if (!currency.ok) return { ok: false, error: readError(currency.error, "zernio") };
    if (currency.value !== found.currency) return { ok: false, error: "currency_unknown" };
  }

  let changeId: string | null;
  try {
    changeId = await db.transaction(async (tx) => {
      // One member's changes are counted and recorded one at a time, so parallel requests cannot pass the limit together.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ad_change:${memberId}`}))`);
      const [{ recent }] = await tx
        .select({ recent: sql<number>`count(*)::int` })
        .from(adChange)
        .where(and(eq(adChange.requestedBy, memberId), sql`${adChange.requestedAt} > now() - ${WINDOW}::interval`));
      if (recent >= CHANGES_PER_WINDOW) return null;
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
  if (!changeId) return { ok: false, error: "rate_limited" };
  return send(changeId, source, { found, request, before, name, memberId });
}

// ---- Pausing or resuming several objects at once (features 020, 022): one live preview and one `applyChange` for each.

/** At most this many objects in one confirmation: the member's change window (20 per 10 minutes). */
export const BULK_MAX = CHANGES_PER_WINDOW;

/** One selected object as Meta has it now, under its own preview key; `error` when it could not be read. */
export type BulkPreviewObject = { id: string; name: string; status: LiveObject["status"] | null; key: string | null; error: string | null };

/**
 * What the bulk dialog lists: every selected campaign, ad set or ad of the ad account read live, each recorded under its
 * own key as a single change's dialog would. Refused whole when one is not the account's or more than 20 are asked, and
 * while the account or its connection waits for Meta's or Zernio's limits (20 live reads would only add to them).
 */
export async function previewBulkStatus(memberId: string, adAccountId: string, type: AdObject, selected: string[]): Promise<Result<{ objects: BulkPreviewObject[] }>> {
  const ids = [...new Set(selected)];
  if (!ids.length) return { ok: false, error: "invalid" };
  if (ids.length > BULK_MAX) return { ok: false, error: "too_many_ads" };
  const table = type === "campaign" ? campaign : type === "adset" ? adset : ad;
  const known = await db.select({ id: table.id, name: sql<string | null>`${table.name}` }).from(table).where(and(eq(table.adAccountId, adAccountId), inArray(table.id, ids)));
  if (known.length !== ids.length) return { ok: false, error: "not_found" };
  const [waits] = await db
    .select({ account: adAccount.waitUntil, connection: metaConnection.waitUntil })
    .from(adAccount)
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adAccount.id, adAccountId));
  if ([waits?.account, waits?.connection].some((d) => d && d > new Date())) return { ok: false, error: "rate_limited" };
  const names = new Map(known.map((a) => [a.id, a.name ?? a.id]));
  const objects = await Promise.all(
    ids.map(async (id): Promise<BulkPreviewObject> => {
      const read = await previewChange(memberId, { type, id });
      return read.ok ? { id, name: read.preview.name, status: read.preview.status, key: read.preview.key, error: null } : { id, name: names.get(id) as string, status: null, key: null, error: read.error };
    }),
  );
  return { ok: true, objects };
}

export const bulkStatusRequest = z.object({
  type: z.enum(["campaign", "adset", "ad"]),
  after: z.enum(["active", "paused"]),
  items: z
    .array(z.object({ key: z.uuid(), id: z.string().regex(/^\d{1,32}$/) }))
    .min(1)
    .max(BULK_MAX),
});

/** Confirms a bulk pause or resume: each previewed object through `applyChange`, one after another, each with its own outcome. */
export async function applyBulkStatus(memberId: string, { type, after, items }: z.infer<typeof bulkStatusRequest>): Promise<{ id: string; outcome: ChangeOutcome }[]> {
  const before = after === "active" ? "paused" : "active";
  const results: { id: string; outcome: ChangeOutcome }[] = [];
  for (const { key, id } of items) results.push({ id, outcome: await applyChange(memberId, { key, type, id, field: "status", before, after }) });
  return results;
}

/**
 * Sends one recorded pending change: reads the object live (only now that the pending row holds it, so no other change
 * can land between this read and the write; a moved value closes the row `changed_meanwhile`), sends the one write
 * through `adsWrite`, reads the value back and records the outcome.
 */
async function send(changeId: string, source: Source, applied: Applied, guard?: () => Promise<string | null>): Promise<ChangeOutcome> {
  const { found, request, before } = applied;
  const live = await read(source, request);
  const refused = !live.ok
    ? readError(live.error, source.kind)
    : live.value.accountId && live.value.accountId !== found.adAccountId ? "not_found"
    : liveValue(live.value, request.field) !== before ? "changed_meanwhile"
    // Checked again right before the write: the live read may have taken half a minute (autopilot's kill switches).
    : ((await guard?.()) ?? null);
  if (refused) {
    await finish(changeId, refused, live.ok ? liveValue(live.value, request.field) : null, live.ok && refused === "changed_meanwhile" ? live.value : null, applied);
    return { ok: false, error: refused };
  }

  const auth = source.kind === "native" ? { bearer: source.credentials.token, appsecretProof: graph.appsecretProof(source.credentials.token, source.credentials.appSecret) } : { bearer: source.key };
  const problem = writeError(source.kind, await adsWrite(changeId, auth), request.field);
  const back = await read(source, request);
  const readBack = back.ok ? liveValue(back.value, request.field) : null;
  // A write that timed out may still have landed: the value read back decides.
  const landed = problem === null || (problem.endsWith("_unavailable") && readBack === request.after);
  await finish(changeId, landed ? null : problem, readBack, back.ok ? back.value : null, applied);
  return landed ? { ok: true, readBack } : { ok: false, error: problem ?? "change_refused" };
}

const major = (units: bigint | null, currency: string) => (units === null ? null : metaAmountToMajor(units, currency));
const shown = (field: AdChangeField, value: string, currency: string) => (field === "status" ? value : `${metaAmountToMajor(BigInt(value), currency)} ${currency}`);

/** Records the outcome once, with the team history, our cached copy (from the read-back) and the team's notification. */
async function finish(changeId: string, problem: string | null, readBack: string | null, live: LiveObject | null, { found, request, before, name, memberId }: Applied) {
  const notify = problem === null && (memberId === null || (await changeNotificationsOn()));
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
    if (live && request.type !== "campaign") {
      // `other` is archived or deleted: Meta's effective_status says which.
      const own = live.status === "other" ? ownStatus(live.delivery) : live.status;
      const state = { ...(own && { ownStatus: own, effectiveStatus: live.delivery?.toUpperCase() ?? null, statusAt: now }), updatedAt: now };
      if (request.type === "adset") await tx.update(adset).set({ ...state, dailyBudget: major(live.dailyBudget, found.currency), lifetimeBudget: major(live.lifetimeBudget, found.currency) }).where(eq(adset.id, request.id));
      else await tx.update(ad).set({ ...state, ...(live.delivery && { status: adStatus(live.delivery) }) }).where(eq(ad.id, request.id));
    }
    const detail = `${memberId === null ? "autopilot · " : ""}${request.type} ${request.id} ${name.replace(/[\r\n]+/g, " ").slice(0, 120)} · ${request.field}: ${shown(request.field, before, found.currency)} → ${shown(request.field, request.after, found.currency)}${problem ? ` · ${problem}` : ""}`;
    await tx.insert(accountEvent).values({ type: problem ? "ad_change_failed" : "ad_change_applied", actorId: memberId, detail });
    if (!notify) return;
    const [slack] = await tx.select({ name: appSetting.name }).from(appSetting).where(eq(appSetting.name, "slack"));
    await tx.insert(notification).values((slack ? (["email", "slack"] as const) : (["email"] as const)).map((channel) => ({ kind: "ad_change" as const, channel, subjectId: changeId })));
  });
}

// ---- Autopilot (feature 019, constitution IV)

export type AutopilotChange = {
  /** The recommendation it carries out: its id makes the idempotency key, so a second run finds the row. */
  recommendationId: string;
  target: { type: "campaign" | "adset" | "ad"; id: string };
  field: "status" | "daily_budget";
  /** The value to write (offset units for budgets) from the live value, or the code refusing the change. */
  decide: (live: string) => string | { error: string };
  /**
   * The policy's caps, checked inside the transaction that records the pending row, under the account's advisory lock
   * (so two runs cannot pass them together): an error code refuses the change.
   */
  check: (tx: Tx, before: string, after: string) => Promise<string | null>;
  /** Asked once more right before `adsWrite` (the switches); an error code closes the row failed with it. */
  guard: () => Promise<string | null>;
};
export type AutopilotOutcome = ChangeOutcome & { changeId?: string };

/**
 * A change by an account's autopilot policy: reads the object live first, decides the value from it, records the
 * pending row (actor `autopilot`, no member) after the caps passed under the account's lock, then sends it exactly like
 * a member's change (live re-read, `adsWrite`, read-back) and announces it to the team. It never activates anything.
 */
export async function applyAutopilotChange(change: AutopilotChange): Promise<AutopilotOutcome> {
  const key = `autopilot:${change.recommendationId}`;
  const [known] = await db.select({ id: adChange.id, state: adChange.state, errorCode: adChange.errorCode, readBack: adChange.readBack }).from(adChange).where(eq(adChange.idempotencyKey, key));
  if (known) return { ...outcome(known), changeId: known.id };
  const found = await objectFor(change.target);
  if (!found) return { ok: false, error: "not_found" };
  const source = await sourceFor(found.connection);
  if ("error" in source) return { ok: false, error: source.error };
  const live = await read(source, change.target);
  if (!live.ok) return { ok: false, error: readError(live.error, source.kind) };
  if (live.value.accountId && live.value.accountId !== found.adAccountId) return { ok: false, error: "not_found" };
  const before = liveValue(live.value, change.field);
  if (before === null) return { ok: false, error: change.field === "status" ? "not_changeable" : "budget_not_here" };
  const after = change.decide(before);
  if (typeof after !== "string") return { ok: false, error: after.error };
  if (change.field === "status" && after !== "paused") throw new Error("autopilot only pauses");
  if (after === before) return { ok: false, error: "already_set" };
  if (source.kind === "zernio" && change.field !== "status") {
    const currency = await zernio.adAccountCurrency(source.key, found.adAccountId);
    if (!currency.ok) return { ok: false, error: readError(currency.error, "zernio") };
    if (currency.value !== found.currency) return { ok: false, error: "currency_unknown" };
  }
  const request: ChangeRequest = { key: change.recommendationId, type: change.target.type, id: change.target.id, field: change.field, before, after };
  const name = live.value.name ?? found.name;
  let recorded: { id: string } | { error: string };
  try {
    recorded = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`manager_autopilot:${found.adAccountId}`}))`);
      const [again] = await tx.select({ id: adChange.id }).from(adChange).where(eq(adChange.idempotencyKey, key));
      if (again) return { error: "change_in_progress" };
      const refused = await change.check(tx, before, after);
      if (refused) return { error: refused };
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
          after,
          currency: request.field === "status" ? null : found.currency,
          requestedBy: null,
          actor: "autopilot",
          idempotencyKey: key,
        })
        .returning({ id: adChange.id });
      return { id: row.id };
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return { ok: false, error: "change_in_progress" };
  }
  if ("error" in recorded) return { ok: false, error: recorded.error };
  return { ...(await send(recorded.id, source, { found, request, before, name, memberId: null }, change.guard)), changeId: recorded.id };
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

export type HistoryFilters = { accountId?: string; memberId?: string; objectType?: AdChangeObject; campaignId?: string; objectId?: string; /** Only changes listed after this one (its id). */ after?: string };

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
      actor: adChange.actor,
      memberName: user.name,
    })
    .from(adChange)
    .leftJoin(user, eq(user.id, adChange.requestedBy))
    .leftJoin(adAccount, eq(adAccount.id, adChange.adAccountId))
    .where(
      and(
        filters.accountId ? eq(adChange.adAccountId, filters.accountId) : undefined,
        filters.memberId ? eq(adChange.requestedBy, filters.memberId) : undefined,
        filters.objectType ? eq(adChange.objectType, filters.objectType) : undefined,
        filters.campaignId ? eq(adChange.campaignId, filters.campaignId) : undefined,
        filters.objectId ? eq(adChange.objectId, filters.objectId) : undefined,
        // The row itself is the position: a time read into JavaScript has lost its microseconds.
        filters.after ? sql`(${adChange.requestedAt}, ${adChange.id}) < (select c.requested_at, c.id from ad_change c where c.id = ${filters.after})` : undefined,
      ),
    )
    .orderBy(desc(adChange.requestedAt), desc(adChange.id))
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

export const LIVE_READS_PER_MINUTE = 30;

/**
 * The campaign and its ad sets as Meta has them now, for the campaign page; null when they cannot be read or the member
 * opened more than 30 campaign pages in the last minute (the page then shows our copy, so views cannot use up the quota).
 */
export async function liveCampaign(memberId: string, id: string): Promise<LiveObject | null> {
  if (!allow(`campaign-live:${memberId}`, LIVE_READS_PER_MINUTE, 60_000)) return null;
  const found = await objectFor({ type: "campaign", id });
  const source = found && (await sourceOf(found.connection));
  if (!found || !source) return null;
  const live = await read(source, { type: "campaign", id });
  return live.ok && (!live.value.accountId || live.value.accountId === found.adAccountId) ? live.value : null;
}

/**
 * How a campaign or an ad set is set up as Meta has it now (feature 016, the comparison): null when it cannot be read or
 * the member made more than 30 such reads in the last minute (the comparison then shows our copy).
 */
export async function liveSetup(memberId: string, type: "campaign" | "adset", id: string): Promise<ObjectSetup | null> {
  if (!allow(`setup-live:${memberId}`, LIVE_READS_PER_MINUTE, 60_000)) return null;
  const found = await objectFor({ type, id });
  const source = found && (await sourceOf(found.connection));
  if (!found || !source) return null;
  const live = source.kind === "native" ? await graph.readSetup(source.credentials, type, id) : await zernio.readSetup(source.key, source.accountId, type, id);
  return live.ok && (!live.value.accountId || live.value.accountId === found.adAccountId) ? live.value : null;
}

/**
 * A campaign and its ad sets as Meta has them now, for the AI manager's plan run (feature 019, the worker): ad set
 * budgets are not in our copy. Null when it cannot be read.
 */
export async function livePlanCampaign(id: string): Promise<LiveObject | null> {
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

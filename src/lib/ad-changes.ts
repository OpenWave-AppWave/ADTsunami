import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, lt, ne, type SQL, sql } from "drizzle-orm";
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
import { endDate, type LiveObject, type ObjectSetup, type ObjectTree } from "@/lib/ad-object";
import { adStatus } from "@/lib/ad-preview";
import { campaignStatus } from "@/lib/ad-status";
import { ACCESS_ENDED, ENDS_BULK, type HeldBudget, type Hold, isTold, isUnknown, needsNameConfirmation, sameName, type Spending, spendingMoved, UNKNOWN_OUTCOMES, usedUp } from "@/lib/ad-change-text";
import { recordedChanges } from "@/lib/ad-edit-text";
import { adsWrite, type HttpResult, WORKER_TIMEOUT_MS, type WriteAuth } from "@/lib/ads-http";
import { syncWindow } from "@/lib/ads-sync";
import { type Outcome, ownStatus, type ProviderError, ZERNIO_BILLING } from "@/lib/ads-types";
import { nativeCredentials, zernioSetting } from "@/lib/connections";
import { db } from "@/lib/db";
import { readSetting, writeSetting } from "@/lib/lead-alerts";
import * as graph from "@/lib/meta-graph";
import { metaAmountToMajor } from "@/lib/meta-currency";
import { allow } from "@/lib/rate-limit";
import { providerCode, toStorable } from "@/lib/storable";
import { actorIsActive, type Allowed, confirmed, isUniqueViolation, type Result, type Tx } from "@/lib/team";
import * as zernio from "@/lib/zernio";

// Feature 014 (constitution IV): pausing and resuming campaigns, ad sets and ads, and changing budgets, only after a
// member confirmed a preview read live from Meta, with one append-only `ad_change` row per change. Edits (`ad-edit.ts`,
// an ad's in `ad-content-edit.ts`), copies (`ad-copy.ts`), removals (`ad-remove.ts`) and lead forms
// (`lead-forms.ts`) of feature 022 run on the same steps: `reachable`, `recordChange`, `send` and `finish`.

export const CHANGES_PER_WINDOW = 20;
const WINDOW = "10 minutes";
// Longer than a write and its read-back can take (two 30 s calls): an older pending change was interrupted.
export const STALE = "5 minutes";
/**
 * A change that is at Meta, or may be: a write whose outcome nobody knows counts like one that landed, and so does an
 * edit Meta took but did not keep whole. (`*_unavailable` closed such writes before `change_unknown` did.)
 */
export const MAY_HAVE_LANDED = sql`(${adChange.state} <> 'failed' or ${adChange.errorCode} like '%\\_unavailable' or ${adChange.errorCode} in ('change_unknown', 'interrupted', 'edit_not_kept'))`;
// How long a dialog's preview may be confirmed (constitution IV: the member saw these values).
export const PREVIEW_FOR = "10 minutes";
const BUDGET_FIELDS = ["daily_budget", "lifetime_budget"] as const;
/** The preview rows beside the fields a change writes: what resuming may spend, whether a used-up lifetime budget had stopped it, and the currency of the amounts. */
const SPENDS = "spends";
const USED_UP = "used_up";
const CURRENCY = "currency";
/** Beside those of the step that starts the spending when an ad is switched on with what holds it back (`ad-switch-on.ts`): what starts with it (`Starts`). */
export const STARTS = "starts";
/** Switched on, but stopped (or about to be) by a lifetime budget that is spent: a higher one starts it again. */
const outOfBudget = ({ status, lifetimeBudget, budgetRemaining }: LiveObject) => status === "active" && lifetimeBudget !== null && budgetRemaining !== null && usedUp(lifetimeBudget, budgetRemaining);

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
const accountColumns = { adAccountId: adAccount.id, accountName: adAccount.name, currency: adAccount.currency, timeZone: adAccount.timeZone, tracked: adAccount.tracked };

/** The object, its ad account and the account's connection; null when it is not one of the team's ad accounts. */
async function objectFor({ type, id }: ChangeTarget) {
  if (!/^\d{1,32}$/.test(id)) return null;
  const table = type === "campaign" ? campaign : type === "adset" ? adset : ad;
  const [row] = await db
    .select({
      name: sql<string | null>`${table.name}`,
      campaignId: type === "campaign" ? campaign.id : type === "adset" ? adset.campaignId : ad.campaignId,
      adsetId: type === "ad" ? ad.adsetId : sql<string | null>`null`,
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
export type Found = NonNullable<Awaited<ReturnType<typeof objectFor>>>;
/** The ad account a change is recorded under and its connection; a lead form belongs to no campaign. */
export type Home = Pick<Found, "adAccountId" | "currency" | "connection"> & { campaignId: string | null };

/** How the object is read: its account's working connection; null when there is none. */
export async function sourceOf(connection: Connection | null): Promise<Source | null> {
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

/** What a member's change works on: an object of an ad account the team tracks, and how it is changed. */
export async function reachable(target: ChangeTarget): Promise<{ found: Found; source: Source } | { error: string }> {
  const found = await objectFor(target);
  if (!found) return { error: "not_found" };
  if (!found.tracked) return { error: "not_tracked" };
  const source = await sourceFor(found.connection);
  return "error" in source ? source : { found, source };
}

export const writeAuth = (source: Source): WriteAuth =>
  source.kind === "native" ? { bearer: source.credentials.token, appsecretProof: graph.appsecretProof(source.credentials.token, source.credentials.appSecret) } : { bearer: source.key };

export function read(source: Source, { type, id }: ChangeTarget): Promise<Outcome<LiveObject>> {
  return source.kind === "native" ? graph.readObject(source.credentials, type, id) : zernio.readObject(source.key, source.accountId, type, id);
}

/** How a campaign or an ad set is set up now: its dates among it. */
export const readSetup = (source: Source, type: "campaign" | "adset", id: string): Promise<Outcome<ObjectSetup>> =>
  source.kind === "native" ? graph.readSetup(source.credentials, type, id) : zernio.readSetup(source.key, source.accountId, type, id);

/** What an object holds now (feature 022), without archived and deleted children; an ad holds nothing. */
export async function readTree(source: Source, target: ChangeTarget): Promise<Outcome<ObjectTree>> {
  const { type, id } = target;
  if (type !== "ad") return source.kind === "native" ? graph.readTree(source.credentials, type, id) : zernio.readTree(source.key, source.accountId, type, id);
  const live = await read(source, target);
  return live.ok ? { ok: true, value: { name: live.value.name, accountId: live.value.accountId, status: live.value.status, adsets: [], ads: [], more: false } } : live;
}

/** A failed read as a code members see. */
export function readError(error: ProviderError, source: Source["kind"]): string {
  if (error.kind === "rate_limited") return "provider_limit";
  if (error.kind === "transient") return source === "native" ? "meta_unavailable" : "zernio_unavailable";
  if (error.kind === "auth") return error.scope === "connection" ? "reconnect_required" : "no_access";
  return "change_read_failed";
}

/** The live value a change compares and writes: the switch, or the budget the object holds; null when it cannot change. */
function liveValue(object: LiveObject, field: ChangeRequest["field"]): string | null {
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

/** Live reads one dialog shares: twenty ads of one campaign read it once. */
type LiveReads = Map<string, Promise<unknown>>;
function once<T>(reads: LiveReads, key: string, load: () => Promise<T>): Promise<T> {
  const known = reads.get(key) as Promise<T> | undefined;
  const loading = known ?? load();
  if (!known) reads.set(key, loading);
  return loading;
}

// Meta lists a campaign's first 200 ad sets (`CAMPAIGN_FIELDS`): with that many there may be more.
const LISTED_ADSETS = 200;
const held = ({ id, dailyBudget, lifetimeBudget, budgetRemaining }: LiveObject): HeldBudget | null =>
  dailyBudget === null && lifetimeBudget === null ? null : { id, daily: dailyBudget?.toString() ?? null, lifetime: lifetimeBudget?.toString() ?? null, left: budgetRemaining?.toString() ?? null };

/**
 * The budgets a paused object may spend once it is resumed, read live: a campaign's own or those of its switched-on ad
 * sets that have not ended, an ad set's own or its campaign's, an ad's ad set's or campaign's; and what would still keep
 * it from running. An error code when they
 * cannot be told: a read failed, no budget was found, a campaign has more ad sets than Meta lists, or Zernio does not
 * confirm the account's currency. `on`: ad sets counted as switched on, because the same confirmation does that first.
 */
async function spendingOf(source: Source, type: AdObject, found: Found, live: LiveObject, reads: LiveReads = new Map(), on: string[] = []): Promise<Spending | { error: string }> {
  const wrong = await once(reads, "currency", () => currencyProblem(source, found));
  if (wrong) return { error: wrong };
  const readOnce = async (target: ChangeTarget): Promise<LiveObject | { error: string }> => {
    const seen = await once(reads, target.id, () => read(source, target));
    if (!seen.ok) return { error: readError(seen.error, source.kind) };
    return seen.value.accountId && seen.value.accountId !== found.adAccountId ? { error: "not_found" } : seen.value;
  };
  const ended = ({ end }: LiveObject) => Boolean(end && Date.parse(end) <= Date.now());
  const own = held(live);
  if (type === "campaign") {
    const more = live.adsets.length >= LISTED_ADSETS;
    const running = live.adsets.filter((s) => (s.status === "active" || on.includes(s.id)) && !ended(s));
    const heldBy: Hold[] = running.length || more ? [] : ["adsets"];
    if (own) return { from: type, budgets: [own], heldBy };
    if (more) return { error: "too_many_adsets" };
    const budgets = running.map(held);
    return budgets.every((b) => b !== null) ? { from: "adsets", budgets, heldBy } : { error: "budget_missing" };
  }
  const parent = await readOnce({ type: "campaign", id: live.campaignId ?? found.campaignId });
  if ("error" in parent) return parent;
  const set = type === "adset" ? live : found.adsetId ? (parent.adsets.find((s) => s.id === found.adsetId) ?? (await readOnce({ type: "adset", id: found.adsetId }))) : null;
  if (set && "error" in set) return set;
  const heldBy: Hold[] = [...(parent.status === "active" ? [] : (["campaign"] as const)), ...(type === "ad" && set && set.status !== "active" ? (["adset"] as const) : []), ...(set && ended(set) ? (["ended"] as const) : [])];
  const review = type === "ad" ? adStatus(live.delivery) : null;
  if (review === "rejected" || review === "in_review") heldBy.push(review);
  // Only one of the two holds a budget.
  const shared = held(parent);
  if (shared) return { from: "campaign", budgets: [shared], heldBy };
  const its = set && held(set);
  return its ? { from: "adset", budgets: [its], heldBy } : { error: "budget_missing" };
}

/**
 * The ads that run once a campaign or an ad set (`live`) is switched on, by their own switches and those of their ad
 * sets, read live; `on`: ads and ad sets counted as switched on, because the same confirmation does that first. An error
 * code when they cannot be told, also when Meta lists only some of them.
 */
export async function startingAds(source: Source, target: ChangeTarget, live: LiveObject, on: string[] = []): Promise<ObjectTree["ads"] | { error: string }> {
  const tree = await readTree(source, target);
  if (!tree.ok) return { error: readError(tree.error, source.kind) };
  if (tree.value.more) return { error: "too_many_ads" };
  const sets = target.type === "adset" ? [target.id] : live.adsets.filter((s) => s.status === "active" || on.includes(s.id)).map((s) => s.id);
  return tree.value.ads.filter((a) => (a.on || on.includes(a.id)) && sets.includes(a.adsetId) && !a.ended);
}

/** When what an ad set holds may run: from the later start to the earlier end of its campaign and itself. */
export async function runDates(source: Source, campaignId: string, adsetId: string): Promise<{ start: string | null; end: string | null } | { error: string }> {
  const both = await Promise.all([readSetup(source, "campaign", campaignId), readSetup(source, "adset", adsetId)]);
  const times = { start: [] as number[], end: [] as number[] };
  for (const setup of both) {
    if (!setup.ok) return { error: readError(setup.error, source.kind) };
    for (const side of ["start", "end"] as const) times[side].push(...[endDate(setup.value[side])?.getTime()].filter((t) => t !== undefined));
  }
  const iso = (time: number) => (Number.isFinite(time) ? new Date(time).toISOString() : null);
  return { start: iso(Math.max(...times.start)), end: iso(Math.min(...times.end)) };
}

/** What a dialog said would start: the ads (`rejected`: those of them Meta had rejected) and when, by the dates of the campaign and `adsetId`. */
export type Starts = { adsetId: string; start: string | null; end: string | null; ads: string[]; rejected: string[] };
export const isRejected = (ad: { delivery: string | null }) => adStatus(ad.delivery) === "rejected";

/** Why that is no longer what would start, read live right before the write; null when it is. */
async function startsMoved(source: Source, target: ChangeTarget, campaignId: string, live: LiveObject, shown: Starts): Promise<string | null> {
  const [ads, dates] = await Promise.all([startingAds(source, target, live), runDates(source, campaignId, shown.adsetId)]);
  if ("error" in ads || "error" in dates) return "change_read_failed";
  // A start that has passed is the same as none: it runs at once.
  const ahead = (start: string | null) => (start && Date.parse(start) > Date.now() ? start : null);
  const same = ads.length === shown.ads.length && ads.every((a) => shown.ads.includes(a.id)) && ahead(dates.start) === ahead(shown.start) && dates.end === shown.end;
  // Only an acceptance counts: that an ad is rejected may show only now that its ad set is on.
  return same && ads.every((a) => isRejected(a) || !shown.rejected.includes(a.id)) ? null : "changed_meanwhile";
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
  /** What it may spend once resumed; null when it is not paused or nobody could tell, and then it cannot be resumed. */
  spends: Spending | null;
  /** Why nobody could tell. */
  spendsError: string | null;
};

/**
 * What the dialog shows: the object as Meta has it right now (not our copy), today's spend and a fresh key; the values
 * are recorded under the key, so only a change of what the member saw can be confirmed with it. `on`: as in `spendingOf`.
 */
export async function previewChange(memberId: string, target: ChangeTarget, reads: LiveReads = new Map(), on: string[] = []): Promise<Result<{ preview: ChangePreview }>> {
  const reached = await reachable(target);
  if ("error" in reached) return { ok: false, error: reached.error };
  const { found, source } = reached;
  const [live, spend] = await Promise.all([read(source, target), spendToday(target, found)]);
  if (!live.ok) return { ok: false, error: readError(live.error, source.kind) };
  if (live.value.accountId && live.value.accountId !== found.adAccountId) return { ok: false, error: "not_found" };
  const { status, dailyBudget, lifetimeBudget, budgetRemaining } = live.value;
  const told = status === "paused" ? await spendingOf(source, target.type, found, live.value, reads, on) : null;
  const [spends, spendsError] = told && "error" in told ? [null, told.error] : [told, null];
  const key = randomUUID();
  const name = live.value.name ?? found.name;
  const shown = { key, memberId, objectType: target.type, objectId: target.id, name };
  await recordPreview([
    ...(["status", ...BUDGET_FIELDS] as const).map((field) => ({ ...shown, field, value: liveValue(live.value, field) })),
    { ...shown, field: SPENDS, value: spends && JSON.stringify(spends) },
    { ...shown, field: USED_UP, value: String(outOfBudget(live.value)) },
    { ...shown, field: CURRENCY, value: found.currency },
  ]);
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
      spends,
      spendsError,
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
/**
 * `detail`: Meta's own explanation of a refusal, as plain text. `most`: for `daily_cap` and `weekly_cap`, the highest
 * daily budget (major units) that still fits the caps; null: no raise fits.
 */
export type Refused = { ok: false; error: string; detail?: string; most?: number | null };
/** `heldBy`: what kept a resumed object from running right before the write, when something did. */
export type ChangeOutcome = { ok: true; readBack: string | null; heldBy?: Hold[] } | Refused;

type Row = typeof adChange.$inferSelect;
const outcome = (row: Pick<Row, "state" | "errorCode" | "readBack">): ChangeOutcome =>
  row.state === "applied" ? { ok: true, readBack: row.readBack } : row.state === "failed" ? { ok: false, error: row.errorCode ?? "change_refused" } : { ok: false, error: "change_in_progress" };

/** What was asked for: the change its row records. */
export type Asked = { type: AdChangeObject; id: string; field: AdChangeField; after: string };

/** The change a dialog's key already made (a double click, a retry); "foreign" when the key was another change's. */
export async function changeByKey(key: string, asked: Pick<Asked, "id" | "field"> & { after?: string }, memberId: string): Promise<Row | "foreign" | null> {
  const [row] = await db.select().from(adChange).where(eq(adChange.idempotencyKey, key));
  if (!row) return null;
  // A key belongs to one member's one dialog: anything else is not a retry of it.
  return row.requestedBy === memberId && row.objectId === asked.id && row.field === asked.field && (asked.after === undefined || row.after === asked.after) ? row : "foreign";
}

export async function byKey(key: string, asked: Pick<Asked, "id" | "field"> & { after?: string }, memberId: string): Promise<ChangeOutcome | null> {
  const row = await changeByKey(key, asked, memberId);
  return row && (row === "foreign" ? { ok: false, error: "invalid" } : outcome(row));
}

/** Zernio takes amounts in whole units: converted only with the currency the account really has. Null when it is ours. */
export async function currencyProblem(source: Source, found: Pick<Found, "adAccountId" | "currency">): Promise<string | null> {
  if (source.kind !== "zernio") return null;
  const currency = await zernio.adAccountCurrency(source.key, found.adAccountId);
  if (!currency.ok) return readError(currency.error, "zernio");
  return currency.value === found.currency ? null : "currency_unknown";
}

const REFUSED: Record<AdChangeField, string> = { status: "change_refused", daily_budget: "budget_refused", lifetime_budget: "budget_refused", edit: "edit_refused", copy: "copy_refused", delete: "remove_refused", create: "form_refused" };

const platformError = z.object({ message: z.string().optional(), error_user_title: z.string().nullish(), error_user_msg: z.string().nullish() });
const explained = z.object({ error: platformError.extend({ code: providerCode, details: z.object({ platformError: platformError.optional() }).nullish().catch(undefined) }) });

/** Why Meta refused, in its own words and as plain text (its text for people before the technical one); undefined when it did not say. */
export function refusalDetail(body: unknown): string | undefined {
  const error = explained.safeParse(body).data?.error;
  const said = [error?.details?.platformError, error].map((e) => [e?.error_user_title, e?.error_user_msg].filter(Boolean).join(": ") || e?.message).find(Boolean);
  // Nothing that could be a token or a key: Meta's start with EAA, others are long and have digits. Cut first: only
  // its start is shown.
  const plain = said?.slice(0, 2000).replace(/<[^>]*>/g, " ").replace(/\bEAA[A-Za-z0-9]{6,}|(?=[A-Za-z_+=-]*\d)[A-Za-z0-9_+=-]{32,}/g, "…");
  return plain && toStorable(plain.replace(/\s+/g, " ").trim(), 300);
}

/** A failed write as a code members see (null: Meta took it). Zernio's 403 is a missing right to change, not a broken login, unless its code speaks of billing. */
export function writeError(source: Source["kind"], result: HttpResult, field: AdChangeField): string | null {
  if (result.ok && result.status >= 200 && result.status < 300) return null;
  const error = source === "native" ? graph.classifyGraphError(result, false) : zernio.classifyZernioError(result);
  if (error.kind === "invalid" && ZERNIO_BILLING.has(error.code)) return error.code;
  if (source === "zernio" && result.ok && result.status === 403) return "no_write_permission";
  // shortcut: any 409, as Zernio's documentation names no code for "the budget is on the other level"; narrow it to that code once the log showed it.
  if (source === "zernio" && result.ok && result.status === 409 && (field === "daily_budget" || field === "lifetime_budget")) {
    console.warn(`ad-changes: Zernio answered a budget with 409 (${explained.safeParse(result.body).data?.error.code ?? "no code"})`);
    return "budget_not_here";
  }
  if (error.kind === "rate_limited") return "provider_limit";
  if (error.kind === "transient") return source === "native" ? "meta_unavailable" : "zernio_unavailable";
  if (error.kind === "auth") return /^meta_(10|2\d\d)$/.test(error.code) || error.code === "zernio_key_scope" ? "no_write_permission" : "reconnect_required";
  return REFUSED[field];
}

/** What Meta has now: the object for our copy (null when it is gone or the read did not cover it) and the value the change compares. */
export type Look = { object: LiveObject | null; value: string | null };

/** One change on its way: `memberId` null for autopilot (feature 019), which always notifies the team. */
export type Applied = {
  found: Home;
  request: Asked;
  before: string;
  name: string;
  memberId: string | null;
  look: () => Promise<Outcome<Look>>;
  /** Edits and removals: whether the value read back is what was asked for (a taken write that shows something else failed). */
  reached?: (value: string) => boolean;
  /** The code for a value that is not `before` any more, when it says more than `changed_meanwhile`. */
  movedTo?: (value: string | null) => string | null;
  /** The guard makes other writes first, which take long: the object is read once more after it. */
  again?: boolean;
  /** Asked after the `again` read, from the database alone: that read may have taken as long as the first. */
  last?: () => Promise<string | null>;
  /** Asked last of all before the write: whether what the member confirmed may still go. Autopilot has its own rules. */
  stands?: Allowed;
  /** The code of a refused write that another write of the same change came before, when the object is surely as it was. */
  failed?: string;
  /** Further rows of ours that follow the outcome. */
  also?: (tx: Tx, now: Date, problem: string | null) => Promise<unknown>;
};

/** The object's switch or budget as Meta has it now. */
async function lookAt(source: Source, request: ChangeRequest): Promise<Outcome<Look>> {
  const live = await read(source, request);
  return live.ok ? { ok: true, value: { object: live.value, value: liveValue(live.value, request.field) } } : live;
}

/** Closes changes a crash left pending: their outcome is unknown (the histories and the team's message say so), the objects are free. */
async function closePending(tx: Tx, which: SQL, after = STALE): Promise<number> {
  const rows = await tx
    .select()
    .from(adChange)
    .where(and(which, eq(adChange.state, "pending"), sql`${adChange.requestedAt} < now() - ${after}::interval`))
    .for("update", { skipLocked: true });
  for (const row of rows) {
    await closeChange(row.id, { errorCode: "interrupted" }, tx);
    const asked = { type: row.objectType, id: row.objectId, field: row.field, after: row.after };
    await tx.insert(accountEvent).values({ type: "ad_change_failed", actorId: row.requestedBy, detail: eventDetail(asked, row.before, row.objectName, row.currency ?? "", row.requestedBy, "interrupted") });
  }
  return rows.length;
}
export const closeStale = (tx: Tx, objectId: string) => closePending(tx, eq(adChange.objectId, objectId));
/** The same for every object, for the worker, once not even a slow copy can still be running; what makes something (a publish, a video, a form) has its own way on. */
export const closeInterrupted = () => db.transaction((tx) => closePending(tx, ne(adChange.field, "create"), "10 minutes"));

/** How many changes the member may still make now; asked under the lock that counts them. */
export async function changesLeft(tx: Tx, memberId: string): Promise<number> {
  // One member's changes are counted and recorded one at a time, so parallel requests cannot pass the limit together.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ad_change:${memberId}`}))`);
  return CHANGES_PER_WINDOW - (await tx.$count(adChange, and(eq(adChange.requestedBy, memberId), sql`${adChange.requestedAt} > now() - ${WINDOW}::interval`)));
}

/**
 * Records a member's confirmed change as pending while holding their limit (20 per 10 minutes, counted under a lock);
 * its key makes a retry find it instead of writing again; one pending change per object. `within`: a further condition
 * checked under the same lock (an error code refuses). `allowed` is asked first, in the transaction that records the
 * row: whoever confirms must still be signed in then. `stands`: what to ask right before the write (`confirmed`).
 */
export async function recordChange(
  memberId: string,
  { found, source, key, request, before, name, currency }: { found: Home; source: Source; key: string; request: Asked; before: string; name: string; currency: string | null },
  allowed: Allowed,
  within?: (tx: Tx) => Promise<string | null>,
): Promise<{ id: string; stands: Allowed } | ChangeOutcome> {
  try {
    return await db.transaction(async (tx) => {
      const left = await changesLeft(tx, memberId);
      const stands = await confirmed(tx, memberId, allowed);
      if (!stands) return { ok: false, error: "unauthorized" };
      const refused = left <= 0 ? "change_limit" : await within?.(tx);
      if (refused) return { ok: false, error: refused };
      await closeStale(tx, request.id);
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
          currency,
          requestedBy: memberId,
          idempotencyKey: key,
        })
        .returning({ id: adChange.id });
      return { ...row, stands };
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return (await byKey(key, request, memberId)) ?? { ok: false, error: "change_in_progress" };
  }
}

/**
 * Refuses another change of a budget while an unanswered one may still land: Meta shows the old amount until then. The
 * member sees the present amount and tries again later. Repeating a switch changes nothing, so it needs no wait.
 */
const settled = async (tx: Tx, { id, field, before }: ChangeRequest) => {
  if (field === "status") return null;
  const [open] = await tx
    .select({ id: adChange.id })
    .from(adChange)
    .where(and(eq(adChange.objectId, id), eq(adChange.field, field), eq(adChange.before, before), eq(adChange.errorCode, "change_unknown"), sql`${adChange.requestedAt} > now() - ${STALE}::interval`))
    .limit(1);
  return open ? "change_settling" : null;
};

/**
 * Confirms a previewed change: needs the preview the member saw under the dialog's key (the value before is the one it
 * showed), checks a Zernio budget's currency live, records the pending row while holding the member's limit (20 per 10
 * minutes, counted under a lock; its key makes a retry find it instead of writing again; one pending change per
 * object), reads the object live again (a value that moved since the preview is not overwritten: the row closes
 * `changed_meanwhile`), sends the one write through `adsWrite`, reads the value back and records the outcome with the
 * team history, our cached status and budget, and the team's notification. Nothing is resumed without a budget: what it
 * may spend must have been shown, and be the same right before the write. `within`: a further condition of the caller,
 * checked in the transaction that records the row (`recordChange`).
 */
export async function applyChange(memberId: string, request: ChangeRequest, allowed: Allowed = (tx) => actorIsActive(tx, memberId), within?: (tx: Tx) => Promise<string | null>): Promise<ChangeOutcome> {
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
  const reached = await reachable(request);
  if ("error" in reached) return { ok: false, error: reached.error };
  const { found, source } = reached;
  // Amounts were shown or typed in another currency than the account has now; a pause shows none that matters.
  if (request.after !== "paused" && (await shownPreview(request.key, CURRENCY, memberId, request.type, request.id))?.value !== found.currency) return { ok: false, error: "changed_meanwhile" };
  const currency = request.field === "status" ? null : found.currency;
  const wrong = currency && (await currencyProblem(source, found));
  if (wrong) return { ok: false, error: wrong };
  const resuming = request.after === "active";
  const spends = resuming ? await shownPreview(request.key, SPENDS, memberId, request.type, request.id) : null;
  if (resuming && !spends?.value) return { ok: false, error: spends ? "resume_budget_unknown" : "preview_expired" };
  const starts = resuming ? await shownPreview(request.key, STARTS, memberId, request.type, request.id) : null;
  const recorded = await recordChange(memberId, { found, source, key: request.key, request, before, name, currency }, allowed, async (tx) => (await settled(tx, request)) ?? (await within?.(tx)) ?? null);
  if ("ok" in recorded) return recorded;
  let live: LiveObject | null = null;
  const look = async () => {
    const seen = await lookAt(source, request);
    if (seen.ok) live = seen.value.object;
    return seen;
  };
  const warned = request.field === "lifetime_budget" && BigInt(request.after) > BigInt(before) ? await shownPreview(request.key, USED_UP, memberId, request.type, request.id) : null;
  let heldBy: Hold[] = [];
  const sameBudget = async () => {
    // Used up since the dialog, which did not say that a new budget starts it again.
    if (warned && live && outOfBudget(live) && warned.value !== "true") return "changed_meanwhile";
    if (!spends?.value) return null;
    const now = live ? await spendingOf(source, request.type, found, live) : { error: "change_read_failed" };
    if ("error" in now) return "resume_budget_unknown";
    heldBy = now.heldBy;
    if (spendingMoved(JSON.parse(spends.value) as Spending, now)) return "resume_budget_changed";
    return starts?.value && live ? startsMoved(source, request, found.campaignId, live, JSON.parse(starts.value) as Starts) : null;
  };
  const result = await send(recorded.id, source, { found, request, before, name, memberId, look, stands: recorded.stands }, sameBudget);
  return result.ok && heldBy.length ? { ...result, heldBy } : result;
}

// ---- Pausing or resuming several objects at once (features 020, 022): one live preview and one `applyChange` for each.

/** At most this many objects in one confirmation: the member's change window (20 per 10 minutes). */
export const BULK_MAX = CHANGES_PER_WINDOW;

/** One selected object as Meta has it now, under its own preview key; `error` when it could not be read. */
export type BulkPreviewObject = { id: string; name: string; status: LiveObject["status"] | null; key: string | null; error: string | null } & Pick<ChangePreview, "spends" | "spendsError">;

/**
 * What the bulk dialog lists: every selected campaign, ad set or ad of the ad account read live, each recorded under its
 * own key as a single change's dialog would. Refused whole when one is not the account's or more than 20 are asked, and
 * while the account or its connection waits for Meta's or Zernio's limits (20 live reads would only add to them).
 */
export async function previewBulkStatus(memberId: string, adAccountId: string, type: AdObject, selected: string[]): Promise<Result<{ objects: BulkPreviewObject[]; currency: string }>> {
  const ids = [...new Set(selected)];
  if (!ids.length) return { ok: false, error: "invalid" };
  if (ids.length > BULK_MAX) return { ok: false, error: "too_many_ads" };
  const table = type === "campaign" ? campaign : type === "adset" ? adset : ad;
  const known = await db.select({ id: table.id, name: sql<string | null>`${table.name}` }).from(table).where(and(eq(table.adAccountId, adAccountId), inArray(table.id, ids)));
  if (known.length !== ids.length) return { ok: false, error: "not_found" };
  const [waits] = await db
    .select({ currency: adAccount.currency, account: adAccount.waitUntil, connection: metaConnection.waitUntil })
    .from(adAccount)
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adAccount.id, adAccountId));
  if ([waits?.account, waits?.connection].some((d) => d && d > new Date())) return { ok: false, error: "provider_limit" };
  const names = new Map(known.map((a) => [a.id, a.name ?? a.id]));
  const reads: LiveReads = new Map();
  const objects = await Promise.all(
    ids.map(async (id): Promise<BulkPreviewObject> => {
      const read = await previewChange(memberId, { type, id }, reads);
      return read.ok
        ? { id, name: read.preview.name, status: read.preview.status, key: read.preview.key, error: null, spends: read.preview.spends, spendsError: read.preview.spendsError }
        : { id, name: names.get(id) as string, status: null, key: null, error: read.error, spends: null, spendsError: null };
    }),
  );
  return { ok: true, objects, currency: waits.currency };
}

export const bulkStatusRequest = z.object({
  type: z.enum(["campaign", "adset", "ad"]),
  after: z.enum(["active", "paused"]),
  items: z
    .array(z.object({ key: z.uuid(), id: z.string().regex(/^\d{1,32}$/) }))
    .min(1)
    .max(BULK_MAX),
});

/**
 * Confirms a bulk pause or resume: each previewed object through `applyChange`, one after another, each with its own
 * outcome. It may take minutes, so `allowed` is asked again for each one, in the transaction that records it. After a
 * limit, or once it is not allowed any more, nothing more is asked: the rest has the same outcome, and stays as it was.
 */
export async function applyBulkStatus(memberId: string, { type, after, items }: z.infer<typeof bulkStatusRequest>, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<{ id: string; outcome: ChangeOutcome }[]> {
  const before = after === "active" ? "paused" : "active";
  const results: { id: string; outcome: ChangeOutcome }[] = [];
  let end: ChangeOutcome | null = null;
  for (const { key, id } of items) {
    const outcome: ChangeOutcome = end ?? (await applyChange(memberId, { key, type, id, field: "status", before, after }, allowed));
    if (!outcome.ok && ENDS_BULK.includes(outcome.error)) end = outcome;
    results.push({ id, outcome });
  }
  return results;
}

/**
 * Sends one recorded pending change: reads the object live (only now that the pending row holds it, so no other change
 * can land between this read and the write; a moved value closes the row `changed_meanwhile`), sends the one write
 * through `adsWrite`, reads the value back and records the outcome.
 */
export async function send(changeId: string, source: Source, applied: Applied, guard?: () => Promise<string | null>): Promise<ChangeOutcome> {
  const { found, request, before, look, again, last, stands, reached, failed, movedTo } = applied;
  const moved = (seen: Outcome<Look>) =>
    !seen.ok
      ? readError(seen.error, source.kind)
      : seen.value.object?.accountId && seen.value.object.accountId !== found.adAccountId ? "not_found"
      : seen.value.value !== before ? (movedTo?.(seen.value.value) ?? "changed_meanwhile")
      : null;
  let live = await look();
  // The guard is asked right before the write: the live read may have taken half a minute (autopilot's kill switches).
  let refused = moved(live) ?? (await guard?.()) ?? null;
  if (!refused && again) {
    live = await look();
    refused = moved(live) ?? (await last?.()) ?? null;
  }
  // The reads above took seconds: a member whose access ended meanwhile changes nothing more.
  if (!refused && stands && !(await db.transaction(stands))) refused = ACCESS_ENDED;
  if (refused) {
    // Nothing was sent, so the row must not read as a write that got no answer (`MAY_HAVE_LANDED`).
    if (refused.endsWith("_unavailable")) refused = "change_read_failed";
    await finish(changeId, refused, live.ok ? live.value.value : null, live.ok && refused !== "not_found" && live.value.value !== before ? live.value.object : null, applied);
    return { ok: false, error: refused };
  }

  // Zernio uploads the picture, makes the creative and changes the ad in one call.
  const result = await adsWrite(changeId, writeAuth(source), request.type === "ad" && request.field === "edit" ? WORKER_TIMEOUT_MS : undefined);
  const problem = writeError(source.kind, result, request.field);
  const there = (seen: Outcome<Look>) => seen.ok && seen.value.value !== null && (reached ? reached(seen.value.value) : seen.value.value === request.after);
  const unknown = problem?.endsWith("_unavailable") ?? false;
  let back = await look();
  if ((unknown || problem === null) && back.ok && !there(back)) {
    // Meta may answer the old value for a moment.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    back = await look();
  }
  const readBack = back.ok ? back.value.value : null;
  // A write that timed out may still have landed, and one that was taken may have changed nothing: the value read back decides.
  const refusal = problem === null ? (reached && back.ok && !there(back) ? (request.field === "delete" ? "remove_refused" : "edit_not_kept") : null) : !unknown ? problem : there(back) ? null : "change_unknown";
  // Without an answer the write may still land: only a refused one surely left the object as it was.
  const error = failed && refusal !== null && refusal !== "edit_not_kept" && !unknown && readBack === before ? failed : refusal;
  // A switch or budget Meta took but still shows as before: our copy does not take the old value, the next sync reads it.
  const lagging = error === null && readBack === before;
  await finish(changeId, error, readBack, back.ok && !lagging ? back.value.object : null, applied);
  if (lagging) await syncSoon(found.adAccountId);
  if (error === null) return { ok: true, readBack };
  const detail = refusal === REFUSED[request.field] && result.ok ? refusalDetail(result.body) : undefined;
  return { ok: false, error, ...(detail && { detail }) };
}

const major = (units: bigint | null, currency: string) => (units === null ? null : metaAmountToMajor(units, currency));

/** A change in the team history: never the values of an edit (they are in its row), only which settings it changed. */
function inWords({ type, field, after }: Asked, before: string, currency: string): string {
  if (field === "edit") return `edit: ${recordedChanges(before, after).map((c) => c.field).join(", ")}`;
  if (field === "copy") return `copy: ${after.replace(/[\r\n]+/g, " ").slice(0, 120)}`;
  if (field === "create") return field;
  if (field === "delete" && type === "form") return `${field}: ${after}`;
  const shown = (value: string) => (field === "status" || field === "delete" ? value : `${metaAmountToMajor(BigInt(value), currency)} ${currency}`);
  return `${field}: ${shown(before)} → ${shown(after)}`;
}

/** The line of a change in the team history; a code ends it when the change was not made, or nobody knows. */
const eventDetail = (request: Asked, before: string, name: string, currency: string, memberId: string | null, problem: string | null) =>
  `${memberId === null ? "autopilot · " : ""}${request.type} ${request.id} ${name.replace(/[\r\n]+/g, " ").slice(0, 120)} · ${inWords(request, before, currency)}${problem ? ` · ${problem}` : ""}`;

/** Queues the team's message about a change. */
async function tell(tx: Tx, changeId: string) {
  const [slack] = await tx.select({ name: appSetting.name }).from(appSetting).where(eq(appSetting.name, "slack"));
  await tx.insert(notification).values((slack ? (["email", "slack"] as const) : (["email"] as const)).map((channel) => ({ kind: "ad_change" as const, channel, subjectId: changeId })));
}

/**
 * Closes the row of a step that made something (a publish's, a video's). What `TOLD` names is told to the team,
 * and of an outcome nobody knows the next sync shows what became of it, as `finish` does for every other change.
 */
export async function closeChange(changeId: string, outcome: { readBack: string } | { errorCode: string }, tx?: Tx): Promise<void> {
  if (!tx) return db.transaction((own) => closeChange(changeId, outcome, own));
  const [row] = await tx
    .update(adChange)
    .set("readBack" in outcome ? { state: "applied", appliedAt: new Date(), readBack: outcome.readBack } : { state: "failed", errorCode: outcome.errorCode })
    .where(and(eq(adChange.id, changeId), eq(adChange.state, "pending")))
    .returning({ adAccountId: adChange.adAccountId });
  if (!row || "readBack" in outcome || !isTold(outcome.errorCode)) return;
  if (isUnknown(outcome.errorCode)) await syncSoon(row.adAccountId, tx);
  if (await changeNotificationsOn(tx)) await tell(tx, changeId);
}

/** Records the outcome once, with the team history, our cached copy (from the read-back) and the team's notification. */
export async function finish(changeId: string, problem: string | null, readBack: string | null, live: LiveObject | null, { found, request, before, name, memberId, also }: Omit<Applied, "look">) {
  const notify = (problem === null || isTold(problem)) && (memberId === null || (await changeNotificationsOn()));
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
          ...(live.name && { name: live.name }),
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
      const state = { ...(own && { ownStatus: own, effectiveStatus: live.delivery?.toUpperCase() ?? null, statusAt: now }), ...(live.name && { name: live.name }), updatedAt: now };
      if (request.type === "adset") await tx.update(adset).set({ ...state, dailyBudget: major(live.dailyBudget, found.currency), lifetimeBudget: major(live.lifetimeBudget, found.currency), endTime: endDate(live.end) }).where(eq(adset.id, request.id));
      else await tx.update(ad).set({ ...state, ...(live.delivery && { status: adStatus(live.delivery) }) }).where(eq(ad.id, request.id));
    }
    await also?.(tx, now, problem);
    await tx.insert(accountEvent).values({ type: problem ? "ad_change_failed" : "ad_change_applied", actorId: memberId, detail: eventDetail(request, before, name, found.currency, memberId, problem) });
    if (isUnknown(problem)) await syncSoon(found.adAccountId, tx);
    if (notify) await tell(tx, changeId);
  });
}

/** Asks the worker to sync a tracked account at its next tick, after a change it alone can read whole; a member's own refreshes are not spent. */
export async function syncSoon(adAccountId: string, tx: Tx | typeof db = db) {
  await tx.update(adAccount).set({ syncRequestedAt: new Date() }).where(and(eq(adAccount.id, adAccountId), eq(adAccount.tracked, true)));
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
  /** Asked after the last live read of a budget, from the database alone (`Applied.last`). */
  last: () => Promise<string | null>;
};
export type AutopilotOutcome = ChangeOutcome & { changeId?: string };

/**
 * A change by an account's autopilot policy: reads the object live first, decides the value from it, records the
 * pending row (actor `autopilot`, no member) after the caps passed under the account's lock, then sends it exactly like
 * a member's change (live re-read, `adsWrite`, read-back) and announces it to the team. It never activates anything.
 */
export async function applyAutopilotChange(change: AutopilotChange): Promise<AutopilotOutcome> {
  // Everything else is a member's own decision (constitution IV); the database refuses the row as well.
  if (change.field !== "status" && change.field !== "daily_budget") throw new Error("autopilot only pauses and changes daily budgets");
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
  const wrong = change.field !== "status" && (await currencyProblem(source, found));
  if (wrong) return { ok: false, error: wrong };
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
      await closeStale(tx, request.id);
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
  return { ...(await send(recorded.id, source, { found, request, before, name, memberId: null, look: () => lookAt(source, request), again: change.field !== "status", last: change.last }, change.guard)), changeId: recorded.id };
}

// ---- The team setting: email and Slack about changes (default on)

const notifyStored = z.object({ enabled: z.boolean() });

export async function changeNotificationsOn(tx?: Tx) {
  return (await readSetting("change_notifications", notifyStored, tx))?.enabled ?? true;
}

export async function saveChangeNotifications(memberId: string, enabled: boolean): Promise<Result> {
  await db.transaction(async (tx) => {
    await writeSetting(tx, "change_notifications", { enabled }, memberId);
    await tx.insert(accountEvent).values({ type: "change_notifications_saved", actorId: memberId, detail: enabled ? "on" : "off" });
  });
  return { ok: true };
}

// ---- History

export type HistoryFilters = { accountId?: string; memberId?: string; objectType?: AdChangeObject; campaignId?: string; objectId?: string; objectIds?: string[]; /** Only changes listed after this one (its id). */ after?: string };

/** The ads or ad sets an autopilot's cut was made instead of pausing (`Snapshot.covered`): their names; null for any other change. */
export const INSTEAD_OF = sql<string[] | null>`(select r.snapshot->'covered'->'waiting' from manager_recommendation r
  where r.id = case when ${adChange.idempotencyKey} like 'autopilot:%' then substr(${adChange.idempotencyKey}, 11)::uuid end and r.snapshot->'covered' ? 'waiting')`;

/**
 * A switch of which nobody knows whether it landed: no answer, still on its way, or taken by Meta but not shown yet.
 * Until a later change of the same switch is read back, or a sync that began after it has ended (no request from then is
 * open any more, or it ended later than one from before could: `SYNC_OVER`); our copy may still say what was before.
 * shortcut: a sync also counts when it could not read the states and kept the old ones; when that turns up, let it keep
 * its request then, with a wait of its own, or the worker would sync the account at every tick.
 */
const SYNC_OVER = "15 minutes";
const unsettled = (row: "ad_change" | "u") => {
  const c = (column: string) => sql.raw(`${row}.${column}`);
  return sql<boolean>`(${c("field")} = 'status' and (${c("state")} = 'pending' or ${c("error_code")} in (${sql.join(UNKNOWN_OUTCOMES.map((code) => sql`${code}`), sql`, `)}) or (${c("state")} = 'applied' and ${c("read_back")} is distinct from ${c("after")}))
    and not exists (select 1 from ad_account y where y.id = ${c("ad_account_id")} and y.last_synced_at > ${c("requested_at")}
      and (y.sync_requested_at is null or y.sync_requested_at < ${c("requested_at")} or y.last_synced_at > ${c("requested_at")} + ${SYNC_OVER}::interval))
    and not exists (select 1 from ad_change m where m.object_id = ${c("object_id")} and m.field = 'status' and m.state = 'applied' and m.read_back = m.after and m.requested_at > ${c("requested_at")})) is true`;
};

/** An ad's last switching on, while only its campaign keeps it from running: whoever switches that on starts the ad too. */
const STARTS_WITH_CAMPAIGN = sql<boolean>`(${adChange.objectType} = 'ad' and ${adChange.field} = 'status' and ${adChange.after} = 'active' and ${adChange.state} = 'applied'
  and exists (select 1 from ad a join adset s on s.id = a.adset_id join campaign c on c.id = a.campaign_id
    where a.id = ${adChange.objectId} and a.own_status = 'active' and s.own_status = 'active' and c.status = 'paused')
  and not exists (select 1 from ad_change l where l.object_id = ${adChange.objectId} and l.field = 'status' and l.state = 'applied' and l.requested_at > ${adChange.requestedAt})
  and not exists (select 1 from ad_change u where u.object_id = ${adChange.campaignId} and u.after = 'active' and ${unsettled("u")}))`;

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
      insteadOf: INSTEAD_OF,
      startsWithCampaign: STARTS_WITH_CAMPAIGN,
      unsettled: unsettled("ad_change"),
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
        filters.objectIds ? inArray(adChange.objectId, filters.objectIds) : undefined,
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
    db.select({ id: ad.id, name: ad.name, status: ad.status, adsetId: ad.adsetId, adsetStatus: adset.ownStatus }).from(ad).leftJoin(adset, eq(adset.id, ad.adsetId)).where(eq(ad.campaignId, id)).orderBy(ad.name),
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
  const live = await readSetup(source, type, id);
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

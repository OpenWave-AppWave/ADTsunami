import { createHash, randomUUID } from "node:crypto";
import { and, count, eq, notInArray, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { ad, adChange, type AdObject, adset, campaign, changePreview } from "@/db/schema";
import { type Applied, byKey, type ChangeOutcome, type ChangeTarget, reachable, read, readError, readTree, recordChange, recordPreview, type Refused, send, shownPreview, type Source, syncSoon } from "@/lib/ad-changes";
import { sameName } from "@/lib/ad-change-text";
import { adStatus } from "@/lib/ad-preview";
import { isNotFound, ownStatus } from "@/lib/ads-types";
import { counted } from "@/lib/counted";
import { db } from "@/lib/db";
import * as graph from "@/lib/meta-graph";
import { actorIsActive, type Allowed, type Tx } from "@/lib/team";
import * as zernio from "@/lib/zernio";

// Feature 022: a member archives or deletes a campaign, an ad set or an ad with everything in it, after its name was
// typed in. Results and leads here stay. Only a member can ask for it: autopilot, the AI manager and the assistants have
// no way to (constitution IV), and the database refuses such a row from anyone else.

/** Archived and deleted objects per member in 10 minutes, on top of the limit of changes. */
export const REMOVALS_PER_WINDOW = 5;

export const removeRequest = z.strictObject({
  key: z.uuid(),
  type: z.enum(["campaign", "adset", "ad"]),
  id: z.string().regex(/^\d{1,32}$/),
  how: z.enum(["archived", "deleted"]),
  confirmName: z.string().max(500),
});

/** Checked with the limit of changes when a removal is recorded: the member's removals, and that its preview stays valid. */
export const removalsLeft = (memberId: string, key: string) => async (tx: Tx) => {
  const [{ n }] = await tx
    .select({ n: count() })
    .from(adChange)
    .where(and(eq(adChange.requestedBy, memberId), eq(adChange.field, "delete"), sql`${adChange.requestedAt} > now() - interval '10 minutes'`));
  if (n >= REMOVALS_PER_WINDOW) return "remove_limit";
  // `adsWrite` asks for this preview: it may not run out between here and the write.
  await tx.update(changePreview).set({ expiresAt: sql`now() + interval '10 minutes'` }).where(and(eq(changePreview.key, key), eq(changePreview.field, "delete")));
  return null;
};

/** Our ad sets or ads under an object that still exist. */
const inside = (table: typeof adset | typeof ad, under: SQL) => and(under, notInArray(sql`coalesce(${table.ownStatus}, '')`, ["archived", "deleted"]));

/**
 * What the object holds now, read live. When it holds more than Meta lists at once (200), what our own list has is
 * counted in: every sync reads that one whole.
 */
async function contentsOf(source: Source, { type, id }: ChangeTarget) {
  const tree = await readTree(source, { type, id });
  if (!tree.ok) return tree;
  const adsets = new Set(tree.value.adsets);
  const ads = new Set(tree.value.ads.map((a) => a.id));
  if (tree.value.more) {
    if (type === "campaign") for (const s of await db.select({ id: adset.id }).from(adset).where(inside(adset, eq(adset.campaignId, id)))) adsets.add(s.id);
    for (const a of await db.select({ id: ad.id }).from(ad).where(inside(ad, eq(type === "campaign" ? ad.campaignId : ad.adsetId, id)))) ads.add(a.id);
  }
  const digest = createHash("sha256").update(JSON.stringify([[...adsets].sort(), [...ads].sort()])).digest("hex");
  return { ok: true as const, value: { ...tree.value, adsets: adsets.size, ads: ads.size, digest } };
}

/**
 * What goes with the object (its ad sets and ads, read live) and what stays here (its leads); the preview keeps a digest
 * of everything inside. One that is switched on is paused first, so that nothing running disappears in one step.
 */
export async function previewRemove(memberId: string, target: ChangeTarget): Promise<{ ok: true; key: string; name: string; adsets: number; ads: number; leads: number; canArchive: boolean } | Refused> {
  const reached = await reachable(target);
  if ("error" in reached) return { ok: false, error: reached.error };
  const { found, source } = reached;
  const { type, id } = target;
  const tree = await contentsOf(source, target);
  if (!tree.ok) return { ok: false, error: readError(tree.error, source.kind) };
  const { accountId, status, adsets, ads, digest } = tree.value;
  if (accountId && accountId !== found.adAccountId) return { ok: false, error: "not_found" };
  if (status === "other") return { ok: false, error: "not_changeable" };
  if (status === "active") return { ok: false, error: "remove_active" };
  const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int n from lead l where l.${sql.raw(`${type}_id`)} = ${id} and l.ad_account_id = ${found.adAccountId} and ${counted}`);
  const key = randomUUID();
  const name = tree.value.name ?? found.name;
  await recordPreview([{ key, field: "delete", memberId, objectType: type, objectId: id, value: digest, name }]);
  return { ok: true, key, name, adsets, ads, leads: rows[0].n, canArchive: source.kind === "native" };
}

/** The object and everything in it with its new state in our tables; what was already archived or deleted keeps that. */
async function storeRemoved(tx: Tx, type: AdObject, id: string, how: "archived" | "deleted", now: Date) {
  const state = { ownStatus: how, effectiveStatus: how.toUpperCase(), statusAt: now, updatedAt: now };
  const adState = { ...state, status: adStatus(state.effectiveStatus) };
  if (type === "campaign") {
    await tx.update(campaign).set({ status: how, statusAt: now, updatedAt: now }).where(eq(campaign.id, id));
    await tx.update(adset).set(state).where(inside(adset, eq(adset.campaignId, id)));
    await tx.update(ad).set(adState).where(inside(ad, eq(ad.campaignId, id)));
  } else if (type === "adset") {
    await tx.update(adset).set(state).where(eq(adset.id, id));
    await tx.update(ad).set(adState).where(inside(ad, eq(ad.adsetId, id)));
  } else await tx.update(ad).set(adState).where(eq(ad.id, id));
}

/**
 * The object's switch as Meta has it now, `archived` or `deleted` once it is, null when it cannot be told. `missing`: the
 * source does not know it, though it reads the ad account. Meta answers the same for an object the connection may no
 * longer see, so an account that cannot be read either is an error.
 */
export async function lookAtSwitch(source: Source, target: ChangeTarget, adAccountId: string) {
  const live = await read(source, target);
  if (live.ok) {
    const { status, delivery } = live.value;
    return { ok: true as const, value: { object: live.value, value: status === "other" ? ownStatus(delivery) : status } };
  }
  if (!isNotFound(live.error)) return live;
  // Any small live read of the account itself: its answer does not matter here.
  const account = source.kind === "native" ? await graph.dsaDefaults(source.credentials, adAccountId) : await zernio.dsaDefaults(source.key, source.accountId, adAccountId);
  if (account.ok) return { ok: true as const, value: { object: null, value: "missing" } };
  const { kind } = account.error;
  return kind === "transient" || kind === "rate_limited" ? account : { ok: false as const, error: { kind: "auth" as const, scope: "account" as const, code: "no_access" } };
}

/** Archives or deletes what a member was shown, once its name was typed in. */
export async function applyRemove(memberId: string, { key, type, id, how, confirmName }: z.infer<typeof removeRequest>, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<ChangeOutcome> {
  const request = { type, id, field: "delete" as const, after: how };
  const known = await byKey(key, request, memberId);
  if (known) return known;
  const shown = await shownPreview(key, "delete", memberId, type, id);
  if (!shown?.value) return { ok: false, error: "preview_expired" };
  const name = shown.name ?? id;
  if (!sameName(confirmName, name)) return { ok: false, error: "name_mismatch" };
  const reached = await reachable({ type, id });
  if ("error" in reached) return { ok: false, error: reached.error };
  const { found, source } = reached;
  if (how === "archived" && source.kind === "zernio") return { ok: false, error: "archive_unavailable" };
  const digest = shown.value;
  const before = "paused";
  const recorded = await recordChange(memberId, { found, source, key, request, before, name, currency: null }, allowed, removalsLeft(memberId, key));
  if ("ok" in recorded) return recorded;
  // Read again right before the write: nothing goes that was put in, or switched on, since the member saw the list.
  const unchanged = async () => {
    const now = await contentsOf(source, { type, id });
    if (!now.ok) return readError(now.error, source.kind);
    return now.value.status === "active" ? "remove_active" : now.value.digest === digest ? null : "changed_meanwhile";
  };
  const applied: Applied = {
    found,
    request,
    before,
    name,
    memberId,
    look: async () => {
      const seen = await lookAtSwitch(source, { type, id }, found.adAccountId);
      // It was read right before our write, so one that is missing after it went with it.
      return seen.ok && seen.value.value === "missing" ? { ok: true, value: { object: null, value: "deleted" } } : seen;
    },
    stands: recorded.stands,
    movedTo: (value) => (value === "active" ? "remove_active" : null),
    // Deleting an archived object is not asked for here, so both mean it is gone from the account's work.
    reached: (value) => value === "archived" || value === "deleted",
    also: async (tx, now, problem) => {
      if (problem === null) await storeRemoved(tx, type, id, how, now);
    },
  };
  const result = await send(recorded.id, source, applied, unchanged);
  // Zernio also deletes an ad set or a campaign it made itself once its last ad is gone.
  if (result.ok && source.kind === "zernio") await syncSoon(found.adAccountId);
  return result;
}

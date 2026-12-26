import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { adAccount, type AdObject, changePreview } from "@/db/schema";
import { applyChange, type ChangeOutcome, type ChangePreview, changesLeft, isRejected, PREVIEW_FOR, previewChange, reachable, read, readError, recordPreview, runDates, shownPreview, type Source, startingAds, type Starts, STARTS } from "@/lib/ad-changes";
import { type Hold, isUnknown, type Spending } from "@/lib/ad-change-text";
import { adStatus } from "@/lib/ad-preview";
import { db } from "@/lib/db";
import { actorIsActive, type Allowed, confirmed, type Result } from "@/lib/team";

// Feature 032: an ad switched on together with the ad set and the campaign that hold it back. One preview and one
// confirmation, then one 014 change for each that is paused: the ad, its ad set, the campaign last, so that nothing
// spends before the last one. It stops at the first that is not surely on, and never switches anything back.

/** Under the dialog's key: the changes it would make, with their own keys, and once it was confirmed its result (null while it runs). */
const PLAN = "switch_on";
const RESULT = "switch_on_result";

type Step = { type: AdObject; id: string; name: string; key: string };
export type SwitchOnPreview = {
  key: string;
  currency: string;
  /** The ad, its ad set and its campaign in the order they are switched on; `on`: already on. */
  levels: { type: AdObject; id: string; name: string; on: boolean }[];
  /** Every budget that starts to be spent; null when nobody can tell. */
  spends: Spending | null;
  /** The other ads that start too; `rejected`: only if Meta accepts it after all. */
  others: { id: string; name: string; rejected: boolean }[];
  /** What keeps the ad from running even when all three are on. */
  heldBy: Hold[];
  /** When it starts to run; null: at once. */
  start: string | null;
  end: string | null;
  /** Meta shows no ads of this account now (as of the last sync). */
  accountOff: boolean;
  /** Why it cannot be confirmed. */
  blocked: string | null;
};

/** The ad, its ad set and its campaign, and how they are read. */
async function levelsOf(adId: string) {
  const reached = await reachable({ type: "ad", id: adId });
  if ("error" in reached) return reached;
  const { found, source } = reached;
  if (!found.adsetId) return { error: "change_read_failed" };
  return { found, source, adsetId: found.adsetId, targets: [{ type: "ad", id: adId }, { type: "adset", id: found.adsetId }, { type: "campaign", id: found.campaignId }] as { type: AdObject; id: string }[] };
}

// Meta's account states in which ads run: active, in the grace period; 0: not known.
const SHOWS_ADS = [0, 1, 9];

/** What the dialog shows, read live: what would be switched on, every budget and other ad that starts with it, and what still holds the ad back. */
export async function previewSwitchOn(memberId: string, adId: string): Promise<Result<SwitchOnPreview>> {
  const at = await levelsOf(adId);
  if ("error" in at) return { ok: false, error: at.error };
  const { found, source, adsetId, targets } = at;
  const reads = new Map();
  // The campaign's own preview counts the ad set as on: it is by the time the campaign follows.
  const previews = await Promise.all(targets.map((target) => previewChange(memberId, target, reads, [adsetId])));
  const levels: { type: AdObject; id: string; seen: ChangePreview }[] = [];
  for (const [i, result] of previews.entries()) {
    if (!result.ok) return result;
    if (result.preview.status === "other") return { ok: false, error: "not_changeable" };
    levels.push({ ...targets[i], seen: result.preview });
  }
  const steps: Step[] = levels.filter((l) => l.seen.status === "paused").map(({ type, id, seen }) => ({ type, id, name: seen.name, key: seen.key }));
  if (steps.length && (await db.transaction((tx) => changesLeft(tx, memberId))) < steps.length) return { ok: false, error: "change_limit" };

  const last = steps.at(-1);
  const spends = levels.find((l) => l.id === last?.id)?.seen;
  const [starting, dates, [account]] = await Promise.all([last ? startsWith(source, last, [adId, adsetId]) : null, runDates(source, found.campaignId, adsetId), db.select({ status: adAccount.status }).from(adAccount).where(eq(adAccount.id, found.adAccountId))]);
  const ads = starting && !("error" in starting) ? starting : null;
  const own = ads?.find((a) => a.id === adId);
  const { start, end } = "error" in dates ? { start: null, end: null } : dates;
  const ended = Boolean(end && Date.parse(end) <= Date.now());
  const unread = starting && "error" in starting ? starting.error : "error" in dates ? dates.error : ads && last?.type !== "ad" && !own && !ended ? "change_read_failed" : null;
  const blocked = !last ? null : spends?.spends ? unread : (spends?.spendsError ?? "change_read_failed");
  const review = adStatus(own?.delivery);
  const heldBy: Hold[] = [...(ended ? (["ended"] as const) : []), ...(last?.type !== "ad" ? (review === "rejected" || review === "in_review" ? [review] : []) : (spends?.spends?.heldBy ?? []).filter((h) => h !== "ended"))];
  const key = randomUUID();
  await recordPreview([
    { key, memberId, objectType: "ad", objectId: adId, field: PLAN, value: blocked || !last ? null : JSON.stringify(steps) },
    ...(ads && last ? [{ key: last.key, memberId, objectType: last.type, objectId: last.id, name: last.name, field: STARTS, value: JSON.stringify({ adsetId, start, end, ads: ads.map((a) => a.id), rejected: ads.filter((a) => a.id !== adId && isRejected(a)).map((a) => a.id) } satisfies Starts) }] : []),
  ]);
  return {
    ok: true,
    key,
    currency: found.currency,
    levels: levels.map(({ type, id, seen }) => ({ type, id, name: seen.name, on: seen.status === "active" })),
    // Of the campaign's ad sets only those in which an ad starts spend anything.
    spends: blocked || !spends?.spends ? null : { ...spends.spends, heldBy: [], budgets: spends.spends.budgets.filter((b) => spends.spends?.from !== "adsets" || ads?.some((a) => a.adsetId === b.id)) },
    others: (ads ?? []).filter((a) => a.id !== adId).map((a) => ({ id: a.id, name: a.name ?? a.id, rejected: isRejected(a) })),
    heldBy,
    start: start && Date.parse(start) > Date.now() ? start : null,
    end,
    accountOff: !SHOWS_ADS.includes(account?.status ?? 0),
    blocked,
  };
}

async function startsWith(source: Source, target: { type: AdObject; id: string }, on: string[]) {
  const live = await read(source, target);
  return live.ok ? startingAds(source, target, live.value, on) : { error: readError(live.error, source.kind) };
}

export const switchOnRequest = z.object({ key: z.uuid(), id: z.string().regex(/^\d{1,32}$/) });

/** `on`: read back as on; `unsure`: nobody knows; `left`: not asked for, because one before it was not surely on. */
export type SwitchOnStep = Omit<Step, "key"> & { state: "on" | "unsure" | "failed" | "left"; error?: string; detail?: string };
/** `runs`: whether all three are on, as read after the last step (`unknown`: it may be spending); `heldBy`: Meta's review of the ad then. */
export type SwitchOnResult = { ok: true; adAccountId: string; steps: SwitchOnStep[]; runs: "yes" | "no" | "unknown"; heldBy: Hold[] };

/**
 * Confirms it, once per key: the first request claims the run, and every later one gets its stored result
 * (`change_in_progress` until there is one). Each step is a change of its own through `applyChange` under the key its
 * preview recorded; the last one also asks whether the same other ads would start. Whoever confirmed must still have
 * access before each step.
 */
export async function applySwitchOn(memberId: string, { key, id }: z.infer<typeof switchOnRequest>, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<SwitchOnResult | { ok: false; error: string }> {
  const done = await shownPreview(key, RESULT, memberId, "ad", id);
  if (done) return done.value ? (JSON.parse(done.value) as SwitchOnResult) : { ok: false, error: "change_in_progress" };
  const plan = await shownPreview(key, PLAN, memberId, "ad", id);
  if (!plan?.value) return { ok: false, error: "preview_expired" };
  const steps = JSON.parse(plan.value) as Step[];
  const at = await levelsOf(id);
  if ("error" in at) return { ok: false, error: at.error };
  const result = { key, memberId, objectType: "ad", objectId: id, field: RESULT };
  const claimed = await db.transaction(async (tx) => {
    const left = await changesLeft(tx, memberId);
    const stands = await confirmed(tx, memberId, allowed);
    if (!stands) return "unauthorized";
    if (left < steps.length) return "change_limit";
    const rows = await tx
      .insert(changePreview)
      .values({ ...result, value: null, expiresAt: sql`now() + ${PREVIEW_FOR}::interval` })
      .onConflictDoNothing()
      .returning({ key: changePreview.key });
    if (!rows.length) return "change_in_progress";
    // Confirmed in the last moment of the preview, the run still goes to its end.
    await tx.update(changePreview).set({ expiresAt: sql`now() + ${PREVIEW_FOR}::interval` }).where(inArray(changePreview.key, steps.map((s) => s.key)));
    return stands;
  });
  if (typeof claimed === "string") return { ok: false, error: claimed };

  const made: SwitchOnStep[] = [];
  for (const { key: stepKey, ...step } of steps) {
    const before = made.at(-1);
    if (before && before.state !== "on") {
      made.push({ ...step, state: "left" });
      continue;
    }
    const change = applyChange(memberId, { key: stepKey, type: step.type, id: step.id, field: "status", before: "paused", after: "active" }, claimed);
    made.push({ ...step, ...(await change.then(stateOf, brokenOff)) });
  }
  const outcome: SwitchOnResult = { ok: true, adAccountId: at.found.adAccountId, steps: made, ...(await afterwards(at, made, key).catch(() => ({ runs: "unknown" as const, heldBy: [] }))) };
  await recordPreview([{ ...result, value: JSON.stringify(outcome) }]);
  return outcome;
}

/** A step that broke off here (the database, say): what it sent may have landed, and the run still needs its result. */
function brokenOff(error: unknown): Pick<SwitchOnStep, "state" | "error"> {
  console.error("switch-on: a step broke off", error instanceof Error ? error.name : "");
  return { state: "unsure", error: "interrupted" };
}

function stateOf(outcome: ChangeOutcome): Pick<SwitchOnStep, "state" | "error" | "detail"> {
  if (outcome.ok) return { state: outcome.readBack === "active" ? "on" : "unsure" };
  // Another change of it is on its way: what becomes of that one is not known here.
  return { state: isUnknown(outcome.error) || outcome.error === "change_in_progress" ? "unsure" : "failed", error: outcome.error, detail: outcome.detail };
}

/** Whether the ad may be spending now: read live, because what stopped the run may have been somebody else's change. */
async function afterwards({ source, targets, adsetId }: Exclude<Awaited<ReturnType<typeof levelsOf>>, { error: string }>, steps: SwitchOnStep[], key: string): Promise<Pick<SwitchOnResult, "runs" | "heldBy">> {
  // Another tab's or member's run of this ad, asked before the reads: once it is over, they show what it did.
  const [other] = await db
    .select({ key: changePreview.key })
    .from(changePreview)
    .where(and(eq(changePreview.field, RESULT), eq(changePreview.objectId, targets[0].id), ne(changePreview.key, key), isNull(changePreview.value), gt(changePreview.expiresAt, sql`now()`)))
    .limit(1);
  const [ad, campaign] = await Promise.all([read(source, targets[0]), read(source, targets[2])]);
  const review = ad.ok ? adStatus(ad.value.delivery) : null;
  const heldBy: Hold[] = review === "rejected" || review === "in_review" ? [review] : [];
  if (steps.at(-1)?.state === "unsure") return { runs: "unknown", heldBy };
  const now = [
    { type: "ad", status: ad.ok ? ad.value.status : null },
    { type: "adset", status: campaign.ok ? campaign.value.adsets.find((s) => s.id === adsetId)?.status : null },
    { type: "campaign", status: campaign.ok ? campaign.value.status : null },
  ];
  // A switch whose change may still land is no proof that the ad stands.
  if (now.some((l) => l.status && l.status !== "active" && steps.find((s) => s.type === l.type)?.state !== "unsure")) return { runs: other ? "unknown" : "no", heldBy };
  return { runs: now.every((l) => l.status === "active") || steps.every((s) => s.state === "on") ? "yes" : "unknown", heldBy };
}

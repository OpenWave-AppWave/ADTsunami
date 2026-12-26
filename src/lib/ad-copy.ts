import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { ad, adChange, type AdObject, adset, campaign, type OwnStatus } from "@/db/schema";
import { changeByKey, type ChangeTarget, closeStale, currencyProblem, finish, type Found, reachable, readError, readTree, recordChange, recordPreview, type Refused, refusalDetail, shownPreview, type Source, syncSoon, writeAuth, writeError } from "@/lib/ad-changes";
import { canonical } from "@/lib/ad-edit-text";
import { ACCESS_ENDED, isUnknown } from "@/lib/ad-change-text";
import type { ObjectTree } from "@/lib/ad-object";
import { adStatus } from "@/lib/ad-preview";
import { campaignStatus } from "@/lib/ad-status";
import { adsWrite, copyEnding, type CopyPlan, type CopyStep, ForbiddenCall } from "@/lib/ads-http";
import { ownStatus } from "@/lib/ads-types";
import { db } from "@/lib/db";
import { copiedId } from "@/lib/meta-graph";
import { actorIsActive, type Allowed, type Tx } from "@/lib/team";
import * as zernio from "@/lib/zernio";

// Feature 022: a paused copy of a campaign, an ad set or an ad with everything in it. One `ad_change` row holds the
// plan the member was shown and grows by the id of every object made, so what may still be written is always in the row.
// Natively one object at a time: Meta takes a deep copy of at most two objects in one call. Zernio copies the whole
// object in one job and removes what it made when a part fails.

/** A copy of more objects than this (the top one included) is refused before anything is made. */
export const MAX_COPY = 50;
/** Objects one member may copy in 10 minutes, on top of the limit of changes (one copy is one change). */
export const COPIED_PER_WINDOW = 100;
/** No new object is started after this: the row may be written for 5 minutes, slow last answers included. */
const COPY_FOR_MS = 3 * 60_000;
const AT_ONCE = 4;
const JOB_EVERY_MS = 2000;
/** Zernio knows a copy only after a moment: how often its state is asked for before it counts as not known. */
const STATE_READS = 3;

export const copyRequest = z.strictObject({
  key: z.uuid(),
  type: z.enum(["campaign", "adset", "ad"]),
  id: z.string().regex(/^\d{1,32}$/),
  name: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((name) => !/\p{Cc}/u.test(name)),
});
/** `wasOn`: Zernio made it switched on, and it was paused at once. `id` of a refusal: the copy there is all the same. */
export type CopyOutcome = { ok: true; id: string | null; made: number; of: number; wasOn?: true } | (Refused & { made?: number; id?: string; wasOn?: true });
/** Kept in the row's `made`, beside the copied objects: Zernio made the copy switched on. */
const WAS_ON = "was_on";
/** The copy is surely paused now, so that it ran before is all there is to say. */
const pausedAgain = (problem: string | null) => problem === null || problem === "copy_not_named";

const planOf = (tree: ObjectTree, name: string): CopyPlan => ({ name, adsets: [...tree.adsets].sort(), ads: tree.ads.map(({ id, adsetId }): [string, string] => [id, adsetId]).sort(([a], [b]) => (a < b ? -1 : 1)) });
const size = (plan: CopyPlan) => 1 + plan.adsets.length + plan.ads.length;

/** Objects the member's copies of the last 10 minutes made or may have made; one that surely made nothing does not count. */
async function copiedLately(tx: Tx, memberId: string): Promise<number> {
  const rows = await tx
    .select({ before: adChange.before, state: adChange.state, made: adChange.made, errorCode: adChange.errorCode })
    .from(adChange)
    .where(and(eq(adChange.requestedBy, memberId), eq(adChange.field, "copy"), sql`${adChange.requestedAt} > now() - interval '10 minutes'`));
  const nothing = (r: (typeof rows)[number]) => r.state === "failed" && !r.made && !isUnknown(r.errorCode);
  return rows.reduce((n, r) => n + (nothing(r) ? 0 : size(JSON.parse(r.before) as CopyPlan)), 0);
}

/** A copy carries a budget, so none is made in a currency nobody confirmed. */
async function noCurrency(source: Source, found: Found) {
  const wrong = await currencyProblem(source, found);
  return wrong === "currency_unknown" ? "copy_currency_unknown" : wrong;
}

/** What a copy would make, read live: the member confirms exactly these objects. Archived and deleted ones are left out. */
export async function previewCopy(memberId: string, target: ChangeTarget): Promise<{ ok: true; key: string; name: string; adsets: number; ads: number } | Refused> {
  const reached = await reachable(target);
  if ("error" in reached) return { ok: false, error: reached.error };
  const { found, source } = reached;
  const wrong = await noCurrency(source, found);
  if (wrong) return { ok: false, error: wrong };
  const tree = await readTree(source, target);
  if (!tree.ok) return { ok: false, error: readError(tree.error, source.kind) };
  const { accountId, status, more } = tree.value;
  if (accountId && accountId !== found.adAccountId) return { ok: false, error: "not_found" };
  if (status === "other") return { ok: false, error: "not_changeable" };
  const name = tree.value.name ?? found.name;
  const plan = planOf(tree.value, name);
  if (more || size(plan) > MAX_COPY) return { ok: false, error: "copy_too_large" };
  const key = randomUUID();
  await recordPreview([{ key, field: "copy", memberId, objectType: target.type, objectId: target.id, value: canonical(plan), name }]);
  return { ok: true, key, name, adsets: plan.adsets.length, ads: plan.ads.length };
}

type Stopped = { error: string; detail?: string };
/**
 * `made`: the new id of every object by the one it was copied from; `stopped`: why nothing more was made; `state`: the
 * copy's own switch and Meta's effective_status (null: not known).
 */
type Run = { made: Record<string, string>; stopped: Stopped | null; named: boolean; state: { own: OwnStatus | null; effective: string | null }; wasOn?: boolean };
// Natively the write itself says PAUSED.
const PAUSED: Run["state"] = { own: "paused", effective: "PAUSED" };

/** A copy's row, and what to ask before each of its writes (`recordChange`). */
type Recorded = { id: string; stands: Allowed };
/** One write of the copy; an answer that never came may still have made something, so it is never sent again. */
async function writeStep({ id, stands }: Recorded, source: Source, step: CopyStep): Promise<{ body: unknown } | Stopped> {
  // A copy Zernio made running is switched off whoever asked for it.
  if (step !== "pause" && !(await db.transaction(stands))) return { error: ACCESS_ENDED };
  const result = await adsWrite(id, { ...writeAuth(source), step });
  const problem = writeError(source.kind, result, "copy");
  if (problem === null && result.ok) return { body: result.body };
  const detail = problem === "copy_refused" && result.ok ? refusalDetail(result.body) : undefined;
  return { error: !problem || problem.endsWith("_unavailable") ? "copy_unknown" : problem, ...(detail && { detail }) };
}

/** Keeps what a change made in its row (a copied object, an edited ad's picture and creative), before the next write. */
export const remember = (changeId: string, from: string, id: string) =>
  db
    .update(adChange)
    .set({ made: sql`coalesce(${adChange.made}, '{}'::jsonb) || ${JSON.stringify({ [from]: id })}::jsonb` })
    .where(and(eq(adChange.id, changeId), eq(adChange.state, "pending")));

/** Meta's own copy, level by level: the object, then its ad sets into the copy, then their ads into the copied ad sets. */
async function copyNative(recorded: Recorded, source: Source, id: string, plan: CopyPlan, name: string): Promise<Run> {
  const run: Run = { made: {}, stopped: null, named: name === plan.name, state: PAUSED };
  const until = Date.now() + COPY_FOR_MS;
  const copyOne = async (from: string) => {
    const answer = Date.now() < until ? await writeStep(recorded, source, { source: from }) : { error: "copy_incomplete" };
    const made = "body" in answer ? copiedId(answer.body) : null;
    if (made) {
      run.made[from] = made;
      await remember(recorded.id, from, made);
    } else run.stopped ??= "error" in answer ? answer : { error: "copy_unknown" };
  };
  await copyOne(id);
  if (!run.stopped && !run.named) run.named = "body" in (await writeStep(recorded, source, "rename"));
  for (const level of [plan.adsets, plan.ads.map(([adId]) => adId)]) {
    for (let from = 0; from < level.length && !run.stopped; from += AT_ONCE) await Promise.all(level.slice(from, from + AT_ONCE).map(copyOne));
  }
  return run;
}

/** Zernio's copy: one job for the whole object, followed until it ends. */
async function copyZernio(recorded: Recorded, source: Source & { kind: "zernio" }, { type, id }: ChangeTarget, plan: CopyPlan, name: string): Promise<Run> {
  const run: Run = { made: {}, stopped: null, named: name === plan.name || copyEnding(plan.name, name) !== "", state: { own: null, effective: null } };
  const until = Date.now() + COPY_FOR_MS;
  const answer = await writeStep(recorded, source, { source: id });
  if ("error" in answer) return { ...run, stopped: answer };
  const jobId = z.object({ id: z.string() }).safeParse(answer.body).data?.id;
  if (!jobId) return { ...run, stopped: { error: "copy_unknown" } };
  let copy: string | null = null;
  while (!copy) {
    const job = await zernio.copyJob(source.key, jobId);
    if (job.ok && job.value.status === "failed") {
      const lost = job.value.error?.code === "outcome_unknown" || job.value.error?.code === "job_abandoned";
      const detail = refusalDetail({ error: job.value.error });
      return { ...run, stopped: lost ? { error: "copy_unknown" } : { error: "copy_refused", ...(detail && { detail }) } };
    }
    if (job.ok && job.value.status === "succeeded") {
      if (!job.value.id) return { ...run, stopped: { error: "copy_unknown" } };
      copy = job.value.id;
    } else if (Date.now() > until || (!job.ok && job.error.kind !== "transient" && job.error.kind !== "rate_limited")) return { ...run, stopped: { error: "copy_running" } };
    else await new Promise((resolve) => setTimeout(resolve, JOB_EVERY_MS));
  }
  run.made[id] = copy;
  await remember(recorded.id, id, copy);
  // Zernio knows a copy only once it has stored it, and reading it through the login stores it. Its request has no
  // status to ask for, so what it made is read back; when it cannot be read yet, the state stays unknown until the sync.
  if (type === "ad") await zernio.readAd(source.key, copy, source.accountId);
  const readState = async (): Promise<Run["state"]> => {
    for (let n = 1; ; n++) {
      const live = await zernio.readObject(source.key, source.accountId, type, copy);
      if (live.ok) return { own: live.value.status === "other" ? ownStatus(live.value.delivery) : live.value.status, effective: live.value.delivery?.toUpperCase() ?? null };
      // The row may be written for 5 minutes only, and the switch and the name may still have to be.
      if (n === STATE_READS || Date.now() > until) return { own: null, effective: null };
      await new Promise((resolve) => setTimeout(resolve, JOB_EVERY_MS));
    }
  };
  // With slow answers all the way the row may be too old to write by now: the copy is there, so its outcome is still told.
  const wrote = async (step: "pause" | "rename") => {
    try {
      return "body" in (await writeStep(recorded, source, step));
    } catch (error) {
      if (error instanceof ForbiddenCall) return false;
      throw error;
    }
  };
  run.state = await readState();
  run.wasOn = run.state.own === "active";
  // The member was told the copy starts paused: whatever Zernio made, it is switched off before anybody counts on that.
  if (run.state.own !== "paused" && (await wrote("pause"))) run.state = await readState();
  if (run.wasOn) await remember(recorded.id, WAS_ON, "active");
  if (!run.named) run.named = await wrote("rename");
  return run;
}

/** The copied top object in our own tables, so that the campaigns view lists it before the next sync reads the rest. */
async function storeCopy(tx: Tx, type: AdObject, from: string, id: string, name: string, { own, effective }: Run["state"], now: Date) {
  const switched = { ownStatus: own, effectiveStatus: effective };
  const stamp = { id, name, statusAt: now, updatedAt: now };
  if (type === "campaign") {
    const [was] = await tx.select({ adAccountId: campaign.adAccountId, objective: campaign.objective, dailyBudget: campaign.dailyBudget, lifetimeBudget: campaign.lifetimeBudget }).from(campaign).where(eq(campaign.id, from));
    if (was) await tx.insert(campaign).values({ ...was, ...stamp, status: campaignStatus(effective) ?? own }).onConflictDoNothing();
  } else if (type === "adset") {
    const [was] = await tx.select({ campaignId: adset.campaignId, adAccountId: adset.adAccountId, dailyBudget: adset.dailyBudget, lifetimeBudget: adset.lifetimeBudget }).from(adset).where(eq(adset.id, from));
    if (was) await tx.insert(adset).values({ ...was, ...stamp, ...switched }).onConflictDoNothing();
  } else {
    const [was] = await tx.select({ adAccountId: ad.adAccountId, campaignId: ad.campaignId, adsetId: ad.adsetId, adsetName: ad.adsetName, campaignName: ad.campaignName }).from(ad).where(eq(ad.id, from));
    if (was) await tx.insert(ad).values({ ...was, ...stamp, ...switched, ...(effective && { status: adStatus(effective) }) }).onConflictDoNothing();
  }
}

/**
 * Makes the copy a member was shown, always paused: one Zernio made running is switched off, and one whose state nobody
 * could read is said to be so. What is there now must still be what they saw. A failure part-way
 * keeps what was made and says how much; it is never tried again by itself (a second try is a new preview).
 */
export async function applyCopy(memberId: string, { key, type, id, name }: z.infer<typeof copyRequest>, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<CopyOutcome> {
  const request = { type, id, field: "copy" as const, after: name };
  let known = await changeByKey(key, request, memberId);
  if (known && known !== "foreign" && known.state === "pending") {
    // One the server did not live to finish would answer "still running" for ever.
    await db.transaction((tx) => closeStale(tx, id));
    known = await changeByKey(key, request, memberId);
  }
  if (known === "foreign") return { ok: false, error: "invalid" };
  if (known) {
    const of = size(JSON.parse(known.before) as CopyPlan);
    const { [WAS_ON]: on, ...objects } = known.made ?? {};
    const wasOn = on && pausedAgain(known.errorCode) && { wasOn: true as const };
    if (known.state === "applied") return { ok: true, id: known.readBack, made: of, of, ...wasOn };
    if (known.state !== "failed") return { ok: false, error: "change_in_progress" };
    const copy = known.readBack ?? objects[id];
    // The server stopped half-way: nobody read whether what Zernio made is paused.
    const error = known.source === "zernio" && known.errorCode === "interrupted" ? (copy ? "copy_unchecked" : "copy_lost") : (known.errorCode ?? "copy_refused");
    return { ok: false, error, made: Object.keys(objects).length, ...(copy && { id: copy }), ...wasOn };
  }
  const shown = await shownPreview(key, "copy", memberId, type, id);
  if (!shown?.value) return { ok: false, error: "preview_expired" };
  const before = shown.value;
  const plan = JSON.parse(before) as CopyPlan;
  const reached = await reachable({ type, id });
  if ("error" in reached) return { ok: false, error: reached.error };
  const { found, source } = reached;
  const wrong = await noCurrency(source, found);
  if (wrong) return { ok: false, error: wrong };
  const recorded = await recordChange(memberId, { found, source, key, request, before, name: plan.name, currency: null }, allowed, async (tx) => ((await copiedLately(tx, memberId)) + size(plan) > COPIED_PER_WINDOW ? "copy_limit" : null));
  if ("ok" in recorded) return recorded.ok ? { ok: false, error: "change_in_progress" } : recorded;

  const tree = await readTree(source, { type, id });
  const same = tree.ok && tree.value.status !== "other" && !tree.value.more && canonical(planOf(tree.value, tree.value.name ?? found.name)) === before;
  const run: Run = same
    ? source.kind === "native" ? await copyNative(recorded, source, id, plan, name) : await copyZernio(recorded, source, { type, id }, plan, name)
    : { made: {}, named: true, state: PAUSED, stopped: { error: tree.ok ? "changed_meanwhile" : readError(tree.error, source.kind) } };
  const copy = run.made[id] ?? null;
  const made = Object.keys(run.made).length;
  const running = copy !== null && run.state.own === "active";
  // Natively the write itself says PAUSED; of a copy Zernio may have made nobody knows even that.
  const stopped = run.stopped && (source.kind === "zernio" && run.stopped.error === "copy_unknown" ? "copy_lost" : run.stopped.error);
  const problem = running ? "copy_not_paused" : copy !== null && run.state.own === null ? "copy_unchecked" : stopped ? (copy ? "copy_incomplete" : stopped) : run.named ? null : "copy_not_named";
  await finish(recorded.id, problem, copy, null, {
    found,
    request,
    before,
    name: plan.name,
    memberId,
    also: async (tx, now) => {
      if (copy) await storeCopy(tx, type, id, copy, run.named ? name : plan.name, run.state, now);
    },
  });
  if (copy) await syncSoon(found.adAccountId);
  const of = size(plan);
  const wasOn = run.wasOn && pausedAgain(problem) && { wasOn: true as const };
  if (!problem) return { ok: true, id: copy, made: of, of, ...wasOn };
  return { ok: false, error: problem, ...(run.stopped?.detail && { detail: run.stopped.detail }), made: run.stopped ? made : of, ...(copy && { id: copy }), ...wasOn };
}

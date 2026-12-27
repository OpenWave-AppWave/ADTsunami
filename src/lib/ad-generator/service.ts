import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, ad, adAccount, adBrief, adCopyVersion, adImage, adPublish, adVideo, adWriting, type AiProvider, appSetting, generationCost, libraryAd, user } from "@/db/schema";
import { dayRead } from "@/lib/ad-backfill";
import { GOALS } from "@/lib/ad-goals";
import { ideaFor } from "@/lib/ad-library";
import { LIBRARY_ID } from "@/lib/ad-library-rows";
import { removeVideoFiles } from "@/lib/ad-videos";
import { copiedFlags, runsOf } from "@/lib/copied-words";
import { counted, otherObjective } from "@/lib/counted";
import { leadKnowledge } from "@/lib/lead-access";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { imageSize, sniffImage, withoutMetadata } from "@/lib/image-metadata";
import { buildOf } from "@/lib/manager/builder";
import { allow } from "@/lib/rate-limit";
import { addDays } from "@/lib/report-period";
import * as runware from "@/lib/runware";
import { decryptSecret, encryptSecret, readable } from "@/lib/secrets";
import { todayIn } from "@/lib/stats";
import { type Result, type SignedIn, stillSignedIn, type Tx } from "@/lib/team";
import { COPY_ESTIMATE_USD, DEFAULT_BUDGET_USD, FORMATS, type Format, IMAGE_MODELS, MAX_PHOTO, MAX_PHOTO_PIXELS, MAX_PHOTO_SIDE, MIN_PHOTO_SIDE, TEXT_MODEL, UPLOAD } from "./constants";
import { cut, enforceLimits, type Flag } from "./enforce";
import { imagePrompt, parseCopy, systemPrompt, type Taken, userMessage } from "./prompt";
import { type Brief, briefSchema, type CopyPackage } from "./schema";
import { type OneAdOrder, pictureTask } from "./parts";
import { autoName, briefOf, type Flow, flowSchema, joinShape, mergeOffer, NO_FLOW, type Offer, type OfferKey, pickShape, placeAfter } from "./steps";
import { targetFor } from "./target";

export { COPY_ESTIMATE_USD, DEFAULT_BUDGET_USD, FORMATS, IMAGE_MODELS, TEXT_MODEL } from "./constants";

const HOUR = 3_600_000;
const COPY_PER_HOUR = 30;
const IMAGES_PER_HOUR = 40;
const MAX_TOKENS = 8000;
const MAX_UPLOAD = 10 * 1024 * 1024;
const CHECK_EVERY_MS = 3000;
const RETRY_WINDOW_MS = 10 * 60_000;

const invalid = { ok: false, error: "invalid" } as const;
const notFound = { ok: false, error: "not_found" } as const;
const isId = (id: unknown): id is string => z.uuid().safeParse(id).success;
const usd = (value: number) => value.toFixed(6);

// ---- Runware key and budget

const RUNWARE_AAD = "app_setting:runware:key";
const KEY = /^\S{8,500}$/;
const budgetSchema = z.number().min(0).max(10_000);
const runwareStored = z.object({ key: z.string(), last4: z.string(), budgetUsd: z.number() });

async function storedSetting() {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "runware"));
  return row ? runwareStored.parse(JSON.parse(row.value)) : null;
}

/** The decrypted key and the budget (server only; also the AI manager's Runware provider, feature 019). */
export async function runwareSetting() {
  const stored = await storedSetting();
  return stored && { key: decryptSecret(stored.key, RUNWARE_AAD), budgetUsd: stored.budgetUsd };
}

/** First day of the current UTC month: spend counts from here. */
export const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

/**
 * Every task of one provider reserved or charged this UTC month (the ledger outlives briefs; estimates until the
 * provider reports the cost). Each provider's budget counts only its own rows.
 */
export async function monthSpent(tx: Tx | typeof db = db, provider: AiProvider = "runware"): Promise<number> {
  const [row] = await tx
    .select({ total: sql<string>`coalesce(sum(${generationCost.cost}), 0)` })
    .from(generationCost)
    .where(and(eq(generationCost.provider, provider), gte(generationCost.createdAt, monthStart())));
  return Number(row.total);
}

// Not asked for while its task is being sent: Runware would not know it yet, and it would be closed as failed.
const SENDING_MS = 2 * 60_000;

/** Why pictures that were paid for already are not ordered again: another request is sending them, or it broke off (null: nobody asked for them yet). */
export async function askedBefore(taskUuids: string[], on: Tx | typeof db = db): Promise<{ ok: false; error: "pictures_sending" | "pictures_lost" } | null> {
  const [asked] = await on.select({ at: generationCost.createdAt }).from(generationCost).where(inArray(generationCost.taskUuid, taskUuids)).limit(1);
  return asked ? { ok: false, error: Date.now() - asked.at.getTime() < SENDING_MS ? "pictures_sending" : "pictures_lost" } : null;
}

/**
 * Reserves the estimate of `tasks` in the ledger when the budget (and, for images, the member's hourly limit) allows it.
 * Serialised by a lock, so two generations started at once cannot both pass the checks. Returns the reserved rows.
 */
export async function reserve(kind: "copy" | "image", tasks: { taskUuid: string; estimate: number }[], budgetUsd: number, memberId: string | null, on: Tx | typeof db = db): Promise<Result<{ ids: string[] }>> {
  return on.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('runware_budget'))`);
    // Before the budget: theirs is in it already.
    const asked = kind === "image" ? await askedBefore(tasks.map((t) => t.taskUuid), tx) : null;
    if (asked) return asked;
    const estimate = tasks.reduce((sum, t) => sum + t.estimate, 0);
    if ((await monthSpent(tx)) + estimate > budgetUsd + 1e-9) return { ok: false, error: "budget_reached" };
    if (kind === "image" && memberId) {
      const [recent] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(generationCost)
        .where(and(eq(generationCost.kind, "image"), eq(generationCost.memberId, memberId), gte(generationCost.createdAt, new Date(Date.now() - HOUR))));
      if (recent.n + tasks.length > IMAGES_PER_HOUR) return { ok: false, error: "rate_limited" };
    }
    const rows = await tx
      .insert(generationCost)
      .values(tasks.map((t) => ({ kind, memberId, taskUuid: t.taskUuid, cost: usd(t.estimate) })))
      .returning({ id: generationCost.id });
    return { ok: true, ids: rows.map((r) => r.id) };
  });
}

/** Settles a reserved task with what Runware charged (0 for refusals and tasks that never ran). */
const settleCost = (where: { id: string } | { taskUuid: string }, cost: number, on: Tx | typeof db = db) =>
  on.update(generationCost).set({ cost: usd(cost) }).where("id" in where ? eq(generationCost.id, where.id) : eq(generationCost.taskUuid, where.taskUuid));

/** What a member reserves for a set of texts: two calls at most, the answer and a repair. */
export const reserveTexts = (taskUuid: string, budgetUsd: number, memberId: string | null, on?: Tx) => reserve("copy", [{ taskUuid, estimate: 2 * COPY_ESTIMATE_USD }], budgetUsd, memberId, on);
/** The ledger's row of texts that were reserved with their press (`OneAdOrder`), for whoever writes them now. */
export async function prepaidRow(taskUuid: string, provider: AiProvider): Promise<string> {
  const [row] = await db.update(generationCost).set({ provider }).where(eq(generationCost.taskUuid, taskUuid)).returning({ id: generationCost.id });
  if (!row) throw new Error("nothing was reserved for this run");
  return row.id;
}
/** Gives back what a press reserved and will not use: the picture, unless it is ordered, and the texts nobody began to write. */
export async function giveBack(on: Tx | typeof db, runs: { id: string; order?: OneAdOrder; begun: boolean }[]) {
  for (const { id, order, begun } of runs) {
    if (order?.picture) await settleCost({ taskUuid: pictureTask(id) }, 0, on);
    if (order && !begun) await settleCost({ taskUuid: id }, 0, on);
  }
}

/** Verifies the key with Runware, then stores it encrypted with the monthly budget. */
export async function saveRunwareKey(key: string, budgetUsd: number = DEFAULT_BUDGET_USD, by: SignedIn, verify = runware.verifyKey): Promise<Result> {
  if (typeof key !== "string" || !KEY.test(key) || !budgetSchema.safeParse(budgetUsd).success) return invalid;
  const checked = await verify(key);
  if (!checked.ok) return { ok: false, error: checked.error.code === "runware_key_refused" ? "runware_key_refused" : "runware_unavailable" };
  return db.transaction(async (tx): Promise<Result> => {
    if (!(await stillSignedIn(tx, by.id, by.sessionId))) return { ok: false, error: "unauthorized" };
    const value = JSON.stringify({ key: encryptSecret(key, RUNWARE_AAD), last4: key.slice(-4), budgetUsd } satisfies z.infer<typeof runwareStored>);
    const row = { value, updatedById: by.id, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: "runware", ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "runware_key_saved", actorId: by.id, detail: `…${key.slice(-4)}` });
    return { ok: true };
  });
}

/** Changes the monthly budget (0 stops generation). */
export async function setRunwareBudget(budgetUsd: number, memberId: string): Promise<Result> {
  if (!budgetSchema.safeParse(budgetUsd).success) return invalid;
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "runware")).for("update");
    if (!row) return { ok: false, error: "runware_not_configured" };
    const value = JSON.stringify({ ...runwareStored.parse(JSON.parse(row.value)), budgetUsd });
    await tx.update(appSetting).set({ value, updatedById: memberId, updatedAt: new Date() }).where(eq(appSetting.name, "runware"));
    await tx.insert(accountEvent).values({ type: "runware_budget_set", actorId: memberId, detail: `${budgetUsd} USD` });
    return { ok: true };
  });
}

export async function removeRunwareKey(memberId: string): Promise<Result> {
  return db.transaction(async (tx) => {
    const [removed] = await tx.delete(appSetting).where(eq(appSetting.name, "runware")).returning({ value: appSetting.value });
    if (!removed) return notFound;
    await tx.insert(accountEvent).values({ type: "runware_key_removed", actorId: memberId, detail: `…${runwareStored.parse(JSON.parse(removed.value)).last4}` });
    return { ok: true };
  });
}

/** What the panel shows about the Runware key and this month's spend; never the key. */
export async function runwareStatus() {
  const [row] = await db
    .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(eq(appSetting.name, "runware"));
  if (!row) return null;
  const { last4, budgetUsd, key } = runwareStored.parse(JSON.parse(row.value));
  return { last4, budgetUsd, readable: readable(key, RUNWARE_AAD), monthSpentUsd: await monthSpent(), monthStartsAt: monthStart(), updatedAt: row.updatedAt, updatedBy: row.updatedBy };
}

// ---- Briefs

/** What a member says about one ad at its first step (feature 024): the offer with its details, and what to start from. */
export const briefInput = z.strictObject({
  /** Empty: named after the offer. */
  name: z.string().trim().max(200),
  goal: z.enum(GOALS).default("leads"),
  brief: briefSchema,
  accountId: z.string().regex(/^\d{1,32}$/).nullable(),
  /** A known ad to start from; it replaces an uploaded picture, which otherwise stays unless `dropUpload`. */
  referenceAdId: z.string().regex(/^\d{1,32}$/).nullable(),
  referenceCopy: z.string().trim().max(5000),
  dropUpload: z.boolean(),
  /** The first hint for the texts of a new ad. */
  hint: z.string().trim().max(500).optional(),
  /** The campaign and ad set it goes into: null takes it out of the ones it was asked for, left out changes nothing. */
  join: joinShape.nullable().optional(),
  /** Another advertiser's ad whose idea it takes up (feature 031): null takes it away, left out changes nothing. */
  inspirationId: z.string().regex(LIBRARY_ID).nullable().optional(),
});
export type BriefInput = z.input<typeof briefInput>;
const offerShape = briefInput.pick({ name: true, goal: true, brief: true, accountId: true, referenceAdId: true, referenceCopy: true }).extend({ join: joinShape.nullable() });

type SourceParts = { brief: Brief; referenceAdId: string | null; referenceCopy: string | null; inspirationId: string | null };
/** What an ad's texts are written from, as one short value: another one asks for other texts. */
export function sourceOf({ brief, referenceAdId, referenceCopy, inspirationId, flow }: SourceParts & { flow: Flow }): string {
  const parts = [flow.goal, Object.entries(briefOf(brief, flow)).sort(([a], [b]) => (a < b ? -1 : 1)), referenceAdId, referenceCopy || null, referenceAdId ? null : flow.upload, ...(inspirationId ? [inspirationId] : [])];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Remembers what the newest texts were written from, before it changes; texts from before feature 029 do not know. A text a member wrote alone is for whatever the offer says. */
export async function rememberSource(tx: Tx, row: SourceParts & { id: string }, flow: Flow) {
  if (flow.textsFor) return;
  const [written] = await tx.select({ model: adCopyVersion.model }).from(adCopyVersion).where(eq(adCopyVersion.briefId, row.id)).orderBy(desc(adCopyVersion.n)).limit(1);
  if (written && written.model !== "own") flow.textsFor = sourceOf({ ...row, flow });
}

/** A brief's images as its pages show them. */
const imageColumns = {
  id: adImage.id,
  // Every image of a brief belongs to one ad of one of its versions (`ad_image_place_check`).
  versionId: sql<string>`${adImage.copyVersionId}`,
  adIndex: sql<number>`${adImage.adIndex}`,
  model: adImage.model,
  format: adImage.format,
  width: adImage.width,
  height: adImage.height,
  status: adImage.status,
  error: adImage.error,
  cost: adImage.cost,
  createdAt: adImage.createdAt,
};
const briefImage = <T extends { format: string; cost: string }>(image: T) => ({ ...image, format: image.format as Format | typeof UPLOAD, cost: Number(image.cost) });

/** One ad with everything written, drawn and chosen for it. */
export async function getBrief(id: string) {
  if (!isId(id)) return null;
  const [row] = await db
    .select({
      id: adBrief.id,
      name: adBrief.name,
      brief: adBrief.brief,
      referenceAdId: adBrief.referenceAdId,
      hasUpload: sql<boolean>`${adBrief.referenceImage} is not null`,
      referenceCopy: adBrief.referenceCopy,
      flow: adBrief.flow,
      updatedAt: adBrief.updatedAt,
      adName: ad.name,
      hasThumbnail: sql<boolean>`${ad.thumbnail} is not null`,
      inspirationId: adBrief.inspirationId,
      inspirationPage: libraryAd.pageName,
    })
    .from(adBrief)
    .leftJoin(ad, eq(ad.id, adBrief.referenceAdId))
    .leftJoin(libraryAd, eq(libraryAd.id, adBrief.inspirationId))
    .where(eq(adBrief.id, id));
  if (!row) return null;
  const versions = await db
    .select({ id: adCopyVersion.id, n: adCopyVersion.n, createdAt: adCopyVersion.createdAt, createdBy: user.name, model: adCopyVersion.model, cost: adCopyVersion.cost, pkg: adCopyVersion.content, flags: adCopyVersion.flags, edited: adCopyVersion.edited })
    .from(adCopyVersion)
    .leftJoin(user, eq(user.id, adCopyVersion.createdById))
    .where(eq(adCopyVersion.briefId, id))
    .orderBy(desc(adCopyVersion.n));
  const images = await db
    .select(imageColumns)
    .from(adImage)
    .where(eq(adImage.briefId, id))
    .orderBy(desc(adImage.createdAt));
  const reference = row.referenceAdId
    ? { kind: "winner" as const, adId: row.referenceAdId, adName: row.adName ?? row.referenceAdId, hasThumbnail: row.hasThumbnail }
    : row.hasUpload
      ? { kind: "upload" as const, hasImage: true as const }
      : null;
  return {
    id: row.id,
    name: row.name,
    brief: briefSchema.parse(row.brief),
    reference,
    referenceCopy: row.referenceCopy,
    /** Another advertiser's ad whose idea it takes up. */
    inspiration: row.inspirationId ? { id: row.inspirationId, pageName: row.inspirationPage ?? row.inspirationId } : null,
    updatedAt: row.updatedAt,
    flow: await flowOf(row),
    versions: versions.map((v) => ({ ...v, cost: Number(v.cost), pkg: v.pkg as CopyPackage, flags: v.flags as Flag[] })),
    images: images.map(briefImage),
  };
}

/**
 * What was chosen for an ad so far. One made before feature 024 has nothing kept: its text is the one its newest picture
 * was made for, its account the one it was published to, or the campaign builder's draft it came from.
 */
export async function flowOf(brief: { id: string; flow: Partial<Flow> | null }, tx: Tx | typeof db = db): Promise<Flow> {
  if (brief.flow) return flowSchema.parse(brief.flow);
  // One after another: a transaction has one connection.
  const [image] = await tx.select({ versionId: imageColumns.versionId, adIndex: imageColumns.adIndex }).from(adImage).where(and(eq(adImage.briefId, brief.id), eq(adImage.status, "done"))).orderBy(desc(adImage.createdAt)).limit(1);
  const [publish] = await tx.select({ accountId: adPublish.adAccountId }).from(adPublish).where(eq(adPublish.briefId, brief.id)).orderBy(desc(adPublish.createdAt)).limit(1);
  const draft = await buildOf(brief.id, tx);
  return { ...NO_FLOW, accountId: publish?.accountId ?? draft?.accountId ?? null, pick: image ?? null, start: draft?.start ?? null };
}

/** Keeps a member's choices of an ad beside the ones it has. */
export async function keepFlow(id: string, change: Partial<Flow>, memberId: string, on: Tx | typeof db = db): Promise<Result> {
  return on.transaction(async (tx) => {
    const [row] = await tx.select({ id: adBrief.id, flow: adBrief.flow }).from(adBrief).where(eq(adBrief.id, id)).for("update");
    if (!row) return notFound;
    const flow = { ...(await flowOf(row, tx)), ...change };
    await tx.update(adBrief).set({ flow, updatedById: memberId, updatedAt: new Date() }).where(eq(adBrief.id, id));
    return { ok: true };
  });
}

/** Points an ad at what its publish made (`placeAfter`). Not a member's step, so the ad does not count as worked on. */
export async function keepMade(id: string, made: Parameters<typeof placeAfter>[1]): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ id: adBrief.id, flow: adBrief.flow }).from(adBrief).where(eq(adBrief.id, id)).for("update");
    if (!row?.flow) return;
    const flow = await flowOf(row, tx);
    await tx.update(adBrief).set({ flow: { ...flow, place: placeAfter(flow, made) } }).where(eq(adBrief.id, id));
  });
}

const offerOf = (row: { name: string; brief: Brief; referenceAdId: string | null; referenceCopy: string | null }, { goal, accountId, join }: Flow): Offer => ({ name: row.name, goal, brief: row.brief, accountId, referenceAdId: row.referenceAdId, referenceCopy: row.referenceCopy ?? "", join });

/** The first step of an ad as it is kept, with which of its details the AI wrote and for which offer. */
export type KeptOffer = { offer: Offer; filled: Flow["filled"]; filledFor: Flow["filledFor"]; /** The texts were written from something else. */ stale: boolean };
export function keptOffer(row: SourceParts & { name: string }, flow: Flow): KeptOffer {
  return { offer: offerOf(row, flow), filled: flow.filled, filledFor: flow.filledFor, stale: flow.textsFor !== null && flow.textsFor !== sourceOf({ ...row, flow }) };
}

export type SavedBrief = { id: string; /** The texts would be written from something else now. */ changed: boolean; kept: KeptOffer; /** Fields somebody else changed meanwhile: they stay as they are. */ conflicts: OfferKey[] };

/**
 * Saves the first step, as a new ad without `id`. With `base`, the step as this page knew it, only what the member
 * changed since is saved, and never over other words somebody else saved meanwhile. Another account or goal starts its
 * place anew, without the budget meant for the former one, which waits in `flow.former`. `sent`: see `mergeOffer`.
 */
export async function saveBrief(id: string | null, input: unknown, memberId: string, base?: unknown, sent?: unknown): Promise<Result<SavedBrief>> {
  const parsed = briefInput.safeParse(input);
  const known = offerShape.optional().safeParse(base);
  const onTheWay = offerShape.optional().safeParse(sent);
  if (!parsed.success || !known.success || !onTheWay.success || (id !== null && !isId(id))) return invalid;
  // `typed` is the offer alone: what else a save says must not count as a change of it, or it asks for other texts.
  const { dropUpload, hint, join: asked, inspirationId: taken, ...typed } = parsed.data;
  // One that was kept already was checked when it was chosen, and the fourth step reads it live.
  const newJoin = asked !== undefined && !(known.data && JSON.stringify(asked) === JSON.stringify(known.data.join));
  const target = newJoin && asked ? await targetFor(parsed.data.accountId ?? "", asked) : null;
  if (target && !target.ok) return target;
  if (parsed.data.referenceAdId) {
    const [found] = await db.select({ id: ad.id }).from(ad).where(eq(ad.id, parsed.data.referenceAdId));
    if (!found) return notFound;
  }
  return db.transaction(async (tx) => {
    // Locked: one the clean-up took away meanwhile is as good as not chosen.
    const [inspiration] = taken ? await tx.select({ id: libraryAd.id, content: libraryAd.content }).from(libraryAd).where(eq(libraryAd.id, taken)).for("key share") : [];
    const [row] = id === null ? [] : await tx.select().from(adBrief).where(eq(adBrief.id, id)).for("update");
    if (id !== null && !row) return notFound;
    const flow = row ? await flowOf(row, tx) : { ...NO_FLOW, hint: hint || null };
    const before = row && { ...row, brief: briefSchema.parse(row.brief) };
    const mine: Offer = { ...typed, join: asked === undefined ? flow.join : asked };
    const { offer, conflicts } = before && known.data ? mergeOffer(known.data, mine, offerOf(before, flow), flow.filled, onTheWay.data) : { offer: mine, conflicts: [] };
    const { accountId, brief, referenceAdId, join } = offer;
    // A campaign has its goal already.
    const goal = target ? target.goal : offer.goal;
    const referenceCopy = offer.referenceCopy || null;
    const source = before && sourceOf({ ...before, flow });
    const inspirationId = taken === undefined ? (before?.inspirationId ?? null) : (inspiration?.id ?? null);
    // Whatever was written from an idea is compared with its ad for good, also once it is let go of.
    const { bodies, titles, descriptions, captions } = inspiration?.content ?? { bodies: [], titles: [], descriptions: [], captions: [] };
    const foreignRuns = inspiration ? [...new Set([...(before?.foreignRuns ?? []), ...runsOf([...bodies, ...titles, ...descriptions, ...captions])])] : (before?.foreignRuns ?? null);
    // Its notes go with an idea let go of; what a member wrote over them stays.
    if (before?.inspirationId && !inspirationId && flow.hint && flow.hint === (await ideaFor(before.inspirationId))?.notes) flow.hint = null;
    const ownName = before && autoName(briefOf(before.brief, flow));
    if (before) await rememberSource(tx, before, flow);
    // What the AI wrote stays, and is known to be for another offer.
    if (before && before.brief.offer !== brief.offer && flow.filled) flow.filledFor ??= before.brief.offer;
    if (flow.goal !== goal || flow.accountId !== accountId) {
      const { former } = flow;
      if (flow.place || flow.join || flow.start) flow.former = { goal: flow.goal, accountId: flow.accountId, join: flow.join, place: flow.place, start: flow.start };
      const { join, place, start } = former && former.goal === goal && former.accountId === accountId ? former : NO_FLOW;
      Object.assign(flow, { goal, accountId, join, place, start });
    }
    if (newJoin && JSON.stringify(join) !== JSON.stringify(flow.join)) Object.assign(flow, { join, place: null });
    if (referenceAdId || dropUpload) flow.upload = null;
    // A name nobody typed follows the offer.
    const name = offer.name && !(before && offer.name === before.name && offer.name === ownName) ? offer.name : autoName(briefOf(brief, flow));
    const changed = source !== sourceOf({ brief, referenceAdId, referenceCopy, inspirationId, flow }) || (dropUpload && Boolean(row?.referenceImage));
    const values = { name, brief, referenceAdId, referenceCopy, inspirationId, foreignRuns, flow, updatedById: memberId, updatedAt: new Date(), ...((referenceAdId || dropUpload) && { referenceImage: null, referenceType: null }) };
    const kept = keptOffer(values, flow);
    if (row) {
      await tx.update(adBrief).set(values).where(eq(adBrief.id, row.id));
      // The texts there are already are compared with the idea's ad too. Their marks only ever grow: a tick is a place among them.
      if (inspiration && foreignRuns) {
        const versions = await tx.select({ id: adCopyVersion.id, pkg: adCopyVersion.content, flags: adCopyVersion.flags }).from(adCopyVersion).where(eq(adCopyVersion.briefId, row.id));
        for (const { id: versionId, pkg, flags } of versions) {
          const known = new Set(flags.map((f) => JSON.stringify([f.ad, f.field, f.message, f.text])));
          const added = copiedFlags(pkg, foreignRuns, Object.values(brief)).filter((f) => !known.has(JSON.stringify([f.ad, f.field, f.message, f.text])));
          if (added.length) await tx.update(adCopyVersion).set({ flags: [...flags, ...added] }).where(eq(adCopyVersion.id, versionId));
        }
      }
      return { ok: true, id: row.id, changed, kept, conflicts };
    }
    const [made] = await tx.insert(adBrief).values({ ...values, createdById: memberId }).returning({ id: adBrief.id });
    return { ok: true, id: made.id, changed, kept, conflicts };
  });
}

/** The same offer as a new ad: its goal, description, details, example and account, without texts and pictures. */
export async function duplicateBrief(id: string, copyOf: (name: string) => string, memberId: string): Promise<Result<{ id: string }>> {
  if (!isId(id)) return invalid;
  const [row] = await db.select({ id: adBrief.id, name: adBrief.name, flow: adBrief.flow }).from(adBrief).where(eq(adBrief.id, id));
  if (!row) return notFound;
  const { goal, accountId, hint, filled, filledFor, upload } = await flowOf(row);
  // In one statement: the example's picture (up to 10 MB) never leaves the database.
  const { rows } = await db.execute<{ id: string }>(sql`
    insert into ad_brief (name, brief, reference_ad_id, reference_image, reference_type, reference_copy, inspiration_id, foreign_runs, flow, created_by_id, updated_by_id)
    select ${copyOf(row.name).slice(0, 200)}, brief, reference_ad_id, reference_image, reference_type, reference_copy, inspiration_id, foreign_runs, ${JSON.stringify({ ...NO_FLOW, goal, accountId, hint, filled, filledFor, upload })}::jsonb, ${memberId}, ${memberId}
    from ad_brief where id = ${id} returning id`);
  return rows[0] ? { ok: true, id: rows[0].id } : notFound;
}

/** Deletes a brief with its versions, images and videos (cascade). */
export async function deleteBrief(id: string): Promise<Result> {
  if (!isId(id)) return invalid;
  const videos = await db.select({ id: adVideo.id }).from(adVideo).where(eq(adVideo.briefId, id));
  const row = await db.transaction(async (tx) => {
    await tx.select({ id: adBrief.id }).from(adBrief).where(eq(adBrief.id, id)).for("update");
    const runs = await tx.select({ id: adWriting.id, parts: adWriting.parts, beatAt: adWriting.beatAt }).from(adWriting).where(and(eq(adWriting.briefId, id), inArray(adWriting.state, ["waiting", "writing", "done"])));
    await giveBack(tx, runs.map((run) => ({ id: run.id, order: run.parts.order, begun: run.beatAt !== null })));
    return (await tx.delete(adBrief).where(eq(adBrief.id, id)).returning({ id: adBrief.id }))[0];
  });
  if (row) await removeVideoFiles(videos.map((v) => v.id));
  return row ? { ok: true } : notFound;
}

/**
 * An uploaded reference image (replaces a winner reference); the declared type is not trusted, the bytes decide. It is
 * stored without its metadata, because the copy model receives it as is.
 */
export async function setUploadReference(id: string, upload: { bytes: Buffer; type?: string }, memberId: string): Promise<Result> {
  if (!isId(id)) return invalid;
  if (upload.bytes.length > MAX_UPLOAD) return { ok: false, error: "image_too_large" };
  const type = sniffImage(upload.bytes);
  const image = type && withoutMetadata(upload.bytes, type);
  if (!type || !image) return { ok: false, error: "image_invalid" };
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ id: adBrief.id, brief: adBrief.brief, referenceAdId: adBrief.referenceAdId, referenceCopy: adBrief.referenceCopy, inspirationId: adBrief.inspirationId, flow: adBrief.flow }).from(adBrief).where(eq(adBrief.id, id)).for("update");
    if (!row) return notFound;
    const flow = await flowOf(row, tx);
    await rememberSource(tx, { ...row, brief: briefSchema.parse(row.brief) }, flow);
    flow.upload = randomUUID();
    await tx.update(adBrief).set({ referenceImage: image, referenceType: type, referenceAdId: null, flow, updatedById: memberId, updatedAt: new Date() }).where(eq(adBrief.id, id));
    return { ok: true };
  });
}

/** What an ad's texts are written from: the image as a data URI, and one value that stands for all of it (`source`). */
export type CopySource = { brief: Brief; goal: Flow["goal"]; hint: string | null; image: string | null; reference: { copy: string | null; hasImage: boolean } | null; taken: Taken | null; /** Texts of the ads that run in the ad set the ad is for (feature 035): what the offer is, and ours, so no words copied. */ running: string[]; source: string };

const RUNNING_ADS = 5;
/** What the newest ads that run in an ad set say. */
async function runningTexts(adsetId: string): Promise<string[]> {
  const rows = await db
    .select({ creative: ad.creative })
    .from(ad)
    .where(and(eq(ad.adsetId, adsetId), eq(ad.effectiveStatus, "ACTIVE"), sql`coalesce(${ad.creative}->>'body', ${ad.creative}->>'title') is not null`))
    .orderBy(sql`length(${ad.id}) desc, ${ad.id} desc`)
    .limit(RUNNING_ADS);
  return rows.map(({ creative }) => cut([creative?.title, creative?.body].filter(Boolean).join("\n"), 1000));
}

/** The brief with its goal and its reference as the prompt needs it. */
export async function referenceFor(briefId: string): Promise<CopySource | null> {
  const [row] = await db
    .select({
      id: adBrief.id,
      brief: adBrief.brief,
      flow: adBrief.flow,
      copy: adBrief.referenceCopy,
      referenceAdId: adBrief.referenceAdId,
      upload: adBrief.referenceImage,
      uploadType: adBrief.referenceType,
      thumbnail: ad.thumbnail,
      thumbnailType: ad.thumbnailType,
      creative: ad.creative,
      inspirationId: adBrief.inspirationId,
      foreignRuns: adBrief.foreignRuns,
      idea: libraryAd.idea,
    })
    .from(adBrief)
    .leftJoin(ad, eq(ad.id, adBrief.referenceAdId))
    .leftJoin(libraryAd, eq(libraryAd.id, adBrief.inspirationId))
    .where(eq(adBrief.id, briefId));
  if (!row) return null;
  const [bytes, type] = row.referenceAdId ? [row.thumbnail, row.thumbnailType] : [row.upload, row.uploadType];
  const image = bytes && type ? `data:${type};base64,${bytes.toString("base64")}` : null;
  // What a known ad says is read by the worker; text a member pasted comes first.
  const copy = row.copy || [row.creative?.title, row.creative?.body].filter(Boolean).join("\n") || null;
  const reference = row.referenceAdId || image || copy ? { copy, hasImage: Boolean(image) } : null;
  const flow = await flowOf(row);
  const brief = briefSchema.parse(row.brief);
  return { brief: briefOf(brief, flow), goal: flow.goal, hint: flow.hint, image, reference, taken: row.foreignRuns ? { idea: row.idea } : null, running: flow.single ? await runningTexts(flow.single.adsetId) : [], source: sourceOf({ brief, referenceAdId: row.referenceAdId, referenceCopy: row.copy, inspirationId: row.inspirationId, flow }) };
}

/**
 * Known ads with leads in the last 90 days, best first: lowest cost per qualified lead, then lowest CPL (FR-008), both over
 * those of the 90 days that were read: most accounts have only their first 30. No cost for what is not for leads of forms.
 * shortcut: accounts in different currencies are ranked together; split by currency if teams mix them.
 */
export async function winnerAds() {
  const today = todayIn([]);
  const accounts = await db.select({ id: adAccount.id }).from(adAccount);
  const known = await leadKnowledge(accounts.map((a) => a.id), { since: addDays(today, -89), until: today });
  const elsewhere = [...known.values()].flatMap((k) => [...k.elsewhere.ad]);
  const read = sql`${dayRead(sql`(l.created_time at time zone 'UTC' at time zone a.time_zone)::date`)}`;
  const forms = sql`not coalesce(${otherObjective("c")}, false) and not le.ad_id = any(${sql.param(elsewhere)}::text[])`;
  const { rows } = await db.execute<Record<string, string | boolean | null>>(sql`
    with leads as (
      select l.ad_id, max(l.ad_account_id) ad_account_id, count(*) leads, count(*) filter (where ${read}) read_leads, count(*) filter (where l.qualified_at is not null and ${read}) read_qualified,
        count(*) filter (where l.qualified_at is not null) qualified, count(*) filter (where l.stage = 'won') won
      from lead l left join ad_account a on a.id = l.ad_account_id
      where l.ad_id is not null and ${counted} and l.created_time >= (now() at time zone 'UTC') - interval '90 days'
      group by 1
    ), spend as (
      select d.ad_id, sum(d.spend) spend from ad_day d
      where d.day >= current_date - 89 and d.ad_id in (select ad_id from leads)
      group by 1
    )
    select le.ad_id, ad.name, coalesce(c.name, ad.campaign_name) campaign_name, a.name ad_account_name, a.currency,
      ad.thumbnail is not null has_thumbnail, s.spend, le.leads, le.qualified, le.won,
      case when ${forms} then s.spend / nullif(le.read_leads, 0) end cpl, case when ${forms} then s.spend / nullif(le.read_qualified, 0) end cost_per_qualified
    from leads le
    left join ad on ad.id = le.ad_id
    left join campaign c on c.id = ad.campaign_id
    left join ad_account a on a.id = coalesce(ad.ad_account_id, le.ad_account_id)
    left join spend s on s.ad_id = le.ad_id
    order by cost_per_qualified asc nulls last, cpl asc nulls last, le.leads desc
    limit 50`);
  const num = (v: unknown) => (v === null ? null : Number(v));
  return rows.map((r) => ({
    adId: r.ad_id as string,
    name: (r.name as string | null) ?? (r.ad_id as string),
    campaignName: r.campaign_name as string | null,
    adAccountName: r.ad_account_name as string | null,
    currency: r.currency as string | null,
    hasThumbnail: Boolean(r.has_thumbnail),
    spend: Number(r.spend ?? 0),
    leads: Number(r.leads),
    qualified: Number(r.qualified),
    won: Number(r.won),
    cpl: num(r.cpl),
    costPerQualified: num(r.cost_per_qualified),
  }));
}

// ---- Copy

/** What of a package says word for word what an ad says whose idea its brief ever took up, apart from our own offer. */
export async function copiedFrom(briefId: string, pkg: Pick<CopyPackage, "ads" | "form">, on: Tx | typeof db = db): Promise<Flag[]> {
  const [row] = await on.select({ brief: adBrief.brief, runs: adBrief.foreignRuns }).from(adBrief).where(eq(adBrief.id, briefId));
  return row?.runs ? copiedFlags(pkg, row.runs, Object.values(briefSchema.parse(row.brief))) : [];
}

/** Stores a new version of a brief (numbered under a lock on the brief); null when the brief is gone. Words of another's ad are marked in every version, whoever wrote it. */
export async function insertVersion(briefId: string, values: { content: CopyPackage; flags: Flag[]; edited: boolean; model: string; cost: number; createdById: string | null }, on: Tx | typeof db = db) {
  return on.transaction(async (tx) => {
    const [brief] = await tx.select({ id: adBrief.id }).from(adBrief).where(eq(adBrief.id, briefId)).for("update");
    if (!brief) return null;
    const [{ n }] = await tx
      .select({ n: sql<number>`coalesce(max(${adCopyVersion.n}), 0)::int + 1` })
      .from(adCopyVersion)
      .where(eq(adCopyVersion.briefId, briefId));
    const [row] = await tx
      .insert(adCopyVersion)
      .values({ briefId, n, ...values, flags: [...values.flags, ...(await copiedFrom(briefId, values.content, tx))], cost: usd(values.cost) })
      .returning({ id: adCopyVersion.id });
    await tx.update(adBrief).set({ updatedAt: new Date() }).where(eq(adBrief.id, briefId));
    return row.id;
  });
}

export const copiesLeft = (memberId: string) => allow(`generator-copy:${memberId}`, COPY_PER_HOUR, HOUR);

/** A run of the AI (`ad_writing`): who asked, where its text goes while it is written, and what stops it; `prepaid`: its cost was reserved with the press. */
export type WritingRun = { id: string; memberId: string | null; prepaid?: boolean; onText: (text: string) => void; signal: AbortSignal };
/** A whole set of texts, validated and within Meta's limits. */
export type WrittenTexts = { pkg: CopyPackage; flags: Flag[]; model: string; cost: number };

/** One copy package from Runware, which also sees the reference picture. Paid once per run: its id is the ledger's `task_uuid`. */
export async function generateCopy(source: CopySource, focus: string | null, { id, memberId, prepaid, onText, signal }: WritingRun, infer: typeof runware.textInference = runware.textInference): Promise<Result<WrittenTexts>> {
  const setting = await runwareSetting();
  if (!setting) return { ok: false, error: "runware_not_configured" };
  // The ledger then holds what was charged.
  const reserved = prepaid ? { ok: true as const, ids: [await prepaidRow(id, "runware")] } : await reserveTexts(id, setting.budgetUsd, memberId);
  if (!reserved.ok) return reserved;
  const ledger = { id: reserved.ids[0] };

  const system = systemPrompt(source.goal);
  const message = userMessage(source.brief, source.reference, focus || undefined, source.taken, source.running);
  let cost = 0;
  const done = async <T>(result: T) => (await settleCost(ledger, cost), result);
  const first = await infer(setting.key, { model: TEXT_MODEL, system, user: message, maxTokens: MAX_TOKENS, ...(source.image && { images: [source.image] }) }, { onText, signal });
  // Not refused by Runware: it may have run, so its estimate stays, unless Runware said what it charged.
  const lost = (error: runware.RunwareError) => error.cost ?? (error.free ? 0 : COPY_ESTIMATE_USD);
  if (!first.ok) cost += lost(first.error);
  if (!first.ok) return done({ ok: false as const, error: first.error.code });
  cost += first.value.cost ?? COPY_ESTIMATE_USD;
  let pkg = parseCopy(first.value.text, source.goal);
  if (!pkg) {
    const user = `${message}\n\nYour previous answer (data):\n${first.value.text.slice(0, 60_000)}\n\nIt was not one valid JSON object of the required shape. Answer again with only that JSON object, nothing else.`;
    const repair = await infer(setting.key, { model: TEXT_MODEL, system, user, maxTokens: MAX_TOKENS }, { signal });
    if (!repair.ok) cost += lost(repair.error);
    if (!repair.ok) return done({ ok: false as const, error: repair.error.code });
    cost += repair.value.cost ?? COPY_ESTIMATE_USD;
    pkg = parseCopy(repair.value.text, source.goal);
  }
  await settleCost(ledger, cost);
  return pkg ? { ok: true, ...enforceLimits(pkg, source.goal), model: TEXT_MODEL, cost } : { ok: false, error: "generation_invalid" };
}

/** Every text of a version as Markdown (FR-007). */
export async function exportMarkdown(versionId: string): Promise<string | null> {
  if (!isId(versionId)) return null;
  const [row] = await db
    .select({ name: adBrief.name, n: adCopyVersion.n, pkg: adCopyVersion.content, flags: adCopyVersion.flags })
    .from(adCopyVersion)
    .innerJoin(adBrief, eq(adBrief.id, adCopyVersion.briefId))
    .where(eq(adCopyVersion.id, versionId));
  if (!row) return null;
  const { pkg, flags } = row;
  const out = [`# ${row.name} — version ${row.n}`, ""];
  if (pkg.analysis) out.push("## Analysis", `- Callout: ${pkg.analysis.callout}`, `- Angle: ${pkg.analysis.angle}`, `- Why it works: ${pkg.analysis.whyItWorks}`, "");
  out.push("## Hooks", ...pkg.hooks.map((h, i) => `${i + 1}. [${h.type} · ${h.bucket}] ${h.text}`), "");
  pkg.ads.forEach((a, i) => {
    out.push(`## Ad ${i + 1}: ${a.angle}`, `**Hook:** ${a.hook}`, "", "**Primary text:**", "", a.primaryText, "");
    out.push(`**Headline:** ${a.headline}`, `**Description:** ${a.description}`, `**CTA:** ${a.cta}`, "");
    out.push(`**Image concept:** ${a.image.concept}`, `**On-image text:** ${a.image.onImageText}`, `**Style:** ${a.image.style}`, "");
    if (a.compliance.length) out.push("**Compliance:**", ...a.compliance.map((c) => `- [${c.severity}] ${c.issue} — ${c.fix}`), "");
  });
  const f = pkg.form;
  if (f) {
    out.push("## Instant Form", `**Type:** ${f.type} — ${f.reason}`, `**Intro:** ${f.intro.headline} — ${f.intro.text}`, `**Prefill:** ${f.prefill.join(", ")}`, "");
    if (f.questions.length) {
      out.push("**Questions:**");
      f.questions.forEach((q, i) => {
        const details = [q.kind, q.qualifying ? "qualifying" : null, q.options.length ? `options: ${q.options.join(" / ")}` : null, q.condition ? `condition: ${q.condition}` : null].filter(Boolean);
        out.push(`${i + 1}. ${q.text} (${details.join("; ")})`);
      });
      out.push("");
    }
    if (f.privacyNote) out.push(`**Privacy:** ${f.privacyNote}`);
    out.push(`**Thank-you screen:** ${f.thankYou.headline} — ${f.thankYou.text} — CTA: ${f.thankYou.cta}`, "");
  }
  if (flags.length) out.push("## Flags", ...flags.map((fl) => `- ${fl.ad === null ? "Form" : `Ad ${fl.ad + 1}`} · ${fl.field}: ${fl.message}`), "");
  return out.join("\n");
}

// ---- Images

export type BriefDetail = NonNullable<Awaited<ReturnType<typeof getBrief>>>;
export type BriefImage = BriefDetail["images"][number];

export type ImageDeps = { start?: typeof runware.startImage; result?: typeof runware.imageResult; download?: typeof runware.downloadImage };

type PlacedImage = Pick<typeof adImage.$inferSelect, "id" | "taskUuid" | "model" | "prompt" | "width" | "height">;
/** The row of a picture to be drawn for a text (`ad`: its idea), before anything is sent. */
export async function placeImage(on: Tx | typeof db, { ad, model, format, ...place }: { briefId: string; copyVersionId: string; adIndex: number; ad: CopyPackage["ads"][number]; model: (typeof IMAGE_MODELS)[number]; format: Format; taskUuid: string; createdById: string }): Promise<PlacedImage> {
  const values = { ...place, model: model.id, format, ...FORMATS[format], prompt: imagePrompt(ad, format) };
  const [{ id }] = await on.insert(adImage).values({ ...values, cost: usd(model.priceUsd), checkedAt: new Date(Date.now() + SENDING_MS) }).returning({ id: adImage.id });
  return { id, ...values };
}

/** Sends a placed picture to Runware (async); why not when Runware refused it, which costs nothing. */
export async function sendImage(key: string, { id, taskUuid, model, prompt, width, height }: PlacedImage, references: string[], { start = runware.startImage }: ImageDeps = {}): Promise<string | null> {
  const started = await start(key, { taskUUID: taskUuid, model, prompt, width, height, references });
  // Sent, or nobody knows: from now on it is asked for, and what it cost is counted either way.
  if (started.ok || !(started.error.free || started.error.code === "runware_content_refused")) {
    await db.update(adImage).set({ checkedAt: null }).where(eq(adImage.id, id));
    return null;
  }
  const { code } = started.error;
  await db.update(adImage).set({ status: code === "runware_content_refused" ? "refused" : "failed", error: code, cost: "0", doneAt: new Date() }).where(eq(adImage.id, id));
  await settleCost({ taskUuid }, 0);
  return code;
}

/** Queues `count` images of one ad at Runware (async); each row holds its own taskUUID before the task is sent. */
export async function startImages(versionId: string, adIndex: number, modelId: string, format: Format, count: number, memberId: string, deps: ImageDeps = {}, /** Their ids at Runware, one per picture: each is paid once. */ tasks?: string[]): Promise<Result<{ imageIds: string[] }>> {
  const model = IMAGE_MODELS.find((m) => m.id === modelId);
  if (!isId(versionId) || !model || !Object.hasOwn(FORMATS, format) || !Number.isInteger(count) || count < 1 || count > 4 || !Number.isInteger(adIndex) || adIndex < 0) return invalid;
  const setting = await runwareSetting();
  if (!setting) return { ok: false, error: "runware_not_configured" };
  const [version] = await db.select({ briefId: adCopyVersion.briefId, content: adCopyVersion.content }).from(adCopyVersion).where(eq(adCopyVersion.id, versionId));
  if (!version) return notFound;
  const adCopy = version.content.ads[adIndex];
  if (!adCopy) return invalid;
  const taskUuids = tasks ?? Array.from({ length: count }, () => randomUUID());
  const reserved = await reserve("image", taskUuids.map((taskUuid) => ({ taskUuid, estimate: model.priceUsd })), setting.budgetUsd, memberId);
  if (!reserved.ok) return reserved;

  const image = (await referenceFor(version.briefId))?.image;
  const references = image && model.maxRefs > 0 ? [image] : [];
  const imageIds: string[] = [];
  const failures: string[] = [];
  for (const taskUuid of taskUuids) {
    const placed = await placeImage(db, { briefId: version.briefId, copyVersionId: versionId, adIndex, ad: adCopy, model, format, taskUuid, createdById: memberId });
    imageIds.push(placed.id);
    const failed = await sendImage(setting.key, placed, references, deps);
    if (failed) failures.push(failed);
  }
  return failures.length === count ? { ok: false, error: failures[0] } : { ok: true, imageIds };
}

type ImageState = { status: (typeof adImage.$inferSelect)["status"]; error: string | null };

/**
 * Checks a pending image at Runware (at most every 3 s per image, claimed by `checked_at`): a finished image is
 * downloaded and stored; refusals are not charged; retryable errors stay pending up to 10 minutes, then fail.
 */
export async function refreshImage(imageId: string, deps: ImageDeps = {}): Promise<ImageState | null> {
  if (!isId(imageId)) return null;
  const now = new Date();
  const [claimed] = await db
    .update(adImage)
    .set({ checkedAt: now })
    .where(and(eq(adImage.id, imageId), eq(adImage.status, "pending"), or(isNull(adImage.checkedAt), lt(adImage.checkedAt, new Date(now.getTime() - CHECK_EVERY_MS)))))
    .returning({ taskUuid: adImage.taskUuid, createdAt: adImage.createdAt, cost: adImage.cost });
  if (!claimed) {
    const [row] = await db.select({ status: adImage.status, error: adImage.error }).from(adImage).where(eq(adImage.id, imageId));
    return row ?? null;
  }
  const expired = now.getTime() - claimed.createdAt.getTime() >= RETRY_WINDOW_MS;
  const settle = async (values: Partial<typeof adImage.$inferInsert> & ImageState): Promise<ImageState> => {
    const [mine] = await db
      .update(adImage)
      .set({ ...values, ...(values.status !== "pending" && { doneAt: new Date() }) })
      .where(and(eq(adImage.id, imageId), eq(adImage.status, "pending")))
      .returning({ id: adImage.id });
    // Closed by another check meanwhile: that one also settled the cost.
    if (mine && values.cost !== undefined && values.status !== "pending") await settleCost({ taskUuid: claimed.taskUuid }, Number(values.cost));
    return { status: values.status, error: values.error };
  };
  // Free only when Runware said so; else the estimate, or the cost already read, stays in the ledger.
  const fail = ({ code: error, retryable, free }: runware.RunwareError, cost?: string) =>
    (free || error === "runware_content_refused") && !retryable ? settle({ status: error === "runware_content_refused" ? "refused" : "failed", error, cost: "0" })
    : retryable && !expired ? settle({ status: "pending", error })
    : settle({ status: "failed", error, ...(cost !== undefined && { cost }) });

  const setting = await runwareSetting();
  if (!setting) return fail({ code: "runware_not_configured", retryable: true });
  const result = await (deps.result ?? runware.imageResult)(setting.key, claimed.taskUuid);
  if (!result.ok) return fail(result.error);
  if (!result.value) return expired ? fail({ code: "runware_timeout", retryable: false }) : { status: "pending", error: null };
  const cost = usd(result.value.cost ?? Number(claimed.cost));
  const file = await (deps.download ?? runware.downloadImage)(result.value.url);
  if (!file.ok) return fail(file.error, cost);
  try {
    return await settle({ status: "done", error: null, image: file.value.bytes, imageType: file.value.type, seed: result.value.seed, cost });
  } catch (error) {
    // Something in it the table refuses: tried again until its time is up, then closed, so it is not asked for for ever.
    console.error(`image ${imageId} not stored (${error instanceof Error ? error.name : "error"})`);
    return fail({ code: "runware_invalid_response", retryable: true }, cost);
  }
}

/** A finished image's bytes and type. */
export async function imageFile(imageId: string): Promise<{ bytes: Buffer; type: string } | null> {
  if (!isId(imageId)) return null;
  const [row] = await db.select({ bytes: adImage.image, type: adImage.imageType }).from(adImage).where(and(eq(adImage.id, imageId), eq(adImage.status, "done")));
  return row?.bytes && row.type ? { bytes: row.bytes, type: row.type } : null;
}

// ---- Own photos (feature 022)

export const photoPlace = pickShape.strict();

/**
 * A member's own photo, kept like a generated image and without its metadata; the bytes decide its type. `place`: the ad
 * of a version it belongs to; without one it is for an ad that already runs.
 */
export async function storePhoto(memberId: string, upload: Buffer, place: z.infer<typeof photoPlace> | null): Promise<Result<{ id: string }>> {
  if (upload.length > MAX_PHOTO) return { ok: false, error: "photo_too_large" };
  const type = sniffImage(upload);
  if (type !== "image/png" && type !== "image/jpeg") return { ok: false, error: "photo_invalid" };
  const image = withoutMetadata(upload, type);
  const size = image && imageSize(image, type);
  if (!size) return { ok: false, error: "photo_invalid" };
  if (Math.min(size.width, size.height) < MIN_PHOTO_SIDE) return { ok: false, error: "photo_too_small" };
  if (Math.max(size.width, size.height) > MAX_PHOTO_SIDE || size.width * size.height > MAX_PHOTO_PIXELS) return { ok: false, error: "photo_too_large" };
  const [version] = place ? await db.select({ briefId: adCopyVersion.briefId, content: adCopyVersion.content }).from(adCopyVersion).where(eq(adCopyVersion.id, place.versionId)) : [];
  if (place && !version?.content.ads[place.adIndex]) return notFound;
  const [row] = await db
    .insert(adImage)
    .values({
      ...(place && { briefId: version.briefId, copyVersionId: place.versionId, adIndex: place.adIndex }),
      ...size,
      model: UPLOAD,
      format: UPLOAD,
      prompt: "",
      taskUuid: randomUUID(),
      status: "done",
      image,
      imageType: type,
      createdById: memberId,
      doneAt: new Date(),
    })
    .returning({ id: adImage.id });
  return { ok: true, id: row.id };
}

/** Worker (daily): deletes photos for running ads that no change or publish used within 7 days; one of a brief goes with it. Returns how many. */
export async function deleteUnusedPhotos(now = new Date()): Promise<number> {
  const week = new Date(now.getTime() - 7 * 86_400_000);
  const gone = await db
    .delete(adImage)
    .where(
      and(
        eq(adImage.model, UPLOAD),
        isNull(adImage.briefId),
        isNull(adImage.videoId),
        lt(adImage.createdAt, week),
        sql`not exists (select 1 from ad_change c where c.field in ('edit', 'create') and position("ad_image"."id"::text in c.after) > 0)`,
        sql`not exists (select 1 from ad_publish p where p.plan->>'imageId' = "ad_image"."id"::text)`,
      ),
    )
    .returning({ id: adImage.id });
  return gone.length;
}

/** The team's latest finished pictures, generated and own, for an ad that already runs. */
export async function recentPictures(limit = 24): Promise<{ id: string }[]> {
  return db.select({ id: adImage.id }).from(adImage).where(and(eq(adImage.status, "done"), isNull(adImage.videoId))).orderBy(desc(adImage.createdAt)).limit(limit);
}

/** The size in bytes of a finished picture; null when there is none. */
export async function pictureBytes(imageId: string): Promise<number | null> {
  const [row] = await db.select({ bytes: sql<number | null>`length(${adImage.image})` }).from(adImage).where(and(eq(adImage.id, imageId), eq(adImage.status, "done")));
  return row?.bytes ?? null;
}

/** Worker (every minute): checks every pending image once; returns how many finished. */
export async function pollPendingImages(deps: ImageDeps = {}, signal?: AbortSignal): Promise<number> {
  const pending = await db.select({ id: adImage.id }).from(adImage).where(eq(adImage.status, "pending")).orderBy(adImage.createdAt).limit(100);
  let finished = 0;
  await eachAlone("generator: an image", pending, async ({ id }) => ((await refreshImage(id, deps))?.status !== "pending" ? finished++ : 0), signal);
  return finished;
}

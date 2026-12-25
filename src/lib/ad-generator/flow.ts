import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { ad, adAccount, adBrief, adCopyVersion, adImage, adMedia, adPublish, adset, adVideo, adWriting, campaign } from "@/db/schema";
import { liveSetup } from "@/lib/ad-changes";
import { fittingCta, type Goal, GOALS, OBJECTIVES } from "@/lib/ad-goals";
import { chatAppOf, type JoinedAdset, joinedPart } from "@/lib/ad-join";
import type { PreviewFormat } from "@/lib/ad-preview";
import { mediaFor } from "@/lib/ad-previews";
import { joinableAdset, type JoinableCampaign, type PageTarget, previewPublish, publishAccounts, type PublishAccount, publishPreview, publishTargets, type RunOptions, startPublish } from "@/lib/ad-publish";
import { CHAT_APPS, type ChatApp, completeFor, nextDay, type Place, placeInput, proposalOf, type PublishInput, publishInput, type PublishPlan, SALE_EVENTS } from "@/lib/ad-publish-plan";
import type { AdPixel } from "@/lib/ads-types";
import { aiTextStatus } from "@/lib/ai-text";
import { db } from "@/lib/db";
import { imageSize } from "@/lib/image-metadata";
import { FORM_LIMITS } from "@/lib/lead-form";
import { pageDefaults } from "@/lib/lead-forms";
import { suggestedBudget, type Suggestion } from "@/lib/manager/builder";
import { latestAudit, type SavedOffer } from "@/lib/manager/offer";
import { briefFromOffer } from "@/lib/manager/offer-rules";
import type { Result, Tx } from "@/lib/team";
import { FORMATS, type Format, IMAGE_MODELS, MAX_PHOTO, MIN_PHOTO_SIDE } from "./constants";
import { cut, enforceLimits } from "./enforce";
import { type Brief, briefSchema, type CopyPackage, type FormProposal } from "./schema";
import { flowOf, getBrief, insertVersion, keepFlow, startImages, storePhoto, winnerAds } from "./service";
import { addressesOf, type AdText, adText, CHAT_WORDS, CTA_CODES, type Flow, freeName, joinOf, outcomeOf, type Picked, pickShape, reachedStep, siteOf, type Step, typedText } from "./steps";
import { campaignOf, type Target, targetFor } from "./target";

// Feature 024: a new ad in five steps on top of the generator (006) and the publish (015). Every step keeps its choice in
// `ad_brief.flow`; what is published is put together here from what is kept, never from what a browser sends.

const invalid = { ok: false, error: "invalid" } as const;
const notFound = { ok: false, error: "not_found" } as const;
const isId = (id: unknown): id is string => z.uuid().safeParse(id).success;

// ---- The list

export type AdRow = { id: string; name: string; offer: string; updatedAt: Date; step: Step; publish: { id: string; state: "running" | "created" | "failed" } | null };

/** Every ad of the team, last worked on first, with the step it is at and what came out of it. */
export async function listAds(): Promise<AdRow[]> {
  const rows = await db
    .select({ id: adBrief.id, name: adBrief.name, offer: sql<string>`${adBrief.brief}->>'offer'`, flow: adBrief.flow, updatedAt: adBrief.updatedAt })
    .from(adBrief)
    .orderBy(desc(adBrief.updatedAt));
  const publishes = await db
    .selectDistinctOn([adPublish.briefId], { id: adPublish.id, briefId: adPublish.briefId, state: adPublish.state, createdAt: adPublish.createdAt })
    .from(adPublish)
    .orderBy(adPublish.briefId, desc(adPublish.createdAt));
  const last = new Map(publishes.map((p) => [p.briefId, p]));
  return Promise.all(
    rows.map(async ({ flow, ...row }) => ({ ...row, step: reachedStep(await flowOf({ id: row.id, flow })), publish: outcomeOf(last.get(row.id), row.updatedAt) })),
  );
}

// ---- Step 1: what is advertised

type AccountChoice = PublishAccount & { language: Brief["language"]; goal: Goal };

/** The accounts an ad can be made on with the language of their ads and the goal of their last campaign, and the one the member (else the team) used last. */
export async function accountChoices(memberId: string, locale: Brief["language"]): Promise<{ accounts: AccountChoice[]; usual: string | null }> {
  const [accounts, { rows: newest }, { rows }] = await Promise.all([
    publishAccounts(),
    // An engagement campaign may be about likes: one whose ads open a chat is for messages.
    db.execute<{ account_id: string; objective: string; chats: boolean }>(sql`
      select distinct on (c.ad_account_id) c.ad_account_id account_id, upper(c.objective) objective,
        exists (select 1 from ad where ad.campaign_id = c.id and ad.creative->>'cta' in (${sql.join(Object.values(CHAT_APPS).map(({ cta }) => sql`${cta}`), sql`, `)})) chats
      from campaign c where c.objective is not null and coalesce(c.status, '') <> 'deleted'
      order by c.ad_account_id, length(c.id) desc, c.id desc`),
    db.execute<{ account_id: string; language: string }>(sql`
      select account_id, language from (
        select coalesce(b.flow->>'accountId', p.ad_account_id) account_id, b.brief->>'language' language, b.updated_by_id = ${memberId} mine, b.updated_at
        from ad_brief b left join ad_publish p on p.brief_id = b.id
      ) x where account_id is not null order by mine desc nulls last, updated_at desc`),
  ]);
  const used = rows.filter((r) => accounts.some((a) => a.id === r.account_id));
  return {
    accounts: accounts.map((a) => {
      const language = used.find((r) => r.account_id === a.id)?.language;
      const last = newest.find((c) => c.account_id === a.id);
      const goal = GOALS.find((g) => last && OBJECTIVES[g].includes(last.objective) && (g !== "messages" || last.chats)) ?? "leads";
      return { ...a, language: language === "pl" || language === "en" ? language : locale, goal };
    }),
    usual: used[0]?.account_id ?? accounts[0]?.id ?? null,
  };
}

/**
 * The account an ad starts on: the one the address or the ad itself names, else the usual one. A named one that takes no
 * ads now is never replaced on the quiet: its name comes back in `unavailable`, and the member chooses.
 */
export async function startAccount(wanted: string | null | undefined, { accounts, usual }: { accounts: AccountChoice[]; usual: string | null }): Promise<{ accountId: string | null; unavailable: string | null }> {
  if (!wanted || accounts.some((a) => a.id === wanted)) return { accountId: wanted || usual, unavailable: null };
  const [named] = await db.select({ name: adAccount.name }).from(adAccount).where(eq(adAccount.id, wanted));
  if (!named) return { accountId: usual, unavailable: null };
  // With nothing to choose from, the ad waits for its own account.
  return { accountId: accounts.length ? null : wanted, unavailable: named.name };
}

const REFUSALS = ["adset_gone", "target_goal", "adset_dynamic", "adset_ended", "adset_other_destination"];
/** What an ad must fit that a member asked for: an ad set is also read live, so nobody writes texts for one that takes no more ads. */
export async function askedTarget(accountId: string, asked: { campaign: string; adset: string }): Promise<Result<Target> | null> {
  if (!asked.campaign && !asked.adset) return null;
  const campaignId = asked.campaign || (await campaignOf(accountId, asked.adset));
  if (!campaignId) return { ok: false, error: "target_gone" };
  const target = await targetFor(accountId, { campaignId, adsetId: asked.adset || null });
  if (!target.ok || !target.join.adsetId) return target;
  const live = await joinableAdset({ accountId, campaignId, goal: target.goal }, target.join.adsetId);
  // A read that failed says nothing about the ad set: the fourth step reads it again.
  return !live.ok && REFUSALS.includes(live.error) ? live : target;
}

/** Ads to start from: the best ones of the last 90 days, then the team's newest others. */
export async function startingAds(limit = 200): Promise<{ id: string; name: string; account: string | null; winner: boolean }[]> {
  const [winners, others] = await Promise.all([
    winnerAds(),
    db
      .select({ id: ad.id, name: ad.name, account: adAccount.name })
      .from(ad)
      .innerJoin(adAccount, eq(adAccount.id, ad.adAccountId))
      .where(and(eq(adAccount.tracked, true), sql`coalesce(${ad.ownStatus}, '') not in ('archived', 'deleted')`))
      .orderBy(sql`length(${ad.id}) desc, ${ad.id} desc`)
      .limit(limit),
  ]);
  const best = new Set(winners.map((w) => w.adId));
  return [...winners.map((w) => ({ id: w.adId, name: w.name, account: w.adAccountName, winner: true })), ...others.filter((o) => !best.has(o.id)).map((o) => ({ ...o, name: o.name ?? o.id, winner: false }))];
}

/** A saved offer as the first step: its audit names an offer without a name and gives the first hint for the texts. */
export async function fromOffer({ id, adAccountId, offer }: SavedOffer): Promise<{ brief: Brief; hint: string }> {
  const audit = await latestAudit(adAccountId);
  const brief = briefFromOffer(offer);
  if (audit?.offerId !== id) return { brief, hint: "" };
  return { brief: { ...brief, offerName: brief.offerName || audit.result.magicName }, hint: cut(audit.result.callouts.join("\n"), 500) };
}

// ---- Step 2: the text

/** Whether texts can be written, and by whom: Runware sees the reference picture too, OpenRouter (when the team chose it for texts) only words. */
export async function textWriter(): Promise<"runware" | "openrouter" | null> {
  const { available, setting } = await aiTextStatus();
  if (available.includes("runware")) return "runware";
  return setting.provider === "openrouter" && available.includes("openrouter") ? "openrouter" : null;
}

/** The package around a text a member wrote alone: for leads a simple form, and the offer as what a picture should show. */
function ownPackage(text: AdText, brief: Brief, goal: Goal): CopyPackage {
  return {
    analysis: null,
    hooks: [],
    ads: [{ ...text, angle: "", hook: "", image: { concept: `A photo that shows this offer: ${cut(brief.offer, 500)}`, onImageText: "", style: "" }, compliance: [] }],
    form: goal === "leads" ? proposalOf({ form: null }, text, brief.language) : null,
  };
}

const versionIn = async (id: string, versionId: string, on: Tx | typeof db = db) =>
  (await on.select({ pkg: adCopyVersion.content, model: adCopyVersion.model, edited: adCopyVersion.edited, createdById: adCopyVersion.createdById, createdAt: adCopyVersion.createdAt }).from(adCopyVersion).where(and(eq(adCopyVersion.id, versionId), eq(adCopyVersion.briefId, id))))[0];

/** A version with one thing of an existing one changed: versions never change, a correction is a new one. */
export async function corrected(id: string, memberId: string | null, from: { pkg: CopyPackage; model: string }, change: Partial<CopyPackage>, goal: Goal, on: Tx | typeof db = db): Promise<string | null> {
  const { pkg, flags } = enforceLimits({ ...from.pkg, ...change }, goal);
  return insertVersion(id, { content: pkg, flags, edited: true, model: from.model, cost: 0, createdById: memberId }, on);
}
const withAd = (pkg: CopyPackage, index: number, change: Partial<CopyPackage["ads"][number]>) => ({ ads: pkg.ads.map((a, i) => (i === index ? { ...a, ...change } : a)) });

export const textChoice = z.strictObject({
  versionId: z.uuid().nullable(),
  /** The run whose texts have no version (yet): it still writes, or stopped before the whole set. */
  run: z.uuid().nullable().default(null),
  adIndex: z.number().int().min(0).max(4),
  text: typedText,
  /** The picked text, and the words typed into a run's text, as this page knew them; left out, whatever is there gives way. */
  knownPick: pickShape.nullable().optional(),
  knownText: typedText.nullable().optional(),
});
type TextChoice = z.input<typeof textChoice>;

const changedElsewhere = { ok: false, error: "changed_elsewhere" } as const;
const alike = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const wordsOf = ({ primaryText, headline, description, cta }: AdText): AdText => ({ primaryText, headline, description, cta });
/** Corrections typed in one go are one version of the history, not one for every pause. */
const ONE_GO_MS = 10 * 60_000;

type Row = { id: string; brief: unknown; flow: Partial<Flow> | null };
/** An ad with its lock, for a change of its text. */
async function lockedAd(tx: Tx, id: string): Promise<{ row: Row; flow: Flow } | null> {
  const [row] = isId(id) ? await tx.select({ id: adBrief.id, brief: adBrief.brief, flow: adBrief.flow }).from(adBrief).where(eq(adBrief.id, id)).for("update") : [];
  return row ? { row, flow: await flowOf(row, tx) } : null;
}
const runOf = async (tx: Tx, id: string, run: string) => (await tx.select().from(adWriting).where(and(eq(adWriting.id, run), eq(adWriting.briefId, id), eq(adWriting.kind, "texts"))))[0];

/**
 * The text a member picked, with their corrections; without a version, a text of their own, or one that was finished by a
 * run that stopped before the whole set. Another text needs its picture chosen again; the picture of the one before comes
 * back with it.
 */
export async function chooseText(id: string, memberId: string, choice: TextChoice): Promise<Result<{ pick: Picked }>> {
  const words = adText.safeParse(choice.text);
  if (!words.success) return invalid;
  return db.transaction(async (tx) => {
    const locked = await lockedAd(tx, id);
    if (!locked) return notFound;
    const { row, flow } = locked;
    const { goal } = flow;
    const { adIndex } = choice;
    const keep = async (pick: Picked, change: Partial<Flow>): Promise<Result<{ pick: Picked }>> => {
      const kept = await keepFlow(id, { ...change, pick }, memberId, tx);
      // The member went on: what a stopped run left behind has served.
      await tx.update(adWriting).set({ versionId: pick.versionId }).where(and(eq(adWriting.briefId, id), eq(adWriting.kind, "texts"), inArray(adWriting.state, ["failed", "cancelled"]), isNull(adWriting.versionId)));
      return kept.ok ? { ok: true, pick } : kept;
    };
    const none = { imageId: null, videoId: null, before: null, draft: null } as const;
    const run = choice.run ? await runOf(tx, id, choice.run) : null;
    if (choice.run && !run) return notFound;
    // The whole set came meanwhile: the words go on top of what was made of them.
    const versionId = run?.versionId ? (flow.pick?.versionId ?? run.versionId) : choice.versionId;
    if (run && !run.versionId) {
      // Only finished texts count, and only once nothing more is coming.
      const finished = run.state === "failed" || run.state === "cancelled" ? (run.parts.ads ?? []).flatMap(({ ad }, i) => (ad ? [{ ad, i }] : [])) : [];
      const at = finished.findIndex(({ i }) => i === adIndex);
      if (at < 0) return invalid;
      const typed = flow.draft?.run === run.id ? flow.draft.texts : {};
      const ads = finished.map(({ ad, i }) => ({ ...ad, ...(i === adIndex ? words.data : adText.safeParse(typed[i]).data) }));
      const { language } = briefSchema.parse(row.brief);
      const { pkg, flags } = enforceLimits({ analysis: null, hooks: [], ads, form: goal === "leads" ? proposalOf({ form: null }, words.data, language) : null }, goal);
      const made = await insertVersion(id, { content: pkg, flags, edited: true, model: "unfinished", cost: 0, createdById: memberId }, tx);
      if (!made) return notFound;
      return keep({ versionId: made, adIndex: at }, { ...none, textsFor: run.source });
    }
    if (versionId === null) {
      const { pkg, flags } = enforceLimits(ownPackage(words.data, briefSchema.parse(row.brief), goal), goal);
      const own = await insertVersion(id, { content: pkg, flags, edited: true, model: "own", cost: 0, createdById: memberId }, tx);
      return own ? keep({ versionId: own, adIndex: 0 }, { ...none, textsFor: null }) : notFound;
    }
    // Texts written for another goal may have a button this one does not take.
    const wanted = { ...words.data, cta: fittingCta(goal, words.data.cta) };
    if (!run && choice.knownPick !== undefined && !alike(choice.knownPick, flow.pick)) {
      // Saved already, and only the answer was lost: not a change of somebody else's.
      const now = flow.pick?.adIndex === adIndex ? (await versionIn(id, flow.pick.versionId, tx))?.pkg.ads[adIndex] : undefined;
      return flow.pick && now && alike(wordsOf(now), wordsOf(wanted)) ? { ok: true, pick: flow.pick } : changedElsewhere;
    }
    const version = await versionIn(id, versionId, tx);
    const chosen = version?.pkg.ads[adIndex];
    if (!chosen) return notFound;
    const same = flow.pick?.versionId === versionId && flow.pick.adIndex === adIndex;
    let kept: string | null = versionId;
    if (!alike(wordsOf(chosen), wordsOf(wanted))) {
      if (same && version.edited && version.createdById === memberId && version.createdAt.getTime() > Date.now() - ONE_GO_MS) await dropUnused(tx, versionId);
      kept = await corrected(id, memberId, version, withAd(version.pkg, adIndex, wanted), goal, tx);
    }
    if (!kept) return notFound;
    const pick = { versionId: kept, adIndex };
    if (same) return keep(pick, { draft: null });
    const { before } = flow;
    const [picture] = before && alike(before.pick, pick) && before.imageId ? await tx.select({ id: adImage.id }).from(adImage).where(eq(adImage.id, before.imageId)) : [];
    return keep(pick, { draft: null, imageId: picture ? picture.id : null, videoId: picture && before ? before.videoId : null, before: flow.pick && flow.imageId ? { pick: flow.pick, imageId: flow.imageId, videoId: flow.videoId } : before });
  });
}

/** Deletes a version that nothing was made from. */
const dropUnused = (tx: Tx, versionId: string) =>
  tx.delete(adCopyVersion).where(
    and(
      eq(adCopyVersion.id, versionId),
      sql`not exists (select 1 from ad_image i where i.copy_version_id = ${versionId})`,
      sql`not exists (select 1 from ad_publish p where p.copy_version_id = ${versionId})`,
      sql`not exists (select 1 from ad_writing w where w.version_id = ${versionId} and w.state = 'done')`,
    ),
  );

/** Keeps what a member picked and typed so far: in the version there is, or, before there is one, beside the run (`flow.draft`). */
export async function keepText(id: string, memberId: string, choice: TextChoice): Promise<Result<{ pick: Picked | null }>> {
  if (choice.versionId) return chooseText(id, memberId, choice);
  const run = choice.run ?? null;
  const kept = await db.transaction(async (tx): Promise<Result<{ pick: Picked | null; whole: boolean }>> => {
    const locked = await lockedAd(tx, id);
    if (!locked) return notFound;
    const { flow } = locked;
    const { adIndex, text, knownText } = choice;
    if (run) {
      const found = await runOf(tx, id, run);
      if (!found) return notFound;
      if (found.versionId) return { ok: true, pick: null, whole: true };
      if (!found.parts.ads?.[adIndex]?.ad) return invalid;
    }
    const texts = flow.draft?.run === run ? flow.draft.texts : {};
    const now = texts[adIndex] ? wordsOf(texts[adIndex]) : null;
    if (knownText !== undefined && !alike(now, knownText && wordsOf(knownText)) && !alike(now, wordsOf(text))) return changedElsewhere;
    const saved = await keepFlow(id, { draft: { run, adIndex, texts: { ...texts, [adIndex]: text } } }, memberId, tx);
    return saved.ok ? { ok: true, pick: flow.pick, whole: false } : saved;
  });
  if (!kept.ok) return kept;
  return kept.whole ? chooseText(id, memberId, choice) : { ok: true, pick: kept.pick };
}

// ---- Step 3: the picture

export const pictureOrder = z.strictObject({
  modelId: z.enum(IMAGE_MODELS.map((m) => m.id) as [string, ...string[]]),
  format: z.enum(Object.keys(FORMATS) as [Format, ...Format[]]),
  count: z.number().int().min(1).max(4),
  /** What the picture shows and the words on it, as the member left them. */
  concept: z.string().trim().min(1).max(1200),
  onImageText: z.string().trim().max(120),
});

/** Orders pictures for the picked text; another idea for them is kept as a correction of the text's version. */
export async function orderPictures(id: string, memberId: string, order: z.infer<typeof pictureOrder>, deps: Parameters<typeof startImages>[6] = {}): Promise<Result<{ imageIds: string[] }>> {
  const picked = await pickedText(id);
  if (!picked) return notFound;
  const { pick, version, goal } = picked;
  const { image } = version.pkg.ads[pick.adIndex];
  let { versionId } = pick;
  if (order.concept !== image.concept || order.onImageText !== image.onImageText) {
    const made = await corrected(id, memberId, version, withAd(version.pkg, pick.adIndex, { image: { ...image, concept: order.concept, onImageText: order.onImageText } }), goal);
    if (!made) return notFound;
    versionId = made;
    await keepFlow(id, { pick: { ...pick, versionId } }, memberId);
  }
  return startImages(versionId, pick.adIndex, order.modelId, order.format as Format, order.count, memberId, deps);
}

/** The text an ad goes on with, its version, and the ad's goal and language. */
async function pickedText(id: string) {
  const [row] = isId(id) ? await db.select({ id: adBrief.id, flow: adBrief.flow, language: sql<Brief["language"]>`${adBrief.brief}->>'language'` }).from(adBrief).where(eq(adBrief.id, id)) : [];
  if (!row) return null;
  const { pick, goal, join } = await flowOf(row);
  const version = pick && (await versionIn(id, pick.versionId));
  return pick && version?.pkg.ads[pick.adIndex] ? { pick, version, goal, join, language: row.language } : null;
}

/** The picture an ad goes on with: any finished one of its own. */
export async function choosePicture(id: string, memberId: string, imageId: string): Promise<Result> {
  if (!isId(id) || !isId(imageId)) return invalid;
  const [found] = await db.select({ id: adImage.id }).from(adImage).where(and(eq(adImage.id, imageId), eq(adImage.briefId, id), eq(adImage.status, "done")));
  return found ? keepFlow(id, { imageId, videoId: null }, memberId) : notFound;
}

/** The video an ad goes on with: any finished one of its own, its poster standing where a picture would. */
export async function chooseVideo(id: string, memberId: string, videoId: string): Promise<Result> {
  if (!isId(id) || !isId(videoId)) return invalid;
  const [cover] = await db.select({ id: adImage.id }).from(adImage).innerJoin(adVideo, eq(adVideo.id, adImage.videoId)).where(and(eq(adVideo.id, videoId), eq(adVideo.briefId, id), eq(adVideo.status, "ready")));
  return cover ? keepFlow(id, { imageId: cover.id, videoId }, memberId) : notFound;
}

const PICTURE_ADS = 6;
/** Best ads whose stored picture can go into another ad: large enough, and of a type Meta takes. The ad started from comes first. */
export async function adPictures(referenceAdId: string | null): Promise<{ id: string; name: string }[]> {
  const winners = await winnerAds();
  const ids = [...new Set([...(referenceAdId ? [referenceAdId] : []), ...winners.map((w) => w.adId)])];
  if (!ids.length) return [];
  const rows = await db
    // The size stands in the first bytes; reading whole pictures here would cost megabytes.
    .select({ id: adMedia.adId, name: ad.name, type: adMedia.type, head: sql<Buffer>`substring(${adMedia.bytes} from 1 for 65536)`, format: sql<string | null>`${ad.creative}->>'format'` })
    .from(adMedia)
    .innerJoin(ad, eq(ad.id, adMedia.adId))
    .innerJoin(adAccount, eq(adAccount.id, ad.adAccountId))
    .where(and(inArray(adMedia.adId, ids), eq(adMedia.position, 0), inArray(adMedia.type, ["image/png", "image/jpeg"]), sql`length(${adMedia.bytes}) between 100 and ${MAX_PHOTO}`));
  return rows
    .filter((r) => {
      const size = r.format === "video" ? null : imageSize(r.head, r.type as "image/png" | "image/jpeg");
      return size && Math.min(size.width, size.height) >= MIN_PHOTO_SIDE;
    })
    .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
    .slice(0, PICTURE_ADS)
    .map(({ id, name }) => ({ id, name: name ?? id }));
}

/** Copies the picture of one of the team's ads to this one, as if the member had uploaded it. */
export async function takeAdPicture(id: string, memberId: string, adId: string): Promise<Result<{ id: string }>> {
  const picked = await pickedText(id);
  const file = picked && (await mediaFor(adId, 0));
  return file ? storePhoto(memberId, file.bytes, picked.pick) : notFound;
}

// ---- Step 4: where and for how much

export type PlaceStart = {
  goal: Goal;
  account: PublishAccount;
  pages: PageTarget[];
  campaigns: JoinableCampaign[];
  /** The existing ad set the draft puts the ad in, as Meta has it now. */
  joined: Joinable | null;
  /** Why the campaign or ad set the ad was meant for cannot take it: said, never replaced on the quiet. */
  refused: string | null;
  /** What an ad for sales can count them by. */
  pixels: AdPixel[];
  /** The step's fields as they start; what nobody knows yet is an empty text. */
  draft: Place;
  suggestion: Suggestion | null;
  language: Brief["language"];
  proposal: FormProposal;
  /** The words of the new form as they start: the AI may write longer headlines than Meta takes. */
  words: FormWords;
};

/** An existing ad set as the fourth step needs it: what it decides for the ad, and what it is. */
export type Joinable = JoinedAdset & { pageId: string | null; app: ChatApp | null };
/** An ad set of an account an ad for a goal could join, read live. */
export async function readJoin(accountId: string, { campaignId, adsetId, goal }: { campaignId: string; adsetId: string; goal: Goal }): Promise<Result<{ adset: Joinable }>> {
  const live = await joinableAdset({ accountId, campaignId, goal }, adsetId);
  return live.ok ? { ok: true, adset: { ...joinedPart(live.adset), pageId: live.adset.promotes.pageId, app: chatAppOf(live.adset) } } : live;
}

/** A kept place with the texts picked now: other texts may propose fewer questions than were chosen. */
const fitting = (place: Place, { form }: Pick<CopyPackage, "form">): Place => (place.form?.kind === "new" ? { ...place, form: { ...place.form, questions: place.form.questions.filter((i) => form?.questions[i]) } } : place);

/** The Page an account's newest ad runs on, and its newest ad set for the same goal (Meta's ids grow); without one, and not for leads, for any other. */
async function lastUsed(accountId: string, goal: Goal) {
  const same = inArray(campaign.objective, [...OBJECTIVES[goal]]);
  const newest = (id: typeof ad.id | typeof adset.id) => sql`length(${id}) desc, ${id} desc`;
  const [[lastAd], [lastSet]] = await Promise.all([
    db.select({ pageId: sql<string | null>`${ad.creative}->>'pageId'` }).from(ad).where(and(eq(ad.adAccountId, accountId), sql`${ad.creative}->>'pageId' is not null`)).orderBy(newest(ad.id)).limit(1),
    db
      .select({ id: adset.id })
      .from(adset)
      .innerJoin(campaign, eq(campaign.id, adset.campaignId))
      .where(and(eq(adset.adAccountId, accountId), goal === "leads" ? same : undefined, sql`coalesce(${adset.ownStatus}, '') <> 'deleted'`))
      .orderBy(sql`coalesce(${same}, false) desc`, newest(adset.id))
      .limit(1),
  ]);
  return { pageId: lastAd?.pageId ?? null, adsetId: lastSet?.id ?? null };
}

const clampAge = (age: number | null, none: number) => Math.min(65, Math.max(18, age ?? none));

/**
 * What the step opens with for the ad's goal, read live: what was kept, else what the account's last campaign and the Page's last form have.
 * An ad from before feature 024 may have no account yet: it gets the one the member used last.
 */
export async function placeStart(memberId: string, id: string): Promise<Result<PlaceStart>> {
  const found = await getBrief(id);
  const { goal = "leads", accountId, place, join, pick, start } = found?.flow ?? {};
  const version = found?.versions.find((v) => v.id === pick?.versionId);
  const text = version?.pkg.ads[pick?.adIndex ?? 0];
  if (!found || !version || !text) return notFound;
  const { language } = found.brief;
  const { accounts, usual } = await accountChoices(memberId, found.brief.language);
  const account = accounts.find((a) => a.id === (accountId ?? usual));
  if (!account) return { ok: false, error: "account_unavailable" };
  const [targets, last, suggestion] = await Promise.all([publishTargets(account.id, goal), lastUsed(account.id, goal), suggestedBudget(account.id, goal)]);
  if (!targets.ok) return targets;
  const { pages, campaigns, pixels } = targets;
  const proposal = proposalOf(version.pkg, text, language);
  const { intro, thankYou } = proposal;
  const words: FormWords = {
    introHeadline: cut(intro.headline, FORM_LIMITS.headline),
    introText: intro.text,
    thanksHeadline: cut(thankYou.headline, FORM_LIMITS.headline),
    thanksText: thankYou.text,
    thanksButton: cut(thankYou.cta, FORM_LIMITS.button),
  };
  const wanted = found.flow && joinOf({ place: place ?? null, join: join ?? null });
  const wantedCampaign = wanted && campaigns.find((c) => c.id === wanted.campaignId);
  const read = wanted?.adsetId && wantedCampaign ? await readJoin(account.id, { campaignId: wanted.campaignId, adsetId: wanted.adsetId, goal }) : null;
  const joined = read?.ok ? read.adset : null;
  const own = joined?.pageId ? pages.find((p) => p.id === joined.pageId) : undefined;
  const refused = wanted && !wantedCampaign ? "target_gone" : read && !read.ok ? read.error : joined?.pageId && !own ? "adset_other_page" : null;
  const common = { joined: refused ? null : joined, refused, goal, account, pages, campaigns, pixels, suggestion, language, proposal, words };
  const suggested = suggestion ? String(suggestion.amount) : "";
  const kept = place && pages.find((p) => p.id === place.pageId);
  const page = kept ?? own ?? pages.find((p) => p.id === last.pageId) ?? pages[0];
  /** What only the ad's goal asks for, as it starts, with the addresses known for the Page: the form, the site (with the pixel) or the chat. */
  const fresh = async (): Promise<Pick<Place, "websiteUrl" | "form" | "pixel" | "chat">> => {
    if (goal === "messages") return { websiteUrl: page ? CHAT_APPS.messenger.link(page.id) : "", chat: { app: "messenger", ...CHAT_WORDS[language] } };
    const known = goal === "leads" ? page?.privacyUrl : page?.websiteUrl;
    const newest = !page || known ? null : await pageDefaults(page.id);
    const { websiteUrl, privacyUrl } = page ? addressesOf(page, newest?.ok ? newest : null) : { websiteUrl: "", privacyUrl: "" };
    if (goal === "traffic") return { websiteUrl: siteOf(websiteUrl) };
    if (goal === "sales") return { websiteUrl: siteOf(websiteUrl), pixel: pixels[0] && { id: pixels[0].id, event: SALE_EVENTS[0] } };
    const name = freeName(`${found.name} · ${account.today}`.slice(0, 190), page?.forms.map((f) => f.name) ?? []);
    return { websiteUrl, form: { kind: "new", name, privacyUrl, questions: proposal.questions.map((_, i) => i).slice(0, 3) } };
  };
  if (kept) {
    // Not known is not gone: the chat a member chose is not swapped for another over a failed read.
    if (place.chat?.app === "whatsapp" && kept.whatsappError) return { ok: false, error: kept.whatsappError };
    const draft = fitting(place, { form: proposal });
    const { form, pixel, chat } = draft;
    // Deleted or archived in Meta since it was chosen: a new one, as if nothing had been.
    if (wanted && !wantedCampaign) Object.assign(draft, { campaign: newCampaign(found.name, account), dailyBudget: place.dailyBudget || suggested });
    if (form?.kind === "existing" && !kept.forms.some((f) => f.id === form.id)) draft.form = (await fresh()).form;
    if (pixel && !pixels.some((p) => p.id === pixel.id)) draft.pixel = (await fresh()).pixel;
    if ((chat?.app === "whatsapp" && !kept.whatsapp) || (chat?.app === "instagram" && !kept.instagram)) draft.chat = { ...chat, app: "messenger" };
    if (place.startDate < account.today) draft.startDate = account.tomorrow;
    return { ok: true, ...common, draft };
  }
  const [setup, part] = await Promise.all([start || !last.adsetId ? null : liveSetup(memberId, "adset", last.adsetId), fresh()]);
  const audience = setup?.targeting;
  const [ageMin, ageMax] = [clampAge(start?.ageMin ?? audience?.ageMin ?? null, 18), clampAge(start?.ageMax ?? audience?.ageMax ?? null, 65)];
  return {
    ok: true,
    ...common,
    draft: {
      pageId: page?.id ?? "",
      pageName: page?.name ?? "",
      instagramId: page?.instagram?.id ?? null,
      campaign: wantedCampaign ? { kind: "existing", id: wantedCampaign.id, ...(wanted?.adsetId && { adsetId: wanted.adsetId }) } : newCampaign(found.name, account),
      dailyBudget: wantedCampaign ? "" : (start?.dailyBudget ?? suggested),
      startDate: account.tomorrow,
      countries: start?.countries ?? (audience?.countries.length ? audience.countries.slice(0, 25) : ["PL"]),
      ageMin,
      ageMax: Math.max(ageMin, ageMax),
      ...part,
      ...(joined?.app && part.chat && { chat: { ...part.chat, app: joined.app } }),
    },
  };
}
const newCampaign = (name: string, { today }: PublishAccount) => ({ kind: "new" as const, name: `ADTsunami · ${name} · ${today}`.slice(0, 255) });

const formWords = z
  .strictObject({
    introHeadline: z.string().trim().max(FORM_LIMITS.headline),
    introText: z.string().trim().max(600),
    thanksHeadline: z.string().trim().min(1).max(FORM_LIMITS.headline),
    thanksText: z.string().trim().max(600),
    thanksButton: z.string().trim().min(1).max(FORM_LIMITS.button),
  })
  // Meta takes both or neither.
  .refine((w) => Boolean(w.introHeadline) === Boolean(w.introText));
export type FormWords = z.infer<typeof formWords>;

export const placeChoice = z.strictObject({ accountId: z.string().regex(/^\d{1,32}$/), place: placeInput, /** The words of a new form; null when the ad opens an existing one, or none. */ words: formWords.nullable() });

/** Keeps where the ad goes, once it has what the goal needs; other words of the new form are a correction of the text's version. */
export async function savePlace(id: string, memberId: string, { accountId, place, words }: z.infer<typeof placeChoice>): Promise<Result> {
  const picked = await pickedText(id);
  if (!picked) return notFound;
  const { version, goal, language } = picked;
  if (!completeFor(goal, place)) return invalid;
  let { pick } = picked;
  if (words && goal === "leads") {
    const form = proposalOf(version.pkg, version.pkg.ads[pick.adIndex], language);
    const intro = { headline: words.introHeadline, text: words.introText };
    const thankYou = { headline: words.thanksHeadline, text: words.thanksText, cta: words.thanksButton };
    const same = intro.headline === form.intro.headline && intro.text === form.intro.text && thankYou.headline === form.thankYou.headline && thankYou.text === form.thankYou.text && thankYou.cta === form.thankYou.cta;
    const versionId = same ? pick.versionId : await corrected(id, memberId, version, { form: { ...form, intro, thankYou } }, goal);
    if (!versionId) return notFound;
    pick = { ...pick, versionId };
  }
  // A chat has no site: its ad stands on the Page it talks for.
  const { campaign } = place;
  // Chosen here, it is where the ad goes from its first step on.
  const join = !picked.join ? null : campaign.kind === "existing" ? { campaignId: campaign.id, adsetId: campaign.adsetId ?? null } : null;
  return keepFlow(id, { accountId, join, place: goal === "messages" ? { ...place, websiteUrl: CHAT_APPS.messenger.link(place.pageId) } : place, pick }, memberId);
}

// ---- Step 5: the summary, and creating it

/** What an ad publishes, from what is kept of it; null while a step is missing. */
async function publishable(id: string, key: string, acknowledged: number[]): Promise<{ input: PublishInput; compliance: CopyPackage["ads"][number]["compliance"]; flow: Flow } | null> {
  const found = await getBrief(id);
  const { goal = "leads", accountId, pick, imageId, videoId, place } = found?.flow ?? {};
  const pkg = found?.versions.find((v) => v.id === pick?.versionId)?.pkg;
  const text = pkg?.ads[pick?.adIndex ?? 0];
  if (!found || !pick || !place || !text) return null;
  const [account] = await db.select({ timeZone: adAccount.timeZone }).from(adAccount).where(eq(adAccount.id, accountId ?? ""));
  if (!account) return null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: account.timeZone }).format(new Date());
  const cta = fittingCta(goal, text.cta);
  const parsed = publishInput.safeParse({
    ...fitting(place, pkg),
    goal,
    // Chosen on an earlier day.
    startDate: place.startDate < today ? nextDay(today) : place.startDate,
    adAccountId: accountId,
    primaryText: text.primaryText,
    headline: text.headline,
    description: text.description,
    cta: cta === "send_message" ? place.chat && CHAT_APPS[place.chat.app].cta : CTA_CODES[cta],
    key,
    versionId: pick.versionId,
    adIndex: pick.adIndex,
    imageId,
    videoId,
    acknowledged,
  });
  return parsed.success ? { input: parsed.data, compliance: text.compliance, flow: found.flow } : null;
}

export type Summary = { key: string; plan: PublishPlan; startDate: string; compliance: CopyPackage["ads"][number]["compliance"]; pageName: string; /** The Instagram account the ad runs as; null when none. */ instagram: string | null; /** Meta may refuse the ad set (`previewPublish`). */ dsaMissing: boolean };

/** The last step's summary, checked against the account now and recorded as shown: only that can be created with its key. */
export async function summaryOf(id: string, memberId: string): Promise<Result<Summary>> {
  const key = randomUUID();
  const ready = await publishable(id, key, []);
  if (!ready) return invalid;
  const shown = await previewPublish(memberId, ready.input);
  return shown.ok ? { ...shown, key, startDate: ready.input.startDate, compliance: ready.compliance } : shown;
}

/** Meta's own preview of the ad before it exists (a read). */
export async function metaPreview(id: string, format: PreviewFormat): Promise<Result<{ src: string | null }>> {
  const ready = await publishable(id, randomUUID(), []);
  return ready ? publishPreview(ready.input, format) : invalid;
}

/** Creates the ad a member confirmed, paused (015), if it is still what the summary under `key` showed. */
export async function createAd(id: string, memberId: string, key: string, acknowledged: number[], options?: RunOptions): Promise<Result<{ id: string }>> {
  const ready = await publishable(id, key, acknowledged);
  return ready ? startPublish(memberId, ready.input, options) : invalid;
}

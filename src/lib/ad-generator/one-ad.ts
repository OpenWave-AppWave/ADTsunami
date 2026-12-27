import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { ad, adAccount, adBrief, adImage, adPublish, adset, adVideo, adWriting, campaign, metaConnection } from "@/db/schema";
import { adShape } from "@/lib/ad-content";
import { readLive } from "@/lib/ad-content-edit";
import { currencyProblem, reachable, type Source } from "@/lib/ad-changes";
import { record } from "@/lib/ad-edit-text";
import { adStatus } from "@/lib/ad-preview";
import { madeFrom, madeOf, type PageTarget, pageTargets, type PublishAccount } from "@/lib/ad-publish";
import { CHAT_APPS, CHAT_LIMITS, type ChatApp, placeInput } from "@/lib/ad-publish-plan";
import { reservationUsd, reserveCost } from "@/lib/ai-text";
import { briefVideos } from "@/lib/ad-videos";
import { db } from "@/lib/db";
import { queueWriting } from "@/lib/jobs";
import { isHttpsUrl } from "@/lib/lead-form";
import { pageDefaults } from "@/lib/lead-forms";
import { openRouterSetting } from "@/lib/recordings";
import { accessEnds, type Allowed, type Result, type Tx } from "@/lib/team";
import { tagsOf } from "@/lib/url-tags";
import { COPY_ESTIMATE_USD, IMAGE_MODELS, UPLOAD } from "./constants";
import { cut } from "./enforce";
import { adPictures, corrected, dropUnused, type Joinable, lastUsed, lockedAd, ownAd, packageOf, readJoin, type Summary, summaryOf, textWriter, versionIn, withAd, wordsOf } from "./flow";
import { byOf, fieldsOf, ONE_AD_FORMAT, withFields, withOwn, withoutMedia, withPicture } from "./one-ad-flow";
import { AI_FIELDS, type AiField, aiMayFill, ctaOf, type Missing, missingOf, type OneAd, type OneAdField, type OneAdFields, type OneAdStart, type OwnWords } from "./one-ad-view";
import { type OneAdOrder, pictureTask } from "./parts";
import { systemPrompt, userMessage } from "./prompt";
import type { Brief } from "./schema";
import { askedBefore, copiesLeft, deleteBrief, getBrief, giveBack, type ImageDeps, insertVersion, monthSpent, placeImage, referenceFor, refreshImage, reserve, reserveTexts, runwareSetting, sendImage } from "./service";
import { type AdText, addressesOf, CHAT_WORDS, CTA_CODES, type Flow, mergeFields, NO_FLOW, outcomeOf, type Picked, same, siteOf } from "./steps";
import { targetFor } from "./target";
import { cancel, endDead, TEXTS_TOKENS } from "./writing";

// Feature 035: one ad into an ad set, on one screen (`one-ad-view.ts` says what the page sees). A draft is an ad of the
// generator (`ad_brief`) whose fields are in `flow.single`; a preview makes a version of its words and its place from
// them, and from there it is published like every other ad (`summaryOf`, `createAd`).

const invalid = { ok: false, error: "invalid" } as const;
const notFound = { ok: false, error: "not_found" } as const;
const isId = (id: unknown): id is string => z.uuid().safeParse(id).success;

type Single = Flow & { single: NonNullable<Flow["single"]> };
const isSingle = (flow: Flow): flow is Single => flow.single !== null;
/** A draft with its lock. */
async function lockedSingle(tx: Tx, id: string) {
  const locked = await lockedAd(tx, id);
  return locked && isSingle(locked.flow) ? { brief: locked.row.brief as Brief, flow: locked.flow } : null;
}
const keep = (tx: Tx, id: string, flow: Flow, memberId: string) => tx.update(adBrief).set({ flow, updatedById: memberId, updatedAt: new Date() }).where(eq(adBrief.id, id));

// ---- The ad set and what the fields start with

/** An ad set of an account the team follows, by our own copy. */
async function adsetFor(adsetId: string) {
  if (!/^\d{1,32}$/.test(adsetId)) return null;
  const [row] = await db
    .select({ id: adset.id, name: adset.name, campaign: { id: campaign.id, name: campaign.name }, account: { id: adAccount.id, name: adAccount.name, currency: adAccount.currency }, source: metaConnection.kind, tracked: adAccount.tracked })
    .from(adset)
    .innerJoin(campaign, eq(campaign.id, adset.campaignId))
    .innerJoin(adAccount, eq(adAccount.id, adset.adAccountId))
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adset.id, adsetId));
  return row?.tracked ? row : null;
}
type Home = NonNullable<Awaited<ReturnType<typeof adsetFor>>>;

/** The goal an ad set's campaign has, when the team may change the account and both are still there. */
async function goalFor({ id, campaign: { id: campaignId }, account }: Home) {
  const [reached, target] = await Promise.all([reachable({ type: "adset", id }), targetFor(account.id, { campaignId, adsetId: id })]);
  return "error" in reached ? { error: reached.error } : target.ok ? { goal: target.goal, source: reached.source } : { error: target.error };
}

type Newest = { id: string; name: string; pageId: string | null; instagramId: string | null; button: string | null; link: string | null; formId: string | null; chat: Pick<OneAdFields, "greeting" | "questions"> | null; urlTags: OneAdFields["urlTags"] };
const NEWEST_TRIES = 3;
/** The newest ad of an ad set that is neither deleted nor rejected and that Meta shows us now, with its settings. */
async function newestAd(source: Source, accountId: string, adsetId: string): Promise<Newest | null> {
  const rows = await db
    .select({ id: ad.id, name: ad.name })
    .from(ad)
    .where(and(eq(ad.adsetId, adsetId), sql`coalesce(${ad.ownStatus}, '') not in ('archived', 'deleted')`, sql`coalesce(${ad.effectiveStatus}, '') <> 'DISAPPROVED'`))
    .orderBy(sql`length(${ad.id}) desc, ${ad.id} desc`)
    .limit(NEWEST_TRIES);
  for (const row of rows) {
    const live = await readLive(source, row.id);
    if (!live.ok || live.value.accountId !== accountId || live.value.status === "other" || adStatus(live.value.delivery) === "rejected" || !live.value.creative) continue;
    const { creative } = live.value;
    const { pageId, values } = adShape(creative, source.kind);
    const story = record(creative.object_story_spec);
    const instagram = story.instagram_user_id ?? creative.instagram_user_id;
    return {
      id: row.id,
      name: live.value.name ?? row.name ?? row.id,
      pageId,
      instagramId: instagram ? String(instagram) : null,
      button: values.button,
      link: values.link,
      formId: values.form,
      chat: chatOf(record(story.link_data).page_welcome_message ?? record(story.video_data).page_welcome_message),
      urlTags: typeof creative.url_tags === "string" ? tagsOf(creative.url_tags).slice(0, 10) : [],
    };
  }
  return null;
}
const welcome = z.object({ text_format: z.object({ message: z.object({ text: z.string().max(CHAT_LIMITS.greeting), ice_breakers: z.array(z.object({ title: z.string().max(CHAT_LIMITS.question.native) })).min(1).max(CHAT_LIMITS.questions) }) }) });
/** The greeting of a chat as Meta's message editor keeps it (`welcomeMessage`). */
function chatOf(message: unknown): Newest["chat"] {
  try {
    const { text, ice_breakers } = welcome.parse(typeof message === "string" ? JSON.parse(message) : message).text_format.message;
    return { greeting: text, questions: ice_breakers.map(({ title }) => title) };
  } catch {
    return null;
  }
}

/** The form the newest ad on a Page opened that has not been archived since. */
async function lastForm({ id, forms }: PageTarget): Promise<string | null> {
  const [last] = await db
    .select({ formId: sql<string>`${ad.creative}->>'leadFormId'` })
    .from(ad)
    .where(and(sql`${ad.creative}->>'pageId' = ${id}`, sql`${ad.creative}->>'leadFormId' = any(${sql.param(forms.map((form) => form.id))}::text[])`))
    .orderBy(sql`length(${ad.id}) desc, ${ad.id} desc`)
    .limit(1);
  return last?.formId ?? (forms.length === 1 ? forms[0].id : null);
}

export const EMPTY_FIELDS: OneAdFields = { description: "", texts: [""], headlines: [""], addition: "", cta: null, media: null, pageId: null, instagramId: null, formId: null, websiteUrl: "", greeting: "", questions: [], urlTags: [], name: "" };
/** The site a Page's ads were last given, else that of its newest form; empty when nobody knows one. */
async function siteFor(page: PageTarget): Promise<string> {
  const newest = page.websiteUrl ? null : await pageDefaults(page.id);
  const known = siteOf(addressesOf(page, newest?.ok ? newest : null).websiteUrl);
  return isHttpsUrl(known) ? known : "";
}

/** How the fields start: as the newest ad of the ad set has them, as far as they still stand, else as the Page was last used. */
async function prefill(goal: OneAdStart["goal"], page: PageTarget | undefined, from: Newest | null, language: Brief["language"]): Promise<OneAdFields> {
  const cta = (Object.keys(CTA_CODES) as (keyof typeof CTA_CODES)[]).find((code) => CTA_CODES[code] === from?.button) ?? null;
  const link = from?.link && isHttpsUrl(from.link) ? from.link : null;
  const same = from !== null && from.pageId === page?.id;
  const site = goal === "traffic" || goal === "sales";
  return {
    ...EMPTY_FIELDS,
    cta: cta && ctaOf(goal, cta) === cta ? cta : null,
    pageId: page?.id ?? null,
    instagramId: same ? (page.instagram?.id === from.instagramId ? from.instagramId : null) : (page?.instagram?.id ?? null),
    ...(goal === "leads" && page && { formId: page.forms.some((form) => form.id === from?.formId) ? (from?.formId ?? null) : await lastForm(page) }),
    // A lead ad has one too, which nobody is asked for: the Page's own, as the five steps take it, not that of an earlier ad.
    ...(goal !== "messages" && page && { websiteUrl: siteOf((goal === "leads" && (await siteFor(page))) || (link ?? addressesOf(page, null).websiteUrl)) }),
    ...(goal === "messages" && (from?.chat ?? CHAT_WORDS[language])),
    ...(site && from && { urlTags: from.urlTags }),
  };
}

const languageOf = async (accountId: string, locale: Brief["language"]): Promise<Brief["language"]> => {
  const [last] = await db.select({ language: sql<string>`${adBrief.brief}->>'language'` }).from(adBrief).where(sql`${adBrief.flow}->>'accountId' = ${accountId}`).orderBy(desc(adBrief.updatedAt)).limit(1);
  return last?.language === "pl" || last?.language === "en" ? last.language : locale;
};

/** Why the ad set takes no ad now, else everything live about it: its goal, itself, and the Pages an ad in it can go on. */
async function openAdset(home: Home): Promise<{ refused: string; goal?: OneAdStart["goal"] } | { goal: OneAdStart["goal"]; source: Source; joined: Joinable; pages: PageTarget[] }> {
  const found = await goalFor(home);
  if ("error" in found) return { refused: found.error ?? "not_found" };
  const { goal, source } = found;
  const [join, wrong] = await Promise.all([readJoin(home.account.id, { campaignId: home.campaign.id, adsetId: home.id, goal }), currencyProblem(source, { adAccountId: home.account.id, currency: home.account.currency })]);
  if (!join.ok || wrong) return { goal, refused: join.ok ? (wrong ?? "") : join.error };
  const joined = join.adset;
  const targets = await pageTargets(source, home.account.id, goal, joined.pageId ?? undefined);
  if (!targets.ok) return { goal, refused: targets.error };
  if (!targets.pages.length) return { goal, refused: joined.pageId ? "adset_other_page" : "no_pages" };
  return { goal, source, joined, pages: targets.pages };
}

/** What the AI can do now and what it costs; by the same limit as `aiBlocks`. */
async function prices(): Promise<OneAdStart["prices"]> {
  const [writer, setting] = await Promise.all([textWriter(), runwareSetting()]);
  const left = setting !== null && (await monthSpent()) < setting.budgetUsd;
  return { texts: writer === "openrouter" || (writer === "runware" && left) ? COPY_ESTIMATE_USD : null, picture: left ? IMAGE_MODELS[0].priceUsd : null };
}

/** The unfinished draft of a member in an ad set: no ad was made of it that it has not moved on from, and they did not put it away. */
async function draftFor(memberId: string, adsetId: string, on: Tx | typeof db = db): Promise<string | null> {
  const [row] = await on
    .select({ id: adBrief.id })
    .from(adBrief)
    .where(
      and(
        eq(adBrief.createdById, memberId),
        sql`${adBrief.flow}->'single'->>'adsetId' = ${adsetId}`,
        sql`${adBrief.flow}->'single'->>'closed' = 'false'`,
        sql`not exists (select 1 from ad_publish p where ${madeFrom(sql`"ad_brief"`)})`,
      ),
    )
    .orderBy(desc(adBrief.updatedAt))
    .limit(1);
  return row?.id ?? null;
}

/**
 * What the screen opens with, read live; null when the ad set is not one of the team's. `draft`: one named by the address,
 * of any member; else the member's own unfinished one.
 */
export async function oneAdStart(memberId: string, adsetId: string, locale: Brief["language"], draft?: string): Promise<OneAdStart | null> {
  const home = await adsetFor(adsetId);
  if (!home) return null;
  const [opened, named, mine, language, [last], costs] = await Promise.all([
    openAdset(home),
    draft ? oneAd(draft) : null,
    draftFor(memberId, adsetId),
    languageOf(home.account.id, locale),
    db.select({ description: sql<string>`${adBrief.flow}->'single'->>'description'` }).from(adBrief).where(and(sql`${adBrief.flow}->'single'->>'adsetId' = ${adsetId}`, sql`trim(${adBrief.flow}->'single'->>'description') <> ''`)).orderBy(desc(adBrief.updatedAt)).limit(1),
    prices(),
  ]);
  const from = "refused" in opened ? null : await newestAd(opened.source, home.account.id, adsetId);
  const pages = "refused" in opened ? [] : opened.pages;
  const goal = opened.goal ?? "leads";
  const usual = from?.pageId ?? (pages.length > 1 ? (await lastUsed(home.account.id, goal)).pageId : null);
  const page = pages.find((p) => p.id === usual) ?? pages[0];
  const kept = named && named.adsetId === adsetId ? named.ad : mine ? ((await oneAd(mine))?.ad ?? null) : null;
  return {
    account: { ...home.account, source: (home.source ?? "native") satisfies PublishAccount["kind"] },
    campaign: home.campaign,
    adset: { id: home.id, name: "refused" in opened ? home.name : opened.joined.name },
    goal,
    refused: "refused" in opened ? opened.refused : null,
    joined: "refused" in opened ? null : opened.joined,
    pages,
    chatApp: "refused" in opened ? null : opened.joined.app,
    from: from && { id: from.id, name: from.name },
    prefilled: await prefill(goal, page, from, language),
    lastDescription: last?.description ?? "",
    others: await adPictures(from?.id ?? null),
    prices: costs,
    draft: kept,
  };
}

// ---- The draft

/** A draft as the page shows it, with what goes on; pictures on their way are asked for. */
export async function oneAd(id: string, deps: ImageDeps = {}): Promise<{ ad: OneAd; adsetId: string } | null> {
  if (!isId(id)) return null;
  await endDead(id);
  const pending = await db.select({ id: adImage.id }).from(adImage).where(and(eq(adImage.briefId, id), eq(adImage.status, "pending")));
  await Promise.all(pending.map((image) => refreshImage(image.id, deps)));
  const [found, videos, [run], [last], made] = await Promise.all([
    getBrief(id),
    briefVideos(id),
    db.select().from(adWriting).where(and(eq(adWriting.briefId, id), eq(adWriting.kind, "texts"))).orderBy(desc(adWriting.createdAt)).limit(1),
    db.select({ id: adPublish.id, state: adPublish.state, createdAt: adPublish.createdAt }).from(adPublish).where(eq(adPublish.briefId, id)).orderBy(desc(adPublish.createdAt)).limit(1),
    madeOf(id),
  ]);
  if (!found || !isSingle(found.flow)) return null;
  const { single } = found.flow;
  const fields = fieldsOf(found.flow);
  const active = run?.state === "waiting" || run?.state === "writing";
  const { order } = run?.parts ?? {};
  const pictureNext = run?.state === "done" && order?.picture === true;
  const pictures = found.images.map(({ id: imageId, status, error, format }) => ({ id: imageId, status, error, own: format === UPLOAD }));
  // One that broke off with its server still says it runs.
  const failed = !made && last && !single.passed.includes(last.id) && outcomeOf(last, found.updatedAt);
  return {
    adsetId: single.adsetId,
    ad: {
      id,
      fields,
      by: byOf(fields, single.ai),
      place: { versionId: single.home, adIndex: 0 },
      busy: active || pictureNext || pictures.some((picture) => picture.status === "pending"),
      run: run && order ? { id: run.id, state: run.state, error: run.error, into: AI_FIELDS.filter((field) => field in order.into), text: run.state === "done" ? null : (run.parts.ads?.[0]?.text ?? null), pictureNext } : null,
      versions: found.versions.filter((v) => !v.edited).flatMap((v) => v.pkg.ads.map(wordsOf)),
      own: single.own,
      pictures,
      videos,
      publish: made ? { id: made.id, state: made.state } : failed ? { id: failed.id, state: "failed" } : null,
    },
  };
}
/** The answer of an action: the draft as it is now. */
async function answer(id: string): Promise<Result<{ ad: OneAd }>> {
  const now = await oneAd(id);
  return now ? { ok: true, ad: now.ad } : notFound;
}

/** Lists and prompts know an ad by its offer, and one filled by hand has none: then it is named by where it goes. */
const offerOf = (fields: OneAdFields, home: Pick<Home, "name" | "campaign">) => (fields.description.trim().length >= 3 ? fields.description.trim() : cut(`${home.campaign.name} · ${home.name}`, 200));
const nameOf = (fields: OneAdFields, home: Pick<Home, "name">) => cut(fields.name.trim() || fields.headlines[0].trim() || fields.description.trim().split("\n")[0] || home.name, 200);

const ownPicture = async (tx: Tx, id: string, { imageId, videoId }: NonNullable<OneAdFields["media"]>) =>
  (await tx.select({ id: adImage.id }).from(adImage).leftJoin(adVideo, eq(adVideo.id, adImage.videoId)).where(and(eq(adImage.id, imageId), sql`coalesce(${adImage.briefId}, ${adVideo.briefId}) = ${id}`, sql`${adImage.videoId} is not distinct from ${videoId}`))).length > 0;

/**
 * Keeps what a member filled; see `OneAdActions.saveOneAd`. A first save makes the draft, one per member and ad set: what
 * a second tab sends goes into the one the first made, field by field.
 */
export async function saveOneAd(at: { id: string | null; adsetId: string }, fields: OneAdFields, memberId: string, locale: Brief["language"], base?: OneAdFields, sent?: OneAdFields, own?: OwnWords): Promise<Result<{ ad: OneAd; conflicts: OneAdField[] }>> {
  const home = await adsetFor(at.adsetId);
  if (!home || (at.id !== null && !isId(at.id))) return notFound;
  const target = at.id === null ? await goalFor(home) : null;
  if (target && "error" in target) return { ok: false, error: target.error ?? "not_found" };
  const language = await languageOf(home.account.id, locale);
  const saved = await db.transaction(async (tx): Promise<Result<{ id: string; conflicts: OneAdField[] }>> => {
    let id = at.id;
    if (target) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`one_ad:${memberId}:${home.id}`}))`);
      id = (await draftFor(memberId, home.id, tx)) ?? (await newDraft(tx, home, target.goal, base ?? fields, memberId, language));
    }
    const locked = id && (await lockedSingle(tx, id));
    if (!id || !locked || locked.flow.single.adsetId !== home.id) return notFound;
    const flow = withOwn(locked.flow, own);
    if (flow !== locked.flow) await tx.update(adBrief).set({ flow }).where(eq(adBrief.id, id));
    const now = fieldsOf(flow);
    const { merged, conflicts } = base ? mergeFields(base, fields, now, flow.single.ai, sent) : { merged: fields, conflicts: [] };
    if (same(merged, now)) return { ok: true, id, conflicts };
    if (merged.media && !same(merged.media, now.media) && !(await ownPicture(tx, id, merged.media))) return notFound;
    if (flow.pick) await forget(tx, flow);
    const next = withFields(flow, merged);
    // One of the AI's texts brings its notes along, and stays the origin while its words are corrected.
    if (next.single && !same(merged.texts, now.texts)) next.single = { ...next.single, origin: merged.texts[0].trim() ? ((await writtenAs(tx, id, (text) => text.primaryText === merged.texts[0])) ?? flow.single.origin) : null };
    // Words typed into one that was put away (an older tab) bring it back, for another ad than the one it made.
    await keep(tx, id, flow.single.closed ? await movedOn(tx, id, next) : next, memberId);
    await tx.update(adBrief).set({ name: nameOf(merged, home), brief: { ...locked.brief, offer: offerOf(merged, home) } }).where(eq(adBrief.id, id));
    return { ok: true, id, conflicts };
  });
  if (!saved.ok) return saved;
  const now = await answer(saved.id);
  return now.ok ? { ...now, conflicts: saved.conflicts } : now;
}

/** The draft for its next ad: whatever was published of it until now no longer stands in its way. */
async function movedOn(tx: Tx, id: string, flow: Flow): Promise<Flow> {
  const publishes = await tx.select({ id: adPublish.id }).from(adPublish).where(eq(adPublish.briefId, id));
  return { ...flow, single: flow.single && { ...flow.single, closed: false, passed: publishes.map((publish) => publish.id) } };
}

/** A draft with the fields as they start; what a member filled comes on top of it. */
async function newDraft(tx: Tx, home: Home, goal: Flow["goal"], start: OneAdFields, memberId: string, language: Brief["language"]): Promise<string | null> {
  const brief = { offer: offerOf(start, home), language } as Brief;
  const [{ id }] = await tx.insert(adBrief).values({ name: nameOf(start, home), brief, createdById: memberId, updatedById: memberId }).returning({ id: adBrief.id });
  const words: AdText = { primaryText: "", headline: "", description: "", cta: ctaOf(goal, null) };
  const versionId = await insertVersion(id, { content: packageOf([ownAd(words, brief)], words, brief, goal), flags: [], edited: true, model: "own", cost: 0, createdById: memberId }, tx);
  if (!versionId) return null;
  await keep(tx, id, { ...NO_FLOW, goal, accountId: home.account.id, join: { campaignId: home.campaign.id, adsetId: home.id }, single: { ...withoutMedia.parse(start), adsetId: home.id, ai: {}, home: versionId, origin: null, closed: false, passed: [], own: { texts: [], headlines: [] } } }, memberId);
  return id;
}

/** The version the last preview made, unless something was made of it or it is the AI's own. */
async function forget(tx: Tx, { pick, single }: Single) {
  if (pick && pick.versionId !== single.origin?.versionId && pick.versionId !== single.home) await dropUnused(tx, pick.versionId);
}

/** Which of the AI's texts reads like this, the newest set first. */
async function writtenAs(tx: Tx, id: string, fits: (text: AdText) => boolean): Promise<Picked | null> {
  const { rows } = await tx.execute<{ id: string; ads: AdText[] }>(sql`select id, content->'ads' ads from ad_copy_version where brief_id = ${id} and not edited order by n desc`);
  for (const { id: versionId, ads } of rows) {
    const adIndex = ads.findIndex(fits);
    if (adIndex >= 0) return { versionId, adIndex };
  }
  return null;
}

// ---- What the AI does

/** Refused inside a transaction that has written already: all of it goes. */
class Refused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export type OneAdAsk = { key: string; what: "all" | "texts" | "picture"; over: AiField[] };

/**
 * One paid press: see `OneAdActions.orderOneAd`. Its key is the run's id, and everything it may cost is reserved here, the
 * texts under the key and the picture under `pictureTask` of it, so the same press sent twice pays once and an order
 * begins only when there is money for all of it. The worker writes, and then draws (`runWriting`).
 */
export async function orderOneAd(id: string, memberId: string, { key: pressed, what, over }: OneAdAsk, allowed: Allowed, { queue = queueWriting, image }: { queue?: (id: string) => Promise<unknown>; image?: ImageDeps } = {}): Promise<Result<{ ad: OneAd }>> {
  const key = pressed.toLowerCase();
  if (!isId(id)) return notFound;
  await endDead(id);
  const [setting, writer] = await Promise.all([runwareSetting(), what === "picture" ? null : textWriter()]);
  if (what !== "picture" && !writer) return { ok: false, error: "ai_not_configured" };
  if (what === "picture") {
    const drawn = setting ? await drawOne(id, memberId, key, setting, allowed, image) : { ok: false as const, error: "runware_not_configured" };
    return drawn.ok ? answer(id) : drawn;
  }
  const byRunware = writer === "runware";
  const [source, openrouter] = byRunware ? [null, null] : await Promise.all([referenceFor(id), openRouterSetting()]);
  let started: Result<{ fresh: boolean }>;
  try {
    started = await db.transaction(async (tx): Promise<Result<{ fresh: boolean }>> => {
      if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
      const locked = await lockedSingle(tx, id);
      if (!locked) return notFound;
      const { flow } = locked;
      const [known] = await tx.select({ briefId: adWriting.briefId }).from(adWriting).where(eq(adWriting.id, key));
      if (known) return known.briefId === id ? { ok: true, fresh: false } : invalid;
      const going = await goingOn(tx, id);
      // Another tab pressed first: its order is the answer to both.
      if (going === "texts") return { ok: true, fresh: false };
      if (going && what === "all") return { ok: false, error: "ai_busy" };
      if (flow.single.description.trim().length < 3) return { ok: false, error: "description_required" };
      if (!copiesLeft(memberId)) return { ok: false, error: "rate_limited" };
      const fields = fieldsOf(flow);
      const by = byOf(fields, flow.single.ai);
      const into = AI_FIELDS.filter((field) => (field !== "media" || (what === "all" && setting !== null)) && (over.includes(field) || (what === "all" && aiMayFill(fields, by, field))));
      const order: OneAdOrder = { into: Object.fromEntries(into.map((field) => [field, fields[field]])), picture: into.includes("media") };
      await tx.insert(adWriting).values({ id: key, briefId: id, kind: "texts", parts: { order }, createdById: memberId, accessEnds: await accessEnds(tx, memberId) });
      if (order.picture && setting) {
        const paid = await reserve("image", [{ taskUuid: pictureTask(key), estimate: IMAGE_MODELS[0].priceUsd }], setting.budgetUsd, memberId, tx);
        if (!paid.ok) throw new Refused(paid.error);
      }
      if (byRunware && setting) {
        const paid = await reserveTexts(key, setting.budgetUsd, memberId, tx);
        if (!paid.ok) throw new Refused(paid.error);
      } else if (source && openrouter) {
        const most = reservationUsd(systemPrompt(source.goal), userMessage(source.brief, source.reference, source.hint ?? undefined, source.taken, source.running), TEXTS_TOKENS);
        if (!(await reserveCost(tx, { name: "openrouter", budgetUsd: openrouter.budgetUsd }, { kind: "builder", memberId, taskUuid: key }, most))) throw new Refused("budget_reached");
      } else throw new Refused("ai_not_configured");
      return { ok: true, fresh: true };
    });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { ok: false, error: error.code };
  }
  if (!started.ok) return started;
  if (started.fresh) await queue(key);
  return answer(id);
}

/** What the AI does for a draft now. */
async function goingOn(tx: Tx, id: string): Promise<"texts" | "picture" | null> {
  const runs = await tx.select({ state: adWriting.state, parts: adWriting.parts }).from(adWriting).where(and(eq(adWriting.briefId, id), eq(adWriting.kind, "texts"), sql`${adWriting.state} in ('waiting', 'writing', 'done')`));
  if (runs.some(({ state }) => state !== "done")) return "texts";
  const drawing = await tx.select({ id: adImage.id }).from(adImage).where(and(eq(adImage.briefId, id), eq(adImage.status, "pending"))).limit(1);
  return drawing.length || runs.some(({ parts }) => parts.order?.picture) ? "picture" : null;
}

/** "Narysuj nowy": one picture for the words as they are, at once and in its field. */
async function drawOne(id: string, memberId: string, taskUuid: string, { key, budgetUsd }: { key: string; budgetUsd: number }, allowed: Allowed, deps?: ImageDeps): Promise<Result> {
  const placed = await db.transaction(async (tx) => {
    if (!(await allowed(tx))) return { ok: false as const, error: "unauthorized" };
    const locked = await lockedSingle(tx, id);
    if (!locked) return notFound;
    const { flow, brief } = locked;
    const [known] = await tx.select({ briefId: adImage.briefId }).from(adImage).where(eq(adImage.taskUuid, taskUuid));
    if (known) return known.briefId === id ? { ok: true as const, image: null } : invalid;
    const asked = await askedBefore([taskUuid], tx);
    if (asked) return asked;
    if (await goingOn(tx, id)) return { ok: false as const, error: "ai_busy" };
    const at = flow.single.origin ?? { versionId: flow.single.home, adIndex: 0 };
    const written = (await versionIn(id, at.versionId, tx))?.pkg.ads[at.adIndex];
    if (!written) return notFound;
    const { description, texts, headlines } = flow.single;
    // Words of the member's own have no idea for a picture yet: what they say is one.
    const words = [description, headlines[0], texts[0]].map((part) => part.trim()).filter(Boolean).join("\n");
    const paid = await reserve("image", [{ taskUuid, estimate: IMAGE_MODELS[0].priceUsd }], budgetUsd, memberId, tx);
    if (!paid.ok) return paid;
    const ad = written.own ? ownAd(wordsOf(written), { offer: words || brief.offer }) : written;
    const image = await placeImage(tx, { briefId: id, copyVersionId: at.versionId, adIndex: at.adIndex, ad, model: IMAGE_MODELS[0], format: ONE_AD_FORMAT, taskUuid, createdById: memberId });
    if (flow.pick) await forget(tx, flow);
    await keep(tx, id, withPicture(flow, image.id), memberId);
    return { ok: true as const, image };
  });
  if (!placed.ok || !placed.image) return placed.ok ? { ok: true } : placed;
  const failed = await sendImage(key, placed.image, [], deps);
  return failed ? { ok: false, error: failed } : { ok: true };
}

/** Stops the texts, and the picture: one not ordered yet is not paid, one being drawn no longer takes the ad's place. */
async function stop(tx: Tx, id: string, flow: Single, memberId: string) {
  const runs = await tx.select().from(adWriting).where(and(eq(adWriting.briefId, id), eq(adWriting.kind, "texts"), sql`(${adWriting.state} in ('waiting', 'writing') or ${adWriting.parts}->'order'->>'picture' = 'true')`));
  for (const { id: run, state, parts } of runs) {
    if (state === "waiting" || state === "writing") await cancel(tx, run);
    else if (state === "done" && parts.order) {
      await giveBack(tx, [{ id: run, order: parts.order, begun: true }]);
      await tx.update(adWriting).set({ parts: { ...parts, order: { ...parts.order, picture: false } } }).where(eq(adWriting.id, run));
    }
  }
  const [drawing] = flow.imageId ? await tx.select({ id: adImage.id }).from(adImage).where(and(eq(adImage.id, flow.imageId), eq(adImage.status, "pending"))) : [];
  if (drawing) await keep(tx, id, withFields(flow, { media: null }), memberId);
}
export async function stopOneAd(id: string, memberId: string): Promise<Result<{ ad: OneAd }>> {
  const stopped = await db.transaction(async (tx) => {
    const locked = await lockedSingle(tx, id);
    if (locked) await stop(tx, id, locked.flow, memberId);
    return locked !== null;
  });
  return stopped ? answer(id) : notFound;
}

// ---- Creating it

/**
 * What will be made, as `summaryOf` shows it: the fields become a version of the ad's words, with the notes of the text
 * they come from, and its place. Everything live is read again there and once more before the first write.
 */
export async function previewOneAd(id: string, memberId: string): Promise<({ ok: true } & Summary) | { ok: false; error: string; missing?: Missing; publish?: string }> {
  const now = await oneAd(id);
  const home = now && (await adsetFor(now.adsetId));
  if (!now || !home) return notFound;
  const made = await madeOf(id);
  if (made) return { ok: false, error: "already_made", publish: made.id };
  if (now.ad.run?.state === "waiting" || now.ad.run?.state === "writing" || now.ad.run?.pictureNext) return { ok: false, error: "ai_busy" };
  const found = await goalFor(home);
  if ("error" in found) return { ok: false, error: found.error ?? "not_found" };
  const { goal } = found;
  // Only a chat needs to know the ad set for its own words: its app.
  const join = goal === "messages" ? await readJoin(home.account.id, { campaignId: home.campaign.id, adsetId: home.id, goal }) : null;
  if (join && !join.ok) return join;
  const chatApp = join?.adset.app ?? null;
  const missing = missingOf(now.ad.fields, { goal, chatApp, account: { source: found.source.kind }, pictures: now.ad.pictures });
  if (Object.keys(missing).length) return { ok: false, error: "incomplete", missing };
  const composed = await db.transaction(async (tx): Promise<Result> => {
    const locked = await lockedSingle(tx, id);
    if (!locked) return notFound;
    const { flow } = locked;
    // Something was typed while this was read: the page saves first and asks again.
    if (!same(fieldsOf(flow), now.ad.fields)) return { ok: false, error: "changed_elsewhere" };
    const pick = await compose(tx, id, flow, goal, memberId);
    if (!pick) return notFound;
    const place = placeOf(now.ad.fields, home, goal, chatApp);
    if (!place) return invalid;
    await keep(tx, id, { ...flow, goal, pick, place }, memberId);
    return { ok: true };
  });
  return composed.ok ? summaryOf(id, memberId) : composed;
}

/** The version whose text is the ad as the fields have it: one of the AI's as it is, or one with the member's words over it. */
async function compose(tx: Tx, id: string, flow: Single, goal: Flow["goal"], memberId: string): Promise<Picked | null> {
  const { single, pick } = flow;
  const words: AdText = { primaryText: single.texts[0].trim(), headline: single.headlines[0].trim(), description: single.addition.trim(), cta: ctaOf(goal, single.cta) };
  const last = pick && (await versionIn(id, pick.versionId, tx));
  if (pick && last && same(wordsOf(last.pkg.ads[pick.adIndex]), words)) return pick;
  await forget(tx, flow);
  // Without a text of the AI's, the notes on its headline.
  const from = single.origin ?? (await writtenAs(tx, id, ({ headline }) => headline === words.headline)) ?? { versionId: single.home, adIndex: 0 };
  const version = await versionIn(id, from.versionId, tx);
  const written = version?.pkg.ads[from.adIndex];
  if (!version || !written) return null;
  if (same(wordsOf(written), words)) return from;
  const versionId = await corrected(id, memberId, version, withAd(version.pkg, from.adIndex, words), goal, tx);
  return versionId ? { versionId, adIndex: from.adIndex } : null;
}

/** Where the ad goes, in the generator's own terms; the budget, dates and audience of an ad that joins an ad set are for nothing. */
function placeOf(fields: OneAdFields, home: Home, goal: Flow["goal"], chatApp: ChatApp | null): Flow["place"] {
  const pageId = fields.pageId ?? "";
  const own = fields.websiteUrl.trim();
  const questions = fields.questions.map((q) => q.trim()).filter(Boolean);
  const parsed = placeInput.safeParse({
    pageId,
    pageName: "",
    instagramId: fields.instagramId,
    websiteUrl: goal === "messages" ? CHAT_APPS.messenger.link(pageId) : goal === "leads" && !isHttpsUrl(own) ? `https://www.facebook.com/${pageId}` : own,
    campaign: { kind: "existing", id: home.campaign.id, adsetId: home.id },
    dailyBudget: "",
    startDate: new Date().toISOString().slice(0, 10),
    countries: ["PL"],
    ageMin: 18,
    ageMax: 65,
    ...(goal === "leads" && { form: { kind: "existing", id: fields.formId } }),
    ...(goal === "messages" && { chat: { app: chatApp, greeting: fields.greeting.trim(), questions } }),
  });
  return parsed.success ? parsed.data : null;
}

// ---- Starting anew

/** "Zacznij od nowa": the draft goes, or is only put away when an ad was made of it. */
export async function discardOneAd(id: string, memberId: string): Promise<Result> {
  const kept = await db.transaction(async (tx) => {
    const locked = await lockedSingle(tx, id);
    if (!locked) return null;
    await stop(tx, id, locked.flow, memberId);
    const made = await tx.select({ id: adPublish.id }).from(adPublish).where(eq(adPublish.briefId, id)).limit(1);
    // Read anew: stopping may have changed it.
    if (made.length) await tx.update(adBrief).set({ flow: sql`jsonb_set(${adBrief.flow}, '{single,closed}', 'true')` }).where(eq(adBrief.id, id));
    return made.length > 0;
  });
  if (kept === null) return notFound;
  return kept ? { ok: true } : deleteBrief(id);
}

/** "Dodaj następną": the same draft goes on as the next ad of its ad set, with its texts, pictures and settings but no name. */
export async function nextOneAd(id: string, publish: string, memberId: string): Promise<Result<{ ad: OneAd }>> {
  const opened = await db.transaction(async (tx) => {
    const locked = await lockedSingle(tx, id);
    if (!locked) return false;
    // Pressed at an older ad of it: it is somebody's next one already, with a name of its own.
    if ((await madeOf(id, tx))?.id === publish) await keep(tx, id, await movedOn(tx, id, withFields(locked.flow, { name: "" })), memberId);
    return true;
  });
  return opened ? answer(id) : notFound;
}

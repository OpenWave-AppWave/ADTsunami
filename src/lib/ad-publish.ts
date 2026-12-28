import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { and, asc, desc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { z } from "zod";
import { ad, adAccount, adBrief, adChange, type AdChangeObject, adCopyVersion, adImage, adMedia, type AdObject, adPublish, adset, adVideo, campaign, metaConnection, user } from "@/db/schema";
import { adShape } from "@/lib/ad-content";
import { canonical } from "@/lib/ad-edit-text";
import { MAX_PHOTO } from "@/lib/ad-generator/constants";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import { keepMade, pictureBytes } from "@/lib/ad-generator/service";
import { ACCESS_ENDED, shownState, UNKNOWN_OUTCOMES } from "@/lib/ad-change-text";
import { type Connection, changeAccess, closeChange, closeStale, connectionColumns, currencyProblem, PREVIEW_FOR, read, readError, readTree, recordPreview, shownPreview, type Source, sourceFor, syncSoon, writeAuth } from "@/lib/ad-changes";
import { lookAtSwitch } from "@/lib/ad-remove";
import type { LiveObject } from "@/lib/ad-object";
import { adStatus, type PreviewFormat } from "@/lib/ad-preview";
import {
  buildPlan,
  EU_COUNTRIES,
  formId,
  joinedAdsetId,
  leftNothing,
  nativeBody,
  nextDay,
  type Progress,
  type PublishInput,
  type PublishPlan,
  type PublishStep,
  publishSteps,
  publishWork,
  storySpec,
  zernioBody,
} from "@/lib/ad-publish-plan";
import { type Goal, OBJECTIVES } from "@/lib/ad-goals";
import { type JoinedAdset, joinedPart, joinRefusal, type LiveAdset } from "@/lib/ad-join";
import { videoInLibrary } from "@/lib/ad-video-library";
import { readyVideo } from "@/lib/ad-videos";
import { ADSET_ADS_FIELDS, adsRequest, adsWrite, type HttpResult } from "@/lib/ads-http";
import { syncWindow } from "@/lib/ads-sync";
import { type AdPixel, type Outcome, ZERNIO_BILLING } from "@/lib/ads-types";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { readSetting, writeSetting } from "@/lib/lead-alerts";
import { metaAmountToMajor } from "@/lib/meta-currency";
import * as graph from "@/lib/meta-graph";
import type { ListedForm } from "@/lib/meta-graph";
import { actorIsActive, type Allowed, confirmed, isUniqueViolation, type Result, type Tx } from "@/lib/team";
import { tagsText } from "@/lib/url-tags";
import * as zernio from "@/lib/zernio";

// Features 015 and 022 (constitution IV): a generated ad for its goal created in Meta, everything paused, after a member confirmed it with a
// preview. One `ad_publish` row per publish keeps the plan and each step's progress; every write is one `ad_change`
// row sent through `adsWrite`. A retry continues after the last finished step and never creates a step twice.

const OBJECT: Record<PublishStep, AdChangeObject> = { image: "image", video: "video", form: "form", campaign: "campaign", adset: "adset", creative: "creative", ad: "ad" };
// Natively these have no idempotency key: after an unknown outcome a retry could make a second one, so it stops there.
// An image (same bytes, same hash), a form (Meta refuses a second form of the same name) and a creative (spends nothing) retry.
const NO_BLIND_RETRY: Partial<Record<PublishStep, true>> = { campaign: true, adset: true, ad: true };
// Longer than any step can take between two notes of progress, which renew it (a video: 8 minutes to send it and 4 to
// wait for Meta): an older lease was interrupted.
const LEASE = "15 minutes";
const VIDEO_WAIT_MS = 4 * 60_000;
const JOB_POLLS = 10;
const JOB_POLL_MS = 1500;

const accountColumns = { id: adAccount.id, name: adAccount.name, currency: adAccount.currency, timeZone: adAccount.timeZone, tracked: adAccount.tracked };

/** A tracked ad account with its connection; null when it is not one. */
async function accountFor(adAccountId: string) {
  if (!/^\d{1,32}$/.test(adAccountId)) return null;
  const [row] = await db.select({ ...accountColumns, connection: connectionColumns }).from(adAccount).leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId)).where(eq(adAccount.id, adAccountId));
  return row?.tracked ? { ...row, connection: row.connection as Connection | null } : null;
}
type Account = NonNullable<Awaited<ReturnType<typeof accountFor>>>;

/** The account and how to reach it for a write; an error code when it cannot be written to. */
async function writable(adAccountId: string): Promise<{ account: Account; source: Source; connectionId: string } | { error: string }> {
  const account = await accountFor(adAccountId);
  if (!account?.connection) return { error: account ? "reconnect_required" : "not_found" };
  const source = await sourceFor(account.connection);
  return "error" in source ? source : { account, source, connectionId: account.connection.id };
}

/** The tracked ad accounts members may publish to (a working connection that may write), with tomorrow in their time zone. */
export async function publishAccounts() {
  const rows = await db
    .select({ ...accountColumns, kind: metaConnection.kind, status: metaConnection.status, canWrite: metaConnection.canWrite })
    .from(adAccount)
    .innerJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adAccount.tracked, true))
    .orderBy(asc(adAccount.name));
  return rows
    .filter((r) => changeAccess(r) === "ok")
    .map((r) => {
      const today = syncWindow(r.timeZone).until;
      return { id: r.id, name: r.name, currency: r.currency, kind: r.kind, today, tomorrow: nextDay(today) };
    });
}
export type PublishAccount = Awaited<ReturnType<typeof publishAccounts>>[number];

// ---- The addresses last used per Page (app_setting publish_pages)

const pageSetting = z.object({ privacyUrl: z.string().max(2000), websiteUrl: z.string().max(2000) });
const pagesStored = z.record(z.string().regex(/^\d{1,32}$/), pageSetting);

/** The campaigns of an account an ad for a goal can go into, active or paused, with their ad sets and what those have a day together (our synced copy). */
async function joinableCampaigns(adAccountId: string, goal: Goal) {
  return db
    .select({
      id: campaign.id,
      name: campaign.name,
      /** Null when an ad set's daily budget is not known. */
      daily: sql<string | null>`(select case when bool_and(s.daily_budget is not null) then sum(s.daily_budget) end from adset s where s.campaign_id = "campaign"."id" and coalesce(s.own_status, '') not in ('archived', 'deleted'))`.mapWith(Number),
      /** Whether it takes a new ad set of ours, which brings its own budget: not when the campaign holds one for all. */
      newAdset: sql<boolean>`${campaign.dailyBudget} is null and ${campaign.lifetimeBudget} is null`,
      adsets: sql<{ id: string; name: string }[]>`(select coalesce(json_agg(json_build_object('id', s.id, 'name', s.name) order by s.name, s.id), '[]') from adset s where s.campaign_id = "campaign"."id" and coalesce(s.own_status, '') not in ('archived', 'deleted'))`,
    })
    .from(campaign)
    .where(
      and(
        eq(campaign.adAccountId, adAccountId),
        inArray(campaign.objective, [...OBJECTIVES[goal]]),
        inArray(campaign.status, ["active", "paused"]),
      ),
    )
    .orderBy(asc(campaign.name));
}

export type JoinableCampaign = Awaited<ReturnType<typeof joinableCampaigns>>[number];

/** `forms` are read for leads and `whatsapp` (a number an ad can open a chat with) for messages, as only they need them; `…Error`: why nobody knows. */
type PageChoice = { id: string; name: string; instagram: { id: string; username: string } | null; forms: { id: string; name: string }[]; formsError?: string; whatsapp: boolean; whatsappError?: string };
/** A Page an ad can go on, with the addresses last used to publish on it. */
export type PageTarget = PageChoice & { privacyUrl: string; websiteUrl: string };

// Meta refuses an ad with an archived form.
const usable = (forms: ListedForm[]) => forms.filter((f) => f.status === "active" || f.status === "unknown").map(({ id, name }) => ({ id, name }));

/** The Pages an ad account may promote, or just the one asked for (with Instagram and the parts needed of them), read live; page tokens stay on the server. */
async function livePages(source: Source, adAccountId: string, { forms: leads = false, whatsapp: messages = false, only }: { forms?: boolean; whatsapp?: boolean; only?: string }): Promise<{ ok: true; pages: PageChoice[] } | { ok: false; error: string }> {
  const parts = (forms: Outcome<ListedForm[]> | null, whatsapp: Outcome<boolean> | null) => ({
    forms: forms?.ok ? usable(forms.value) : [],
    whatsapp: whatsapp?.ok === true && whatsapp.value,
    ...(forms?.ok === false && { formsError: readError(forms.error, source.kind) }),
    ...(whatsapp?.ok === false && { whatsappError: readError(whatsapp.error, source.kind) }),
  });
  if (source.kind === "native") {
    // The login may manage Pages of other clients too, whose ads this account cannot run.
    const [pages, promotable] = await Promise.all([graph.publishPages(source.credentials), graph.promotablePages(source.credentials, adAccountId)]);
    if (!pages.ok) return { ok: false, error: readError(pages.error, "native") };
    if (!promotable.ok) return { ok: false, error: readError(promotable.error, "native") };
    const { appSecret } = source.credentials;
    const withParts = await Promise.all(
      pages.value.filter((p) => promotable.value.has(p.id) && (!only || p.id === only)).map(async ({ token, ...p }) => ({
        ...p,
        ...parts(...(await Promise.all([leads && token ? graph.leadForms(appSecret, token, p.id) : null, messages && token ? graph.pageWhatsapp(appSecret, token, p.id) : null]))),
      })),
    );
    return { ok: true, pages: withParts };
  }
  const pages = await zernio.adIdentities(source.key, source.accountId, adAccountId);
  if (!pages.ok) return { ok: false, error: readError(pages.error, "zernio") };
  const withParts = await Promise.all(
    pages.value.filter((p) => !only || p.id === only).map(async (p) => ({
      ...p,
      ...parts(...(await Promise.all([leads ? zernio.pageLeadForms(source.key, source.accountId, p.id) : null, messages ? zernio.pageWhatsapp(source.key, source.accountId, adAccountId, p.id) : null]))),
    })),
  );
  return { ok: true, pages: withParts };
}

/** The pixels an ad account can count sales by, the one that heard from its website last first. */
async function livePixels(source: Source, adAccountId: string): Promise<{ ok: true; pixels: AdPixel[] } | { ok: false; error: string }> {
  const pixels = source.kind === "native" ? await graph.adPixels(source.credentials, adAccountId) : await zernio.adPixels(source.key, source.accountId, adAccountId);
  if (!pixels.ok) return { ok: false, error: readError(pixels.error, source.kind) };
  const fired = ({ lastFiredAt }: AdPixel) => Date.parse(lastFiredAt ?? "") || 0;
  return { ok: true, pixels: pixels.value.sort((a, b) => fired(b) - fired(a)) };
}

/** An ad set of an account as Meta has it now, when an ad could join it (`joinRefusal`), else why not. */
async function liveJoin(source: Source, ad: Parameters<typeof joinRefusal>[1], adsetId: string): Promise<Result<{ adset: LiveAdset }>> {
  const live = source.kind === "native" ? await graph.readJoinable(source.credentials, adsetId) : await zernio.readJoinable(source.key, source.accountId, adsetId);
  if (!live.ok) return { ok: false, error: readError(live.error, source.kind) };
  const refused = joinRefusal(live.value, ad);
  return refused ? { ok: false, error: refused } : { ok: true, adset: live.value };
}
export async function joinableAdset(ad: Parameters<typeof joinRefusal>[1], adsetId: string): Promise<Result<{ adset: LiveAdset }>> {
  const found = await writable(ad.accountId);
  return "error" in found ? { ok: false, error: found.error } : liveJoin(found.source, ad, adsetId);
}

/** The Pages an ad for a goal can go on, with the parts the goal needs and the addresses last used there; `only`: just that one, if it is among them. */
export async function pageTargets(source: Source, adAccountId: string, goal: Goal, only?: string): Promise<Result<{ pages: PageTarget[] }>> {
  const [live, saved] = await Promise.all([livePages(source, adAccountId, { forms: goal === "leads", whatsapp: goal === "messages", only }), readSetting("publish_pages", pagesStored)]);
  return live.ok ? { ok: true, pages: live.pages.map((p) => ({ ...p, privacyUrl: saved?.[p.id]?.privacyUrl ?? "", websiteUrl: saved?.[p.id]?.websiteUrl ?? "" })) } : live;
}

/** Where an ad of an account can go for its goal: its Pages with their parts and remembered addresses, the pixels a sale is counted by, and the campaigns it can join. */
export async function publishTargets(adAccountId: string, goal: Goal = "leads"): Promise<Result<{ pages: PageTarget[]; campaigns: JoinableCampaign[]; pixels: AdPixel[] }>> {
  const found = await writable(adAccountId);
  if ("error" in found) return { ok: false, error: found.error };
  const [live, campaigns, counted] = await Promise.all([
    pageTargets(found.source, adAccountId, goal),
    joinableCampaigns(adAccountId, goal),
    goal === "sales" ? livePixels(found.source, adAccountId) : { ok: true as const, pixels: [] },
  ]);
  if (!live.ok) return live;
  if (!counted.ok) return counted;
  return { ok: true, pages: live.pages, campaigns, pixels: counted.pixels };
}

/** Meta's rendering of the ad before anything exists (a read): the iframe address, or null when Meta has none, as for a video it does not have yet. */
export async function publishPreview(input: PublishInput, format: PreviewFormat): Promise<Result<{ src: string | null }>> {
  if (input.videoId) return { ok: true, src: null };
  const found = await writable(input.adAccountId);
  if ("error" in found) return { ok: false, error: found.error };
  const spec = { object_story_spec: storySpec(input, null) };
  const { source } = found;
  const result =
    source.kind === "native" ? await graph.creativePreview(source.credentials, input.adAccountId, spec, format) : await zernio.creativePreview(source.key, source.accountId, input.adAccountId, spec, format);
  return result.ok ? { ok: true, src: result.value } : { ok: false, error: readError(result.error, source.kind) };
}

// ---- Publishing

/** What the summary showed, as one value: the whole input but the compliance ticks, which are made beside it, and the plan made of it, with the ad set the ad joins as it was then. */
const summaryDigest = (input: PublishInput, plan: PublishPlan) => createHash("sha256").update(JSON.stringify({ ...input, acknowledged: null, plan })).digest("hex");

/**
 * The summary a member confirms before a publish: checks everything `startPublish` checks except the ticks (nothing is
 * created), answers the plan to show with the names of the Page and the Instagram account the ad runs as (null: none),
 * and records it under the input's key for 10 minutes, so only what the member saw can be published with that key.
 * `dsaMissing`: the ad is for the EU and the account does not say whom its ads are for, so Meta may refuse the ad set. It
 * only warns: a read that failed, or that Meta answers in another way, must not stop ads that work.
 */
export async function previewPublish(memberId: string, input: PublishInput): Promise<Result<{ plan: PublishPlan; pageName: string; instagram: string | null; dsaMissing: boolean }>> {
  const prepared = await prepare(input, { ticked: true });
  if (!prepared.ok) return prepared;
  const { plan, page, source, account } = prepared;
  await recordPreview([{ key: input.key, field: "publish", memberId, objectType: "ad_account", objectId: input.adAccountId, value: summaryDigest(input, plan), name: null }]);
  const inEu = !plan.adset && plan.countries.some((c) => EU_COUNTRIES.includes(c));
  const named = !inEu ? null : source.kind === "native" ? await graph.dsaDefaults(source.credentials, account.id) : await zernio.dsaDefaults(source.key, source.accountId, account.id);
  // Zernio runs an ad as the Instagram account linked to the Page also when none was asked for.
  return { ok: true, plan, pageName: page.name, instagram: plan.instagramId || source.kind === "zernio" ? (page.instagram?.username ?? null) : null, dsaMissing: named?.ok === true && !named.value };
}

/** `later`: runs the work of a publish with a video after the answer (it may take minutes); without it, before. `videoWaitMs`: how long to wait for Meta to process it. `follow`: only asks Zernio, once, about an open job, whoever it is for. */
export type RunOptions = { later?: (work: () => Promise<unknown>) => void; videoWaitMs?: number; follow?: boolean };

/** `publish`: with `already_made`, the one that made the ad of this draft. */
export type Started = { ok: true; id: string } | { ok: false; error: string; publish?: string };
/**
 * Starts a publish the member confirmed: needs the summary the member saw under the input's key (`previewPublish`),
 * checks the package, image and choices, builds the plan (refused while a compliance note is unticked), records it with
 * the Page's addresses, then runs it; refused when another publish of the same ad started since. The key is the publish id, so sending it twice starts it once. Answers the
 * publish id whenever one exists, even when a step failed.
 */
export async function startPublish(memberId: string, input: PublishInput, options: RunOptions = {}, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Started> {
  const [known] = await db.select({ createdById: adPublish.createdById }).from(adPublish).where(eq(adPublish.id, input.key));
  if (known) return known.createdById === memberId ? { ok: true, id: input.key } : { ok: false, error: "invalid" };
  const shown = await shownPreview(input.key, "publish", memberId, "ad_account", input.adAccountId);
  if (!shown) return { ok: false, error: "preview_expired" };
  const prepared = await prepare(input);
  if (!prepared.ok) return prepared;
  const { account, source, connectionId, version, plan } = prepared;
  if (shown.value !== summaryDigest(input, plan)) return { ok: false, error: "preview_expired" };
  let overtaken = false;
  let made: string | undefined;
  let started: Row | undefined;
  // What goes on after the answer asks this before each write.
  let stands: Allowed | null = null;
  try {
    await db.transaction(async (tx) => {
      stands = await confirmed(tx, memberId, allowed);
      if (!stands) return;
      // One publish of an ad at a time: whoever saw the summary before another one started looks again.
      await tx.select({ id: adBrief.id }).from(adBrief).where(eq(adBrief.id, version.briefId)).for("update");
      made = (await madeOf(version.briefId, tx))?.id;
      if (made) return;
      const { rows } = await tx.execute(sql`
        select 1 from ad_publish p, change_preview c
        where c.key = ${input.key} and c.field = 'publish' and p.brief_id = ${version.briefId} and p.id <> ${input.key} and p.created_at > c.expires_at - ${PREVIEW_FOR}::interval limit 1`);
      overtaken = rows.length > 0;
      if (overtaken) return;
      // Claimed from the start: one without a lease is one whose server stopped.
      [started] = await tx.insert(adPublish).values({
        id: input.key,
        briefId: version.briefId,
        copyVersionId: input.versionId,
        adAccountId: account.id,
        connectionId,
        source: source.kind,
        plan,
        createdById: memberId,
        runningUntil: sql`now() + ${LEASE}::interval`,
      }).returning();
      const newForm = plan.form?.kind === "new" ? plan.form : null;
      if (newForm || plan.goal === "traffic" || plan.goal === "sales") {
        const saved = (await readSetting("publish_pages", pagesStored)) ?? {};
        await writeSetting(tx, "publish_pages", { ...saved, [plan.pageId]: { privacyUrl: newForm?.privacyUrl ?? saved[plan.pageId]?.privacyUrl ?? "", websiteUrl: plan.websiteUrl } }, memberId);
      }
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return { ok: true, id: input.key };
  }
  if (!stands) return { ok: false, error: "unauthorized" };
  if (made) return made === input.key ? { ok: true, id: made } : { ok: false, error: "already_made", publish: made };
  if (overtaken || !started) return { ok: false, error: "preview_expired" };
  await runPublish(memberId, started, options, stands);
  return { ok: true, id: input.key };
}

/**
 * Whether the publish `p` made the ad of a draft of one screen (feature 035), or is making it: only until the draft moves on
 * (`single.passed`), and not one that failed, broke off with its server or was deleted. Whatever its state, one somebody works
 * on now (its lease) counts, one whose ad Zernio still makes (`jobRunning`, until `followJobs` ends it), and for as long as Zernio
 * keeps the key one whose ad Zernio was asked for without an answer: the same key then brings that ad. Any try with the key counts:
 * a later one refused for its rate says nothing about the first. The five steps have no such draft.
 */
export const madeFrom = (brief: SQL) => sql`p.brief_id = ${brief}.id and not (${brief}.flow->'single'->'passed' ? p.id::text) and (
  p.state = 'created' or (p.state <> 'deleted' and p.progress->'ad'->>'id' is not null)
  or (p.state <> 'deleted' and coalesce(p.running_until > now(), false))
  or (p.state <> 'deleted' and p.progress->'ad'->>'job' is not null and exists (select 1 from ad_change c where c.id::text = p.progress->'ad'->>'change' and c.state = 'pending'))
  or (p.source = 'zernio' and p.state <> 'deleted' and p.created_at > now() - ${CONTINUE_FOR}::interval and p.progress->'ad'->>'job' is null and exists (
    select 1 from ad_change c where c.object_id = p.id || ':ad' || coalesce(':' || ((p.progress->'ad'->>'emptied')::int + 1), '')
      and (c.state = 'pending' or c.error_code in ('change_unknown', 'interrupted')))))`;
/** That publish of a draft; null when it may still make its ad. `other`: not this one. */
export async function madeOf(briefId: string, on: Tx | typeof db = db, other: string | null = null): Promise<{ id: string; state: "running" | "created"; mine: string } | null> {
  const { rows } = await on.execute<{ id: string; done: boolean; mine: string }>(sql`
    select p.id, p.state = 'created' or p.progress->'ad'->>'id' is not null done, p.created_by_id mine from ad_brief b join ad_publish p on ${madeFrom(sql`b`)} where b.id = ${briefId} and p.id is distinct from ${other}::uuid order by p.created_at desc limit 1`);
  return rows[0] ? { id: rows[0].id, state: rows[0].done ? "created" : "running", mine: rows[0].mine } : null;
}

/** The later try that made the ad this publish was for, before the draft moved on from both of them. */
async function replaced(id: string, on: Tx | typeof db): Promise<string | null> {
  const { rows } = await on.execute<{ id: string }>(sql`
    select later.id from ad_publish p join ad_brief b on b.id = p.brief_id join ad_publish later on later.brief_id = b.id and later.created_at > p.created_at
    where p.id = ${id} and p.progress->'ad'->>'id' is null and b.flow->'single'->'passed' ?& array[p.id::text, later.id::text] and later.progress->'ad'->>'id' is not null limit 1`);
  return rows[0]?.id ?? null;
}

/** The account, connection, version and plan of an input, or why it cannot be published (nothing is sent); `ticked`: as if every compliance note was. */
async function prepare(input: PublishInput, { ticked = false } = {}) {
  const found = await writable(input.adAccountId);
  if ("error" in found) return { ok: false as const, error: found.error };
  const { account, source, connectionId } = found;
  const [version] = await db
    .select({ briefId: adCopyVersion.briefId, pkg: adCopyVersion.content, language: sql<"pl" | "en">`${adBrief.brief}->>'language'` })
    .from(adCopyVersion)
    .innerJoin(adBrief, eq(adBrief.id, adCopyVersion.briefId))
    .where(eq(adCopyVersion.id, input.versionId));
  const [image] = await db
    .select({ id: adImage.id })
    .from(adImage)
    .leftJoin(adVideo, eq(adVideo.id, adImage.videoId))
    // Any picture or video of the same ad: correcting its text makes a new version, and the picture stays.
    .innerJoin(adCopyVersion, and(eq(adCopyVersion.briefId, sql`coalesce(${adImage.briefId}, ${adVideo.briefId})`), eq(adCopyVersion.id, input.versionId)))
    .where(and(eq(adImage.id, input.imageId), eq(adImage.status, "done"), input.videoId ? eq(adImage.videoId, input.videoId) : isNull(adImage.videoId)));
  const video = input.videoId ? await readyVideo(input.videoId) : null;
  if (!version || !image || (input.videoId && !video)) return { ok: false as const, error: "not_found" };
  if (source.kind === "zernio" && ((await pictureBytes(input.imageId)) ?? 0) > MAX_PHOTO) return { ok: false as const, error: "photo_too_large" };
  const pkg = version.pkg as CopyPackage;
  const { goal, campaign: chosenCampaign, form: chosenForm, chat } = input;
  const joined = chosenCampaign.kind === "existing" ? (await joinableCampaigns(account.id, goal)).find((c) => c.id === chosenCampaign.id) : null;
  const existingCampaign = joined ? { id: joined.id, name: joined.name } : null;
  const adsetId = joinedAdsetId(input);
  if (joined && !adsetId && !joined.newAdset) return { ok: false as const, error: "campaign_budget" };
  // Zernio takes a new ad set's budget in whole units of whatever currency the account really has, and what an ad that joins one may spend is shown in ours.
  const wrong = await currencyProblem(source, { adAccountId: account.id, currency: account.currency });
  if (wrong) return { ok: false as const, error: wrong };
  let adset: JoinedAdset | null = null;
  if (joined && adsetId) {
    const join = await liveJoin(source, { accountId: account.id, campaignId: joined.id, goal, pageId: input.pageId, app: chat?.app }, adsetId);
    if (!join.ok) return join;
    adset = joinedPart(join.adset);
  }
  let pixel: { id: string; name: string } | null = null;
  const live = await livePages(source, account.id, { forms: goal === "leads" && chosenForm?.kind === "existing", whatsapp: chat?.app === "whatsapp", only: input.pageId });
  if (!live.ok) return live;
  const [page] = live.pages;
  if (!page || (input.instagramId && page.instagram?.id !== input.instagramId)) return { ok: false as const, error: "not_found" };
  const existingForm = page.forms.find((f) => chosenForm?.kind === "existing" && f.id === chosenForm.id) ?? null;
  // The chat's app must still be on the Page: nothing is created for a chat nobody can open.
  if (page.whatsappError) return { ok: false as const, error: page.whatsappError };
  if ((chat?.app === "whatsapp" && !page.whatsapp) || (chat?.app === "instagram" && !input.instagramId)) return { ok: false as const, error: "not_found" };
  if (goal === "sales" && !adsetId) {
    const counting = await livePixels(source, account.id);
    if (!counting.ok) return counting;
    const found = counting.pixels.find((p) => p.id === input.pixel?.id);
    pixel = found ? { id: found.id, name: found.name } : null;
  }
  const acknowledged = ticked ? (pkg.ads[input.adIndex]?.compliance.map((_, i) => i) ?? []) : input.acknowledged;
  const built = buildPlan({ ...input, acknowledged }, {
    source: source.kind,
    currency: account.currency,
    timeZone: account.timeZone,
    today: syncWindow(account.timeZone).until,
    pkg,
    language: version.language === "en" ? "en" : "pl",
    existingCampaign,
    existingForm,
    adset,
    pixel,
    video,
  });
  if (!built.ok) return built;
  return { ok: true as const, account, source, connectionId, version, plan: built.plan, page };
}

type Row = typeof adPublish.$inferSelect;

/** Claims a publish for one run (a lease, so two runs never send the same step); null while another run holds it. */
async function claim(id: string, states: Row["state"][], on: Tx | typeof db = db, set: PgUpdateSetSource<typeof adPublish> = {}) {
  const [row] = await on
    .update(adPublish)
    .set({ runningUntil: sql`now() + ${LEASE}::interval`, updatedAt: new Date(), ...set })
    .where(and(eq(adPublish.id, id), inArray(adPublish.state, states), or(isNull(adPublish.runningUntil), sql`${adPublish.runningUntil} < now()`)))
    .returning();
  return row ?? null;
}

const release = (id: string, state: Row["state"], errorCode: string | null, progress?: Progress) =>
  db
    .update(adPublish)
    .set({ state, errorCode, runningUntil: null, updatedAt: new Date(), ...(progress && { progress }) })
    .where(eq(adPublish.id, id));

// A summary is confirmed for a day at most: Zernio's keys "last 24 hours from their first use" (docs.zernio.com/guides/idempotency), so a step sent again later could make a second ad.
const CONTINUE_FOR = "24 hours";
// One of a draft of one screen (feature 035) ends a little before the key does: the checks before its ad take time as well. Its draft is held for the whole day all the same (`madeFrom`).
const CONTINUE_ONE_FOR = "23 hours 55 minutes";
const tooOld = sql<boolean>`${adPublish.createdAt} < now() - case when exists (select 1 from ad_brief b where b.id = ${adPublish.briefId} and jsonb_typeof(b.flow->'single') = 'object') then ${CONTINUE_ONE_FOR}::interval else ${CONTINUE_FOR}::interval end`;
/** Why a member may not finish a publish, or null: only the one who confirmed its summary may, and only for a day; anybody else confirms a summary of their own. */
const continueProblem = (row: { createdById: string; old: boolean }, memberId: string) => (row.createdById !== memberId ? "publish_not_yours" : row.old ? "publish_too_old" : null);
/** Zernio is still making the ad, as far as anybody read. Its job may be followed by any member at any time: that sends nothing. */
const jobRunning = ({ ad }: Progress, changes: { id: string; state: string }[]) => Boolean(ad?.job && !ad.id && changes.some((c) => c.id === ad.change && c.state === "pending"));

/** Continues a publish after its last finished step ("Spróbuj dalej"); `running`: its video is on the way, and the page shows how it goes. */
export async function continuePublish(memberId: string, id: string, options: RunOptions = {}, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result<{ running: boolean }>> {
  const found = await db.transaction(async (tx) => {
    const stands = await confirmed(tx, memberId, allowed);
    if (!stands) return { error: "unauthorized" };
    const [{ briefId } = { briefId: null }] = await tx.select({ briefId: adPublish.briefId }).from(adPublish).where(eq(adPublish.id, id));
    // The draft first, as a creation does it: one of the two sees that the other makes the ad.
    if (briefId) await tx.select({ id: adBrief.id }).from(adBrief).where(eq(adBrief.id, briefId)).for("update");
    // Then the publish, before its job is looked at: one that another run closed meanwhile would be sent again.
    const [row] = await tx.select({ createdById: adPublish.createdById, progress: adPublish.progress, old: tooOld }).from(adPublish).where(eq(adPublish.id, id)).for("update");
    if (!row) return { error: "not_found" };
    const made = briefId !== null && ((await madeOf(briefId, tx, id)) !== null || (await replaced(id, tx)) !== null);
    const refused = options.follow ? "publish_busy" : continueProblem(row, memberId) ?? (made ? "already_made" : null);
    const change = row.progress.ad?.change;
    // Following the job sends nothing: anybody may, at any time.
    if (refused && !jobRunning(row.progress, change ? await tx.select({ id: adChange.id, state: adChange.state }).from(adChange).where(eq(adChange.id, change)) : [])) return { error: refused };
    // The last failure is over: every page shows that it goes on.
    const claimed = await claim(id, UNFINISHED, tx, { state: "running", errorCode: null });
    return claimed ? { stands, claimed } : { error: refused ?? "publish_busy" };
  });
  return "error" in found ? { ok: false, error: found.error ?? "invalid" } : runPublish(memberId, found.claimed, options, found.stands);
}

/** How often the worker asks about a job, and how many times in a row Zernio must say that there is none. */
const ASK_EVERY = "10 minutes";
const TIMES_GONE = 3;
/** Zernio marks an ad job that takes over an hour as failed, and keeps every job for 72 hours at least (`GET /jobs/{jobId}`): what nobody read by then is lost. */
const JOB_KEPT = "72 hours";
/**
 * For the worker: asks Zernio about the open jobs of drafts of one screen (feature 035), so that an ad that got finished is found
 * without anybody pressing. It only reads and records: it never makes or continues anything. An ad whose outcome nobody can learn
 * ends as unknown: a job Zernio does not know after the day a publish may be continued for, any other after `JOB_KEPT` (no answer
 * says nothing about a job), and a request nobody saw the answer of after that day. The draft may then make another; the first,
 * if it was made all the same, comes with the sync that follows. Answers how many ended so.
 */
export async function followJobs(signal?: AbortSignal): Promise<number> {
  const { rows } = await db.execute<{ id: string; brief: string; change: string; member: string; job: boolean; old: boolean; spent: boolean }>(sql`
    select p.id, b.id brief, c.id change, p.created_by_id member, p.progress->'ad'->>'job' is not null job,
      c.requested_at < now() - ${CONTINUE_FOR}::interval old, c.requested_at < now() - ${JOB_KEPT}::interval spent
    from ad_publish p join ad_brief b on b.id = p.brief_id join ad_change c on c.id::text = p.progress->'ad'->>'change'
    where p.state in ('running', 'failed') and p.progress->'ad'->>'id' is null and c.state = 'pending'
      and case when p.progress->'ad'->>'job' is null then c.requested_at < now() - ${CONTINUE_FOR}::interval else p.updated_at < now() - ${ASK_EVERY}::interval end
      and jsonb_typeof(b.flow->'single') = 'object' and coalesce(p.running_until < now(), true)
    order by p.updated_at limit 3`);
  let ended = 0;
  await eachAlone("ads-open: an ad", rows, async ({ id, brief, change, member, job, old, spent }) => {
    if (job) await continuePublish(member, id, { follow: true }, async () => true);
    if (!old) return;
    const lost = await db.transaction(async (tx) => {
      // The draft first, then the publish, as everybody else.
      await tx.select({ id: adBrief.id }).from(adBrief).where(eq(adBrief.id, brief)).for("update");
      const [row] = await tx
        .select({ progress: adPublish.progress })
        .from(adPublish)
        .where(and(eq(adPublish.id, id), inArray(adPublish.state, UNFINISHED), sql`coalesce(${adPublish.runningUntil} < now(), true)`))
        .for("update");
      if (!row || (job && !spent && (row.progress.ad?.gone ?? 0) < TIMES_GONE)) return false;
      const [open] = await tx.select({ id: adChange.id }).from(adChange).where(and(eq(adChange.id, change), eq(adChange.state, "pending")));
      // Zernio has just said what became of it.
      if (!open) return false;
      await closeChange(change, { errorCode: "outcome_unknown" }, tx);
      await tx.update(adPublish).set({ state: "failed", errorCode: "outcome_unknown", runningUntil: null, updatedAt: new Date() }).where(eq(adPublish.id, id));
      return true;
    });
    if (lost) ended++;
  }, signal);
  return ended;
}

/**
 * How a publish is continued or deleted: only through the connection it ran on (same id and kind), since its plan,
 * history rows and created ids belong to that connection; otherwise an error code.
 */
async function sameConnection(row: Row) {
  const found = await writable(row.adAccountId);
  if ("error" in found) return found;
  return found.connectionId === row.connectionId && found.source.kind === row.source ? found : { error: "reconnect_required" };
}

const UNFINISHED: Row["state"][] = ["running", "failed"];
/** Runs the steps not finished yet of a publish claimed for it; with a video still to be sent `later`, when there is such a thing. `stands`: asked before each write whether what the member confirmed may still go. */
async function runPublish(memberId: string, row: Row, { later, videoWaitMs = VIDEO_WAIT_MS, follow = false }: RunOptions, stands: Allowed): Promise<Result<{ running: boolean }>> {
  if (later && row.plan.video && !row.progress.video?.id) {
    later(() => runSteps(memberId, row, videoWaitMs, stands, follow));
    return { ok: true, running: true };
  }
  const result = await runSteps(memberId, row, videoWaitMs, stands, follow);
  return result.ok ? { ok: true, running: false } : result;
}

/** The steps of a claimed publish, in order; stops at the first that fails, recording why. */
async function runSteps(memberId: string, row: Row, videoWaitMs: number, stands: Allowed, follow: boolean): Promise<Result> {
  const { id } = row;
  const found = await sameConnection(row);
  if ("error" in found) {
    await release(id, "failed", found.error);
    return { ok: false, error: found.error };
  }
  const progress: Progress = { ...row.progress };
  for (const step of publishSteps(row.plan)) {
    if (progress[step]?.id) continue;
    const run = { row, step, progress, source: found.source, memberId, stands, follow };
    const problem = step === "video" && !follow ? await sendVideo(run, videoWaitMs) : await runStep(run);
    if (problem) {
      await release(id, "failed", problem, progress);
      if (row.briefId) await keepMade(row.briefId, { ...row, progress, created: false });
      return { ok: false, error: problem };
    }
  }
  await cacheCreated(row, progress);
  await release(id, "created", await readsBack(row, progress, found.source), progress);
  if (row.briefId) await keepMade(row.briefId, { ...row, progress, created: true });
  return { ok: true };
}

/**
 * Whether the ad shows what was sent (feature 035): its button, its form or address with the parameters, and one text. A code
 * beside "created" says that it does not (`creative_differs`), or that nobody knows (`creative_unread`): it cannot be read
 * yet, has a shape this app does not know, or a value is not there (Zernio may answer a creative that is not whole yet).
 * But a lead ad that has its button and no form differs: nobody could leave a contact.
 */
async function readsBack({ plan }: Row, progress: Progress, source: Source): Promise<"creative_differs" | "creative_unread" | null> {
  const adId = progress.ad?.id ?? "";
  const live = source.kind === "native" ? await graph.readEditableAd(source.credentials, adId) : await zernio.readEditableAd(source.key, source.accountId, adId);
  if (!live.ok || !live.value.creative) return "creative_unread";
  const { fixed, values } = adShape(live.value.creative, source.kind);
  if (fixed) return fixed === "dynamic" ? "creative_differs" : "creative_unread";
  const { goal = "leads", urlTags = [] } = plan;
  const { url_tags: tags } = live.value.creative;
  const parts: { there: boolean; same: () => boolean }[] = [{ there: values.button !== null, same: () => values.button === plan.cta }];
  if (goal === "leads") parts.push({ there: values.form !== null || values.button !== null, same: () => values.form === formId(plan, progress) });
  if (goal === "traffic" || goal === "sales") {
    parts.push({ there: values.link !== null, same: () => sameAddress(values.link ?? "", plan.websiteUrl) });
    // Natively a creative comes whole: one with its button and address that has no parameters has lost them.
    const whole = source.kind === "native" && values.button !== null && values.link !== null;
    parts.push({ there: typeof tags === "string" || !urlTags.length || whole, same: () => sameTags(typeof tags === "string" ? tags : "", tagsText(urlTags)) });
  }
  return parts.some(({ there, same }) => there && !same()) ? "creative_differs" : parts.every(({ there }) => there) ? null : "creative_unread";
}
/** By what they say: each side may encode a character the other leaves as it is, and what was read need not be what we would write. */
const sameTags = (a: string, b: string) => canonical([...new URLSearchParams(a)]) === canonical([...new URLSearchParams(b)]);
const sameAddress = (a: string, b: string) => URL.canParse(a) && new URL(a).href === new URL(b).href;

/** Notes how far a run got, and that it goes on. */
const saveProgress = (id: string, progress: Progress, tx: Tx | typeof db = db) => tx.update(adPublish).set({ progress, runningUntil: sql`now() + ${LEASE}::interval`, updatedAt: new Date() }).where(eq(adPublish.id, id));
/** How a step ended, in its row and in the publish together: a row that says "applied" without its id in the progress would be made a second time. */
const settleStep = (id: string, progress: Progress, changeId: string, outcome: Parameters<typeof closeChange>[1]) =>
  db.transaction(async (tx) => {
    await closeChange(changeId, outcome, tx);
    await saveProgress(id, progress, tx);
  });

/** The campaign a step belongs to, once known. */
const campaignOf = (plan: PublishPlan, progress: Progress) => (plan.campaign.kind === "existing" ? plan.campaign.id : (progress.campaign?.id ?? null));

const STEP_NAMES: Record<PublishStep, (plan: PublishPlan) => string> = {
  image: (p) => `adtsunami-${p.imageId.slice(0, 8)}`,
  video: (p) => `adtsunami-${p.video?.id.slice(0, 8)}`,
  form: (p) => p.form?.name ?? "",
  campaign: (p) => p.campaign.name,
  adset: (p) => p.adsetName,
  creative: (p) => p.adName,
  ad: (p) => p.adName,
};

/** A failed create as a code members see; natively an outcome that may have landed is `outcome_unknown`. */
function createError(source: Source["kind"], result: HttpResult): string {
  const error = source === "native" ? graph.classifyGraphError(result, true) : zernio.classifyZernioError(result);
  if (error.kind === "invalid" && ZERNIO_BILLING.has(error.code)) return error.code;
  if (source === "zernio" && result.ok && result.status === 403) return "no_write_permission";
  if (error.kind === "rate_limited") return "provider_limit";
  if (error.kind === "transient") return source === "native" ? "outcome_unknown" : "zernio_unavailable";
  if (error.kind === "auth") return /^meta_(10|2\d\d)$/.test(error.code) || error.code === "zernio_key_scope" ? "no_write_permission" : "reconnect_required";
  return error.code;
}

const createdId = z.object({ id: z.string().regex(/^\d{1,32}$/) });
const nativeImage = z.object({ images: z.record(z.string(), z.object({ hash: z.string().regex(/^[0-9a-f]{16,64}$/), url: z.string().max(2000) })) });
const zernioImage = z.object({ image: z.object({ hash: z.string().regex(/^[0-9a-f]{16,64}$/), url: z.string().max(2000) }) });
const zernioJob = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

/** What a successful create answered: the object's id (an image's hash and URL, Zernio's ad job); null when unreadable. */
export function created(source: Source["kind"], step: PublishStep, body: unknown): Omit<StepProgressDone, "change"> | null {
  if (step === "image") {
    const image = source === "native" ? Object.values(nativeImage.safeParse(body).data?.images ?? {})[0] : zernioImage.safeParse(body).data?.image;
    return image ? { id: image.hash, hash: image.hash, url: image.url } : null;
  }
  if (source === "zernio" && step === "ad") {
    const job = zernioJob.safeParse(body).data;
    return job ? { job: job.id } : null;
  }
  const id = createdId.safeParse(body).data?.id;
  return id ? { id } : null;
}
type StepProgressDone = NonNullable<Progress[PublishStep]>;

type StepRun = { row: Row; step: PublishStep; progress: Progress; source: Source; memberId: string; stands: Allowed; follow: boolean };

/** The video's step: in the account's library and processed by Meta, or why not; what is on its way is waited for on the next try. */
async function sendVideo({ row, progress, source, memberId, stands }: StepRun, waitMs: number): Promise<string | null> {
  const { plan, connectionId, adAccountId } = row;
  const sent = await videoInLibrary({ source, connectionId, adAccountId, campaignId: campaignOf(plan, progress), memberId }, plan.video?.id ?? "", {
    waitMs,
    stands,
    onChange: (change) => {
      progress.video = { change };
      return saveProgress(row.id, progress);
    },
  });
  if ("error" in sent) return sent.error;
  progress.video = { ...progress.video, id: sent.id };
  await saveProgress(row.id, progress);
  return null;
}

/** One step: resumes what an earlier attempt left (Zernio's job), records the change, sends it, records what Meta made. */
async function runStep({ row, step, progress, source, memberId, stands, follow }: StepRun): Promise<string | null> {
  const { plan } = row;
  const earlier = progress[step];
  if (earlier?.change) {
    const [last] = await db.select({ state: adChange.state, errorCode: adChange.errorCode }).from(adChange).where(eq(adChange.id, earlier.change));
    if (last?.state === "pending" && earlier.job && source.kind === "zernio") return followJob({ row, progress, source, follow }, earlier.change, earlier.job);
    if (last?.state === "pending") await closeChange(earlier.change, { errorCode: "interrupted" });
    // Zernio answers a step's key with what it made, but for a job whose own outcome it does not know.
    const unknown = last?.errorCode === "outcome_unknown" || (source.kind === "native" && (last?.state === "pending" || last?.errorCode === "interrupted"));
    if (unknown && NO_BLIND_RETRY[step]) return "outcome_unknown";
    // The same key would only bring the same refusal back, and a new one could make a second ad.
    if (last?.errorCode === "publish_parts_left") return "publish_parts_left";
  }
  // Whatever the steps say: who only follows a job writes nothing.
  if (follow) return "publish_waiting";
  if (step === "ad" && plan.adset) {
    // The member confirmed the ad set as the summary showed it; since then a video or another try may have taken hours.
    const now = await liveJoin(source, { accountId: row.adAccountId, campaignId: campaignOf(plan, progress) ?? "", goal: plan.goal ?? "leads", pageId: plan.pageId, app: plan.chat?.app }, plan.adset.id);
    if (!now.ok) return now.error;
    if (canonical(joinedPart(now.adset)) !== canonical(plan.adset)) return "adset_changed";
  }

  let auth = writeAuth(source);
  if (source.kind === "native" && step === "form") {
    const pages = await graph.publishPages(source.credentials);
    if (!pages.ok) return readError(pages.error, "native");
    const token = pages.value.find((p) => p.id === plan.pageId)?.token;
    if (!token) return "page_not_found";
    auth = { bearer: token, appsecretProof: graph.appsecretProof(token, source.credentials.appSecret) };
  }

  const body = source.kind === "native" ? nativeBody(step, plan, progress) : zernioBody(step, plan, progress);
  const emptied = earlier?.emptied ?? 0;
  const change = await db.transaction(async (tx) => {
    const [made] = await tx
      .insert(adChange)
      .values({
        connectionId: row.connectionId,
        source: source.kind,
        adAccountId: row.adAccountId,
        campaignId: campaignOf(plan, progress),
        objectType: OBJECT[step],
        // Zernio's key for the step (`writeRequest`).
        objectId: `${row.id}:${step}${emptied ? `:${emptied + 1}` : ""}`,
        objectName: STEP_NAMES[step](plan).slice(0, 255),
        field: "create",
        before: "",
        after: JSON.stringify(body),
        currency: step === "adset" || (step === "ad" && source.kind === "zernio") ? plan.currency : null,
        requestedBy: memberId,
        idempotencyKey: randomUUID(),
      })
      .returning({ id: adChange.id });
    progress[step] = { change: made.id, ...(emptied && { emptied }) };
    await saveProgress(row.id, progress, tx);
    if (await stands(tx)) return made;
    // Recorded and closed at once: the history and the team see what was not made any more.
    await closeChange(made.id, { errorCode: ACCESS_ENDED }, tx);
    return null;
  });
  if (!change) return ACCESS_ENDED;

  const result = await adsWrite(change.id, auth);
  if (!result.ok || result.status < 200 || result.status >= 300) {
    const code = createError(source.kind, result);
    // Not `outcome_unknown`: the step's key makes trying again safe through Zernio.
    await closeChange(change.id, { errorCode: code === "zernio_unavailable" ? "change_unknown" : code });
    return code.startsWith("meta_") ? "publish_refused" : code;
  }
  const made = created(source.kind, step, result.body);
  if (!made) {
    await closeChange(change.id, { errorCode: source.kind === "native" ? "outcome_unknown" : "change_unknown" });
    return source.kind === "native" ? "outcome_unknown" : "zernio_unavailable";
  }
  if (!made.id) {
    progress[step] = { ...progress[step], job: made.job };
    await saveProgress(row.id, progress);
    return followJob({ row, progress, source, follow }, change.id, made.job ?? "");
  }
  progress[step] = { change: change.id, ...made };
  await settleStep(row.id, progress, change.id, { readBack: made.id });
  return null;
}

/** Waits for Zernio's ad job (about 15 s at most; `follow`: one short question): its ids on success; still running is kept for the next attempt. */
async function followJob({ row, progress, source, follow }: Pick<StepRun, "row" | "progress" | "source" | "follow">, changeId: string, jobId: string): Promise<string | null> {
  if (source.kind !== "zernio") return "invalid";
  for (let n = 0; n < (follow ? 1 : JOB_POLLS); n++) {
    if (n > 0) await sleep(JOB_POLL_MS);
    const job = await zernio.adJob(source.key, jobId, follow ? { timeoutMs: 10_000 } : {});
    if (!job.ok) {
      if (follow && /^zernio_(resource_not_found|http_404)/.test(job.error.kind === "invalid" ? job.error.code : "")) progress.ad = { ...progress.ad, gone: (progress.ad?.gone ?? 0) + 1 };
      return readError(job.error, "zernio");
    }
    if (progress.ad?.gone) progress.ad = { ...progress.ad, gone: undefined };
    const { status, adId, adsetId, campaignId, error, details } = job.value;
    if (status === "failed") {
      // Zernio lost its work half-way: the ad may be there.
      const lost = error === "zernio_outcome_unknown" || error === "zernio_job_abandoned";
      const nothing = !lost && leftNothing(details);
      if (nothing) progress.ad = { change: changeId, emptied: (progress.ad?.emptied ?? 0) + 1 };
      await settleStep(row.id, progress, changeId, { errorCode: lost ? "outcome_unknown" : nothing ? (error ?? "zernio_job_failed") : "publish_parts_left" });
      return lost ? "outcome_unknown" : nothing ? "publish_refused" : "publish_parts_left";
    }
    if (status === "succeeded" && adId) {
      progress.ad = { change: changeId, job: jobId, id: adId };
      // An ad set the ad joined is not this publish's: "Delete created" must never see it.
      if (!row.plan.adset) Object.assign(progress, await jobParents(row, source, adsetId, campaignId));
      await settleStep(row.id, progress, changeId, { readBack: adId });
      return null;
    }
  }
  return "publish_waiting";
}

/**
 * The ad set (and new campaign) Zernio's job says it made, kept only when a live read shows the ad set in this
 * publish's account (and in that campaign): a later "Delete created" never reaches an object of another account.
 */
async function jobParents(row: Row, source: Source, adsetId: string | null, campaignId: string | null): Promise<Pick<Progress, "adset" | "campaign">> {
  if (!adsetId || !/^\d{1,32}$/.test(adsetId)) return {};
  const live = await read(source, { type: "adset", id: adsetId });
  if (!live.ok || live.value.accountId !== row.adAccountId) return {};
  const ownCampaign = row.plan.campaign.kind === "new" && campaignId !== null && live.value.campaignId === campaignId;
  return { adset: { id: adsetId }, ...(ownCampaign && { campaign: { id: campaignId } }) };
}

/** Our copy of the new campaign, ad set and ad (paused), so their pages and the 014 controls know them before a sync. */
async function cacheCreated(row: Row, progress: Progress) {
  const { plan } = row;
  const campaignId = campaignOf(plan, progress);
  const adsetId = plan.adset?.id ?? progress.adset?.id;
  const adId = progress.ad?.id;
  const [image] = await db.select({ bytes: adImage.image, type: adImage.imageType }).from(adImage).where(eq(adImage.id, plan.imageId));
  const now = new Date();
  await db.transaction(async (tx) => {
    if (plan.campaign.kind === "new" && campaignId) {
      await tx.insert(campaign).values({ id: campaignId, adAccountId: row.adAccountId, name: plan.campaign.name, objective: OBJECTIVES[plan.goal ?? "leads"][0], status: "paused", statusAt: now }).onConflictDoNothing();
    }
    const paused = { ownStatus: "paused", effectiveStatus: "PAUSED", statusAt: now } as const;
    if (campaignId && adsetId && !plan.adset) await tx.insert(adset).values({ id: adsetId, campaignId, adAccountId: row.adAccountId, name: plan.adsetName, dailyBudget: metaAmountToMajor(BigInt(plan.dailyBudget), plan.currency), ...paused }).onConflictDoNothing();
    if (!adId) return;
    await tx
      .insert(ad)
      .values({
        id: adId,
        adAccountId: row.adAccountId,
        campaignId,
        adsetId: adsetId ?? null,
        name: plan.adName,
        adsetName: plan.adsetName,
        campaignName: plan.campaign.name,
        creativeId: progress.creative?.id ?? null,
        status: "paused",
        ...paused,
        creative: { format: plan.video ? "video" : "image", title: plan.headline, body: plan.primaryText, description: plan.description || null, cta: plan.cta, linkUrl: plan.websiteUrl, pageId: plan.pageId, leadFormId: formId(plan, progress) || null, cards: [], videoId: progress.video?.id ?? null, bodies: [], titles: [] },
        creativeFetchedAt: now,
        fetchedAt: now,
      })
      .onConflictDoNothing();
    if (image?.bytes && image.type) await tx.insert(adMedia).values({ adId, position: 0, bytes: image.bytes, type: image.type }).onConflictDoNothing();
  });
}

// ---- Deleting what a publish created

type Created = { type: AdObject; id: string; name: string };

/** The campaign and ad set (when this publish made them) and ad a publish created, top first. */
function createdObjects(row: Pick<Row, "plan" | "progress">): Created[] {
  const { plan, progress } = row;
  const objects: { type: AdObject; id: string | undefined; name: string }[] = [
    { type: "campaign", id: plan.campaign.kind === "new" ? progress.campaign?.id : undefined, name: plan.campaign.name },
    { type: "adset", id: progress.adset?.id, name: plan.adsetName },
    { type: "ad", id: progress.ad?.id, name: plan.adName },
  ];
  return objects.filter((o): o is Created => Boolean(o.id));
}

const adsetAds = z.object({ ads: z.object({ data: z.array(z.object({ id: z.string() })).max(200) }).optional() });

// The codes of a create that may have been made all the same (the last two closed Zernio's before `change_unknown` did).
const MAYBE_MADE: string[] = [...UNKNOWN_OUTCOMES, "publish_parts_left", "zernio_unavailable", "invalid_response"];
/** Why nobody knows yet whether a campaign, ad set or ad of this publish exists: it is still being made, or its answer never came; null when all is known. */
async function unfinished({ progress }: Pick<Row, "progress">): Promise<string | null> {
  const open = (["campaign", "adset", "ad"] as const).flatMap((step) => (progress[step]?.change && !progress[step].id ? [progress[step].change] : []));
  if (!open.length) return null;
  const changes = await db.select({ id: adChange.id, state: adChange.state, errorCode: adChange.errorCode }).from(adChange).where(inArray(adChange.id, open));
  if (jobRunning(progress, changes)) return "publish_waiting";
  return changes.some((c) => c.state !== "failed" || MAYBE_MADE.includes(c.errorCode ?? "")) ? "delete_unknown" : null;
}

/** The ids of the ads an ad set holds now (natively; Meta lists no deleted ones). */
async function adsIn(credentials: graph.NativeCredentials, adsetId: string): Promise<Outcome<string[]>> {
  const result = await adsRequest("meta", "GET", `/${adsetId}`, { bearer: credentials.token, query: { fields: ADSET_ADS_FIELDS, appsecret_proof: graph.appsecretProof(credentials.token, credentials.appSecret) } });
  if (!result.ok || result.status !== 200) return { ok: false, error: graph.classifyGraphError(result, false) };
  const parsed = adsetAds.safeParse(result.body);
  return parsed.success ? { ok: true, value: parsed.data.ads?.data.map((a) => a.id) ?? [] } : { ok: false, error: { kind: "invalid", code: "invalid_response" } };
}

/**
 * What of a publish's objects (top first) is still there, read live: all of it must be paused. What an archived or
 * deleted one held went with it. `missing`: Meta does not know one of them, which does not say that it was deleted.
 */
async function remaining(source: Source, adAccountId: string, objects: Created[]): Promise<{ lives: Map<string, LiveObject>; missing: boolean } | { error: string }> {
  const lives = new Map<string, LiveObject>();
  let missing = false;
  for (const object of objects) {
    const seen = await lookAtSwitch(source, object, adAccountId);
    if (!seen.ok) return { error: readError(seen.error, source.kind) };
    const { object: live, value } = seen.value;
    if (isGone(value)) break;
    if (!live) {
      missing = true;
      continue;
    }
    if (value !== "paused") return { error: "not_paused" };
    lives.set(object.id, live);
  }
  return { lives, missing };
}
const isGone = (value: string | null) => value === "archived" || value === "deleted";

/**
 * The highest object still there (`lives`) that natively deleting takes nothing else with: the campaign when its only
 * ad set is this publish's and that ad set's only ad is this publish's, else the ad set when its only ad is ours, else the ad.
 */
async function ownTop(credentials: graph.NativeCredentials, objects: Created[], lives: Map<string, LiveObject>): Promise<Created | { error: string }> {
  const [campaignLeft, adsetLeft, adLeft] = (["campaign", "adset", "ad"] as const).map((type) => objects.find((o) => o.type === type && lives.has(o.id)));
  const ours = new Set(objects.map((o) => o.id));
  let adsetOurs = !adsetLeft;
  if (adsetLeft) {
    const ads = await adsIn(credentials, adsetLeft.id);
    if (!ads.ok) return { error: readError(ads.error, "native") };
    adsetOurs = ads.value.every((ad) => ours.has(ad));
  }
  const campaignOurs = campaignLeft && adsetOurs && (lives.get(campaignLeft.id)?.adsets ?? []).every((s) => ours.has(s.id));
  return (campaignOurs ? campaignLeft : adsetOurs ? (adsetLeft ?? adLeft) : adLeft) ?? { error: "not_only_ours" };
}

/** What "Delete created" may delete as everything is now, read live, or why it may not; `gone` when nothing is left (`missing`: not found, instead of reported as deleted). */
async function deletable(source: Source, { adAccountId, plan, progress }: Pick<Row, "adAccountId" | "plan" | "progress">, objects: Created[]): Promise<Created | { error: string } | { gone: "deleted" | "missing" }> {
  const left = await remaining(source, adAccountId, objects);
  if ("error" in left) return left;
  const { lives, missing } = left;
  if (!lives.size) return { gone: missing ? "missing" : "deleted" };
  if (source.kind === "native") return ownTop(source.credentials, objects, lives);
  // Zernio takes an ad set or a campaign it once made away with its last ad: one that was there before must keep another.
  const joined = plan.adset ? ({ type: "adset", id: plan.adset.id } as const) : plan.campaign.kind === "existing" ? ({ type: "campaign", id: plan.campaign.id } as const) : null;
  if (joined) {
    const held = await readTree(source, joined);
    if (!held.ok) return { error: readError(held.error, source.kind) };
    if (held.value.ads.every((a) => a.id === progress.ad?.id)) return { error: `${joined.type}_would_go` };
  }
  const adLeft = objects.find((o) => o.type === "ad" && lives.has(o.id));
  if (adLeft) return adLeft;
  // Its ad was deleted elsewhere: the highest of the rest that holds nothing else.
  const ours = new Set(objects.map((o) => o.id));
  for (const object of objects.filter((o) => lives.has(o.id))) {
    const held = await readTree(source, object);
    if (!held.ok) return { error: readError(held.error, source.kind) };
    if (!held.value.more && [...held.value.adsets, ...held.value.ads.map((a) => a.id)].every((id) => ours.has(id))) return object;
  }
  return { error: "not_only_ours" };
}

/**
 * "Usuń utworzone": deletes what this publish created, only while all of it is still paused (read live, and once more
 * when the pending row holds the object, so that nothing switched on in between goes) and only
 * through the connection it was published with. Natively the highest object that holds nothing else goes (a campaign
 * takes its ad set and ad with it, an ad set its ad); a campaign or ad set that also holds other ad sets or ads stays.
 * What was archived or deleted elsewhere is left out; with nothing left the publish closes as deleted, or, when Meta
 * does not know its objects any more, with `objects_missing`: nobody saw that they were deleted.
 * Refused while nobody knows whether one of its objects was made at all.
 * Through Zernio the ad, while it is there (Zernio deletes the ad set and campaign it made only once they hold nothing else). Images, videos
 * and forms stay (they spend nothing).
 */
export async function deleteCreated(memberId: string, id: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<Result<{ missing?: true }>> {
  // `running` with its lease over: a run the server did not live to finish. It failed; nothing is being made while this one works.
  const row = await claim(id, ["created", "failed", "running"], db, { state: sql`case when ${adPublish.state} = 'running' then 'failed' else ${adPublish.state} end` });
  if (!row) return { ok: false, error: "publish_busy" };
  const open = await unfinished(row);
  if (open) {
    // The publish keeps its own reason: it says whether it can still be finished.
    await release(id, row.state, row.errorCode);
    return { ok: false, error: open };
  }
  const done = async (state: Row["state"], error: string | null): Promise<Result> => {
    await release(id, state, state === "deleted" ? null : error);
    return error ? { ok: false, error } : { ok: true };
  };
  const found = await sameConnection(row);
  if ("error" in found) return done(row.state, found.error);
  const { source } = found;
  const objects = createdObjects(row);
  if (!objects.length || (source.kind === "zernio" && !objects.some((o) => o.type === "ad"))) return done("deleted", null);
  const top = await deletable(source, row, objects);
  if ("gone" in top) {
    // Our copy still shows them: the sync reads what became of them.
    await syncSoon(row.adAccountId);
    if (top.gone === "deleted") return done("deleted", null);
    await release(id, "deleted", "objects_missing");
    return { ok: true, missing: true };
  }
  if ("error" in top) return done(row.state, top.error);
  // A resume still on its way, of the object itself or of one that goes with it, may switch it on after the last read.
  await db.transaction(async (tx) => {
    for (const object of objects) await closeStale(tx, object.id);
  });
  const [busy] = await db.select({ id: adChange.id }).from(adChange).where(and(inArray(adChange.objectId, objects.map((o) => o.id)), eq(adChange.state, "pending")));
  if (busy) return done(row.state, "change_in_progress");
  const values: typeof adChange.$inferInsert = {
    connectionId: row.connectionId,
    source: source.kind,
    adAccountId: row.adAccountId,
    campaignId: campaignOf(row.plan, row.progress),
    objectType: top.type,
    objectId: top.id,
    objectName: top.name,
    field: "delete",
    before: "paused",
    after: "deleted",
    requestedBy: memberId,
    idempotencyKey: randomUUID(),
  };
  // The publish keeps its own reason: nothing was done to it.
  const ended = async (error: string): Promise<Result> => {
    await release(id, row.state, row.errorCode);
    return { ok: false, error };
  };
  const { stands, change } = await db.transaction(async (tx) => {
    const stands = await confirmed(tx, memberId, allowed);
    const [change] = stands ? await tx.insert(adChange).values(values).onConflictDoNothing().returning({ id: adChange.id }) : [];
    return { stands, change };
  });
  if (!stands) return ended("unauthorized");
  if (!change) return done(row.state, "change_in_progress");
  const still = await deletable(source, row, objects);
  const moved = "error" in still ? still.error : "id" in still && still.id === top.id ? null : "changed_meanwhile";
  if (moved) {
    await closeChange(change.id, { errorCode: moved });
    return done(row.state, moved);
  }
  if (!(await db.transaction(stands))) {
    await closeChange(change.id, { errorCode: ACCESS_ENDED });
    return ended(ACCESS_ENDED);
  }
  const result = await adsWrite(change.id, writeAuth(source));
  if (!result.ok || result.status < 200 || result.status >= 300) {
    const code = createError(source.kind, result);
    const unanswered = code === "outcome_unknown" || code === "zernio_unavailable";
    // Without an answer it may be deleted all the same: the object itself says. It was read right before, so one that is missing now went with it.
    const after = unanswered ? await lookAtSwitch(source, top, row.adAccountId) : null;
    if (!after?.ok || !(isGone(after.value.value) || after.value.value === "missing")) {
      const error = unanswered ? "change_unknown" : code;
      await closeChange(change.id, { errorCode: error });
      return done(row.state, code.startsWith("meta_") || (code.startsWith("zernio_") && !unanswered && !ZERNIO_BILLING.has(code)) ? "delete_refused" : error);
    }
  }
  await closeChange(change.id, { readBack: "deleted" });
  const now = new Date();
  if (top.type === "campaign") await db.update(campaign).set({ status: "deleted", statusAt: now, updatedAt: now }).where(eq(campaign.id, top.id));
  // Meta deletes what an object holds with it.
  const deleted = { ownStatus: "deleted", effectiveStatus: "DELETED", statusAt: now, updatedAt: now } as const;
  if (top.type !== "ad" && row.progress.adset?.id) await db.update(adset).set(deleted).where(eq(adset.id, row.progress.adset.id));
  if (row.progress.ad?.id) await db.update(ad).set({ status: "other", ...deleted }).where(eq(ad.id, row.progress.ad.id));
  return done("deleted", null);
}

// ---- The result page

/**
 * A publish with its account, member, the latest change of each step and each created object's switch as our copy has it
 * (paused before it has one). `above`: the campaign or ad set that was there before, when it is off. `review`: Meta rejected the ad or still
 * reviews it. `continueRefused`: why the member looking at it may not finish it. `work`: what goes on with it now.
 * `madeBy`: the publish that holds its draft of one screen (`madeOf`), whose fields are out of reach until it moves on.
 * `replacedBy`: the later one that made its ad.
 */
export async function publishForPage(id: string, memberId: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await db
    .select({ publish: adPublish, old: tooOld, accountName: adAccount.name, memberName: user.name, kind: metaConnection.kind, status: metaConnection.status, canWrite: metaConnection.canWrite })
    .from(adPublish)
    .innerJoin(user, eq(user.id, adPublish.createdById))
    .leftJoin(adAccount, eq(adAccount.id, adPublish.adAccountId))
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adPublish.id, id));
  if (!row) return null;
  const { publish } = row;
  const steps = publishSteps(publish.plan);
  const changeIds = steps.map((s) => publish.progress[s]?.change).filter((c): c is string => Boolean(c));
  const objects = createdObjects(publish);
  const campaignId = campaignOf(publish.plan, publish.progress) ?? "";
  const adsetId = publish.plan.adset?.id ?? publish.progress.adset?.id ?? "";
  const [changes, campaigns, adsets, ads, made, over] = await Promise.all([
    changeIds.length ? db.select({ id: adChange.id, state: adChange.state, errorCode: adChange.errorCode }).from(adChange).where(inArray(adChange.id, changeIds)) : [],
    db.select({ status: campaign.status }).from(campaign).where(eq(campaign.id, campaignId)),
    db.select({ status: adset.ownStatus }).from(adset).where(eq(adset.id, adsetId)),
    db.select({ status: ad.ownStatus, effective: ad.effectiveStatus }).from(ad).where(eq(ad.id, publish.progress.ad?.id ?? "")),
    publish.briefId ? madeOf(publish.briefId) : null,
    publish.briefId ? replaced(id, db) : null,
  ]);
  // A campaign's one status also says how it runs: every other one means that it is on.
  const off = (status: string | null | undefined) => status === "paused" || status === "archived" || status === "deleted";
  const review = adStatus(ads[0]?.effective);
  const switches = { campaign: campaigns[0]?.status, adset: adsets[0]?.status, ad: ads[0]?.status };
  const { plan } = publish;
  const before = [
    ...(plan.campaign.kind === "existing" ? [{ type: "campaign" as const, id: plan.campaign.id, name: plan.campaign.name }] : []),
    ...(plan.adset ? [{ type: "adset" as const, id: plan.adset.id, name: plan.adset.name }] : []),
  ];
  return {
    ...publish,
    accountName: row.accountName ?? publish.adAccountId,
    memberName: row.memberName,
    work: publishWork(publish),
    madeBy: made?.id ?? null,
    replacedBy: over,
    continueRefused: jobRunning(publish.progress, changes) ? null : continueProblem({ createdById: publish.createdById, old: row.old }, memberId) ?? (over ? "already_made" : null),
    access: changeAccess({ kind: row.kind, status: row.status, canWrite: row.canWrite }),
    steps: steps.map((step) => {
      const progress = publish.progress[step];
      const change = changes.find((c) => c.id === progress?.change);
      return { step, id: progress?.id ?? null, state: progress?.id ? ("done" as const) : change ? shownState(change) : null, errorCode: change?.errorCode ?? null };
    }),
    objects: objects.map((o) => ({ ...o, status: off(switches[o.type] ?? "paused") ? ("paused" as const) : ("active" as const) })),
    review: review === "rejected" || review === "in_review" ? review : null,
    above: before.filter((o) => off(switches[o.type])).map((o) => ({ ...o, status: "paused" as const })),
  };
}

/** The publishes of one brief, newest first, for its page. */
export async function briefPublishes(briefId: string) {
  return db
    .select({ id: adPublish.id, state: adPublish.state, plan: adPublish.plan, createdAt: adPublish.createdAt })
    .from(adPublish)
    .where(eq(adPublish.briefId, briefId))
    .orderBy(desc(adPublish.createdAt))
    .limit(20);
}

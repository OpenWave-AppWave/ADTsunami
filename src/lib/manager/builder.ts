import { createHash, randomUUID } from "node:crypto";
import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, adAccount, adAccountGoal, adCopyVersion, adImage, adPublish, managerBuild, managerOffer } from "@/db/schema";
import { enforceLimits, type Flag } from "@/lib/ad-generator/enforce";
import { userMessage } from "@/lib/ad-generator/prompt";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import { createBrief, insertVersion, saveEditedCopy } from "@/lib/ad-generator/service";
import { recordPreview, shownPreview } from "@/lib/ad-changes";
import { previewPublish, startPublish } from "@/lib/ad-publish";
import { isHttpsUrl, LEAD_CTAS, MAX_CUSTOM_QUESTIONS, type PublishInput, publishInput } from "@/lib/ad-publish-plan";
import { syncWindow } from "@/lib/ads-sync";
import { aiJson } from "@/lib/ai-text";
import { db } from "@/lib/db";
import { adsetBudget, briefFromOffer, BUILDER_SYSTEM, builderBudget, conceptsMessage, conceptsSchema, daysInMonth, offerSchema, splitConcepts } from "@/lib/manager/offer-rules";
import { trackedAccount } from "@/lib/manager/settings";
import { allow } from "@/lib/rate-limit";
import type { Result } from "@/lib/team";

// Feature 019 B2: the campaign builder. Inputs → a budget worked back in code → 3–5 distinct concepts from the team's
// AI (the generator's copy schema and limits) stored as a generator brief and version, so images come from the
// generator (006) and the publish from 015: the first concept creates the campaign, the others join it; each concept
// gets its own ad set (015 creates one ad set per ad) with an equal share of the daily budget. Everything PAUSED.

const HOUR = 3_600_000;
const BUILDS_PER_HOUR = 10;
const GRAPH_ID = z.string().regex(/^\d{1,32}$/);
const invalid = { ok: false, error: "invalid" } as const;
const notFound = { ok: false, error: "not_found" } as const;

export const buildInput = z
  .object({
    accountId: GRAPH_ID,
    offerId: z.uuid(),
    monthlyLeads: z.number().int().min(1).max(1_000_000),
    targetCpl: z.number().positive().max(1e9),
    countries: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(25),
    ageMin: z.number().int().min(18).max(65),
    ageMax: z.number().int().min(18).max(65),
  })
  .refine((i) => i.ageMin <= i.ageMax);
export type BuildInput = z.infer<typeof buildInput>;

/** What a draft stores besides the member's inputs: the generator brief and version it made, the budget, the publish keys. */
type BuildInputs = BuildInput & {
  briefId: string;
  versionId: string;
  currency: string;
  budget: { daily: number; uncapped: number; capped: boolean; days: number; dailyCap: number | null };
  keys?: string[];
  form?: PublishForm;
};
type Concept = { callout: string; angle: string };

/** What the builder form starts with for an account: the goal's lead goal, target CPL and daily cap. */
export async function builderGoal(accountId: string) {
  const [goal] = await db
    .select({ monthlyLeadGoal: adAccountGoal.monthlyLeadGoal, targetCpl: adAccountGoal.targetCpl, dailySpendCap: adAccountGoal.dailySpendCap })
    .from(adAccountGoal)
    .where(eq(adAccountGoal.adAccountId, accountId));
  return {
    monthlyLeads: goal?.monthlyLeadGoal ?? null,
    targetCpl: goal?.targetCpl ? Number(goal.targetCpl) : null,
    dailyCap: goal?.dailySpendCap ? Number(goal.dailySpendCap) : null,
  };
}

/**
 * "Zaproponuj koncepcje": the budget from the goal (capped by the account's daily cap), one `aiJson` call (purpose
 * `builder`) for 3–5 distinct concepts, Meta's limits applied, stored as a new generator brief + version and a draft.
 */
export async function createBuild(memberId: string, input: unknown, deps: { ask?: typeof aiJson } = {}): Promise<Result<{ id: string }>> {
  const parsed = buildInput.safeParse(input);
  if (!parsed.success) return invalid;
  const i = parsed.data;
  const account = await trackedAccount(i.accountId);
  const [offerRow] = await db.select().from(managerOffer).where(eq(managerOffer.id, i.offerId));
  const offer = offerRow && offerSchema.safeParse(offerRow.offer);
  if (!account || !offerRow || !offer?.success || (offerRow.adAccountId !== null && offerRow.adAccountId !== account.id)) return notFound;
  if (!allow(`manager-builder:${memberId}`, BUILDS_PER_HOUR, HOUR)) return { ok: false, error: "rate_limited" };
  const [{ currency, timeZone }] = await db.select({ currency: adAccount.currency, timeZone: adAccount.timeZone }).from(adAccount).where(eq(adAccount.id, account.id));
  const [year, month] = syncWindow(timeZone).until.split("-").map(Number);
  const { dailyCap } = await builderGoal(account.id);
  const days = daysInMonth(year, month);
  const budget = { ...builderBudget({ monthlyLeads: i.monthlyLeads, targetCpl: i.targetCpl, days, dailyCap }), days, dailyCap };

  const brief = briefFromOffer(offer.data);
  const answer = await (deps.ask ?? aiJson)({
    purpose: "builder",
    system: BUILDER_SYSTEM,
    user: conceptsMessage(userMessage(brief, null), { monthlyLeads: i.monthlyLeads, targetCpl: i.targetCpl, currency }),
    schema: conceptsSchema,
    memberId,
    maxTokens: 8000,
  });
  if (!answer.ok) return answer;
  const { pkg, callouts } = splitConcepts(answer.data);
  const enforced = enforceLimits(pkg);
  const name = `Kreator · ${(offer.data.offerName || offer.data.offer).slice(0, 150)}`;
  const created = await createBrief({ name, ...brief }, memberId);
  if (!created.ok) return created;
  const versionId = await insertVersion(created.id, { content: enforced.pkg, flags: enforced.flags, edited: false, model: answer.model, cost: answer.costUsd, createdById: memberId });
  if (!versionId) return notFound;
  const inputs: BuildInputs = { ...i, briefId: created.id, versionId, currency, budget };
  const concepts: Concept[] = callouts.map((callout, n) => ({ callout, angle: enforced.pkg.ads[n].angle }));
  const [row] = await db.insert(managerBuild).values({ adAccountId: account.id, offerId: offerRow.id, inputs, concepts, createdById: memberId }).returning({ id: managerBuild.id });
  return { ok: true, id: row.id };
}

/** The drafts of the given accounts, newest first (the builder's "come back" list). */
export async function listBuilds(accountIds: string[]) {
  if (!accountIds.length) return [];
  const rows = await db
    .select({ id: managerBuild.id, adAccountId: managerBuild.adAccountId, inputs: managerBuild.inputs, concepts: managerBuild.concepts, publishIds: managerBuild.publishIds, updatedAt: managerBuild.updatedAt })
    .from(managerBuild)
    .where(inArray(managerBuild.adAccountId, accountIds))
    .orderBy(desc(managerBuild.updatedAt))
    .limit(20);
  return rows.map((r) => ({ ...r, inputs: r.inputs as BuildInputs }));
}

/** One draft with its current copy version, the version's images and the publishes it started. */
export async function getBuild(id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await db.select().from(managerBuild).where(eq(managerBuild.id, id));
  if (!row?.adAccountId) return null;
  const inputs = row.inputs as BuildInputs;
  const [version] = await db.select({ id: adCopyVersion.id, pkg: adCopyVersion.content, flags: adCopyVersion.flags }).from(adCopyVersion).where(eq(adCopyVersion.id, inputs.versionId));
  if (!version) return null;
  const [account] = await db.select({ id: adAccount.id, name: adAccount.name, currency: adAccount.currency, timeZone: adAccount.timeZone }).from(adAccount).where(eq(adAccount.id, row.adAccountId));
  const images = await db
    .select({ id: adImage.id, versionId: adImage.copyVersionId, adIndex: adImage.adIndex, model: adImage.model, format: adImage.format, status: adImage.status, error: adImage.error, cost: adImage.cost, createdAt: adImage.createdAt })
    .from(adImage)
    .where(eq(adImage.copyVersionId, version.id))
    .orderBy(desc(adImage.createdAt));
  const publishes = row.publishIds.length
    ? await db.select({ id: adPublish.id, state: adPublish.state, errorCode: adPublish.errorCode, plan: adPublish.plan, progress: adPublish.progress }).from(adPublish).where(inArray(adPublish.id, row.publishIds))
    : [];
  const today = syncWindow(account.timeZone).until;
  return {
    id: row.id,
    account: { ...account, today, tomorrow: new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) },
    inputs,
    concepts: row.concepts as Concept[],
    pkg: version.pkg as CopyPackage,
    flags: version.flags as Flag[],
    images: images.map((img) => ({ ...img, format: img.format as "square" | "portrait" | "story", cost: Number(img.cost) })),
    publishes: row.publishIds.flatMap((pid) => {
      const p = publishes.find((x) => x.id === pid);
      return p ? [{ id: p.id, state: p.state, errorCode: p.errorCode, headline: p.plan.headline, campaignId: p.plan.campaign.kind === "existing" ? p.plan.campaign.id : (p.progress.campaign?.id ?? null) }] : [];
    }),
    perAdset: adsetBudget(inputs.budget.daily, (version.pkg as CopyPackage).ads.length),
  };
}
export type BuildDetail = NonNullable<Awaited<ReturnType<typeof getBuild>>>;

/** A member's edit of the concepts: a new generator version (validated, Meta's limits applied); the draft follows it. */
export async function saveBuildCopy(memberId: string, buildId: unknown, pkg: unknown): Promise<Result> {
  if (!z.uuid().safeParse(buildId).success) return invalid;
  const [row] = await db.select().from(managerBuild).where(eq(managerBuild.id, buildId as string));
  if (!row) return notFound;
  if (row.publishIds.length) return { ok: false, error: "build_published" };
  const inputs = row.inputs as BuildInputs;
  const concepts = row.concepts as Concept[];
  if ((pkg as CopyPackage | null)?.ads?.length !== concepts.length) return invalid;
  const saved = await saveEditedCopy(inputs.versionId, pkg, memberId);
  if (!saved.ok) return saved;
  await db
    .update(managerBuild)
    .set({ inputs: { ...inputs, versionId: saved.versionId }, updatedAt: new Date() })
    .where(eq(managerBuild.id, row.id));
  return { ok: true };
}

// ---- Publishing through 015

const httpsUrl = z.string().trim().max(2000).refine(isHttpsUrl);
const publishForm = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new"), name: z.string().trim().min(1).max(200), privacyUrl: httpsUrl, questions: z.array(z.number().int().min(0).max(4)).max(MAX_CUSTOM_QUESTIONS) }),
  z.object({ kind: z.literal("existing"), id: GRAPH_ID }),
]);
type PublishForm = z.infer<typeof publishForm>;

/** What the builder's publish section sends: where the ads go, one image and the ticked compliance notes per concept. */
export const buildPublishInput = z.object({
  buildId: z.uuid(),
  // The confirmation's key: the summary the member saw is recorded under it.
  key: z.uuid(),
  pageId: GRAPH_ID,
  instagramId: GRAPH_ID.nullable(),
  websiteUrl: httpsUrl,
  cta: z.enum(LEAD_CTAS),
  campaignName: z.string().trim().min(1).max(255),
  startDate: z.iso.date(),
  form: publishForm,
  images: z.array(z.uuid()).min(3).max(5),
  acknowledged: z.array(z.array(z.number().int().min(0).max(20)).max(20)).min(3).max(5),
});
export type BuildPublishInput = z.infer<typeof buildPublishInput>;

const digest = (input: BuildPublishInput, versionId: string) => createHash("sha256").update(JSON.stringify({ input, versionId })).digest("hex");

/** Loads the draft for a publish input; the concept count must match the images and ticks. */
async function publishable(input: unknown) {
  const parsed = buildPublishInput.safeParse(input);
  if (!parsed.success) return null;
  const build = await getBuild(parsed.data.buildId);
  if (!build || parsed.data.images.length !== build.pkg.ads.length || parsed.data.acknowledged.length !== build.pkg.ads.length) return null;
  return { input: parsed.data, build };
}

/** Concept `n`'s 015 input: concept 0 creates the campaign (and a new form), the others join them. */
function conceptInput(build: BuildDetail, input: BuildPublishInput, n: number, key: string, campaignId: string | null, formId: string | null): PublishInput | null {
  const ad = build.pkg.ads[n];
  const parsed = publishInput.safeParse({
    key,
    adAccountId: build.account.id,
    pageId: input.pageId,
    instagramId: input.instagramId,
    primaryText: ad.primaryText,
    headline: ad.headline,
    description: ad.description,
    cta: input.cta,
    websiteUrl: input.websiteUrl,
    versionId: build.inputs.versionId,
    adIndex: n,
    imageId: input.images[n],
    campaign: campaignId ? { kind: "existing", id: campaignId } : { kind: "new", name: input.campaignName },
    dailyBudget: String(build.perAdset),
    startDate: input.startDate,
    countries: build.inputs.countries,
    ageMin: build.inputs.ageMin,
    ageMax: build.inputs.ageMax,
    form: formId ? { kind: "existing", id: formId } : input.form,
    acknowledged: input.acknowledged[n],
  });
  return parsed.success ? parsed.data : null;
}

/**
 * The summary the confirmation shows, checked on the server: every concept passes 015's checks (nothing is created),
 * then the whole publish is recorded under the member's key for 10 minutes; only that can be published.
 */
export async function previewBuildPublish(memberId: string, raw: unknown): Promise<Result> {
  const found = await publishable(raw);
  if (!found) return invalid;
  const { input, build } = found;
  if (build.publishes.length) return { ok: false, error: "build_published" };
  const keys = build.inputs.keys?.length === build.pkg.ads.length ? build.inputs.keys : build.pkg.ads.map(() => randomUUID());
  for (const [n, key] of keys.entries()) {
    // Checked as if each created its own campaign and form: the ones they join do not exist yet.
    const each = conceptInput(build, input, n, n === 0 ? key : randomUUID(), null, null);
    if (!each) return invalid;
    const checked = await previewPublish(memberId, each);
    if (!checked.ok) return checked;
  }
  await db
    .update(managerBuild)
    .set({ inputs: { ...build.inputs, keys, form: input.form }, updatedAt: new Date() })
    .where(eq(managerBuild.id, build.id));
  await recordPreview([{ key: input.key, field: "publish_build", memberId, objectType: "ad_account", objectId: build.account.id, value: digest(input, build.inputs.versionId), name: null }]);
  return { ok: true };
}

/**
 * Publishes a confirmed draft through 015, in order: concept 1 creates the campaign (and the form when new), each
 * next concept joins that campaign and form with its own ad set. Stops at the first publish that did not finish
 * (its page offers "Spróbuj dalej"); the draft keeps every publish id. Sending it twice starts each publish once.
 */
export async function publishBuild(memberId: string, raw: unknown): Promise<Result<{ publishIds: string[] }>> {
  const found = await publishable(raw);
  if (!found) return invalid;
  const { input, build } = found;
  const shown = await shownPreview(input.key, "publish_build", memberId, "ad_account", build.account.id);
  const keys = build.inputs.keys;
  if (shown?.value !== digest(input, build.inputs.versionId) || keys?.length !== build.pkg.ads.length) return { ok: false, error: "preview_expired" };
  const publishIds: string[] = [];
  let campaignId: string | null = null;
  let formId: string | null = input.form.kind === "existing" ? input.form.id : null;
  for (const [n, key] of keys.entries()) {
    const each = conceptInput(build, input, n, key, campaignId, formId);
    if (!each) return invalid;
    // The member confirmed the whole publish above; each 015 publish still passes its own server check.
    const checked = await previewPublish(memberId, each);
    const started = checked.ok ? await startPublish(memberId, each) : { ok: false as const, error: checked.error };
    if (!started.ok) {
      await keep(build.id, publishIds);
      return started;
    }
    publishIds.push(started.id);
    const [row] = await db.select({ state: adPublish.state, errorCode: adPublish.errorCode, plan: adPublish.plan, progress: adPublish.progress }).from(adPublish).where(eq(adPublish.id, started.id));
    campaignId = row.plan.campaign.kind === "existing" ? row.plan.campaign.id : (row.progress.campaign?.id ?? null);
    formId = row.plan.form.kind === "existing" ? row.plan.form.id : (row.progress.form?.id ?? null);
    if (row.state !== "created" || !campaignId || !formId) {
      await keep(build.id, publishIds);
      return { ok: false, error: row.errorCode ?? "publish_incomplete" };
    }
  }
  await db.transaction(async (tx) => {
    await tx.update(managerBuild).set({ publishIds, updatedAt: new Date() }).where(eq(managerBuild.id, build.id));
    await tx.insert(accountEvent).values({ type: "build_published", actorId: memberId, detail: `${build.account.name.slice(0, 80)} · ${publishIds.length} · ${campaignId}` });
  });
  return { ok: true, publishIds };
}

/** Records the publishes a stopped build started (the page links each to its 015 page). */
async function keep(buildId: string, publishIds: string[]) {
  if (publishIds.length) await db.update(managerBuild).set({ publishIds, updatedAt: new Date() }).where(eq(managerBuild.id, buildId));
}

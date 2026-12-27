import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ad, adAccount, adAccountGoal, adAccountReach, adBrief, adCopyVersion, adDay, adImage, adMedia, adPublish, adset, appSetting, campaign, lead, libraryAd, managerBuild, metaConnection, generationCost } from "@/db/schema";
import type { AiJsonInput, aiJson } from "@/lib/ai-text";
import { continuePublish } from "@/lib/ad-publish";
import { runsOf } from "@/lib/copied-words";
import { db } from "@/lib/db";
import { suggestedBudget } from "@/lib/manager/builder";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";
import { storeVideo } from "@/test/own-video";
import { samplePng } from "@/test/media-samples";
import { signedIn } from "@/test/signed-in";
import { writeNow } from "@/test/written";
import { accountChoices, adPictures, askedTarget, choosePicture, chooseText, chooseVideo, createAd, listAds, orderPictures, placeChoice, placeStart, savePlace, startAccount, summaryOf, takeAdPicture } from "./flow";
import { knowLeads } from "@/test/leads-known";
import type { CopyPackage } from "./schema";
import { type BriefInput, duplicateBrief, getBrief, saveBrief, saveRunwareKey, setUploadReference } from "./service";
import { openStep, reachedStep } from "./steps";
import { writingOf } from "./writing";

// Feature 024. Meta is a stubbed fetch holding one Page with one form, one ad set and whatever a publish creates; the AI
// is a stub passed in. These tests own the ad account 4241 and every brief.
const ACCOUNT = "4241";
const PAGE = "5241";
const OTHER_PAGE = "5240";
const appSecret = "a".repeat(32);
const OFFER = "Montujemy automatyczne nawadnianie ogrodów";
const PNG = samplePng(800, 800);
let memberId: string;
let connectionId: string;
type Write = { edge: string; fields: URLSearchParams };
let writes: Write[];
/** Whether the Page has a form a member made earlier. */
let hasForm: boolean;
/** Meta does not answer for forms now, or does not show the Page. */
let formsDown = false;
let pageGone = false;
/** The edge Meta refuses, until cleared, and what happens while it creates a campaign. */
let refused: string | null;
let meanwhile: (() => Promise<unknown>) | null;
let next: number;
/** What Meta says of the ad set 7301 beyond an ordinary one for leads. */
let joinable: Record<string, unknown> = {};
/** The account's pixels. */
let pixels: { id: string; name: string }[];
/** What Meta says of the Page's WhatsApp number; null: the read fails. */
let whatsapp: boolean | null = true;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function meta(method: string, path: string, body: string) {
  const [, id, edge] = path.split("/");
  if (method !== "GET") {
    const fields = new URLSearchParams(body);
    if (edge === refused) return json({ error: { message: "no", type: "OAuthException", code: 100 } }, 400);
    writes.push({ edge, fields });
    if (edge === "adimages") return json({ images: { bytes: { hash: "0123456789abcdef0123456789abcdef", url: "https://scontent.example.fbcdn.net/i.jpg" } } });
    return json({ id: String(next++) });
  }
  if (path === "/me/accounts") {
    return json({
      data: [
        { id: OTHER_PAGE, name: "Baseny", access_token: "EAABother" },
        { id: PAGE, name: "Ogrody", access_token: "EAABpage", instagram_business_account: { id: "17841", username: "ogrody" } },
      ],
    });
  }
  if (edge === "promote_pages") return json({ data: [{ id: OTHER_PAGE }, ...(pageGone ? [] : [{ id: PAGE }])] });
  if (edge === "adspixels") return json({ data: pixels });
  if (id === `act_${ACCOUNT}` && !edge) return json({ id, default_dsa_beneficiary: "Ogrody", default_dsa_payor: "Ogrody" });
  if ((id === PAGE || id === OTHER_PAGE) && !edge) return whatsapp === null ? json({ error: { message: "later", type: "OAuthException", code: 2 } }, 500) : json({ id, has_whatsapp_business_number: whatsapp });
  if (edge === "leadgen_forms" && formsDown) return json({ error: { message: "later", type: "OAuthException", code: 2 } }, 500);
  if (edge === "leadgen_forms") return json({ data: hasForm && id === PAGE ? [{ id: "6241", name: "Wycena", status: "ACTIVE", created_time: "2026-12-01T10:00:00+0000" }] : [] });
  if (id === "6241") {
    return json({
      id,
      name: "Wycena",
      status: "ACTIVE",
      locale: "pl_PL",
      questions: [{ type: "EMAIL", key: "email" }],
      legal_content: { privacy_policy: { url: "https://ogrody.example/prywatnosc", link_text: "Prywatność" } },
      thank_you_page: { title: "Dziękujemy", body: "Oddzwonimy", button_type: "VIEW_WEBSITE", button_text: "Strona", website_url: "https://ogrody.example" },
    });
  }
  if (id === "7301") {
    const campaign = { id: "7300", objective: "OUTCOME_LEADS", status: "ACTIVE" };
    return json({ id, name: "Dawny zestaw", account_id: ACCOUNT, campaign_id: "7300", destination_type: "ON_AD", optimization_goal: "LEAD_GENERATION", promoted_object: { page_id: PAGE }, status: "ACTIVE", daily_budget: "6000", targeting: { geo_locations: { countries: ["PL"] }, age_min: 30, age_max: 50 }, campaign, ...joinable });
  }
  return json({ id, account_id: ACCOUNT, targeting: { geo_locations: { countries: ["PL"] }, age_min: 30, age_max: 55 } });
}

const pkg = (compliance: CopyPackage["ads"][number]["compliance"] = []): CopyPackage => ({
  analysis: null,
  hooks: Array.from({ length: 8 }, (_, i) => ({ type: "label" as const, text: `Hook ${i}`, bucket: "new" as const })),
  ads: [1, 2, 3].map((n) => ({ angle: "a", hook: `Hook ${n}`, primaryText: `Tekst ${n}: zielony trawnik bez pracy.`, headline: `Nagłówek ${n}`, description: "Wycena", cta: "get_quote" as const, image: { concept: `Ogród ${n} o zachodzie`, onImageText: "Bez pracy", style: "" }, compliance })),
  form: {
    type: "higher_intent",
    reason: "r",
    intro: { headline: "Wycena", text: "Dwa pytania." },
    prefill: ["full_name", "phone_number"],
    questions: [{ text: "Jak duży jest ogród?", kind: "short_answer", options: [], qualifying: false, condition: "" }],
    privacyNote: "",
    thankYou: { headline: "Dziękujemy", text: "Oddzwonimy.", cta: "Strona" },
  },
});
const NOTE = { severity: "warning" as const, issue: "Gwarancja wymaga warunków.", fix: "Dodaj regulamin." };

const input = ({ brief, ...rest }: Partial<BriefInput> = {}): BriefInput => ({ name: "", brief: { offer: OFFER, ...brief }, accountId: ACCOUNT, referenceAdId: null, referenceCopy: "", dropUpload: false, ...rest });
async function newAd(change: Partial<BriefInput> = {}) {
  const made = await saveBrief(null, input(change), memberId);
  if (!made.ok) throw new Error(made.error);
  return made.id;
}
/** A brief as it stood before feature 024: nothing kept of its steps. */
async function oldBrief(versions = 0) {
  const [{ id }] = await db.insert(adBrief).values({ name: "Stary brief", brief: { offer: OFFER, language: "pl" } as never, createdById: memberId, updatedById: memberId }).returning({ id: adBrief.id });
  const ids = [];
  for (let n = 1; n <= versions; n++) ids.push((await db.insert(adCopyVersion).values({ briefId: id, n, content: pkg(), model: "old", createdById: memberId }).returning({ id: adCopyVersion.id }))[0].id);
  return { id, versions: ids };
}
const picture = async (briefId: string, versionId: string, adIndex: number) =>
  (await db.insert(adImage).values({ briefId, copyVersionId: versionId, adIndex, model: "m", format: "square", width: 1080, height: 1080, prompt: "p", taskUuid: randomUUID(), status: "done", image: PNG, imageType: "image/png" }).returning({ id: adImage.id }))[0].id;
const opened = async (id: string) => {
  const found = await getBrief(id);
  if (!found) throw new Error("gone");
  return { ...found, step: reachedStep(found.flow) };
};

/** The team's text AI: answers each task with its JSON, and records what it was sent. */
function ai(answers: Record<string, unknown>) {
  const sent: string[] = [];
  const ask = async <T,>({ user, schema }: AiJsonInput<T>) => {
    sent.push(user);
    const answer = answers[user.split("\n")[0].replace("TASK: ", "")];
    return answer ? { ok: true as const, data: schema.parse(answer), provider: "openrouter" as const, model: "google/x", costUsd: 0.004 } : { ok: false as const, error: "provider_unavailable" };
  };
  return { ask: ask as typeof aiJson, sent };
}
const runware = (content: CopyPackage) => async () => ({ ok: true as const, value: { text: JSON.stringify(content), cost: 0.02 } });
const FILLED = { offerName: "Ogród bez pracy", avatar: "Właściciele domów", proof: "", ctaGoal: "x".repeat(300) };

/** An ad with its text and picture chosen. */
async function withPicture(compliance: CopyPackage["ads"][number]["compliance"] = []) {
  const id = await newAd();
  await writeNow(id, memberId, { kind: "details", ...ai({ offer_details: FILLED }) });
  const written = await writeNow(id, memberId, { text: runware(pkg(compliance)) });
  if (!written.ok) throw new Error(written.error);
  const { primaryText, headline, description, cta } = pkg().ads[1];
  await chooseText(id, memberId, { versionId: written.versionId, adIndex: 1, text: { primaryText, headline, description, cta } });
  const imageId = await picture(id, written.versionId, 1);
  await choosePicture(id, memberId, imageId);
  return { id, imageId, versionId: written.versionId };
}

async function clean() {
  await db.execute(sql`delete from ad_publish; delete from ad_image; delete from ad_copy_version; delete from ad_brief; delete from manager_build; delete from ad_media; delete from lead_event; delete from lead; delete from ad_day; delete from ad; delete from adset; delete from campaign; delete from ad_account_reach`);
  await db.delete(adAccount).where(inArray(adAccount.id, [ACCOUNT, "4242"]));
  await db.delete(appSetting).where(inArray(appSetting.name, ["runware", "openrouter", "ai_text", "publish_pages"]));
}

beforeAll(async () => {
  await clean();
  // One native connection per deployment: these tests bring their own.
  await db.delete(metaConnection).where(eq(metaConnection.kind, "native"));
});

beforeEach(async () => {
  await clean();
  // A member of its own per test: the hourly limits count per member.
  const member = await createMember(`flow.${randomBytes(4).toString("hex")}@db-test.example`, "Flow Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
  connectionId = randomUUID();
  const secret = encryptSecret(JSON.stringify({ appSecret, token: "EAABtoken" }), `meta_connection:${connectionId}:secret`);
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Meta app (flow)", appId: "1234567890", secret, canWrite: true });
  await db.insert(adAccount).values({ id: ACCOUNT, name: "Ogrody", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId, storedSince: "2020-01-01", lastSyncedAt: new Date() });
  await db.insert(adAccountReach).values({ adAccountId: ACCOUNT, connectionId }).onConflictDoNothing();
  expect(await saveRunwareKey("runware-test-key-0001", 20, await signedIn(memberId), async () => ({ ok: true, value: null }))).toEqual({ ok: true });
  writes = [];
  hasForm = true;
  joinable = {};
  pixels = [];
  refused = null;
  meanwhile = null;
  next = 80_000 + Math.floor(Math.random() * 1_000_000) * 100;
  vi.stubGlobal("fetch", async (address: URL, init: RequestInit) => {
    const url = new URL(address);
    expect(url.hostname).toBe("graph.facebook.com");
    if (init.method === "POST" && url.pathname.endsWith("/campaigns")) await meanwhile?.();
    return meta(init.method ?? "GET", url.pathname.replace(/^\/v[\d.]+/, ""), String(init.body ?? ""));
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await clean();
  await db.delete(metaConnection).where(eq(metaConnection.id, connectionId));
});
afterAll(() => db.$client.end());

describe("the texts", () => {
  it("come from the offer alone, and nobody fills its details in without being asked", async () => {
    const id = await newAd();
    const { ask, sent } = ai({ offer_details: FILLED });
    expect((await writeNow(id, memberId, { hint: "krócej", ask, text: runware(pkg()) })).ok).toBe(true);
    expect(sent).toEqual([]);
    const found = await opened(id);
    expect(found).toMatchObject({ step: "text", brief: { offer: OFFER, offerName: "", avatar: "" }, flow: { hint: "krócej", pick: null } });
    expect(found.versions).toHaveLength(1);
  });

  it("are written by OpenRouter for a team that chose it and has no Runware key, and by nobody without any", async () => {
    const id = await newAd();
    await db.delete(appSetting).where(eq(appSetting.name, "runware"));
    const { ask, sent } = ai({ ad_copy: pkg() });
    expect(await writeNow(id, memberId, { ask })).toEqual({ ok: false, error: "ai_not_configured" });
    await db.insert(appSetting).values([
      { name: "openrouter", value: "{}" },
      { name: "ai_text", value: JSON.stringify({ provider: "openrouter", model: "google/x" }) },
    ]);
    expect((await writeNow(id, memberId, { ask })).ok).toBe(true);
    expect(sent.some((user) => user.startsWith("TASK: ad_copy") && user.includes(OFFER))).toBe(true);
    expect((await opened(id)).versions[0]).toMatchObject({ cost: 0.004, pkg: { ads: [{ headline: "Nagłówek 1" }, {}, {}] } });
  });

  it("are picked as they are, or corrected as a new version; another text drops the picture", async () => {
    const { id, versionId, imageId } = await withPicture();
    expect((await opened(id)).versions).toHaveLength(1);
    const text = { primaryText: "Tekst 2: zielony trawnik bez pracy.", headline: "Mój nagłówek", description: "Wycena", cta: "book_now" as const };
    expect(await chooseText(id, memberId, { versionId, adIndex: 1, text })).toMatchObject({ ok: true, pick: { adIndex: 1 } });
    const corrected = await opened(id);
    expect(corrected.versions.map((v) => [v.n, v.edited])).toEqual([[2, true], [1, false]]);
    expect(corrected.versions[0].pkg.ads[1]).toMatchObject({ headline: "Mój nagłówek", cta: "book_now", image: { concept: "Ogród 2 o zachodzie" } });
    // The same ad with better words keeps its picture.
    expect(corrected.flow).toMatchObject({ pick: { versionId: corrected.versions[0].id, adIndex: 1 }, imageId });
    await chooseText(id, memberId, { versionId, adIndex: 0, text: { ...text, primaryText: "Tekst 1: zielony trawnik bez pracy.", headline: "Nagłówek 1", cta: "get_quote" } });
    expect((await opened(id)).flow.imageId).toBeNull();
    const other = await newAd();
    expect(await chooseText(other, memberId, { versionId, adIndex: 0, text })).toEqual({ ok: false, error: "not_found" });
  });

  it("can be a member's own, without any AI", async () => {
    const id = await newAd();
    const text = { primaryText: "Zielony trawnik.", headline: "Ogród bez pracy", description: "", cta: "sign_up" as const };
    expect(await chooseText(id, memberId, { versionId: null, adIndex: null, text })).toMatchObject({ ok: true });
    const { versions, step } = await opened(id);
    expect(step).toBe("image");
    expect(versions[0].pkg.ads).toHaveLength(1);
    expect(versions[0].pkg.ads[0]).toMatchObject(text);
  });
});

describe("the picture", () => {
  it("ordered twice at once is sent and written down once; an order that broke off frees its way after a while", async () => {
    const { id } = await withPicture();
    const { versions: before } = await opened(id);
    const sent: string[] = [];
    let go = () => {};
    const slow = new Promise<void>((done) => (go = done));
    const start = async (_key: string, { taskUUID }: { taskUUID: string }) => (sent.push(taskUUID), await slow, { ok: true as const, value: null });
    const order = { modelId: "google:gemini-nano-banana@3", format: "square" as const, count: 2, concept: "Ogród o świcie", onImageText: "", key: randomUUID() };
    const twice = [orderPictures(id, memberId, order, { start }), orderPictures(id, memberId, order, { start })];
    // The second one has its answer while the first still sends.
    const second = await Promise.race(twice);
    go();
    const both = await Promise.all(twice);
    if (!second.ok) expect(second.error).toBe("pictures_sending");
    expect(both.filter((r) => r.ok && r.imageIds.length === 2)).not.toHaveLength(0);
    expect(new Set(sent).size).toBe(2);
    expect(sent).toHaveLength(2);
    expect((await opened(id)).versions).toHaveLength(before.length + 1);

    // Paid for, and the server gone before the first picture was written down.
    const lost = { ...order, key: randomUUID(), concept: "Taras w deszczu" };
    await db.insert(generationCost).values({ kind: "image", taskUuid: `${lost.key.slice(0, -1)}0`, cost: "0.04" });
    expect(await orderPictures(id, memberId, lost, { start })).toEqual({ ok: false, error: "pictures_sending" });
    await db.update(generationCost).set({ createdAt: new Date(Date.now() - 3 * 60_000) }).where(eq(generationCost.taskUuid, `${lost.key.slice(0, -1)}0`));
    expect(await orderPictures(id, memberId, lost, { start })).toEqual({ ok: false, error: "pictures_lost" });
    expect((await opened(id)).versions).toHaveLength(before.length + 1);
    expect((await orderPictures(id, memberId, { ...lost, key: randomUUID() }, { start })).ok).toBe(true);
  });

  it("is ordered for the picked text; another idea for it is kept with the text", async () => {
    const { id } = await withPicture();
    const prompts: string[] = [];
    const start = async (_key: string, { prompt }: { prompt: string }) => (prompts.push(prompt), { ok: true as const, value: null });
    const key = randomUUID();
    const order = { modelId: "google:gemini-nano-banana@3", format: "square" as const, count: 1, concept: "Ogród 2 o zachodzie", onImageText: "Bez pracy" };
    const first = await orderPictures(id, memberId, { ...order, count: 2, key }, { start });
    expect(first).toMatchObject({ ok: true, imageIds: [expect.any(String), expect.any(String)] });
    // The same order again, its answer lost or its button pressed once too often: nothing more is sent, or paid.
    const again = await orderPictures(id, memberId, { ...order, count: 2, key }, { start });
    expect(again.ok && [...again.imageIds].sort()).toEqual(first.ok && [...first.imageIds].sort());
    expect(prompts).toHaveLength(2);
    expect((await opened(id)).versions).toHaveLength(1);
    expect((await orderPictures(id, memberId, { ...order, concept: "Taras o świcie", key: randomUUID() }, { start })).ok).toBe(true);
    expect(prompts[2]).toContain("Taras o świcie");
    const found = await opened(id);
    expect(found.versions[0].pkg.ads[1].image.concept).toBe("Taras o świcie");
    expect(found.flow.pick?.versionId).toBe(found.versions[0].id);
  });

  it("can be a stored one of another ad, when it is large enough; never one of another brief", async () => {
    const { id } = await withPicture();
    await db.insert(ad).values([
      { id: "8001", name: "Duży", adAccountId: ACCOUNT },
      { id: "8002", name: "Mały", adAccountId: ACCOUNT },
    ]);
    await db.insert(adMedia).values([
      { adId: "8001", position: 0, bytes: PNG, type: "image/png" },
      { adId: "8002", position: 0, bytes: samplePng(200, 200), type: "image/png" },
    ]);
    expect(await adPictures("8001")).toEqual([{ id: "8001", name: "Duży" }]);
    expect(await adPictures("8002")).toEqual([]);
    const taken = await takeAdPicture(id, memberId, "8001");
    if (!taken.ok) throw new Error(taken.error);
    expect(await choosePicture(id, memberId, taken.id)).toEqual({ ok: true });
    const other = await newAd();
    expect(await choosePicture(other, memberId, taken.id)).toEqual({ ok: false, error: "not_found" });
  });
});

describe("where and for how much", () => {
  /** A finished campaign in the account: an ad on the Page, its ad set and a spend of 200 for 10 leads. */
  async function history() {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
    await db.insert(campaign).values({ id: "7001", name: "Wiosna", adAccountId: ACCOUNT, objective: "OUTCOME_LEADS", status: "active" });
    await db.insert(adset).values({ id: "7101", name: "PL", campaignId: "7001", adAccountId: ACCOUNT, dailyBudget: "45.00", ownStatus: "active" });
    const creative = { format: "image" as const, title: null, body: null, description: null, cta: null, linkUrl: null, pageId: PAGE, leadFormId: null, cards: [], videoId: null, bodies: [], titles: [] };
    await db.insert(ad).values({ id: "7201", name: "Reklama", adAccountId: ACCOUNT, adsetId: "7101", campaignId: "7001", creative });
    return async () => {
      await db.insert(adDay).values({ adId: "7201", adAccountId: ACCOUNT, day: today, campaignId: "7001", spend: "200", impressions: BigInt(1), clicks: BigInt(1) });
      await db.insert(lead).values(Array.from({ length: 10 }, (_, i) => ({ metaLeadId: `flow-${i}`, source: "native" as const, adId: "7201", adAccountId: ACCOUNT, createdTime: new Date(Date.now() - 60_000) })) as (typeof lead.$inferInsert)[]);
      await knowLeads();
    };
  }

  it("starts from the account's last campaign and the Page's last form", async () => {
    await history();
    const { id } = await withPicture();
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    expect(start.draft).toMatchObject({
      pageId: PAGE,
      pageName: "Ogrody",
      instagramId: "17841",
      websiteUrl: "https://ogrody.example",
      dailyBudget: "45",
      countries: ["PL"],
      ageMin: 30,
      ageMax: 55,
      campaign: { kind: "new" },
      startDate: start.account.tomorrow,
      form: { kind: "new", privacyUrl: "https://ogrody.example/prywatnosc", questions: [0] },
    });
    expect(start.suggestion).toEqual({ amount: 45, capped: false, why: "last" });
    expect(start.campaigns).toEqual([{ id: "7001", name: "Wiosna", daily: 45, newAdset: true, adsets: [{ id: "7101", name: "PL" }] }]);
  });

  it("asks only for what nobody knows on a new account", async () => {
    hasForm = false;
    const { id } = await withPicture();
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    expect(start.draft).toMatchObject({ pageId: OTHER_PAGE, dailyBudget: "", countries: ["PL"], ageMin: 18, ageMax: 65, websiteUrl: `https://www.facebook.com/${OTHER_PAGE}`, form: { privacyUrl: "" } });
    expect(start.suggestion).toBeNull();
  });

  it("works the budget back from the goal, else from the account's own cost, never above the cap", async () => {
    const spent = await history();
    await spent();
    expect(await suggestedBudget(ACCOUNT)).toMatchObject({ why: "one", cpl: 20, basis: "average" });
    const at = new Date("2026-06-15T10:00:00Z");
    await db.insert(adAccountGoal).values({ adAccountId: ACCOUNT, targetCpl: "30", monthlyLeadGoal: 100 });
    // 100 leads at 30 with a fifth to spare, over June's 30 days, less the 45 the running campaign has.
    expect(await suggestedBudget(ACCOUNT, "leads", at)).toEqual({ amount: 75, capped: false, why: "goal", leads: 100, running: 45, covered: false, cpl: 30, basis: "target" });
    await db.update(adset).set({ ownStatus: "paused" }).where(eq(adset.id, "7101"));
    expect(await suggestedBudget(ACCOUNT, "leads", at)).toMatchObject({ amount: 120, running: 0 });
    await db.update(adAccountGoal).set({ dailySpendCap: "80" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    expect(await suggestedBudget(ACCOUNT, "leads", at)).toMatchObject({ amount: 80, capped: true });
    // The cap is for the whole account; what little is left still pays for about one lead a day.
    await db.update(campaign).set({ dailyBudget: "40" }).where(eq(campaign.id, "7001"));
    expect(await suggestedBudget(ACCOUNT, "leads", at)).toMatchObject({ amount: 40, running: 40, capped: true, covered: false });
    await db.update(campaign).set({ dailyBudget: "79" }).where(eq(campaign.id, "7001"));
    expect(await suggestedBudget(ACCOUNT, "leads", at)).toMatchObject({ amount: 30, running: 79, capped: false, covered: true });
    expect(await suggestedBudget("999")).toBeNull();
  });

  it("goes on with the ad's own film and its cover, until a picture is chosen instead", async () => {
    const { id, imageId } = await withPicture();
    const [video, foreign] = [await storeVideo(memberId, id), await storeVideo(memberId, null)];
    expect(await chooseVideo(id, memberId, foreign.id)).toEqual({ ok: false, error: "not_found" });
    expect(await chooseVideo(id, memberId, video.id)).toEqual({ ok: true });
    expect(await opened(id)).toMatchObject({ step: "place", flow: { imageId: video.coverId, videoId: video.id } });
    // A film's cover is no picture of its own.
    expect(await choosePicture(id, memberId, video.coverId)).toEqual({ ok: false, error: "not_found" });
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    expect(await savePlace(id, memberId, { accountId: ACCOUNT, place: { ...start.draft, pageId: PAGE, pageName: "Ogrody", instagramId: null, websiteUrl: "https://ogrody.example", dailyBudget: "50", form: { kind: "existing", id: "6241" } }, words: null })).toMatchObject({ ok: true });
    expect(await summaryOf(id, memberId)).toMatchObject({ ok: true, plan: { imageId: video.coverId, video: { id: video.id, durationMs: 12_000 } } });
    expect(await choosePicture(id, memberId, imageId)).toEqual({ ok: true });
    const shown = await summaryOf(id, memberId);
    expect(shown).toMatchObject({ ok: true, plan: { imageId } });
    expect(shown.ok && shown.plan.video).toBeUndefined();
  });

  it("keeps the member's choices, and other words of the form as a new version", async () => {
    const { id, imageId } = await withPicture();
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    const place = { ...start.draft, dailyBudget: "33", form: { kind: "existing" as const, id: "6241" } };
    const words = { introHeadline: "Wycena", introText: "Dwa pytania.", thanksHeadline: "Dziękujemy", thanksText: "Oddzwonimy.", thanksButton: "Strona" };
    expect(await savePlace(id, memberId, { accountId: ACCOUNT, place, words })).toMatchObject({ ok: true });
    expect((await opened(id)).versions).toHaveLength(1);
    expect(await savePlace(id, memberId, { accountId: ACCOUNT, place, words: { ...words, thanksHeadline: "Super!" } })).toMatchObject({ ok: true });
    const found = await opened(id);
    expect(found).toMatchObject({ step: "check", flow: { imageId, place: { dailyBudget: "33" } } });
    expect(found.versions[0].pkg.form?.thankYou.headline).toBe("Super!");
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, draft: { dailyBudget: "33" } });
  });

  it("says with every save which words of the new form are those of the ad its idea comes from", async () => {
    const { id } = await withPicture();
    const theirs = "Zakładamy ogrody od pierwszego szkicu aż po ostatni kwiatek";
    await db.insert(libraryAd).values({ id: "9200", pageId: "92", pageName: "Firma", content: { bodies: [`${theirs}.`], titles: [], captions: [], descriptions: [], hosts: [], platforms: [], languages: [], kind: "image" }, active: true, keepUntil: new Date(Date.now() + 86_400_000) }).onConflictDoNothing();
    await db.update(adBrief).set({ inspirationId: "9200", foreignRuns: [...runsOf([theirs])] }).where(eq(adBrief.id, id));
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    const place = { ...start.draft, form: { kind: "new" as const, name: "Nowy", privacyUrl: "https://ogrody.example/rodo", questions: [] } };
    const words = { introHeadline: "Wycena", introText: `${theirs}!`, thanksHeadline: "Dziękujemy", thanksText: "Oddzwonimy.", thanksButton: "Strona" };
    const save = (form: typeof words | null, at: typeof place | (Omit<typeof place, "form"> & { form: { kind: "existing"; id: string } }) = place) => savePlace(id, memberId, { accountId: ACCOUNT, place: at, words: form });
    expect(await save(words)).toMatchObject({ ok: true, copied: [theirs] });
    // Saved again unchanged, then for a form that is there already, then in own words.
    expect(await save(words)).toMatchObject({ ok: true, copied: [theirs] });
    expect(await save(null, { ...place, form: { kind: "existing", id: "6241" } })).toMatchObject({ ok: true, copied: [] });
    expect(await save({ ...words, introText: "Dwa krótkie pytania." })).toMatchObject({ ok: true, copied: [] });
  });

  it("keeps what another member saved meanwhile until this one decides", async () => {
    const { id } = await withPicture();
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    const { mark } = start;
    const budget = (dailyBudget: string) => ({ accountId: ACCOUNT, place: { ...start.draft, dailyBudget, form: { kind: "existing" as const, id: "6241" } }, words: null });
    const kept = async () => (await opened(id)).flow.place?.dailyBudget;
    const elsewhere = { ok: false, error: "changed_elsewhere" };
    // Both opened the step; the first one keeps 120.
    const first = await savePlace(id, memberId, { ...budget("120"), known: mark, auto: true });
    if (!first.ok) throw new Error(first.error);
    expect(await savePlace(id, memberId, { ...budget("60"), known: mark, auto: true })).toEqual(elsewhere);
    expect(await savePlace(id, memberId, { ...budget("60"), known: mark })).toEqual(elsewhere);
    expect(await kept()).toBe("120");
    // The first one goes on from what they kept, also when an answer is lost.
    expect(await savePlace(id, memberId, { ...budget("130"), known: first.mark, auto: true })).toMatchObject({ ok: true });
    expect(await savePlace(id, memberId, { ...budget("130"), known: first.mark, auto: true })).toMatchObject({ ok: true });
    const next = await savePlace(id, memberId, { ...budget("140"), known: first.mark, sent: budget("130"), auto: true });
    expect(next).toMatchObject({ ok: true });
    // What the step opens with now is what the last save answered.
    const again = await placeStart(memberId, id);
    expect(again.ok && next.ok && again.mark === next.mark).toBe(true);
    // Decided: theirs give way.
    expect(await savePlace(id, memberId, { ...budget("60"), auto: true })).toMatchObject({ ok: true });
    expect(await kept()).toBe("60");
  });

  it("makes one version of the form's words typed in one go, and answers what comes after them", async () => {
    const { id } = await withPicture();
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    const place = { ...start.draft, dailyBudget: "33", form: { kind: "new" as const, name: "Nowy", privacyUrl: "https://ogrody.example/prywatnosc", questions: [0] } };
    let known = start.mark;
    for (const thanksHeadline of ["S", "Sup", "Super!"]) {
      const saved = await savePlace(id, memberId, { accountId: ACCOUNT, place, words: { ...start.words, thanksHeadline }, known, auto: true });
      if (!saved.ok) throw new Error(saved.error);
      known = saved.mark;
    }
    const found = await opened(id);
    expect(found.versions).toHaveLength(2);
    expect(found.versions[0].pkg.form?.thankYou.headline).toBe("Super!");
    expect((await writingOf(id))?.texts?.versionId).toBe(found.versions[0].id);
  });
});

describe("a place kept from before", () => {
  /** An ad with a place of its own, on the Page with a form. */
  async function placed(form: Record<string, unknown>) {
    const made = await withPicture();
    const start = await placeStart(memberId, made.id);
    if (!start.ok) throw new Error(start.error);
    const place = { ...start.draft, pageId: PAGE, pageName: "Ogrody", dailyBudget: "33", form } as never;
    await savePlace(made.id, memberId, { accountId: ACCOUNT, place, words: null });
    return made;
  }
  const newForm = { kind: "new", name: "Nowy", privacyUrl: "https://ogrody.example/prywatnosc" };

  it("drops the questions other texts no longer propose, in the step and in the summary", async () => {
    const { id } = await placed({ ...newForm, questions: [0, 1, 2] });
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, draft: { dailyBudget: "33", form: { name: "Nowy", questions: [0] } } });
    expect(await summaryOf(id, memberId)).toMatchObject({ ok: true, plan: { form: { questions: [{ text: "Jak duży jest ogród?" }] } } });
  });

  it("gets a new form when the kept one was archived in Meta, and keeps the rest", async () => {
    const { id } = await placed({ kind: "existing", id: "6241" });
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, draft: { form: { kind: "existing", id: "6241" } } });
    hasForm = false;
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, draft: { dailyBudget: "33", pageId: PAGE, form: { kind: "new", questions: [0] } } });
  });

  it("is not swapped for another Page or form while Meta does not show the chosen one", async () => {
    const { id } = await placed({ kind: "existing", id: "6241" });
    formsDown = true;
    expect((await placeStart(memberId, id)).ok).toBe(false);
    formsDown = false;
    pageGone = true;
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, pageGone: "Ogrody", draft: { pageId: "", dailyBudget: "33" } });
    pageGone = false;
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, pageGone: null, draft: { pageId: PAGE, form: { id: "6241" } } });
  });

  it("opens with form headlines Meta takes when the AI wrote longer ones", async () => {
    const id = await newAd();
    const headline = "Bezpłatna wycena nawadniania dla właścicieli domów z dużym ogrodem w Poznaniu";
    const form = pkg().form!;
    const long = { ...pkg(), form: { ...form, intro: { ...form.intro, headline }, thankYou: { ...form.thankYou, headline } } };
    const written = await writeNow(id, memberId, { text: runware(long) });
    if (!written.ok) throw new Error(written.error);
    await chooseText(id, memberId, { versionId: written.versionId, adIndex: 0, text: { primaryText: "Tekst 1: zielony trawnik bez pracy.", headline: "Nagłówek 1", description: "Wycena", cta: "get_quote" } });
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    expect(placeChoice.safeParse({ accountId: ACCOUNT, place: { ...start.draft, dailyBudget: "33", form: { kind: "new", name: "F", privacyUrl: "https://ogrody.example/p", questions: [] } }, words: start.words }).success).toBe(true);
    expect(start.words.introHeadline).toMatch(/^Bezpłatna wycena .*…$/);
  });
});

describe("the goal of an ad (feature 022)", () => {
  const texts = { ...pkg(), form: undefined };
  /** An ad for a goal with its text and picture chosen, before its place. */
  async function pictured(goal: "traffic" | "sales" | "messages") {
    const id = await newAd({ goal });
    const written = await writeNow(id, memberId, { text: async () => ({ ok: true as const, value: { text: JSON.stringify(texts), cost: 0.02 } }) });
    if (!written.ok) throw new Error(written.error);
    const [{ primaryText, headline, description, cta }] = (await opened(id)).versions[0].pkg.ads;
    await chooseText(id, memberId, { versionId: written.versionId, adIndex: 0, text: { primaryText, headline, description, cta } });
    await choosePicture(id, memberId, await picture(id, written.versionId, 0));
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    return { id, start };
  }
  const campaigns = (...rows: [string, string][]) => db.insert(campaign).values(rows.map(([id, objective]) => ({ id, objective, name: id, adAccountId: ACCOUNT, status: "paused" as const })));

  it("starts as the one of the account's last campaign; an engagement one only when its ads open a chat", async () => {
    const goal = async () => (await accountChoices(memberId, "pl")).accounts[0].goal;
    expect(await goal()).toBe("leads");
    await campaigns(["998", "OUTCOME_LEADS"], ["7001", "OUTCOME_SALES"]);
    expect(await goal()).toBe("sales");
    await campaigns(["7002", "OUTCOME_ENGAGEMENT"]);
    expect(await goal()).toBe("leads");
    await db.insert(ad).values({ id: "7202", name: "Czat", adAccountId: ACCOUNT, campaignId: "7002", creative: { format: "image", cta: "MESSAGE_PAGE" } as never });
    expect(await goal()).toBe("messages");
    await campaigns(["7003", "OUTCOME_AWARENESS"]);
    expect(await goal()).toBe("leads");
  });

  it("is leads for an ad from before the choice; another one asks for other texts and another place, and a copy keeps it", async () => {
    const { id: old } = await oldBrief();
    expect((await opened(old)).flow.goal).toBe("leads");
    const { id } = await withPicture();
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    await savePlace(id, memberId, { accountId: ACCOUNT, place: { ...start.draft, pageId: PAGE, dailyBudget: "33", form: { kind: "existing", id: "6241" } }, words: null });
    const { brief, name } = await opened(id);
    expect(await saveBrief(id, input({ name, brief }), memberId)).toMatchObject({ changed: false });
    expect(await saveBrief(id, input({ name, brief, goal: "traffic" }), memberId)).toMatchObject({ changed: true });
    const { flow } = await opened(id);
    expect(flow).toMatchObject({ goal: "traffic", place: null });
    expect(flow.pick).not.toBeNull();
    const copy = await duplicateBrief(id, (n) => `${n} 2`, memberId);
    expect(copy.ok && (await opened(copy.id)).flow.goal).toBe("traffic");
  });

  it("starts the budget from the last campaign for the same, else from any, never from the cost of a lead", async () => {
    await db.insert(adAccountGoal).values({ adAccountId: ACCOUNT, targetCpl: "30", monthlyLeadGoal: 100 });
    expect(await suggestedBudget(ACCOUNT, "traffic")).toBeNull();
    await campaigns(["7001", "OUTCOME_TRAFFIC"], ["7002", "OUTCOME_LEADS"]);
    await db.insert(adset).values([
      { id: "7101", name: "A", campaignId: "7001", adAccountId: ACCOUNT, dailyBudget: "20.00" },
      { id: "7102", name: "B", campaignId: "7002", adAccountId: ACCOUNT, dailyBudget: "60.00" },
    ]);
    expect(await suggestedBudget(ACCOUNT, "traffic")).toEqual({ why: "last", amount: 20, capped: false });
    expect(await suggestedBudget(ACCOUNT, "sales")).toEqual({ why: "other", amount: 60, capped: false });
    await db.update(adAccountGoal).set({ dailySpendCap: "50" }).where(eq(adAccountGoal.adAccountId, ACCOUNT));
    expect(await suggestedBudget(ACCOUNT, "sales")).toEqual({ why: "other", amount: 50, capped: true });
  });

  it("asks a sales ad for a pixel and a site, and saves no place without them", async () => {
    pixels = [];
    const without = await pictured("sales");
    expect(without.start).toMatchObject({ goal: "sales", pixels: [], suggestion: null });
    expect(without.start.draft).not.toHaveProperty("form");
    expect(await savePlace(without.id, memberId, { accountId: ACCOUNT, place: { ...without.start.draft, websiteUrl: "https://sklep.example", dailyBudget: "33" }, words: null })).toEqual({ ok: false, error: "invalid" });

    pixels = [{ id: "777", name: "Sklep" }];
    const { id, start } = await pictured("sales");
    expect(start.draft).toMatchObject({ websiteUrl: "", pixel: { id: "777", event: "PURCHASE" } });
    expect(await savePlace(id, memberId, { accountId: ACCOUNT, place: { ...start.draft, websiteUrl: "https://sklep.example", dailyBudget: "33" }, words: null })).toMatchObject({ ok: true });
    expect(await summaryOf(id, memberId)).toMatchObject({ ok: true, plan: { goal: "sales", cta: "SHOP_NOW", pixel: { id: "777", name: "Sklep", event: "PURCHASE" } } });
    // The pixel left the account since: nothing to confirm, and the step has no choice to keep.
    pixels = [{ id: "778", name: "Nowy" }];
    expect(await summaryOf(id, memberId)).toEqual({ ok: false, error: "not_found" });
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, draft: { pixel: { id: "778" }, dailyBudget: "33" } });
  });

  it("keeps the WhatsApp chat a member chose when Meta does not answer about its number, and drops it when it is gone", async () => {
    const { id, start } = await pictured("messages");
    const chat = { app: "whatsapp" as const, greeting: "Dzień dobry!", questions: ["Ile to kosztuje?"] };
    expect(await savePlace(id, memberId, { accountId: ACCOUNT, place: { ...start.draft, pageId: PAGE, pageName: "Ogrody", instagramId: null, dailyBudget: "33", chat }, words: null })).toMatchObject({ ok: true });
    try {
      whatsapp = null;
      expect((await placeStart(memberId, id)).ok).toBe(false);
      whatsapp = false;
      expect(await placeStart(memberId, id)).toMatchObject({ ok: true, draft: { chat: { app: "messenger" } } });
    } finally {
      whatsapp = true;
    }
  });

  it.each(["traffic", "messages"] as const)("creates an ad from its steps and points the next one at its campaign: %s", async (goal) => {
    const { id, start } = await pictured(goal);
    const page = { pageId: PAGE, pageName: "Ogrody", instagramId: null };
    expect(await savePlace(id, memberId, { accountId: ACCOUNT, place: { ...start.draft, ...page, dailyBudget: "33", websiteUrl: "https://ogrody.example/oferta" }, words: null })).toMatchObject({ ok: true });
    const shown = await summaryOf(id, memberId);
    if (!shown.ok) throw new Error(shown.error);
    expect(shown.plan).toMatchObject(goal === "traffic" ? { goal, cta: "GET_QUOTE", websiteUrl: "https://ogrody.example/oferta" } : { goal, cta: "MESSAGE_PAGE", websiteUrl: `https://www.facebook.com/${PAGE}`, chat: { app: "messenger", questions: ["Ile to kosztuje?", "Jak zacząć?"] } });
    expect(await createAd(id, memberId, shown.key, [])).toEqual({ ok: true, id: shown.key });
    expect(writes.map((w) => w.edge)).toEqual(["adimages", "campaigns", "adsets", "adcreatives", "ads"]);
    const { flow } = await opened(id);
    expect(flow.place).toMatchObject({ campaign: { kind: "existing" }, dailyBudget: "" });
    const next = await placeStart(memberId, id);
    expect(next.ok && next.campaigns).toHaveLength(1);
    // The site is remembered for the Page, never the Page itself.
    const [saved] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "publish_pages"));
    expect(saved && JSON.parse(saved.value)).toEqual(goal === "traffic" ? { [PAGE]: { privacyUrl: "", websiteUrl: "https://ogrody.example/oferta" } } : undefined);
  });
});

describe("the account", () => {
  it("is never replaced on the quiet: one that takes no ads now is named and another must be chosen", async () => {
    const { accounts, usual } = await accountChoices(memberId, "pl");
    const choices = { accounts, usual };
    expect(usual).toBe(ACCOUNT);
    await db.insert(adAccount).values({ id: "4242", name: "Tylko odczyt", status: 1, currency: "EUR", timeZone: "Europe/Warsaw", tracked: true });
    expect(await startAccount("4242", choices)).toEqual({ accountId: null, unavailable: "Tylko odczyt" });
    expect(await startAccount("4242", { accounts: [], usual: null })).toEqual({ accountId: "4242", unavailable: "Tylko odczyt" });
    expect(await startAccount(null, choices)).toEqual({ accountId: ACCOUNT, unavailable: null });
    expect(await startAccount("999", choices)).toEqual({ accountId: ACCOUNT, unavailable: null });
  });

  it("takes the place and the former draft's budget with it when it changes", async () => {
    const { id, versions } = await oldBrief(1);
    await picture(id, versions[0], 0);
    await db.insert(managerBuild).values({ adAccountId: ACCOUNT, inputs: { briefId: id, budget: { daily: 80 }, countries: ["PL"], ageMin: 20, ageMax: 60 }, createdById: memberId } as typeof managerBuild.$inferInsert);
    await saveBrief(id, input({ name: "Stary brief" }), memberId);
    expect((await opened(id)).flow.start).toMatchObject({ dailyBudget: "80" });
    await saveBrief(id, input({ name: "Stary brief", accountId: "4242" }), memberId);
    expect((await opened(id)).flow).toMatchObject({ accountId: "4242", start: null, place: null });
  });
});

describe("a campaign or an ad set the ad was asked for in", () => {
  const IN_ADSET = { campaignId: "7300", adsetId: "7301" };
  beforeEach(async () => {
    await db.insert(adAccount).values({ id: "4242", name: "Obce", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true });
    await db.insert(campaign).values([
      { id: "7300", name: "Dawna", adAccountId: ACCOUNT, objective: "OUTCOME_LEADS", status: "active" },
      { id: "7310", name: "Archiwalna", adAccountId: ACCOUNT, objective: "OUTCOME_LEADS", status: "archived" },
      { id: "7320", name: "Zasięg", adAccountId: ACCOUNT, objective: "OUTCOME_AWARENESS", status: "active" },
      { id: "7330", name: "Ruch", adAccountId: ACCOUNT, objective: "OUTCOME_TRAFFIC", status: "paused" },
      { id: "7340", name: "Wspólny budżet", adAccountId: ACCOUNT, objective: "OUTCOME_LEADS", status: "active", dailyBudget: "90" },
      { id: "7350", name: "Cudza", adAccountId: "4242", objective: "OUTCOME_LEADS", status: "active" },
    ]);
    await db.insert(adset).values([
      { id: "7301", name: "Dawny zestaw", campaignId: "7300", adAccountId: ACCOUNT, ownStatus: "active" },
      { id: "7302", name: "Archiwalny zestaw", campaignId: "7300", adAccountId: ACCOUNT, ownStatus: "archived" },
    ]);
  });

  it("is checked against the account, its state and its goal", async () => {
    const ask = (campaign: string, adset = "") => askedTarget(ACCOUNT, { campaign, adset });
    expect(await ask("", "")).toBeNull();
    expect(await ask("7300")).toEqual({ ok: true, goal: "leads", join: { campaignId: "7300", adsetId: null }, campaign: "Dawna", adset: null });
    expect(await ask("", "7301")).toMatchObject({ ok: true, join: IN_ADSET, adset: "Dawny zestaw" });
    expect(await ask("7330")).toMatchObject({ ok: true, goal: "traffic" });
    for (const [campaign, adset] of [["7310"], ["7350"], ["999"], ["' or 1=1"], ["7300", "7302"], ["7330", "7301"], ["", "999"]]) expect(await ask(campaign, adset), `${campaign} ${adset}`).toEqual({ ok: false, error: "target_gone" });
    expect(await ask("7320")).toEqual({ ok: false, error: "target_goal" });
    expect(await ask("7340")).toEqual({ ok: false, error: "campaign_budget" });
    // Said before anybody writes a text for it.
    joinable = { is_dynamic_creative: true };
    expect(await ask("7300", "7301")).toEqual({ ok: false, error: "adset_dynamic" });
  });

  it("gives the draft its goal, stays with it, and goes with another account or on request", async () => {
    const id = await newAd({ goal: "sales", join: { campaignId: "7330", adsetId: null } });
    expect((await opened(id)).flow).toMatchObject({ goal: "traffic", join: { campaignId: "7330", adsetId: null } });
    await saveBrief(id, input({ goal: "traffic" }), memberId);
    expect((await opened(id)).flow.join).toEqual({ campaignId: "7330", adsetId: null });
    expect(await saveBrief(id, input({ goal: "traffic", join: { campaignId: "7350", adsetId: null } }), memberId)).toEqual({ ok: false, error: "target_gone" });
    await saveBrief(id, input({ goal: "traffic", join: null }), memberId);
    expect((await opened(id)).flow).toMatchObject({ goal: "traffic", join: null });
    const other = await newAd({ join: IN_ADSET });
    await saveBrief(other, input({ accountId: "4242" }), memberId);
    expect((await opened(other)).flow.join).toBeNull();
  });

  it("is where the fourth step starts: the ad set's Page and settings, no budget asked, then one ad made", async () => {
    const { id } = await withPicture();
    await saveBrief(id, input({ name: "Ogród bez pracy", brief: (await opened(id)).brief, join: IN_ADSET }), memberId);
    const start = await placeStart(memberId, id);
    if (!start.ok) throw new Error(start.error);
    expect(start).toMatchObject({ refused: null, joined: { id: "7301", pageId: PAGE, app: null, budget: { kind: "daily", units: "6000" }, ageMin: 30 }, draft: { pageId: PAGE, campaign: { kind: "existing", id: "7300", adsetId: "7301" }, dailyBudget: "" } });
    const form = { kind: "new" as const, name: "Nowy formularz", privacyUrl: "https://ogrody.example/prywatnosc", questions: [0] };
    expect(await savePlace(id, memberId, { accountId: ACCOUNT, place: { ...start.draft, websiteUrl: "https://ogrody.example", form }, words: null })).toMatchObject({ ok: true });
    expect(await opened(id)).toMatchObject({ step: "check", flow: { join: IN_ADSET } });
    const shown = await summaryOf(id, memberId);
    if (!shown.ok) throw new Error(shown.error);
    expect(shown.plan).toMatchObject({ adset: { id: "7301" }, adsetName: "Dawny zestaw" });
    expect(await createAd(id, memberId, shown.key, [])).toEqual({ ok: true, id: shown.key });
    expect(writes.map((w) => w.edge)).toEqual(["adimages", "leadgen_forms", "adcreatives", "ads"]);
    expect(writes[3].fields.get("adset_id")).toBe("7301");
    // The next ad from the same texts goes into the same ad set, with the form just made.
    expect((await opened(id)).flow.place).toMatchObject({ campaign: { id: "7300", adsetId: "7301" }, form: { kind: "existing" } });

    // Another place chosen there is the ad's place from its first step on.
    await savePlace(id, memberId, { accountId: ACCOUNT, place: { ...start.draft, websiteUrl: "https://ogrody.example", form, campaign: { kind: "new", name: "Inna" }, dailyBudget: "50" }, words: null });
    expect((await opened(id)).flow.join).toBeNull();
  });

  it("says why when it cannot take the ad any more, and a Page the account cannot use counts as that", async () => {
    const { id } = await withPicture();
    await saveBrief(id, input({ name: "Ogród bez pracy", brief: (await opened(id)).brief, join: IN_ADSET }), memberId);
    joinable = { status: "ARCHIVED" };
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, joined: null, refused: "adset_gone", draft: { campaign: { id: "7300", adsetId: "7301" } } });
    joinable = { promoted_object: { page_id: "999" } };
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, joined: null, refused: "adset_other_page" });
    await db.update(campaign).set({ status: "archived" }).where(eq(campaign.id, "7300"));
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, joined: null, refused: "target_gone", draft: { campaign: { kind: "new" } } });
  });
});

describe("creating the ad", () => {
  async function ready(compliance: CopyPackage["ads"][number]["compliance"] = []) {
    const made = await withPicture(compliance);
    const start = await placeStart(memberId, made.id);
    if (!start.ok) throw new Error(start.error);
    const page = { pageId: PAGE, pageName: "Ogrody", instagramId: null };
    const form = { kind: "new" as const, name: "Nowy formularz", privacyUrl: "https://ogrody.example/prywatnosc", questions: [0] };
    await savePlace(made.id, memberId, { accountId: ACCOUNT, place: { ...start.draft, ...page, form, websiteUrl: "https://ogrody.example", dailyBudget: "50" }, words: null });
    return made.id;
  }

  it("publishes exactly what the steps kept, paused, after every note is ticked", async () => {
    const id = await ready([NOTE]);
    const shown = await summaryOf(id, memberId);
    if (!shown.ok) throw new Error(shown.error);
    expect(shown.compliance).toEqual([NOTE]);
    expect(await createAd(id, memberId, shown.key, [])).toEqual({ ok: false, error: "compliance_unconfirmed" });
    expect(await createAd(id, memberId, randomUUID(), [0])).toEqual({ ok: false, error: "preview_expired" });
    expect(writes).toEqual([]);
    expect(await createAd(id, memberId, shown.key, [0])).toEqual({ ok: true, id: shown.key });
    expect(writes.map((w) => w.edge)).toEqual(["adimages", "leadgen_forms", "campaigns", "adsets", "adcreatives", "ads"]);
    for (const { fields } of writes.filter((w) => ["campaigns", "adsets", "ads"].includes(w.edge))) expect(fields.get("status")).toBe("PAUSED");
    expect(writes[3].fields.get("daily_budget")).toBe("5000");
    const [{ plan }] = await db.select({ plan: adPublish.plan }).from(adPublish).where(eq(adPublish.id, shown.key));
    expect(plan).toMatchObject({ primaryText: "Tekst 2: zielony trawnik bez pracy.", headline: "Nagłówek 2", cta: "GET_QUOTE", pageId: PAGE });

    // The next ad from the same texts joins the campaign and the form, and needs a budget of its own.
    const { flow, step } = await opened(id);
    expect(flow.place).toMatchObject({ form: { kind: "existing" }, campaign: { kind: "existing" }, dailyBudget: "" });
    expect(step).toBe("place");
    const next = await placeStart(memberId, id);
    expect(next.ok && next.campaigns).toEqual([expect.objectContaining({ daily: 50 })]);
    expect((await listAds()).find((a) => a.id === id)?.publish).toMatchObject({ id: shown.key, state: "created" });
    // Working on it again makes it an unfinished one.
    await savePlace(id, memberId, { accountId: ACCOUNT, place: flow.place!, words: null });
    expect((await listAds()).find((a) => a.id === id)).toMatchObject({ publish: null, step: "place" });
  });

  it("waits for a tick beside every passage of another's ad, in the text, on the picture and in the form", async () => {
    const id = await ready([NOTE]);
    const { pick } = (await opened(id)).flow;
    const [{ content }] = await db.select({ content: adCopyVersion.content }).from(adCopyVersion).where(eq(adCopyVersion.id, pick!.versionId));
    const passages = { primaryText: "zielony trawnik bez pracy", onImageText: "cudze słowa na obrazie", form: content.form!.questions[0].text };
    const flags = Object.entries(passages).map(([field, text]) => ({ ad: field === "form" ? null : pick!.adIndex, field, message: "copied_words" as const, text }));
    await db.update(adCopyVersion).set({ flags }).where(eq(adCopyVersion.briefId, id));
    const shown = await summaryOf(id, memberId);
    if (!shown.ok) throw new Error(shown.error);
    // The notes of the AI come first: a tick is the place of a note among all of them.
    for (const ticked of [[], [0], [0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3], [1, 2, 3, 4], [4, 5, 6, 7], [0, 0, 0, 0]]) expect(await createAd(id, memberId, shown.key, ticked), JSON.stringify(ticked)).toEqual({ ok: false, error: "compliance_unconfirmed" });
    expect(writes).toEqual([]);
    expect(shown.copied).toEqual([
      { where: "passage", passage: passages.primaryText },
      { where: "picture", passage: passages.onImageText },
      { where: "form", passage: passages.form },
    ]);
    expect(await createAd(id, memberId, shown.key, [0, 1, 2, 3])).toEqual({ ok: true, id: shown.key });
  });

  it("asks for a tick for each of two passages with our own words between them", async () => {
    const id = await ready();
    const theirs = ["Zakładamy ogrody od pierwszego szkicu aż po ostatni kwiatek", "Dajemy pełną gwarancję na każdy trawnik przez całe długie lato"];
    await db.update(adBrief).set({ foreignRuns: [...runsOf([theirs.join(". ")])] }).where(eq(adBrief.id, id));
    const { pick, imageId } = (await opened(id)).flow;
    await chooseText(id, memberId, { ...pick!, text: { primaryText: `${theirs[0]}. To zdanie jest nasze. ${theirs[1]}!`, headline: "Nagłówek 2", description: "Wycena", cta: "get_quote" } });
    expect((await opened(id)).flow.imageId).toBe(imageId);
    const shown = await summaryOf(id, memberId);
    if (!shown.ok) throw new Error(shown.error);
    expect(shown.copied).toEqual(theirs.map((passage) => ({ where: "passage", passage })));
    for (const ticked of [[], [0], [1]]) expect(await createAd(id, memberId, shown.key, ticked)).toEqual({ ok: false, error: "compliance_unconfirmed" });
    expect(writes).toEqual([]);
    expect(await createAd(id, memberId, shown.key, [0, 1])).toEqual({ ok: true, id: shown.key });
  });

  it("does not carry ticks over to a text, a picture or a form that changed after the summary was shown", async () => {
    const theirs = "zielony trawnik bez pracy";
    const change: Record<string, (id: string, pick: { versionId: string; adIndex: number }) => Promise<{ ok: boolean }>> = {
      text: (id, pick) => chooseText(id, memberId, { ...pick, text: { primaryText: `Inaczej: ${theirs}.`, headline: "Nagłówek 2", description: "Wycena", cta: "get_quote" } }),
      picture: async (id, pick) => choosePicture(id, memberId, await picture(id, pick.versionId, pick.adIndex)),
      form: async (id) => savePlace(id, memberId, { accountId: ACCOUNT, place: (await opened(id)).flow.place!, words: { introHeadline: "Wycena", introText: `Inaczej: ${theirs}.`, thanksHeadline: "Dziękujemy", thanksText: "Oddzwonimy.", thanksButton: "Strona" } }),
    };
    for (const [what, make] of Object.entries(change)) {
      const id = await ready([NOTE]);
      const { pick } = (await opened(id)).flow;
      await db.update(adCopyVersion).set({ flags: [{ ad: pick!.adIndex, field: "primaryText", message: "copied_words", text: theirs }] }).where(eq(adCopyVersion.briefId, id));
      const shown = await summaryOf(id, memberId);
      if (!shown.ok) throw new Error(shown.error);
      expect(shown.copied, what).toHaveLength(1);
      expect(await make(id, pick!), what).toMatchObject({ ok: true });
      // Also with more ticks than were asked for.
      for (const ticked of [[0, 1], [0, 1, 2, 3, 4, 5]]) expect((await createAd(id, memberId, shown.key, ticked)).ok, what).toBe(false);
      expect(writes, what).toEqual([]);
    }
  });

  it("goes on after a failed step only with what was ticked, whatever the ad says by now", async () => {
    const id = await ready([NOTE]);
    const shown = await summaryOf(id, memberId);
    if (!shown.ok) throw new Error(shown.error);
    refused = "leadgen_forms";
    expect(await createAd(id, memberId, shown.key, [0])).toEqual({ ok: true, id: shown.key });
    const { flow } = await opened(id);
    await chooseText(id, memberId, { ...flow.pick!, text: { primaryText: "Cudze słowa, których nikt nie potwierdził.", headline: "Cudzy nagłówek", description: "", cta: "get_quote" } });
    const newPick = (await opened(id)).flow.pick!;
    await choosePicture(id, memberId, await picture(id, newPick.versionId, newPick.adIndex));
    await savePlace(id, memberId, { accountId: ACCOUNT, place: flow.place!, words: { introHeadline: "Cudzy wstęp", introText: "Cudze pytania.", thanksHeadline: "Dziękujemy", thanksText: "Oddzwonimy.", thanksButton: "Strona" } });
    refused = null;
    expect(await continuePublish(memberId, shown.key)).toEqual({ ok: true, running: false });
    const sent = writes.map((w) => [...w.fields.values()].join(" ")).join(" ");
    expect(sent).toContain("Tekst 2: zielony trawnik bez pracy.");
    expect(sent).toContain("Dwa pytania.");
    expect(sent).not.toMatch(/Cudz/);
    const [{ plan }] = await db.select({ plan: adPublish.plan }).from(adPublish).where(eq(adPublish.id, shown.key));
    expect(plan.imageId).toBe(shown.plan.imageId);
  });

  it("is created once from two open summaries, also when the first one is done", async () => {
    const id = await ready();
    const [mine, theirs] = [await summaryOf(id, memberId), await summaryOf(id, memberId)];
    if (!mine.ok || !theirs.ok) throw new Error("summary");
    const both = await Promise.all([createAd(id, memberId, mine.key, []), createAd(id, memberId, theirs.key, [])]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both).toContainEqual({ ok: false, error: "preview_expired" });
    expect(writes.filter((w) => w.edge === "ads")).toHaveLength(1);
  });

  it("joins the next ad to the campaign also when the publish was finished on a second try", async () => {
    const id = await ready();
    const shown = await summaryOf(id, memberId);
    if (!shown.ok) throw new Error(shown.error);
    refused = "ads";
    await createAd(id, memberId, shown.key, []);
    // The form exists; the campaign holds no ad yet.
    expect((await opened(id)).flow.place).toMatchObject({ form: { kind: "existing" }, campaign: { kind: "new" }, dailyBudget: "50" });
    refused = null;
    expect(await continuePublish(memberId, shown.key)).toEqual({ ok: true, running: false });
    expect((await opened(id)).flow.place).toMatchObject({ campaign: { kind: "existing" }, dailyBudget: "" });
  });

  it("keeps what somebody changed in the place while it was being created", async () => {
    const id = await ready();
    const shown = await summaryOf(id, memberId);
    if (!shown.ok) throw new Error(shown.error);
    const { place } = (await opened(id)).flow;
    meanwhile = () => savePlace(id, memberId, { accountId: ACCOUNT, place: { ...place!, dailyBudget: "70", ageMax: 40 }, words: null });
    expect((await createAd(id, memberId, shown.key, [])).ok).toBe(true);
    expect((await opened(id)).flow.place).toMatchObject({ dailyBudget: "70", ageMax: 40, campaign: { kind: "existing" } });
  });

  it("is not pointed at its old place again by a page opened before it was created, nor kept by itself meanwhile", async () => {
    const id = await ready();
    const old = await placeStart(memberId, id);
    const shown = await summaryOf(id, memberId);
    if (!old.ok || !shown.ok) throw new Error("not ready");
    const typed = { accountId: ACCOUNT, place: { ...old.draft, dailyBudget: "70" }, words: null };
    const elsewhere = { ok: false, error: "changed_elsewhere" };
    const during: unknown[] = [];
    meanwhile = async () => {
      during.push(await savePlace(id, memberId, { ...typed, known: old.mark, auto: true }));
      // Opened while it is being created: known, and still nothing is kept unasked.
      const open = await placeStart(memberId, id);
      if (open.ok) during.push(await savePlace(id, memberId, { ...typed, known: open.mark, auto: true }));
    };
    expect((await createAd(id, memberId, shown.key, [])).ok).toBe(true);
    expect(during).toEqual([elsewhere, elsewhere]);
    const made = { form: { kind: "existing" }, campaign: { kind: "existing" }, dailyBudget: "" };
    expect((await opened(id)).flow.place).toMatchObject(made);
    expect(await savePlace(id, memberId, { ...typed, known: old.mark, auto: true })).toEqual(elsewhere);
    expect(await savePlace(id, memberId, { ...typed, known: old.mark })).toEqual(elsewhere);
    expect((await opened(id)).flow.place).toMatchObject(made);
  });

  it("asks to look again when a choice changed after the summary, and moves a start that has passed", async () => {
    const id = await ready();
    const shown = await summaryOf(id, memberId);
    if (!shown.ok) throw new Error(shown.error);
    const place = (await opened(id)).flow.place!;
    await savePlace(id, memberId, { accountId: ACCOUNT, place: { ...place, dailyBudget: "500", startDate: "2026-01-05" }, words: null });
    expect(await createAd(id, memberId, shown.key, [])).toEqual({ ok: false, error: "preview_expired" });
    const again = await summaryOf(id, memberId);
    expect(again.ok && again.startDate > "2026-01-05").toBe(true);
    expect(await summaryOf(await newAd(), memberId)).toEqual({ ok: false, error: "invalid" });
  });
});

describe("a duplicate", () => {
  it("is the same offer without texts, pictures or a place", async () => {
    const { id } = await withPicture();
    await setUploadReference(id, { bytes: PNG }, memberId);
    const copy = await duplicateBrief(id, (name) => `Kopia: ${name}`, memberId);
    if (!copy.ok) throw new Error(copy.error);
    expect(await opened(copy.id)).toMatchObject({ name: "Kopia: Ogród bez pracy", step: "text", versions: [], images: [], reference: { kind: "upload" }, brief: { offer: OFFER, avatar: "Właściciele domów" }, flow: { accountId: ACCOUNT, pick: null, imageId: null, place: null } });
    expect(await duplicateBrief(randomUUID(), String, memberId)).toEqual({ ok: false, error: "not_found" });
  });
});

describe("briefs from before the flow", () => {
  it("open at the first step that has no choice", async () => {
    const empty = await oldBrief();
    const written = await oldBrief(1);
    const drawn = await oldBrief(2);
    await picture(drawn.id, drawn.versions[0], 2);
    expect((await opened(empty.id)).step).toBe("text");
    expect((await opened(written.id)).step).toBe("text");
    expect(await opened(drawn.id)).toMatchObject({ step: "image", flow: { pick: { versionId: drawn.versions[0], adIndex: 2 }, imageId: null }, versions: [{ n: 2 }, { n: 1 }], images: [{ adIndex: 2 }] });
    expect(openStep("offer", "image")).toBe("offer");
    expect((await listAds()).map((a) => [a.id, a.step])).toEqual(expect.arrayContaining([[empty.id, "text"], [written.id, "text"], [drawn.id, "image"]]));
  });

  it("take the account and the numbers of the campaign draft they came from", async () => {
    const { id, versions } = await oldBrief(1);
    await picture(id, versions[0], 0);
    const inputs = { briefId: id, budget: { daily: 70 }, countries: ["DE"], ageMin: 40, ageMax: 60 };
    await db.insert(managerBuild).values({ adAccountId: ACCOUNT, inputs, createdById: memberId } as typeof managerBuild.$inferInsert);
    expect((await opened(id)).flow.accountId).toBe(ACCOUNT);
    expect(await placeStart(memberId, id)).toMatchObject({ ok: true, draft: { dailyBudget: "70", countries: ["DE"], ageMin: 40, ageMax: 60 } });
  });
});

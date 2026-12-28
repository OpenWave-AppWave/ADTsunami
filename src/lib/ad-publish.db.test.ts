import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { and, eq, inArray, like, ne, type SQL, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ad, adAccount, adBrief, adChange, adCopyVersion, adImage, adPublish, adset, adVideo, appSetting, campaign, changePreview, metaConnection, notification, session } from "@/db/schema";
import { EMPTY_FIELDS, nextOneAd } from "@/lib/ad-generator/one-ad";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import { NO_FLOW } from "@/lib/ad-generator/steps";
import { applyChange, previewChange } from "@/lib/ad-changes";
import { continuePublish, deleteCreated, followJobs, previewPublish, publishForPage, publishTargets, startPublish } from "@/lib/ad-publish";
import { publishActs, type PublishInput, storySpec } from "@/lib/ad-publish-plan";
import { remember } from "@/lib/ad-copy";
import { removeVideoFiles } from "@/lib/ad-videos";
import { adsWrite, ForbiddenCall } from "@/lib/ads-http";
import { db } from "@/lib/db";
import { appsecretProof } from "@/lib/meta-graph";
import { encryptSecret } from "@/lib/secrets";
import { createMember, deactivateMember, reactivateMember, stillSignedIn, type Tx } from "@/lib/team";
import { sentText, storeVideo } from "@/test/own-video";
import { signedIn } from "@/test/signed-in";

// Feature 015. Meta and Zernio are a stubbed fetch that makes the objects a publish asks for (each a new id) and can
// refuse or time out at one edge; these tests own the ad accounts 4101 (native) and 4102 (Zernio).
const NATIVE = "4101";
const ZERNIO = "4102";
const PAGE = "5101";
const appSecret = "0123456789abcdef0123456789abcdef";
const token = `EAAB${randomBytes(16).toString("hex")}`;
const pageToken = `EAAB${randomBytes(16).toString("hex")}`;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
let memberId: string;
let briefId: string;
let versionId: string;
let imageId: string;

type Write = { method: string; path: string; body: string; key: string | null };
let writes: Write[];
/** The edge that answers badly next ("refuse": Meta's 400, "timeout": no answer, "lost": done, but no answer), until cleared. */
let failing: { edge: string; how: "refuse" | "timeout" | "lost" } | null;
/** Switches Meta holds now, by object id (created objects start paused). */
let switches: Map<string, string>;
/** What each campaign and ad set holds natively (its ad sets or ads), by parent id. */
let children: Map<string, string[]>;
/** The account Zernio's live read puts the job's ad set in, and the currency Zernio reports for the account. */
let jobAdsetAccount: string;
let zernioCurrency: string | null;
/** Why Zernio's ad job failed, instead of what it made. */
let jobError: string | null;
let jobDetails: unknown;
/** Another answer about the ad job: it still runs, there is none, or none about the job at all. */
let jobAnswer: "running" | "gone" | "down" | "limit" | null;
/** Whether the Page has a WhatsApp number an ad can open a chat with. */
let hasWhatsapp: boolean;
/** The Page's Instagram account, the Pages the native account may promote, whether the accounts say whom their ads are for, and a read that fails. */
let instagram: { id: string; username: string } | null;
let promotable: string[];
let named: boolean;
let unread: string | null;
/** Objects the source does not know, and whether it still reads the ad account: Meta answers a lost right like a deletion. */
let hidden: Set<string>;
let accountRead: boolean;
/** An ad set that was there before, in a campaign of its own per account, as Meta answers it now (`joinable` changes it). */
const JOINED: Record<string, { campaign: string; adset: string }> = { [NATIVE]: { campaign: "96000", adset: "96001" }, [ZERNIO]: { campaign: "97000", adset: "97001" } };
let joinable: Record<string, unknown>;
const joinedNow = (account: string) => ({
  id: JOINED[account].adset,
  name: "Dawny zestaw",
  account_id: account,
  campaign_id: JOINED[account].campaign,
  destination_type: "ON_AD",
  optimization_goal: "LEAD_GENERATION",
  promoted_object: { page_id: PAGE },
  is_dynamic_creative: false,
  status: "ACTIVE",
  effective_status: "ACTIVE",
  daily_budget: "5000",
  lifetime_budget: "0",
  targeting: { geo_locations: { countries: ["PL"] }, age_min: 25, age_max: 45 },
  campaign: { id: JOINED[account].campaign, objective: "OUTCOME_LEADS", status: "ACTIVE" },
  ...joinable,
});
/** The creative of the ad that was made, as it is read back; null: it cannot be read. */
let shown: Record<string, unknown> | null;
/** What Meta (or Zernio's job) says of a video sent to the account's library. */
let videoAnswer: "processing" | "ready" | "error";
/** The address Zernio gives for a video's file, and what happens while Meta takes a part of one. */
let storage: string;
let meanwhile: (() => Promise<unknown>) | null;
const BUDGETED = "95001";
let next: number;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function meta(method: string, path: string, body: string) {
  if (method === "GET" && unread && path.endsWith(unread)) return json({ error: { message: "later", type: "OAuthException", code: 2 } }, 500);
  if (method === "GET" && path === "/me/accounts") return json({ data: [{ id: PAGE, name: "Strona testowa", access_token: pageToken, ...(instagram && { instagram_business_account: instagram }) }] });
  if (method === "GET" && path === `/act_${NATIVE}/promote_pages`) return json({ data: promotable.map((id) => ({ id })) });
  if (method === "GET" && path === `/act_${NATIVE}`) return json({ id: `act_${NATIVE}`, ...(named && { default_dsa_beneficiary: "Ogrody", default_dsa_payor: "Ogrody" }) });
  if (method === "GET" && path === `/act_${NATIVE}/adspixels`) {
    return json({ data: [{ id: "776", name: "Cichy" }, { id: "777", name: "Sklep", last_fired_time: "2026-12-01T10:00:00+0000" }, { id: "775", name: "Zablokowany", is_unavailable: true }] });
  }
  if (method === "GET" && path === `/${PAGE}`) return json({ id: PAGE, has_whatsapp_business_number: hasWhatsapp });
  if (method === "GET" && path === `/${PAGE}/leadgen_forms`) return json({ data: [] });
  if (method === "GET" && path === "/9901") return json({ id: "9901", status: { video_status: videoAnswer } });
  if (method === "GET") {
    const id = path.slice(1);
    if (id === JOINED[NATIVE].adset) return json(joinedNow(NATIVE));
    const held = { data: (children.get(id) ?? []).map((c) => ({ id: c })) };
    return json({ id, name: "Obiekt", account_id: NATIVE, status: switches.get(id) ?? "PAUSED", effective_status: switches.get(id) ?? "PAUSED", daily_budget: "0", lifetime_budget: "0", budget_remaining: "0", adsets: held, ads: held, ...(shown && { creative: { id: "99001", ...shown } }) });
  }
  const edge = path.split("/").at(-1) as string;
  const fields = new URLSearchParams(body);
  if (/^\/\d+$/.test(path)) {
    switches.set(path.slice(1), fields.get("status") as string);
    return json({ success: true });
  }
  if (edge === "adimages") return json({ images: { bytes: { hash: createHash("md5").update(Buffer.from(fields.get("bytes") ?? "", "base64")).digest("hex"), url: "https://scontent.example.fbcdn.net/i.jpg" } } });
  if (edge === "advideos") {
    // Meta says how much it wants next: 4 bytes at a time here.
    const [phase, from] = [fields.get("upload_phase"), Number(fields.get("start_offset")) + (fields.get("video_file_chunk")?.length ?? 0)];
    if (phase === "finish") return json({ success: true });
    const offsets = { start_offset: String(from), end_offset: String(Math.min(from + 4, 10)) };
    return json(phase === "start" ? { upload_session_id: "661", video_id: "9901", ...offsets } : offsets);
  }
  const id = String(next++);
  if (edge !== "leadgen_forms") switches.set(id, fields.get("status") ?? "PAUSED");
  const parent = fields.get("campaign_id") ?? fields.get("adset_id");
  if (parent && edge !== "adcreatives") children.set(parent, [...(children.get(parent) ?? []), id]);
  return json({ id });
}

function zernio(method: string, path: string) {
  if (method === "POST" && path.endsWith("/images")) return json({ image: { hash: "0123456789abcdef0123456789abcdef", url: "https://scontent.example.fbcdn.net/z.jpg" } }, 201);
  if (method === "POST" && path.endsWith("/lead-forms")) return json({ id: String(next++), name: "F", platform: "meta", pageId: PAGE, adAccountId: null }, 201);
  if (method === "GET" && unread && path.endsWith(unread)) return json({ error: { code: "internal_error" } }, 500);
  if (path.endsWith("/instagram-identities")) return json({ pages: [{ pageId: PAGE, name: "Strona testowa", ...(instagram && { instagramBusinessAccount: { igUserId: instagram.id, username: instagram.username } }) }] });
  if (path.endsWith("/dsa-defaults")) return json(named ? { beneficiary: "Ogrody", payor: "Ogrody" } : { beneficiary: null, payor: null });
  if (path === "/tracking/tags") {
    return json({ data: [["776", null, false], ["777", "2026-12-01T10:00:00.000Z", false], ["775", null, true]].map(([id, lastFiredAt, unavailable]) => ({ id, name: `Piksel ${id}`, lastFiredAt, unavailable })), pagination: { nextCursor: null, hasMore: false } });
  }
  if (path.endsWith("/presets")) return json({ data: hasWhatsapp ? [{ preset: "click_to_whatsapp", destination: "whatsapp", linkedBy: "page" }] : [{ preset: "click_to_whatsapp", destination: "whatsapp", linkedBy: "business" }] });
  if (method === "POST" && /\/(messaging-)?ads$/.test(path)) return json({ id: "job_1", type: "ad_create", status: "queued" }, 202);
  if (path === "/media/uploads") return json({ id: "upl_1", uploadUrl: storage, url: "https://media.zernio.com/temp/a.mp4" }, 201);
  if (path === "/media/uploads/upl_1/complete") return json({ id: "upl_1", status: "ready" });
  if (method === "POST" && path.endsWith("/videos")) return json({ id: "vjob_1", type: "ad_video_upload", status: "queued" }, 202);
  if (path === "/jobs/vjob_1") return json({ id: "vjob_1", status: { processing: "running", ready: "succeeded", error: "failed" }[videoAnswer], result: videoAnswer === "ready" ? { platformVideoId: "9902", thumbnailUrl: null } : null });
  if (path.endsWith("/videos/9902")) return json({ status: videoAnswer });
  if (path === "/jobs/job_1" && jobAnswer) {
    const [status, code] = { running: [200, ""], gone: [404, "resource_not_found"], down: [503, "temporarily_unavailable"], limit: [429, "rate_limited"] }[jobAnswer] as [number, string];
    return json(code ? { error: { code } } : { id: "job_1", status: "running", result: null, errors: [] }, status);
  }
  if (path === "/jobs/job_1" && jobError) return json({ id: "job_1", status: "failed", result: null, errors: [{ code: jobError, details: jobDetails }] });
  if (path === "/jobs/job_1") return json({ id: "job_1", status: "succeeded", result: { ads: [{ adId: "zad_1", platformAdId: "88003" }], campaignId: null, platformCampaignId: "88001", adSetId: null, platformAdSetId: "88002" }, errors: [] });
  if (method === "DELETE") {
    switches.set(path.split("/").at(-1) as string, "DELETED");
    return json({ success: true });
  }
  if (path.endsWith("/live-status")) return json({ configuredStatus: switches.get(path.split("/")[2]) ?? "PAUSED", platformStatus: switches.get(path.split("/")[2]) ?? "PAUSED", statusReadAt: new Date().toISOString() });
  if (path === `/ad-accounts/act_${ZERNIO}`) return json({ id: "za_1", platformAdAccountId: `act_${ZERNIO}`, currency: zernioCurrency });
  if (shown && path === "/ads/88003") return json({ platformAdId: "88003", name: "Reklama", platformAdAccountId: `act_${ZERNIO}`, platformAdSetId: "88002", platformCampaignId: "88001" });
  if (shown && path === "/ads/88003/media") return json({ media: [], creative: { id: "99001" } });
  if (shown && path === "/creatives/99001") return json(shown);
  const id = path.split("/").at(-1) as string;
  if (id === JOINED[ZERNIO].adset) return json({ platformFields: { ...joinedNow(ZERNIO), ads: { data: (children.get(id) ?? []).map((ad) => ({ id: ad, adset_id: id, status: "PAUSED" })) } } });
  if (id === JOINED[ZERNIO].campaign) {
    const ads = (children.get(id) ?? []).map((ad) => ({ id: ad, adset_id: JOINED[ZERNIO].adset, status: "PAUSED" }));
    return json({ platformFields: { id, name: "Dawna kampania", account_id: ZERNIO, status: "ACTIVE", adsets: { data: [{ id: JOINED[ZERNIO].adset, status: "ACTIVE" }] }, ads: { data: ads } } });
  }
  const parent = id === "88002" ? { account_id: jobAdsetAccount, campaign_id: "88001" } : { account_id: ZERNIO };
  return json({ platformFields: { id, name: "Obiekt", ...parent, status: switches.get(id) ?? "PAUSED", effective_status: "PAUSED", daily_budget: id === BUDGETED ? "5000" : "0", lifetime_budget: "0", budget_remaining: "0", adsets: { data: [] } } });
}

const pkg: CopyPackage = {
  analysis: null,
  hooks: [],
  ads: [1, 2, 3].map((n) => ({
    angle: "a",
    hook: "Hook",
    primaryText: `Reklama ${n}: zielony trawnik bez pracy.`,
    headline: `Nagłówek ${n}`,
    description: "",
    cta: "get_quote" as const,
    image: { concept: "Ogród o zachodzie", onImageText: "", style: "" },
    compliance: [],
  })),
  form: {
    type: "more_volume",
    reason: "r",
    intro: { headline: "Wycena", text: "Dwa pytania." },
    prefill: ["full_name", "email"],
    questions: [{ text: "Jak duży jest ogród?", kind: "short_answer", options: [], qualifying: false, condition: "" }],
    privacyNote: "",
    thankYou: { headline: "Dziękujemy", text: "Oddzwonimy.", cta: "Strona" },
  },
};

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
const input = (adAccountId = NATIVE): PublishInput => ({
  goal: "leads",
  key: randomUUID(),
  versionId,
  adIndex: 0,
  imageId,
  videoId: null,
  adAccountId,
  pageId: PAGE,
  instagramId: null,
  campaign: { kind: "new", name: `Test ${randomBytes(2).toString("hex")}` },
  dailyBudget: "50",
  startDate: today,
  countries: ["PL"],
  ageMin: 25,
  ageMax: 55,
  primaryText: "Zielony trawnik bez pracy.",
  headline: "Ogród bez pracy",
  description: "",
  cta: "SIGN_UP",
  websiteUrl: "https://ogrody.example",
  form: { kind: "new", name: "Formularz", privacyUrl: "https://ogrody.example/prywatnosc", questions: [0] },
  acknowledged: [],
});
const publish = async (id: string) => (await db.select().from(adPublish).where(eq(adPublish.id, id)))[0];
/** As a member does it: the summary they confirm is recorded, then the publish starts. */
async function published(request: PublishInput) {
  const summary = await previewPublish(memberId, request);
  if (!summary.ok) throw new Error(summary.error);
  return startPublish(memberId, request);
}
/** Whether the team was told of a change, and the account's next sync asked for. */
async function toldOf(changeId: string, accountId: string) {
  const told = await db.select({ id: notification.id }).from(notification).where(eq(notification.subjectId, changeId));
  const [{ at }] = await db.select({ at: adAccount.syncRequestedAt }).from(adAccount).where(eq(adAccount.id, accountId));
  return [told.length, at !== null];
}
const changesOf = (id: string) => db.select().from(adChange).where(like(adChange.objectId, `${id}:%`)).orderBy(adChange.requestedAt);
/** The Meta edges written to, in order ("campaigns", "adsets", …; a status write by its object id). */
const edges = () => writes.map((w) => w.path.split("/").at(-1));

async function clean() {
  await db.delete(adPublish).where(inArray(adPublish.adAccountId, [NATIVE, ZERNIO]));
  await db.delete(ad).where(inArray(ad.adAccountId, [NATIVE, ZERNIO]));
  await db.delete(adset).where(inArray(adset.adAccountId, [NATIVE, ZERNIO]));
  await db.delete(campaign).where(inArray(campaign.adAccountId, [NATIVE, ZERNIO]));
  await db.delete(adAccount).where(inArray(adAccount.id, [NATIVE, ZERNIO]));
  await db.delete(metaConnection).where(inArray(metaConnection.label, ["Meta app (publish)", "Zernio (publish)"]));
}

beforeAll(async () => {
  await clean();
  // One native connection per deployment: these tests bring their own.
  await db.delete(metaConnection).where(eq(metaConnection.kind, "native"));
  await db.delete(appSetting).where(inArray(appSetting.name, ["zernio", "publish_pages"]));
  const member = await createMember(`publish.${randomBytes(4).toString("hex")}@db-test.example`, "Publish Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
  const nativeId = randomUUID();
  const zernioId = randomUUID();
  const secret = encryptSecret(JSON.stringify({ appSecret, token }), `meta_connection:${nativeId}:secret`);
  await db.insert(metaConnection).values([
    { id: nativeId, kind: "native", label: "Meta app (publish)", appId: "1234567890", secret, canWrite: true },
    { id: zernioId, kind: "zernio", label: "Zernio (publish)", zernioAccountId: `zacc_${randomBytes(4).toString("hex")}` },
  ]);
  await db.insert(adAccount).values([
    { id: NATIVE, name: "Konto natywne", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId: nativeId },
    { id: ZERNIO, name: "Konto Zernio", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId: zernioId },
  ]);
  await db.insert(appSetting).values({ name: "zernio", value: JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" }) });
  const [brief] = await db.insert(adBrief).values({ name: "Ogrody", brief: { offer: "Nawadnianie", language: "pl" } as never, createdById: memberId }).returning({ id: adBrief.id });
  briefId = brief.id;
  const [version] = await db.insert(adCopyVersion).values({ briefId: brief.id, n: 1, content: pkg, model: "test", createdById: memberId }).returning({ id: adCopyVersion.id });
  versionId = version.id;
  const [image] = await db
    .insert(adImage)
    .values({ briefId: brief.id, copyVersionId: versionId, adIndex: 0, model: "m", format: "square", width: 1080, height: 1080, prompt: "p", taskUuid: randomUUID(), status: "done", image: JPEG, imageType: "image/jpeg" })
    .returning({ id: adImage.id });
  imageId = image.id;
});

beforeEach(() => {
  writes = [];
  failing = null;
  switches = new Map();
  children = new Map();
  joinable = {};
  jobAdsetAccount = ZERNIO;
  zernioCurrency = "PLN";
  jobError = null;
  jobDetails = undefined;
  jobAnswer = null;
  hasWhatsapp = true;
  instagram = null;
  promotable = [PAGE];
  named = true;
  unread = null;
  hidden = new Set();
  accountRead = true;
  shown = null;
  videoAnswer = "ready";
  storage = "https://z.r2.cloudflarestorage.com/temp/a.mp4?sig=1";
  meanwhile = null;
  next = 70_000 + Math.floor(Math.random() * 1_000_000) * 100;
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const zernioCall = url.hostname === "api.zernio.com";
    const path = url.pathname.replace(/^\/(v27\.0|v2)/, "");
    const text = await sentText(init.body);
    if (method === "PUT") {
      // The storage's address is a permission of its own: no key of ours goes there.
      expect([url.hostname, new Headers(init.headers).get("authorization")]).toEqual(["z.r2.cloudflarestorage.com", null]);
      writes.push({ method, path, body: text, key: null });
      return new Response(null, { status: 200 });
    }
    if (method !== "GET") {
      writes.push({ method, path, body: text, key: new Headers(init.headers).get("idempotency-key") });
      if (failing && path.endsWith(`/${failing.edge}`)) {
        if (failing.how === "lost") void (zernioCall ? zernio(method, path) : meta(method, path, text));
        if (failing.how !== "refuse") throw new DOMException("t", "TimeoutError");
        return zernioCall ? json({ error: { code: "invalid_field_value" } }, 400) : json({ error: { message: "no", type: "OAuthException", code: 100 } }, 400);
      }
    }
    if (method === "GET") {
      const lost = hidden.has(path.split("/")[zernioCall ? 2 : 1]) || (!accountRead && path.includes("/act_"));
      if (lost) return zernioCall ? json({ error: { code: "resource_not_found" } }, 404) : json({ error: { message: "Unsupported get request", type: "GraphMethodException", code: 100, error_subcode: 33 } }, 400);
    }
    if (text.includes("upload_phase=transfer")) await meanwhile?.();
    return zernioCall ? zernio(method, path) : meta(method, path, text);
  });
});

afterEach(() => vi.unstubAllGlobals());

afterAll(async () => {
  await clean();
  await db.delete(appSetting).where(inArray(appSetting.name, ["zernio", "publish_pages"]));
  await db.$client.end();
});

describe("publishing natively", () => {
  it("creates the image, form, campaign, ad set, creative and ad once each, paused, each one a recorded change", async () => {
    const request = input();
    expect(await published(request)).toEqual({ ok: true, id: request.key });
    expect(edges()).toEqual(["adimages", "leadgen_forms", "campaigns", "adsets", "adcreatives", "ads"]);
    for (const w of writes.filter((w) => /campaigns|adsets|\/ads$/.test(w.path))) expect(new URLSearchParams(w.body).get("status")).toBe("PAUSED");
    expect(new URLSearchParams(writes[0].body).get("bytes")).toBe(JPEG.toString("base64"));
    expect(writes[1].path).toBe(`/${PAGE}/leadgen_forms`);
    expect(new URLSearchParams(writes[1].body).get("appsecret_proof")).toBe(appsecretProof(pageToken, appSecret));
    expect(new URLSearchParams(writes[3].body).get("daily_budget")).toBe("5000");

    const row = await publish(request.key);
    expect(row.state).toBe("created");
    const changes = await changesOf(request.key);
    expect(changes.map((c) => `${c.objectType}:${c.field}:${c.state}`)).toEqual(["image:create:applied", "form:create:applied", "campaign:create:applied", "adset:create:applied", "creative:create:applied", "ad:create:applied"]);
    expect(changes.map((c) => c.readBack)).toEqual(["image", "form", "campaign", "adset", "creative", "ad"].map((s) => row.progress[s as keyof typeof row.progress]?.id));
    expect(changes.every((c) => c.requestedBy === memberId && c.before === "")).toBe(true);
    // Our copy knows the new objects (paused), so their pages and the 014 switches work before a sync.
    expect((await db.select({ status: campaign.status }).from(campaign).where(eq(campaign.id, row.progress.campaign?.id ?? "")))[0].status).toBe("paused");
    expect(await db.select({ id: adset.id }).from(adset).where(eq(adset.id, row.progress.adset?.id ?? ""))).toHaveLength(1);
    expect((await db.select({ status: ad.status }).from(ad).where(eq(ad.id, row.progress.ad?.id ?? "")))[0].status).toBe("paused");

    // The same key again: the same publish, nothing sent.
    expect(await startPublish(memberId, request)).toEqual({ ok: true, id: request.key });
    expect(writes).toHaveLength(6);
  });

  it.each(["adimages", "leadgen_forms", "campaigns", "adsets", "adcreatives", "ads"])("resumes after Meta refused %s, without creating any earlier step again", async (edge) => {
    const request = input();
    failing = { edge, how: "refuse" };
    expect(await published(request)).toEqual({ ok: true, id: request.key });
    const stopped = await publish(request.key);
    expect(stopped).toMatchObject({ state: "failed", errorCode: "publish_refused" });
    expect(edges().at(-1)).toBe(edge);

    failing = null;
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: true, running: false });
    expect((await publish(request.key)).state).toBe("created");
    const all = ["adimages", "leadgen_forms", "campaigns", "adsets", "adcreatives", "ads"];
    // Every step written once, the refused one twice (refused, then accepted).
    expect(edges()).toEqual([...all.slice(0, all.indexOf(edge) + 1), ...all.slice(all.indexOf(edge))]);
    const changes = await changesOf(request.key);
    expect(changes.filter((c) => c.state === "failed")).toHaveLength(1);
    expect(changes.filter((c) => c.state === "applied")).toHaveLength(6);
  });

  it("stops for good after an unknown outcome of a campaign: it is never sent a second time", async () => {
    const request = input();
    failing = { edge: "campaigns", how: "timeout" };
    await published(request);
    expect(await publish(request.key)).toMatchObject({ state: "failed", errorCode: "outcome_unknown" });
    failing = null;
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: false, error: "outcome_unknown" });
    expect(edges().filter((e) => e === "campaigns")).toHaveLength(1);
  });

  it.each([[NATIVE, "campaigns", "outcome_unknown"], [ZERNIO, "ads", "change_unknown"]] as const)("tells the team of a step whose outcome nobody knows and asks for a sync: %s", async (account, edge, errorCode) => {
    await db.update(adAccount).set({ syncRequestedAt: null }).where(eq(adAccount.id, account));
    const request = input(account);
    failing = { edge, how: "timeout" };
    await published(request);
    const row = (await changesOf(request.key)).find((c) => c.state === "failed");
    expect(row?.errorCode).toBe(errorCode);
    expect(await toldOf(row?.id ?? "", account)).toEqual([1, true]);
    expect((await publishForPage(request.key, memberId))?.steps.map((s) => s.state)).toContain("unknown");
    // Nobody may say that everything is deleted; through Zernio the step's key still makes another try safe.
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: false, error: "delete_unknown" });
    failing = null;
    expect(await continuePublish(memberId, request.key)).toEqual(account === ZERNIO ? { ok: true, running: false } : { ok: false, error: "outcome_unknown" });
  });

  it("does not make a campaign again whose id was lost between Meta's answer and our note of it", async () => {
    const request = input();
    expect((await previewPublish(memberId, request)).ok).toBe(true);
    // The server (or the database) goes away right after Meta made the campaign.
    await db.execute(sql`create function test_lost() returns trigger language plpgsql as $$ begin if new.progress -> 'campaign' ->> 'id' is not null then raise exception 'lost'; end if; return new; end $$`);
    await db.execute(sql`create trigger test_lost before update on ad_publish for each row execute function test_lost()`);
    try {
      await expect(startPublish(memberId, request)).rejects.toThrow();
    } finally {
      await db.execute(sql`drop trigger test_lost on ad_publish; drop function test_lost()`);
    }
    await db.update(adPublish).set({ runningUntil: sql`now() - interval '1 second'` }).where(eq(adPublish.id, request.key));
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: false, error: "outcome_unknown" });
    expect(edges().filter((e) => e === "campaigns")).toHaveLength(1);
    // Nor does it say that everything is deleted.
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: false, error: "delete_unknown" });
    expect(await publish(request.key)).toMatchObject({ state: "failed", errorCode: "outcome_unknown", runningUntil: null });
  });

  it("is finished only by the member who confirmed it, and only for a day", async () => {
    const request = input();
    failing = { edge: "adsets", how: "refuse" };
    await published(request);
    failing = null;
    const sent = writes.length;
    const other = await createMember(`publish.next.${randomBytes(3).toString("hex")}@db-test.example`, "Next Publisher", "db-test-password-1234");
    if (!other.ok) throw new Error("member");
    expect(await continuePublish(other.userId, request.key)).toEqual({ ok: false, error: "publish_not_yours" });
    expect(await publishForPage(request.key, other.userId)).toMatchObject({ continueRefused: "publish_not_yours" });
    await db.update(adPublish).set({ createdAt: sql`now() - interval '25 hours'` }).where(eq(adPublish.id, request.key));
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: false, error: "publish_too_old" });
    expect(writes).toHaveLength(sent);
    await db.update(adPublish).set({ createdAt: sql`now() - interval '23 hours'` }).where(eq(adPublish.id, request.key));
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: true, running: false });
  });

  it("refuses while a compliance note is not ticked, before anything is sent", async () => {
    const [version] = await db.select({ briefId: adCopyVersion.briefId }).from(adCopyVersion).where(eq(adCopyVersion.id, versionId));
    const noted = { ...pkg, ads: pkg.ads.map((a) => ({ ...a, compliance: [{ issue: "Gwarancja", severity: "warning" as const, fix: "Regulamin" }] })) };
    const [other] = await db.insert(adCopyVersion).values({ briefId: version.briefId, n: 2, content: noted, model: "test" }).returning({ id: adCopyVersion.id });
    await db.update(adImage).set({ copyVersionId: other.id }).where(eq(adImage.id, imageId));
    try {
      const unticked = { ...input(), versionId: other.id };
      // The summary shows the note; the tick comes with the confirmation.
      expect((await previewPublish(memberId, unticked)).ok).toBe(true);
      expect(await startPublish(memberId, unticked)).toEqual({ ok: false, error: "compliance_unconfirmed" });
      expect(writes).toEqual([]);
      expect(await startPublish(memberId, { ...unticked, acknowledged: [0] })).toEqual({ ok: true, id: unticked.key });
    } finally {
      await db.update(adImage).set({ copyVersionId: versionId }).where(eq(adImage.id, imageId));
    }
  });

  it("starts from a summary only while no other publish of the ad started since it was shown", async () => {
    const [first, second] = [input(), input()];
    for (const request of [first, second]) expect((await previewPublish(memberId, request)).ok).toBe(true);
    expect(await startPublish(memberId, first)).toEqual({ ok: true, id: first.key });
    const sent = writes.length;
    expect(await startPublish(memberId, second)).toEqual({ ok: false, error: "preview_expired" });
    expect(writes).toHaveLength(sent);
    // Shown anew, it is a second ad on purpose.
    expect(await published(second)).toEqual({ ok: true, id: second.key });
  });

  it("goes only on a Page the account may promote now, as that Page's own Instagram account", async () => {
    instagram = { id: "17841", username: "ogrody" };
    for (const account of [NATIVE, ZERNIO]) {
      const request = input(account);
      expect(await previewPublish(memberId, { ...request, pageId: "5199" })).toEqual({ ok: false, error: "not_found" });
      expect(await previewPublish(memberId, { ...request, instagramId: "17842" })).toEqual({ ok: false, error: "not_found" });
      expect(await previewPublish(memberId, { ...request, instagramId: "17841" })).toMatchObject({ ok: true, pageName: "Strona testowa", instagram: "ogrody" });
      // Zernio runs it as the linked account also when none was chosen, so the summary says so.
      expect(await previewPublish(memberId, { ...request, instagramId: null })).toMatchObject({ ok: true, plan: { instagramId: null }, instagram: account === ZERNIO ? "ogrody" : null });
    }
    promotable = ["5199"];
    expect(await previewPublish(memberId, input())).toEqual({ ok: false, error: "not_found" });
    expect(await publishTargets(NATIVE)).toMatchObject({ ok: true, pages: [] });
    // Never the login's other Pages in its place.
    unread = "/promote_pages";
    expect((await publishTargets(NATIVE)).ok).toBe(false);
    expect(writes).toEqual([]);
  });

  it("warns, and stops nothing, when an ad is for the EU and the account does not say whom its ads are for", async () => {
    named = false;
    for (const account of [NATIVE, ZERNIO]) {
      const request = { ...input(account), countries: ["US", "PL"] };
      expect(await previewPublish(memberId, request)).toMatchObject({ ok: true, dsaMissing: true });
      expect(await startPublish(memberId, request)).toEqual({ ok: true, id: request.key });
      expect((await publish(request.key)).state).toBe("created");
      expect(await previewPublish(memberId, { ...input(account), countries: ["US"] })).toMatchObject({ ok: true, dsaMissing: false });
      unread = account === NATIVE ? `/act_${NATIVE}` : "/dsa-defaults";
      expect(await previewPublish(memberId, input(account))).toMatchObject({ ok: true, dsaMissing: false });
      unread = null;
    }
    named = true;
    expect(await previewPublish(memberId, input())).toMatchObject({ ok: true, dsaMissing: false });
  });

  it("takes any finished picture of the same ad, and none of another", async () => {
    const [mine] = await db.select({ briefId: adCopyVersion.briefId }).from(adCopyVersion).where(eq(adCopyVersion.id, versionId));
    const [corrected] = await db.insert(adCopyVersion).values({ briefId: mine.briefId, n: 9, content: pkg, model: "test", edited: true }).returning({ id: adCopyVersion.id });
    expect((await previewPublish(memberId, { ...input(), versionId: corrected.id, adIndex: 1 })).ok).toBe(true);
    const [brief] = await db.insert(adBrief).values({ name: "Inna", brief: { offer: "Baseny", language: "pl" } as never }).returning({ id: adBrief.id });
    const [foreign] = await db.insert(adCopyVersion).values({ briefId: brief.id, n: 1, content: pkg, model: "test" }).returning({ id: adCopyVersion.id });
    expect(await previewPublish(memberId, { ...input(), versionId: foreign.id })).toEqual({ ok: false, error: "not_found" });
  });

  it("publishes only the summary this member was shown, within 10 minutes", async () => {
    const request = input();
    expect(await startPublish(memberId, request)).toEqual({ ok: false, error: "preview_expired" });
    expect((await previewPublish(memberId, request)).ok).toBe(true);
    expect(await startPublish(memberId, { ...request, dailyBudget: "500" })).toEqual({ ok: false, error: "preview_expired" });
    const tag = randomBytes(3).toString("hex");
    const other = await createMember(`publish.other.${tag}@db-test.example`, "Other Publisher", "db-test-password-1234");
    if (!other.ok) throw new Error("member");
    expect(await startPublish(other.userId, request)).toEqual({ ok: false, error: "preview_expired" });
    await db.update(changePreview).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(changePreview.key, request.key));
    expect(await startPublish(memberId, request)).toEqual({ ok: false, error: "preview_expired" });
    expect(writes).toEqual([]);
    expect(await publish(request.key)).toBeUndefined();
  });
});

describe("an ad for another goal (feature 022)", () => {
  const chat = { app: "messenger" as const, greeting: "Dzień dobry!", questions: ["Ile to kosztuje?"] };
  const parts = {
    traffic: { goal: "traffic", cta: "LEARN_MORE" },
    sales: { goal: "sales", cta: "SHOP_NOW", pixel: { id: "777", event: "PURCHASE" } },
    messages: { goal: "messages", cta: "MESSAGE_PAGE", chat },
  } satisfies Record<string, Partial<PublishInput>>;
  const other = (goal: keyof typeof parts, account = NATIVE): PublishInput => ({ ...input(account), form: undefined, ...parts[goal] });
  const objectives = { traffic: "OUTCOME_TRAFFIC", sales: "OUTCOME_SALES", messages: "OUTCOME_ENGAGEMENT" };

  it.each(["traffic", "sales", "messages"] as const)("is made paused without a form, continued after a refusal, joined by a next one and deleted: %s", async (goal) => {
    const request = other(goal);
    failing = { edge: "adsets", how: "refuse" };
    expect(await published(request)).toEqual({ ok: true, id: request.key });
    expect((await publish(request.key)).state).toBe("failed");
    failing = null;
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: true, running: false });
    expect(edges()).toEqual(["adimages", "campaigns", "adsets", "adsets", "adcreatives", "ads"]);
    const row = await publish(request.key);
    expect(row).toMatchObject({ state: "created", plan: { goal } });
    const [made] = await db.select({ objective: campaign.objective, status: campaign.status }).from(campaign).where(eq(campaign.id, row.progress.campaign?.id ?? ""));
    expect(made).toEqual({ objective: objectives[goal], status: "paused" });
    expect((await db.select({ creative: ad.creative }).from(ad).where(eq(ad.id, row.progress.ad?.id ?? "")))[0].creative).toMatchObject({ cta: parts[goal].cta, leadFormId: null });

    // Its campaign takes a next ad of the same goal, and none of another.
    const joining = { campaign: { kind: "existing" as const, id: row.progress.campaign?.id ?? "" } };
    expect((await previewPublish(memberId, { ...other(goal), ...joining })).ok).toBe(true);
    expect(await previewPublish(memberId, { ...input(), ...joining })).toEqual({ ok: false, error: "not_found" });

    writes = [];
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: true });
    expect(writes.map((w) => w.path)).toEqual([`/${row.progress.campaign?.id}`]);
  });

  it.each(["traffic", "sales", "messages"] as const)("through Zernio is one paused job: %s", async (goal) => {
    const request = other(goal, ZERNIO);
    await published(request);
    expect(await publish(request.key)).toMatchObject({ state: "created", progress: { ad: { id: "88003" }, campaign: { id: "88001" } } });
    expect(writes.map((w) => [w.path, w.key])).toEqual([
      [`/ad-accounts/act_${ZERNIO}/images`, `${request.key}:image`],
      [`/ad-accounts/act_${ZERNIO}/${goal === "messages" ? "messaging-ads" : "ads"}`, `${request.key}:ad`],
    ]);
    expect(JSON.parse(writes[1].body)).toMatchObject({ status: "PAUSED", ...(goal === "messages" ? { destinations: ["messenger"] } : { goal: goal === "sales" ? "conversions" : "traffic" }) });
  });

  it("is refused before anything is made when the pixel or the chat's app is gone", async () => {
    for (const account of [NATIVE, ZERNIO]) {
      expect(await previewPublish(memberId, { ...other("sales", account), pixel: { id: "778", event: "PURCHASE" } })).toEqual({ ok: false, error: "not_found" });
      const whatsapp = { ...other("messages", account), cta: "WHATSAPP_MESSAGE" as const, chat: { ...chat, app: "whatsapp" as const } };
      expect((await previewPublish(memberId, whatsapp)).ok).toBe(true);
      hasWhatsapp = false;
      expect(await previewPublish(memberId, whatsapp)).toEqual({ ok: false, error: "not_found" });
      hasWhatsapp = true;
      // A read that failed is not a number that is gone.
      unread = account === NATIVE ? `/${PAGE}` : "/presets";
      const failed = await previewPublish(memberId, whatsapp);
      expect(!failed.ok && failed.error).not.toBe("not_found");
      expect(failed.ok).toBe(false);
      expect((await previewPublish(memberId, other("messages", account))).ok).toBe(true);
      unread = null;
      expect(await previewPublish(memberId, { ...other("messages", account), instagramId: "17841", cta: "INSTAGRAM_MESSAGE", chat: { ...chat, app: "instagram" } })).toEqual({ ok: false, error: "not_found" });
    }
    expect(writes).toEqual([]);
  });

  it("offers the pixels that can count, the one that heard from its website last first, only for sales", async () => {
    for (const account of [NATIVE, ZERNIO]) {
      const sales = await publishTargets(account, "sales");
      expect(sales.ok && sales.pixels.map((p) => p.id)).toEqual(["777", "776"]);
      const traffic = await publishTargets(account, "traffic");
      expect(traffic.ok && traffic.pixels).toEqual([]);
      const messages = await publishTargets(account, "messages");
      expect(messages.ok && messages.pages).toEqual([expect.objectContaining({ id: PAGE, whatsapp: true, forms: [] })]);
    }
  });
});

describe.each([["natively", NATIVE], ["through Zernio", ZERNIO]] as const)("an ad read back after it was made (feature 035), %s", (_, account) => {
  const chat = { goal: "messages", cta: "MESSAGE_PAGE", form: undefined, chat: { app: "messenger", greeting: "Dzień dobry!", questions: ["Ile to kosztuje?"] } } satisfies Partial<PublishInput>;
  const site = { goal: "traffic", cta: "LEARN_MORE", form: undefined, urlTags: [{ key: "utm_source", value: "meta" }] } satisfies Partial<PublishInput>;
  type Post = { link?: string; call_to_action?: { type: string; value: Record<string, unknown> } };
  /** How a publish ends when its creative reads back as it was sent, but for what `change` does to its post. */
  async function ends(over: Partial<PublishInput>, change: (post: Post) => Post = (post) => post, rest: Record<string, unknown> = {}) {
    const request = { ...input(account), ...over };
    // The form is the first object with a number that this publish makes.
    const { link_data, ...page } = storySpec(request, { imageHash: "0123456789abcdef", formId: String(next) }) as unknown as { link_data: Post };
    shown = { object_story_spec: { ...page, link_data: change(link_data) }, ...(over.urlTags && { url_tags: "utm_source=meta" }), ...rest };
    await published(request);
    const { state, errorCode } = await publish(request.key);
    return [state, errorCode];
  }
  const button = (type: string) => (post: Post): Post => ({ ...post, call_to_action: { value: {}, ...post.call_to_action, type } });
  const without = (...keys: (keyof Post)[]) => (post: Post): Post => Object.fromEntries(Object.entries(post).filter(([key]) => !keys.includes(key as keyof Post)));
  const [same, differs, unread] = [null, "creative_differs", "creative_unread"].map((code) => ["created", code]);

  it("says nothing of a chat, a form or a site that is as it was sent, and says when it is not", async () => {
    expect(await ends(chat)).toEqual(same);
    expect(await ends({})).toEqual(same);
    expect(await ends(site)).toEqual(same);
    expect(await ends(chat, button("LEARN_MORE"))).toEqual(differs);
    expect(await ends({}, (post) => ({ ...post, call_to_action: { type: "SIGN_UP", value: { lead_gen_form_id: "6999" } } }))).toEqual(differs);
    expect(await ends(site, (post) => ({ ...post, link: "https://inne.example" }))).toEqual(differs);
    expect(await ends(site, undefined, { url_tags: "utm_source=inne" })).toEqual(differs);
  });

  it("does not take a part that is not there yet for another one: nobody knows", async () => {
    for (const over of [chat, {}, site] as Partial<PublishInput>[]) expect(await ends(over, without("call_to_action")), over.goal).toEqual(unread);
    expect(await ends(site, without("link", "call_to_action"))).toEqual(unread);
    expect(await ends(site, without("link"))).toEqual(unread);
    expect(await ends(site, undefined, { url_tags: undefined })).toEqual(account === NATIVE ? differs : unread);
    expect(await ends(site, without("link"), { url_tags: undefined })).toEqual(unread);
    expect(await ends({ ...site, urlTags: undefined })).toEqual(same);
    // One part that is there and another settles it.
    expect(await ends(site, (post) => ({ link: "https://inne.example", ...without("call_to_action", "link")(post) }))).toEqual(differs);
    const request = input(account);
    shown = null;
    await published(request);
    expect((await publish(request.key)).errorCode).toBe("creative_unread");
  });

  it("but not the form of a lead ad that has its button", async () => {
    expect(await ends({}, (post) => ({ ...post, call_to_action: { type: "SIGN_UP", value: {} } }))).toEqual(differs);
  });
});

describe("an ad in an existing ad set", () => {
  beforeEach(async () => {
    for (const account of [NATIVE, ZERNIO]) {
      const { campaign: campaignId, adset: adsetId } = JOINED[account];
      await db.insert(campaign).values({ id: campaignId, name: "Dawna kampania", adAccountId: account, objective: "OUTCOME_LEADS", status: "active" }).onConflictDoNothing();
      await db.insert(adset).values({ id: adsetId, name: "Dawny zestaw", campaignId, adAccountId: account, ownStatus: "active", effectiveStatus: "ACTIVE", dailyBudget: "50" }).onConflictDoUpdate({ target: adset.id, set: { ownStatus: "active" } });
    }
  });
  const joining = (account = NATIVE): PublishInput => ({ ...input(account), campaign: { kind: "existing", id: JOINED[account].campaign, adsetId: JOINED[account].adset }, dailyBudget: "" });

  it("natively makes the picture, the form, the creative and the paused ad, and deletes only that ad", async () => {
    const request = joining();
    expect(await published(request)).toEqual({ ok: true, id: request.key });
    expect(edges()).toEqual(["adimages", "leadgen_forms", "adcreatives", "ads"]);
    const row = await publish(request.key);
    expect(row).toMatchObject({ state: "created", plan: { adset: { id: "96001", name: "Dawny zestaw", budget: { kind: "daily", units: "5000" } } } });
    expect(row.progress.adset).toBeUndefined();
    const sent = new URLSearchParams(writes[3].body);
    expect([sent.get("adset_id"), sent.get("status")]).toEqual(["96001", "PAUSED"]);
    const adId = row.progress.ad?.id ?? "";
    expect((await db.select({ adsetId: ad.adsetId, campaignId: ad.campaignId, status: ad.status }).from(ad).where(eq(ad.id, adId)))[0]).toEqual({ adsetId: "96001", campaignId: "96000", status: "paused" });
    // Our copy of the ad set still runs.
    expect((await db.select({ own: adset.ownStatus }).from(adset).where(eq(adset.id, "96001")))[0].own).toBe("active");

    writes = [];
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: true });
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([`POST /${adId}`]);
    expect(new URLSearchParams(writes[0].body).get("status")).toBe("DELETED");
    expect((await db.select({ own: adset.ownStatus }).from(adset).where(eq(adset.id, "96001")))[0].own).toBe("active");
  });

  it("through Zernio needs the account's confirmed currency too: its budget is shown when it is switched on", async () => {
    zernioCurrency = null;
    expect(await previewPublish(memberId, joining(ZERNIO))).toEqual({ ok: false, error: "currency_unknown" });
    expect(writes).toEqual([]);
  });

  it.each([
    ["adset_gone", { status: "ARCHIVED" }],
    ["adset_gone", { account_id: ZERNIO }],
    ["adset_dynamic", { is_dynamic_creative: true }],
    ["adset_other_page", { promoted_object: { page_id: "5999" } }],
    ["adset_other_destination", { destination_type: "WEBSITE" }],
  ])("is refused with %s before anything is made", async (error, change) => {
    joinable = change;
    expect(await previewPublish(memberId, joining())).toEqual({ ok: false, error });
    // Also when it changed after the summary was shown.
    joinable = {};
    const request = joining();
    expect((await previewPublish(memberId, request)).ok).toBe(true);
    joinable = change;
    expect(await startPublish(memberId, request)).toEqual({ ok: false, error });
    expect(writes).toEqual([]);
  });

  it.each([
    ["a form", NATIVE],
    ["a chat", NATIVE],
    ["a form", ZERNIO],
    ["a chat", ZERNIO],
  ])("shows the member's own video there, with %s: %s", async (opens, account) => {
    const chat = opens === "a chat";
    if (chat) {
      await db.update(campaign).set({ objective: "OUTCOME_ENGAGEMENT" }).where(eq(campaign.id, JOINED[account].campaign));
      joinable = { destination_type: "MESSENGER", optimization_goal: "CONVERSATIONS", campaign: { id: JOINED[account].campaign, objective: "OUTCOME_ENGAGEMENT", status: "ACTIVE" } };
    }
    // Zernio's stubbed job makes the same ad every time, and an earlier test's copy of it would stay.
    await db.delete(ad).where(eq(ad.id, "88003"));
    const video = await storeVideo(memberId, briefId);
    const own = { videoId: video.id, imageId: video.coverId };
    const request: PublishInput = { ...joining(account), ...own, ...(chat && { goal: "messages", cta: "MESSAGE_PAGE", form: undefined, chat: { app: "messenger", greeting: "Dzień dobry!", questions: ["Ile to kosztuje?"] } }) };
    try {
      expect(await published(request)).toEqual({ ok: true, id: request.key });
      const row = await publish(request.key);
      expect(row).toMatchObject({ state: "created", plan: { adset: { id: JOINED[account].adset }, video: { id: video.id } } });
      expect(row.progress.adset).toBeUndefined();
      const last = writes.at(-1) as Write;
      if (account === NATIVE) {
        expect(edges().filter((e) => e !== "advideos")).toEqual(["adimages", ...(chat ? [] : ["leadgen_forms"]), "adcreatives", "ads"]);
        const story = JSON.parse(new URLSearchParams(writes.at(-2)?.body).get("object_story_spec") ?? "");
        expect(story.video_data).toMatchObject({ video_id: "9901", image_hash: row.progress.image?.hash });
        const sent = new URLSearchParams(last.body);
        expect([sent.get("adset_id"), sent.get("status")]).toEqual([JOINED[NATIVE].adset, "PAUSED"]);
      } else {
        expect(edges()).toEqual(["images", "uploads", "a.mp4", "complete", "videos", ...(chat ? [] : ["lead-forms"]), chat ? "messaging-ads" : "ads"]);
        const body = JSON.parse(last.body);
        expect(body).toMatchObject({ adSetId: JOINED[ZERNIO].adset, status: "PAUSED", video: { id: "9902" } });
        for (const key of ["imageUrl", "budgetAmount", "existingCampaignId", "goal"]) expect(body).not.toHaveProperty(key);
      }
      // Our copy has it in the ad set it joined, as a video.
      expect((await db.select({ adsetId: ad.adsetId, creative: ad.creative }).from(ad).where(eq(ad.id, row.progress.ad?.id ?? "")))[0]).toMatchObject({ adsetId: JOINED[account].adset, creative: { format: "video" } });
    } finally {
      await db.update(campaign).set({ objective: "OUTCOME_LEADS" }).where(eq(campaign.id, JOINED[account].campaign));
    }
  });

  it.each([NATIVE, ZERNIO])("is made only while the ad set is as the summary showed it: %s", async (account) => {
    const request = joining(account);
    expect((await previewPublish(memberId, request)).ok).toBe(true);
    joinable = { daily_budget: "90000" };
    expect(await startPublish(memberId, request)).toEqual({ ok: false, error: "preview_expired" });
    expect(writes).toEqual([]);

    // The same when it changed between two tries.
    joinable = {};
    const stopped = joining(account);
    failing = { edge: "ads", how: "refuse" };
    await published(stopped);
    failing = null;
    const sent = writes.length;
    joinable = { daily_budget: "90000" };
    expect(await continuePublish(memberId, stopped.key)).toEqual({ ok: false, error: "adset_changed" });
    expect(writes).toHaveLength(sent);
    joinable = {};
    expect(await continuePublish(memberId, stopped.key)).toEqual({ ok: true, running: false });
  });

  it("through Zernio is deleted from a chosen campaign only while that holds another ad", async () => {
    const request: PublishInput = { ...input(ZERNIO), campaign: { kind: "existing", id: JOINED[ZERNIO].campaign } };
    await published(request);
    expect((await publish(request.key)).progress.ad?.id).toBe("88003");
    writes = [];
    children.set(JOINED[ZERNIO].campaign, ["88003"]);
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: false, error: "campaign_would_go" });
    expect(writes).toEqual([]);
    children.set(JOINED[ZERNIO].campaign, ["88003", "88009"]);
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: true });
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual(["DELETE /ads/88003"]);
  });

  it("goes into a campaign that holds the budget, which takes no new ad set of ours", async () => {
    await db.update(campaign).set({ dailyBudget: "80" }).where(eq(campaign.id, "96000"));
    joinable = { daily_budget: "0" };
    expect(await previewPublish(memberId, { ...input(), campaign: { kind: "existing", id: "96000" } })).toEqual({ ok: false, error: "campaign_budget" });
    expect(await previewPublish(memberId, joining())).toMatchObject({ ok: true, plan: { adset: { budget: null } } });
    await db.update(campaign).set({ dailyBudget: null }).where(eq(campaign.id, "96000"));
  });

  it("through Zernio adds one ad to the ad set, and is deleted only while the ad set keeps another", async () => {
    const request = joining(ZERNIO);
    expect(await published(request)).toEqual({ ok: true, id: request.key });
    expect(writes.map((w) => w.path.split("/").at(-1))).toEqual(["images", "lead-forms", "ads"]);
    const body = JSON.parse(writes[2].body);
    expect(body).toMatchObject({ adSetId: "97001", status: "PAUSED" });
    for (const key of ["adSetName", "budgetAmount", "existingCampaignId", "campaignName", "countries", "goal", "startDate"]) expect(body).not.toHaveProperty(key);
    const row = await publish(request.key);
    expect(row.progress.ad?.id).toBe("88003");
    expect(row.progress.adset).toBeUndefined();

    writes = [];
    children.set("97001", ["88003"]);
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: false, error: "adset_would_go" });
    expect(writes).toEqual([]);
    children.set("97001", ["88003", "88009"]);
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: true });
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual(["DELETE /ads/88003"]);
  });
});

describe("an ad with the member's own video (feature 022)", () => {
  /** A new film of the ad, and the publish that shows it. */
  const withVideo = async (account = NATIVE) => {
    const video = await storeVideo(memberId, briefId);
    return { video, request: { ...input(account), videoId: video.id, imageId: video.coverId } };
  };
  const now = { videoWaitMs: 0 };
  const fieldsOf = (w: Write) => Object.fromEntries(new URLSearchParams(w.body));

  it("goes to Meta in the parts Meta asks for, then into a paused ad with its cover, each a recorded change", async () => {
    const { video, request } = await withVideo();
    expect(await previewPublish(memberId, request)).toMatchObject({ ok: true, plan: { imageId: video.coverId, video: { id: video.id, durationMs: 12_000 } } });
    expect(await startPublish(memberId, request)).toEqual({ ok: true, id: request.key });
    expect(edges()).toEqual(["adimages", "advideos", "advideos", "advideos", "advideos", "advideos", "leadgen_forms", "campaigns", "adsets", "adcreatives", "ads"]);
    const sent = writes.filter((w) => w.path === `/act_${NATIVE}/advideos`).map(fieldsOf);
    expect(sent.map((f) => [f.upload_phase, f.start_offset, f.video_file_chunk])).toEqual([["start", undefined, undefined], ["transfer", "0", "0123"], ["transfer", "4", "4567"], ["transfer", "8", "89"], ["finish", undefined, undefined]]);
    expect(sent[0].file_size).toBe("10");
    const row = await publish(request.key);
    expect(row).toMatchObject({ state: "created", progress: { video: { id: "9901" } } });
    const story = JSON.parse(fieldsOf(writes.find((w) => w.path.endsWith("/adcreatives")) as Write).object_story_spec);
    expect(story.video_data).toMatchObject({ video_id: "9901", image_hash: row.progress.image?.hash, call_to_action: { value: { link: "http://fb.me/", lead_gen_form_id: row.progress.form?.id } } });

    const [change] = await db.select().from(adChange).where(eq(adChange.objectId, `${NATIVE}:${video.id}`));
    expect(change).toMatchObject({ objectType: "video", field: "create", state: "applied", readBack: "9901", requestedBy: memberId, campaignId: null });
    expect((await db.select({ creative: ad.creative }).from(ad).where(eq(ad.id, row.progress.ad?.id ?? "")))[0].creative).toMatchObject({ format: "video", videoId: "9901" });

    // The library has it: a second ad sends no film.
    writes = [];
    const again = { ...input(), videoId: video.id, imageId: video.coverId };
    await published(again);
    expect((await publish(again.key)).state).toBe("created");
    expect(edges()).not.toContain("advideos");
  });

  it.each([NATIVE, ZERNIO])("waits for Meta without an ad, and goes on from there without sending the film again: %s", async (account) => {
    const { video, request } = await withVideo(account);
    expect((await previewPublish(memberId, request)).ok).toBe(true);
    videoAnswer = "processing";
    await startPublish(memberId, request, now);
    expect(await publish(request.key)).toMatchObject({ state: "failed", errorCode: "video_processing" });
    const sent = edges();
    expect(sent).not.toContain("ads");
    expect((await db.select().from(adChange).where(eq(adChange.objectId, `${account}:${video.id}`)))[0]).toMatchObject({ state: "pending", made: account === NATIVE ? { video: "9901" } : { job: "vjob_1" } });
    expect(await continuePublish(memberId, request.key, now)).toEqual({ ok: false, error: "video_processing" });
    expect(edges()).toEqual(sent);

    videoAnswer = "ready";
    expect(await continuePublish(memberId, request.key, now)).toEqual({ ok: true, running: false });
    expect((await publish(request.key)).state).toBe("created");
    expect(edges().filter((e) => e === "advideos" || e === "videos")).toHaveLength(account === NATIVE ? 5 : 1);
  });

  it("through Zernio goes to its own storage, then to the library, then into one paused job", async () => {
    const { video, request } = await withVideo(ZERNIO);
    await published(request);
    expect(await publish(request.key)).toMatchObject({ state: "created", progress: { video: { id: "9902" }, ad: { id: "88003" } } });
    const [change] = await db.select({ key: adChange.idempotencyKey }).from(adChange).where(eq(adChange.objectId, `${ZERNIO}:${video.id}`));
    expect(writes.map((w) => [w.method, w.path, w.key])).toEqual([
      ["POST", `/ad-accounts/act_${ZERNIO}/images`, `${request.key}:image`],
      ["POST", "/media/uploads", `${change.key}-start`],
      ["PUT", "/temp/a.mp4", null],
      ["POST", "/media/uploads/upl_1/complete", `${change.key}-there`],
      ["POST", `/ad-accounts/act_${ZERNIO}/videos`, `${change.key}-add`],
      ["POST", expect.stringMatching(/\/lead-forms$/), `${request.key}:form`],
      ["POST", `/ad-accounts/act_${ZERNIO}/ads`, `${request.key}:ad`],
    ]);
    expect(writes[2].body).toBe("0123456789");
    expect(JSON.parse(writes[4].body)).toEqual({ videoUrl: "https://media.zernio.com/temp/a.mp4", name: `adtsunami-${video.id.slice(0, 8)}` });
    const job = JSON.parse(writes[6].body);
    expect(job).toMatchObject({ status: "PAUSED", video: { id: "9902", thumbnailUrl: "https://scontent.example.fbcdn.net/z.jpg" } });
    expect(job).not.toHaveProperty("imageUrl");
  });

  it("stops with the reason when Meta refuses the film or cannot process it, and sends it anew on the next try", async () => {
    const { request } = await withVideo();
    failing = { edge: "advideos", how: "refuse" };
    await published(request);
    expect(await publish(request.key)).toMatchObject({ state: "failed", errorCode: "video_refused" });
    failing = null;
    videoAnswer = "error";
    expect(await continuePublish(memberId, request.key, now)).toEqual({ ok: false, error: "video_refused" });
    videoAnswer = "ready";
    writes = [];
    expect(await continuePublish(memberId, request.key, now)).toEqual({ ok: true, running: false });
    expect(edges().filter((e) => e === "advideos")).toHaveLength(5);
  });

  it("asks first about a film sent long ago, and sends it again only when Meta still works on it", async () => {
    const [{ connectionId }] = await db.select({ connectionId: adAccount.connectionId }).from(adAccount).where(eq(adAccount.id, NATIVE));
    /** A film whose sending was left pending seven hours ago. */
    const forgotten = async () => {
      const { video, request } = await withVideo();
      const [{ id }] = await db
        .insert(adChange)
        .values({ connectionId: connectionId ?? "", source: "native", adAccountId: NATIVE, objectType: "video", objectId: `${NATIVE}:${video.id}`, objectName: "film", field: "create", before: "", after: JSON.stringify({ video: video.id }), requestedBy: memberId, idempotencyKey: randomUUID(), requestedAt: new Date(Date.now() - 7 * 3_600_000) })
        .returning({ id: adChange.id });
      await remember(id, "video", "9901");
      expect((await previewPublish(memberId, request)).ok).toBe(true);
      await startPublish(memberId, request, now);
      return { id, request };
    };
    const stateOf = async (id: string) => (await db.select({ state: adChange.state, errorCode: adChange.errorCode, readBack: adChange.readBack }).from(adChange).where(eq(adChange.id, id)))[0];
    const finished = await forgotten();
    expect((await publish(finished.request.key)).state).toBe("created");
    expect(edges()).not.toContain("advideos");
    expect(await stateOf(finished.id)).toEqual({ state: "applied", errorCode: null, readBack: "9901" });

    videoAnswer = "processing";
    const lost = await forgotten();
    expect(edges().filter((e) => e === "advideos")).toHaveLength(5);
    expect(await stateOf(lost.id)).toMatchObject({ state: "failed", errorCode: "interrupted" });
    expect(await publish(lost.request.key)).toMatchObject({ state: "failed", errorCode: "video_processing" });
  });

  it("stops with a reason, and can go on, when the film may not be sent or went with its ad meanwhile", async () => {
    storage = "https://storage.evil.example/a.mp4";
    const elsewhere = await withVideo(ZERNIO);
    await published(elsewhere.request);
    expect(await publish(elsewhere.request.key)).toMatchObject({ state: "failed", errorCode: "video_not_sent", runningUntil: null });
    expect(writes.map((w) => w.method)).not.toContain("PUT");
    expect((await db.select().from(adChange).where(eq(adChange.objectId, `${ZERNIO}:${elsewhere.video.id}`)))[0]).toMatchObject({ state: "failed", errorCode: "video_not_sent" });
    storage = "https://z.r2.cloudflarestorage.com/temp/a.mp4?sig=1";
    expect(await continuePublish(memberId, elsewhere.request.key, now)).toEqual({ ok: true, running: false });

    const { video, request } = await withVideo();
    meanwhile = () => removeVideoFiles([video.id]);
    await published(request);
    expect(await publish(request.key)).toMatchObject({ state: "failed", errorCode: "video_gone", runningUntil: null });
    expect(edges()).not.toContain("campaigns");
  });

  it("answers at once when the film may go later, and says so to a second click", async () => {
    const { request } = await withVideo();
    expect((await previewPublish(memberId, request)).ok).toBe(true);
    const work: (() => Promise<unknown>)[] = [];
    const later = { ...now, later: (run: () => Promise<unknown>) => void work.push(run) };
    expect(await startPublish(memberId, request, later)).toEqual({ ok: true, id: request.key });
    expect(writes).toEqual([]);
    expect(await publish(request.key)).toMatchObject({ state: "running", errorCode: null, runningUntil: expect.any(Date) });
    expect(await continuePublish(memberId, request.key, later)).toEqual({ ok: false, error: "publish_busy" });
    await work[0]();
    expect((await publish(request.key)).state).toBe("created");
  });

  /** A member of their own with a session, and a publish of theirs that goes after the answer. */
  async function leftRunning() {
    const made = await createMember(`leaves.${randomBytes(4).toString("hex")}@db-test.example`, "Leaves", "db-test-password-1234");
    if (!made.ok) throw new Error("member");
    const by = await signedIn(made.userId);
    const allowed = (tx: Tx) => stillSignedIn(tx, by.id, by.sessionId);
    const { video, request } = await withVideo();
    expect((await previewPublish(by.id, request)).ok).toBe(true);
    let work = async (): Promise<unknown> => null;
    expect(await startPublish(by.id, request, { ...now, later: (run) => void (work = run) }, allowed)).toEqual({ ok: true, id: request.key });
    return { by, allowed, video, key: request.key, work: () => work() };
  }
  const signOut = (id: string) => db.delete(session).where(eq(session.userId, id));

  it("goes on when the member signs out after they confirmed it", async () => {
    const { by, key, work } = await leftRunning();
    await signOut(by.id);
    await work();
    expect(await publish(key)).toMatchObject({ state: "created" });
  });

  it.each(["the film", "the campaign"])("sends nothing more once the member's access ended after a part of %s went", async (what) => {
    const { by, video, key, work } = await leftRunning();
    const ends = async () => void expect(await deactivateMember(memberId, by.id)).toEqual({ ok: true });
    if (what === "the film") {
      let parts = 0;
      meanwhile = async () => (parts++ ? null : ends());
    } else {
      const answered = globalThis.fetch;
      vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
        const response = await answered(url, init);
        if (init.method === "POST" && String(url).includes("/campaigns")) await ends();
        return response;
      });
    }
    await work();
    expect(edges()).toEqual(["adimages", "advideos", "advideos", ...(what === "the film" ? [] : ["advideos", "advideos", "advideos", "leadgen_forms", "campaigns"])]);
    const row = await publish(key);
    expect(row).toMatchObject({ state: "failed", errorCode: "access_ended", runningUntil: null });
    const objectId = what === "the film" ? `${NATIVE}:${video.id}` : `${key}:adset`;
    const [change] = await db.select().from(adChange).where(eq(adChange.objectId, objectId));
    expect(change).toMatchObject({ state: "failed", errorCode: "access_ended", requestedBy: by.id });
    expect((await toldOf(change.id, NATIVE))[0]).toBeGreaterThan(0);
    // The history of the publish says it too, and a colleague can delete what was made.
    expect((await publishForPage(key, memberId))?.steps.find((s) => s.step === (what === "the film" ? "video" : "adset"))).toMatchObject({ state: "failed", errorCode: "access_ended", id: null });
    expect(await deleteCreated(memberId, key)).toEqual({ ok: true });
  });

  it("is not deleted once the access of the member who asked ended meanwhile, and a sign-out stops nothing", async () => {
    const { by, allowed, key, work } = await leftRunning();
    await work();
    const before = await publish(key);
    const answered = globalThis.fetch;
    /** `then` happens with the first live read after the deletion was recorded. */
    const deletingWhile = async (then: () => Promise<unknown>) => {
      let done = false;
      vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
        if (!done && (await db.select({ id: adChange.id }).from(adChange).where(and(eq(adChange.requestedBy, by.id), eq(adChange.field, "delete"), eq(adChange.state, "pending")))).length) {
          done = true;
          await then();
        }
        return answered(url, init);
      });
      writes = [];
      return deleteCreated(by.id, key, allowed);
    };
    expect(await deletingWhile(() => deactivateMember(memberId, by.id))).toEqual({ ok: false, error: "access_ended" });
    expect([writes, await publish(key)]).toEqual([[], { ...before, updatedAt: expect.any(Date) }]);
    const [change] = await db.select().from(adChange).where(and(eq(adChange.requestedBy, by.id), eq(adChange.field, "delete")));
    expect(change).toMatchObject({ state: "failed", errorCode: "access_ended" });
    expect((await toldOf(change.id, NATIVE))[0]).toBeGreaterThan(0);

    expect(await reactivateMember(memberId, by.id)).toEqual({ ok: true });
    by.sessionId = (await signedIn(by.id)).sessionId;
    expect(await deletingWhile(() => signOut(by.id))).toEqual({ ok: true });
    expect((await publish(key)).state).toBe("deleted");
  });

  it("is neither started, continued nor deleted for a member who is not signed in any more", async () => {
    const ended = { ok: false, error: "unauthorized" };
    const { by, allowed, key, work } = await leftRunning();
    videoAnswer = "processing";
    await work();
    await signOut(by.id);
    const before = await publish(key);
    writes = [];
    expect(await continuePublish(by.id, key, now, allowed)).toEqual(ended);
    videoAnswer = "ready";
    expect(await continuePublish(by.id, key, now)).toEqual({ ok: true, running: false });
    const done = await publish(key);
    writes = [];
    expect(await deleteCreated(by.id, key, allowed)).toEqual(ended);
    expect(await publish(key)).toMatchObject({ state: done.state, errorCode: done.errorCode, runningUntil: null });
    const { request } = await withVideo();
    expect((await previewPublish(by.id, request)).ok).toBe(true);
    expect(await startPublish(by.id, request, now, allowed)).toEqual(ended);
    expect([writes, await publish(request.key), before.errorCode]).toEqual([[], undefined, "video_processing"]);
  });

  it("takes only a finished film of this very ad with its own cover", async () => {
    const { video, request } = await withVideo();
    const gone = { ok: false, error: "not_found" };
    expect(await previewPublish(memberId, { ...request, imageId })).toEqual(gone);
    expect(await previewPublish(memberId, { ...request, videoId: null })).toEqual(gone);
    const foreign = await storeVideo(memberId, null);
    expect(await previewPublish(memberId, { ...request, videoId: foreign.id, imageId: foreign.coverId })).toEqual(gone);
    await db.update(adVideo).set({ status: "refused", error: "video_shape", durationMs: null }).where(eq(adVideo.id, video.id));
    expect(await previewPublish(memberId, request)).toEqual(gone);
    expect(writes).toEqual([]);
  });
});

describe("switching on what a publish created", () => {
  it("shows which level is still off, also one that was there before", async () => {
    const existing = JOINED[NATIVE];
    await db.insert(campaign).values({ id: existing.campaign, name: "Dawna kampania", adAccountId: NATIVE, objective: "OUTCOME_LEADS", status: "active" }).onConflictDoUpdate({ target: campaign.id, set: { status: "active", dailyBudget: null } });
    await db.insert(adset).values({ id: existing.adset, name: "Dawny zestaw", campaignId: existing.campaign, adAccountId: NATIVE, ownStatus: "active", effectiveStatus: "ACTIVE", dailyBudget: "50" }).onConflictDoUpdate({ target: adset.id, set: { ownStatus: "active" } });
    const request: PublishInput = { ...input(), campaign: { kind: "existing", id: existing.campaign, adsetId: existing.adset }, dailyBudget: "" };
    await published(request);
    const adId = (await publish(request.key)).progress.ad?.id ?? "";
    const levels = async () => {
      const page = await publishForPage(request.key, memberId);
      return [page?.above.map((o) => [o.type, o.id, o.status]), page?.objects.map((o) => [o.type, o.status])];
    };
    expect(await levels()).toEqual([[], [["ad", "paused"]]]);

    // Switched on here; meanwhile somebody paused the campaign in Ads Manager, and the sync read it.
    await db.update(ad).set({ ownStatus: "active" }).where(eq(ad.id, adId));
    await db.update(campaign).set({ status: "paused" }).where(eq(campaign.id, existing.campaign));
    expect(await levels()).toEqual([[["campaign", existing.campaign, "paused"]], [["ad", "active"]]]);
    for (const [effectiveStatus, review] of [["CAMPAIGN_PAUSED", null], ["PENDING_REVIEW", "in_review"], ["DISAPPROVED", "rejected"]] as const) {
      await db.update(ad).set({ effectiveStatus }).where(eq(ad.id, adId));
      expect((await publishForPage(request.key, memberId))?.review).toBe(review);
    }
  });

  it("says that a used-up allowance at Zernio is about billing, also when deleting", async () => {
    const request = input(ZERNIO);
    await published(request);
    const fetched = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => (init.method === "DELETE" ? json({ error: { code: "ads_allowance_exceeded" } }, 403) : fetched(url, init)));
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: false, error: "zernio_payment_required" });
  });
});

describe("deleting what a publish created", () => {
  it("deletes only this publish's objects, and only while they are all paused", async () => {
    const mine = input();
    const other = input();
    await published(mine);
    await published(other);
    const created = await publish(mine.key);
    writes = [];

    switches.set(created.progress.ad?.id ?? "", "ACTIVE");
    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: false, error: "not_paused" });
    expect(writes).toEqual([]);

    switches.set(created.progress.ad?.id ?? "", "PAUSED");
    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: true });
    // The campaign it made goes (with its ad set and ad); nothing of the other publish.
    expect(writes).toEqual([{ method: "POST", path: `/${created.progress.campaign?.id}`, body: `status=DELETED&appsecret_proof=${appsecretProof(token, appSecret)}`, key: null }]);
    expect((await publish(mine.key)).state).toBe("deleted");
    expect((await publish(other.key)).state).toBe("created");
    const [deletion] = await db.select().from(adChange).where(eq(adChange.objectId, created.progress.campaign?.id ?? ""));
    expect(deletion).toMatchObject({ field: "delete", before: "paused", after: "deleted", state: "applied", requestedBy: memberId });
  });

  it("deletes nothing that is being switched on, or was since the first look", async () => {
    const mine = input();
    await published(mine);
    const { progress, connectionId } = await publish(mine.key);
    writes = [];
    const campaignId = progress.campaign?.id ?? "";
    for (const [objectType, objectId] of [["campaign", campaignId], ["ad", progress.ad?.id ?? ""]] as const) {
      const [{ id }] = await db
        .insert(adChange)
        .values({ connectionId, source: "native", adAccountId: NATIVE, objectType, objectId, objectName: "Test", field: "status", before: "paused", after: "active", requestedBy: memberId, idempotencyKey: randomUUID() })
        .returning({ id: adChange.id });
      expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: false, error: "change_in_progress" });
      // The publish is free again at once.
      expect((await publish(mine.key)).runningUntil).toBeNull();
      await db.update(adChange).set({ state: "failed", errorCode: "change_refused" }).where(eq(adChange.id, id));
    }

    const fetched = globalThis.fetch;
    let reads = 0;
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      const answered = await fetched(url, init);
      // A colleague's resume lands right after the first read of the campaign.
      if (new URL(url).pathname.endsWith(`/${campaignId}`) && ++reads === 1) switches.set(campaignId, "ACTIVE");
      return answered;
    });
    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: false, error: "not_paused" });
    expect(writes).toEqual([]);
    const [deletion] = await db.select().from(adChange).where(sql`${adChange.objectId} = ${campaignId} and ${adChange.field} = 'delete'`);
    expect(deletion).toMatchObject({ state: "failed", errorCode: "not_paused" });
  });

  it("leaves a campaign another publish added its ad set to: only this publish's ad set (with its ad) goes", async () => {
    const mine = input();
    await published(mine);
    const made = await publish(mine.key);
    const into = { ...input(), campaign: { kind: "existing" as const, id: made.progress.campaign?.id ?? "" } };
    await published(into);
    expect((await publish(into.key)).state).toBe("created");
    writes = [];

    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: true });
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([`POST /${made.progress.adset?.id}`]);
    expect((await publish(into.key)).state).toBe("created");
    expect((await db.select({ status: campaign.status }).from(campaign).where(eq(campaign.id, made.progress.campaign?.id ?? "")))[0].status).toBe("paused");
  });

  it("leaves an ad set that holds another ad: only this publish's ad goes", async () => {
    const mine = input();
    await published(mine);
    const made = await publish(mine.key);
    const adsetId = made.progress.adset?.id ?? "";
    children.set(adsetId, [...(children.get(adsetId) ?? []), "99999"]);
    writes = [];
    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: true });
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([`POST /${made.progress.ad?.id}`]);
  });

  it.each([NATIVE, ZERNIO])("takes a deletion whose answer was lost for what it was: %s", async (account) => {
    const mine = input(account);
    await published(mine);
    const { progress } = await publish(mine.key);
    const top = (account === NATIVE ? progress.campaign : progress.ad)?.id ?? "";
    const deletions = () => db.select().from(adChange).where(sql`${adChange.objectId} = ${top} and ${adChange.field} = 'delete' and ${adChange.requestedAt} > now() - interval '1 minute'`).orderBy(adChange.requestedAt);
    const before = (await deletions()).length;
    await db.update(adAccount).set({ syncRequestedAt: null }).where(eq(adAccount.id, account));

    // Nobody knows: it is still there right after.
    failing = { edge: top, how: "timeout" };
    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: false, error: "change_unknown" });
    expect(await publish(mine.key)).toMatchObject({ state: "created", runningUntil: null });
    const unknown = (await deletions())[before];
    expect(unknown).toMatchObject({ state: "failed", errorCode: "change_unknown" });
    expect(await toldOf(unknown.id, account)).toEqual([1, true]);

    // It is gone: that is a deletion, whatever became of the answer.
    failing = { edge: top, how: "lost" };
    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: true });
    expect((await deletions())[before + 1]).toMatchObject({ state: "applied", readBack: "deleted" });
    expect((await publish(mine.key)).state).toBe("deleted");
  });

  it("goes on with the rest when something was already deleted or archived, and closes when nothing is left", async () => {
    const mine = input();
    await published(mine);
    const { progress } = await publish(mine.key);
    switches.set(progress.ad?.id ?? "", "DELETED");
    writes = [];
    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: true });
    expect(writes.map((w) => w.path)).toEqual([`/${progress.campaign?.id}`]);

    // Its ad gone and somebody else's ad set in the campaign: only ours goes.
    const shared = input();
    await published(shared);
    const made = (await publish(shared.key)).progress;
    switches.set(made.ad?.id ?? "", "ARCHIVED");
    children.set(made.campaign?.id ?? "", [made.adset?.id ?? "", "99998"]);
    writes = [];
    expect(await deleteCreated(memberId, shared.key)).toEqual({ ok: true });
    expect(writes.map((w) => w.path)).toEqual([`/${made.adset?.id}`]);

    // With the campaign went all of it, whatever its parts say of themselves.
    const gone = input();
    await published(gone);
    switches.set((await publish(gone.key)).progress.campaign?.id ?? "", "DELETED");
    writes = [];
    expect(await deleteCreated(memberId, gone.key)).toEqual({ ok: true });
    expect(writes).toEqual([]);
    expect((await publish(gone.key)).state).toBe("deleted");
  });

  it.each([NATIVE, ZERNIO])("never calls deleted what it only lost sight of: %s", async (account) => {
    const mine = input(account);
    await published(mine);
    const { progress } = await publish(mine.key);
    hidden = new Set([progress.campaign, progress.adset, progress.ad].flatMap((o) => o?.id ?? []));
    writes = [];

    // The account is out of reach too: the right is gone, and the publish stays open.
    accountRead = false;
    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: false, error: "no_access" });
    expect(await publish(mine.key)).toMatchObject({ state: "created", runningUntil: null });

    accountRead = true;
    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: true, missing: true });
    expect(await publish(mine.key)).toMatchObject({ state: "deleted", errorCode: "objects_missing" });
    expect(writes).toEqual([]);
  });

  it("through Zernio deletes the campaign an ad deleted elsewhere left behind", async () => {
    const mine = input(ZERNIO);
    await published(mine);
    switches.set("88003", "DELETED");
    writes = [];
    expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: true });
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual(["DELETE /campaigns/88001"]);
    expect((await publish(mine.key)).state).toBe("deleted");
  });

  it("continues or deletes only through the connection the publish ran on", async () => {
    const mine = input();
    await published(mine);
    const [zernioAccount] = await db.select({ connectionId: adAccount.connectionId }).from(adAccount).where(eq(adAccount.id, ZERNIO));
    const [nativeAccount] = await db.select({ connectionId: adAccount.connectionId }).from(adAccount).where(eq(adAccount.id, NATIVE));
    await db.update(adAccount).set({ connectionId: zernioAccount.connectionId }).where(eq(adAccount.id, NATIVE));
    try {
      writes = [];
      expect(await deleteCreated(memberId, mine.key)).toEqual({ ok: false, error: "reconnect_required" });
      expect((await publish(mine.key)).state).toBe("created");
      expect(writes).toEqual([]);
    } finally {
      await db.update(adAccount).set({ connectionId: nativeAccount.connectionId }).where(eq(adAccount.id, NATIVE));
    }
  });

  it("adsWrite refuses to delete an object no publish created", async () => {
    const [row] = await db
      .insert(adChange)
      .values({ connectionId: randomUUID(), source: "native", adAccountId: NATIVE, objectType: "campaign", objectId: "94001", objectName: "Cudza", field: "delete", before: "paused", after: "deleted", requestedBy: memberId, idempotencyKey: randomUUID() })
      .returning({ id: adChange.id });
    await expect(adsWrite(row.id, { bearer: token, appsecretProof: appsecretProof(token, appSecret) })).rejects.toThrow(ForbiddenCall);
    await db.update(adChange).set({ state: "failed", errorCode: "refused" }).where(eq(adChange.id, row.id));
    expect(writes).toEqual([]);
  });
});

describe("publishing through Zernio", () => {
  it("sends the image, the form and one paused ad job, each with its step's key; a retried step sends the same key", async () => {
    const request = input(ZERNIO);
    failing = { edge: "ads", how: "refuse" };
    await published(request);
    expect(await publish(request.key)).toMatchObject({ state: "failed", errorCode: "zernio_invalid_field_value" });
    failing = null;
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: true, running: false });

    expect(writes.map((w) => `${w.method} ${w.path} ${w.key}`)).toEqual([
      `POST /ad-accounts/act_${ZERNIO}/images ${request.key}:image`,
      `POST /accounts/${(await db.select({ id: metaConnection.zernioAccountId }).from(metaConnection).innerJoin(adAccount, eq(adAccount.connectionId, metaConnection.id)).where(eq(adAccount.id, ZERNIO)))[0].id}/lead-forms ${request.key}:form`,
      `POST /ad-accounts/act_${ZERNIO}/ads ${request.key}:ad`,
      `POST /ad-accounts/act_${ZERNIO}/ads ${request.key}:ad`,
    ]);
    expect(JSON.parse(writes[3].body)).toMatchObject({ status: "PAUSED", goal: "lead_generation", budgetAmount: 50, imageUrl: "https://scontent.example.fbcdn.net/z.jpg" });
    const row = await publish(request.key);
    expect(row).toMatchObject({ state: "created", progress: { ad: { id: "88003" }, adset: { id: "88002" }, campaign: { id: "88001" } } });

    writes = [];
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: true });
    expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual(["DELETE /ads/88003"]);
  });

  it("sets a budget only in the currency Zernio reports for the account", async () => {
    for (const currency of ["KWD", null]) {
      zernioCurrency = currency;
      expect(await previewPublish(memberId, input(ZERNIO))).toEqual({ ok: false, error: "currency_unknown" });
    }
    // Also when it turns out after the summary.
    zernioCurrency = "PLN";
    const request = input(ZERNIO);
    expect((await previewPublish(memberId, request)).ok).toBe(true);
    zernioCurrency = "KWD";
    expect(await startPublish(memberId, request)).toEqual({ ok: false, error: "currency_unknown" });
    expect(writes).toEqual([]);
  });

  it.each(["outcome_unknown", "job_abandoned"])("does not call a job of unknown outcome refused, and never sends it again: %s", async (code) => {
    jobError = code;
    const request = input(ZERNIO);
    await published(request);
    expect(await publish(request.key)).toMatchObject({ state: "failed", errorCode: "outcome_unknown" });
    jobError = null;
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: false, error: "outcome_unknown" });
    expect(edges().filter((e) => e === "ads")).toHaveLength(1);
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: false, error: "delete_unknown" });
  });

  it("sends a refused ad job again under a new key only when Zernio said it left nothing", async () => {
    const request = input(ZERNIO);
    const ads = () => writes.filter((w) => w.path.endsWith("/ads")).map((w) => w.key);
    jobError = "platform_api_error";
    jobDetails = { stage: "ad", createdObjects: [{ type: "campaign", id: "1", cleanup: "deleted" }, { type: "adset", id: "2", cleanup: "deleted" }] };
    await published(request);
    expect(await publish(request.key)).toMatchObject({ state: "failed", errorCode: "publish_refused" });
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: false, error: "publish_refused" });
    jobError = null;
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: true, running: false });
    expect(ads()).toEqual([`${request.key}:ad`, `${request.key}:ad:2`, `${request.key}:ad:3`]);

    writes = [];
    for (const details of [undefined, { stage: "ad", createdObjects: [{ type: "campaign", id: "1", cleanup: "left_behind" }] }]) {
      const unsure = input(ZERNIO);
      [jobError, jobDetails] = ["platform_api_error", details];
      await published(unsure);
      expect(await publish(unsure.key)).toMatchObject({ state: "failed", errorCode: "publish_parts_left" });
      jobError = null;
      expect(await continuePublish(memberId, unsure.key)).toEqual({ ok: false, error: "publish_parts_left" });
      expect(ads().filter((key) => key?.startsWith(unsure.key))).toHaveLength(1);
      expect(await deleteCreated(memberId, unsure.key)).toEqual({ ok: false, error: "delete_unknown" });
    }
  });

  describe("of a draft of one screen", () => {
    const brief = async () => (await db.select({ id: adBrief.id, flow: adBrief.flow }).from(adBrief).innerJoin(adCopyVersion, eq(adCopyVersion.briefId, adBrief.id)).where(eq(adCopyVersion.id, versionId)))[0];
    let before: Awaited<ReturnType<typeof brief>>;
    beforeEach(async () => {
      before = await brief();
      // Whatever the other tests published of it is behind it.
      const passed = (await db.select({ id: adPublish.id }).from(adPublish).where(eq(adPublish.briefId, before.id))).map(({ id }) => id);
      const single = { ...EMPTY_FIELDS, media: undefined, adsetId: JOINED[ZERNIO].adset, ai: {}, home: versionId, origin: null, closed: false, passed, own: { texts: [], headlines: [] } };
      await db.update(adBrief).set({ flow: { ...NO_FLOW, single } }).where(eq(adBrief.id, before.id));
    });
    afterEach(() => db.update(adBrief).set({ flow: before.flow }).where(eq(adBrief.id, before.id)));
    const sentAds = () => writes.filter((w) => /ads$/.test(w.path)).length;
    /** Zernio took the ad, and then did not say what became of it. */
    async function unheard() {
      const request = input(ZERNIO);
      unread = "/jobs/job_1";
      await published(request);
      unread = null;
      expect(await publish(request.key)).toMatchObject({ state: "failed", errorCode: "zernio_unavailable", progress: { ad: { job: "job_1" } } });
      return request.key;
    }

    it("makes no second ad while Zernio may still make the first, whose job anybody may ask about", async () => {
      const first = await unheard();
      expect(await published(input(ZERNIO))).toEqual({ ok: false, error: "already_made", publish: first });
      const other = await createMember(`publish.job.${randomBytes(3).toString("hex")}@db-test.example`, "Next Publisher", "db-test-password-1234");
      if (!other.ok) throw new Error("member");
      await db.update(adPublish).set({ createdAt: sql`now() - interval '3 days'` }).where(eq(adPublish.id, first));
      expect(await publishForPage(first, other.userId)).toMatchObject({ continueRefused: null });
      expect(await continuePublish(other.userId, first)).toEqual({ ok: true, running: false });
      expect(await publish(first)).toMatchObject({ state: "created", progress: { ad: { id: "88003" } } });
      expect(await published(input(ZERNIO))).toEqual({ ok: false, error: "already_made", publish: first });
      expect(sentAds()).toBe(1);
    });

    it("lets go of a job that ended, also when the server stopped before the publish said so", async () => {
      const first = await unheard();
      await db.update(adChange).set({ state: "failed", errorCode: "publish_refused" }).where(eq(adChange.id, (await publish(first)).progress.ad?.change ?? ""));
      await db.update(adPublish).set({ state: "running", errorCode: null, runningUntil: sql`now() - interval '1 day'`, updatedAt: sql`now() - interval '2 days'` }).where(eq(adPublish.id, first));
      const next = input(ZERNIO);
      expect(await published(next)).toEqual({ ok: true, id: next.key });
    });

    it("sends nothing anew for somebody who asks as another run closes the job", async () => {
      const first = await unheard();
      const other = await createMember(`publish.closed.${randomBytes(3).toString("hex")}@db-test.example`, "Next Publisher", "db-test-password-1234");
      if (!other.ok) throw new Error("member");
      const { progress } = await publish(first);
      const change = progress.ad?.change ?? "";
      const going = await db.transaction(async (tx) => {
        await tx.update(adPublish).set({ errorCode: "publish_refused", progress: { ...progress, ad: { change, emptied: 1 } } }).where(eq(adPublish.id, first));
        const asked = continuePublish(other.userId, first);
        await sleep(300);
        await tx.update(adChange).set({ state: "failed", errorCode: "publish_refused" }).where(eq(adChange.id, change));
        // Inside an object: a promise returned from here would be waited for before the lock goes.
        return { asked };
      });
      expect(await going.asked).toEqual({ ok: false, error: "publish_not_yours" });
      expect(sentAds()).toBe(1);
    });

    it("is not being made while what a broken-off publish left is deleted", async () => {
      const first = await unheard();
      await db.update(adPublish).set({ state: "running", errorCode: null, runningUntil: sql`now() - interval '1 day'` }).where(eq(adPublish.id, first));
      expect(await deleteCreated(memberId, first)).toEqual({ ok: false, error: "publish_waiting" });
      expect(await publish(first)).toMatchObject({ state: "failed", runningUntil: null });
    });
  });

  it("does not say deleted while the ad is still being made", async () => {
    const request = input(ZERNIO);
    failing = { edge: "ads", how: "refuse" };
    await published(request);
    // As a job left running leaves it: a pending row and no ad yet.
    const [{ connectionId }] = await db.select({ connectionId: adAccount.connectionId }).from(adAccount).where(eq(adAccount.id, ZERNIO));
    const [{ id }] = await db
      .insert(adChange)
      .values({ connectionId: connectionId ?? "", source: "zernio", adAccountId: ZERNIO, objectType: "ad", objectId: `${request.key}:ad`, objectName: "Reklama", field: "create", before: "", after: "{}", requestedBy: memberId, idempotencyKey: randomUUID() })
      .returning({ id: adChange.id });
    await db.update(adPublish).set({ errorCode: "publish_waiting", progress: { ...(await publish(request.key)).progress, ad: { change: id, job: "job_1" } } }).where(eq(adPublish.id, request.key));
    expect(await deleteCreated(memberId, request.key)).toEqual({ ok: false, error: "publish_waiting" });
    expect(await publish(request.key)).toMatchObject({ state: "failed", errorCode: "publish_waiting" });
    failing = null;
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: true, running: false });
  });

  it("lets anybody follow at any time an ad Zernio is still making, and only that", async () => {
    const request = input(ZERNIO);
    failing = { edge: "ads", how: "refuse" };
    await published(request);
    failing = null;
    const other = await createMember(`publish.follow.${randomBytes(3).toString("hex")}@db-test.example`, "Next Publisher", "db-test-password-1234");
    if (!other.ok) throw new Error("member");
    const { progress, connectionId } = await publish(request.key);
    const waiting = async (closed: boolean) => {
      const [{ id }] = await db
        .insert(adChange)
        .values({ connectionId, source: "zernio", adAccountId: ZERNIO, objectType: "ad", objectId: `${request.key}:ad`, objectName: "Reklama", field: "create", before: "", after: "{}", requestedBy: memberId, idempotencyKey: randomUUID() })
        .returning({ id: adChange.id });
      if (closed) await db.update(adChange).set({ state: "failed", errorCode: "zernio_x" }).where(eq(adChange.id, id));
      await db.update(adPublish).set({ createdAt: sql`now() - interval '3 days'`, errorCode: "publish_waiting", progress: { ...progress, ad: { change: id, job: "job_1" } } }).where(eq(adPublish.id, request.key));
      return id;
    };
    writes = [];
    // A job that has ended would be sent anew.
    await waiting(true);
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: false, error: "publish_too_old" });
    expect(await continuePublish(other.userId, request.key)).toEqual({ ok: false, error: "publish_not_yours" });

    const id = await waiting(false);
    expect(await publishForPage(request.key, other.userId)).toMatchObject({ continueRefused: null });
    expect(await continuePublish(other.userId, request.key)).toEqual({ ok: true, running: false });
    expect(await publish(request.key)).toMatchObject({ state: "created", progress: { ad: { id: "88003" } } });
    expect((await db.select().from(adChange).where(eq(adChange.id, id)))[0]).toMatchObject({ state: "applied", readBack: "88003" });
    expect(writes).toEqual([]);
  });

  it("refuses a picture larger than Zernio takes before anything is sent", async () => {
    const [large] = await db
      .insert(adImage)
      .values({ briefId, copyVersionId: versionId, adIndex: 0, model: "m", format: "square", width: 1080, height: 1080, prompt: "p", taskUuid: randomUUID(), status: "done", image: Buffer.alloc(3_300_001), imageType: "image/png" })
      .returning({ id: adImage.id });
    expect(await previewPublish(memberId, { ...input(ZERNIO), imageId: large.id })).toEqual({ ok: false, error: "photo_too_large" });
    expect((await previewPublish(memberId, { ...input(), imageId: large.id })).ok).toBe(true);
  });

  it("keeps the ad set and campaign Zernio's job names only when they are in this publish's account", async () => {
    jobAdsetAccount = "9999";
    const request = input(ZERNIO);
    expect(await published(request)).toEqual({ ok: true, id: request.key });
    const row = await publish(request.key);
    expect(row.state).toBe("created");
    expect(row.progress.ad?.id).toBe("88003");
    expect(row.progress.adset).toBeUndefined();
    expect(row.progress.campaign).toBeUndefined();
  });

  it("changes a budget only with the currency Zernio reports for the account", async () => {
    const tag = randomBytes(3).toString("hex");
    const member = await createMember(`publish.budget.${tag}@db-test.example`, "Budget Tester", "db-test-password-1234");
    if (!member.ok) throw new Error("member");
    await db.insert(campaign).values({ id: BUDGETED, adAccountId: ZERNIO, name: "Budżetowa", status: "active", dailyBudget: "50.00" }).onConflictDoNothing();
    const change = async () => {
      const preview = await previewChange(member.userId, { type: "campaign", id: BUDGETED });
      if (!preview.ok) throw new Error(preview.error);
      return applyChange(member.userId, { key: preview.preview.key, type: "campaign", id: BUDGETED, field: "daily_budget", before: "5000", after: "6000" });
    };
    zernioCurrency = null;
    expect(await change()).toEqual({ ok: false, error: "currency_unknown" });
    zernioCurrency = "EUR";
    expect(await change()).toEqual({ ok: false, error: "currency_unknown" });
    expect(writes).toEqual([]);
    zernioCurrency = "PLN";
    expect((await change()).ok).toBe(true);
    expect(writes.map((w) => `${w.method} ${w.path} ${w.body}`)).toEqual([`PATCH /campaigns/${BUDGETED} {"budget":{"amount":60,"type":"daily"}}`]);
  });
});

// Every state a publish can be left in, and what each way on answers there. What cannot be: "running" without a lease (the
// row is made with one, and letting go names another state), "created" without its ad, "deleted" with a lease, a job or a
// job, "video_processing" with any ad (the film comes first).
describe("each state of a publish", () => {
  /** Natively an ad has no key: `nativeOpen`, its server died while it was made; `nativeLost`, the answer never came. `limited`: no answer, and the next try was refused for its rate. */
  type Ad = "none" | "open" | "unanswered" | "limited" | "lost" | "parts" | "refused" | "known" | "nativeOpen" | "nativeLost";
  type Case = { state: "running" | "failed" | "created" | "deleted"; lease: "future" | "over" | "none"; ad: Ad; code: string | null; old: boolean };
  /** `go`, `other`: "Spróbuj dalej" by its member and by another one; `create`: a new creation from a draft of one screen (the five steps always may). */
  type Answers = { holds: boolean; work: "making" | "working" | null; refused: string | null; go: string; other: string; del: string };
  const [OLD, OTHERS, BUSY] = ["publish_too_old", "publish_not_yours", "publish_busy"];
  const rows: [Case["state"], Case["lease"], Ad, string | null, "fresh" | "old", ...([boolean, Answers["work"], string | null, string, string, string])][] = [
    // state, lease, ad, code, age | holds the draft, work, continueRefused, go, other, delete
    ["running", "future", "none", null, "fresh", true, "making", null, BUSY, OTHERS, BUSY],
    ["running", "future", "open", null, "fresh", true, "making", null, BUSY, OTHERS, BUSY],
    ["running", "future", "open", null, "old", true, "making", null, OLD, OTHERS, BUSY],
    ["running", "over", "none", null, "fresh", false, null, null, "ok", OTHERS, "ok"],
    ["running", "over", "none", null, "old", false, null, OLD, OLD, OTHERS, "ok"],
    ["running", "over", "open", null, "fresh", true, null, null, "ok", "ok", "publish_waiting"],
    ["running", "over", "open", null, "old", true, null, null, "ok", "ok", "publish_waiting"],
    ["running", "over", "unanswered", null, "fresh", true, null, null, "ok", OTHERS, "delete_unknown"],
    ["running", "over", "limited", null, "fresh", true, null, null, "ok", OTHERS, "ok"],
    ["running", "over", "nativeOpen", null, "fresh", false, null, null, "outcome_unknown", OTHERS, "delete_unknown"],
    ["running", "over", "nativeOpen", null, "old", false, null, OLD, OLD, OTHERS, "delete_unknown"],
    ["running", "over", "nativeLost", null, "fresh", false, null, null, "outcome_unknown", OTHERS, "delete_unknown"],
    ["running", "over", "unanswered", null, "old", false, null, OLD, OLD, OTHERS, "delete_unknown"],
    ["running", "over", "lost", null, "fresh", false, null, null, "outcome_unknown", OTHERS, "delete_unknown"],
    ["running", "over", "parts", null, "fresh", false, null, null, "publish_parts_left", OTHERS, "delete_unknown"],
    ["running", "over", "refused", null, "fresh", false, null, null, "ok", OTHERS, "ok"],
    ["running", "over", "known", null, "fresh", true, null, null, "ok", OTHERS, "ok"],
    ["running", "over", "known", null, "old", true, null, OLD, OLD, OTHERS, "ok"],
    ["failed", "none", "none", null, "fresh", false, null, null, "ok", OTHERS, "ok"],
    ["failed", "none", "none", "video_processing", "fresh", false, null, null, "ok", OTHERS, "ok"],
    ["failed", "none", "none", "video_processing", "old", false, null, OLD, OLD, OTHERS, "ok"],
    ["failed", "none", "open", "publish_waiting", "fresh", true, null, null, "ok", "ok", "publish_waiting"],
    ["failed", "none", "open", "publish_waiting", "old", true, null, null, "ok", "ok", "publish_waiting"],
    ["failed", "none", "open", "zernio_unavailable", "fresh", true, null, null, "ok", "ok", "publish_waiting"],
    ["failed", "none", "open", "zernio_unavailable", "old", true, null, null, "ok", "ok", "publish_waiting"],
    ["failed", "none", "open", null, "fresh", true, null, null, "ok", "ok", "publish_waiting"],
    ["failed", "none", "limited", "provider_limit", "fresh", true, null, null, "ok", OTHERS, "ok"],
    ["failed", "none", "limited", "provider_limit", "old", false, null, OLD, OLD, OTHERS, "ok"],
    ["failed", "none", "nativeLost", "outcome_unknown", "fresh", false, null, null, "outcome_unknown", OTHERS, "delete_unknown"],
    ["failed", "none", "nativeLost", "outcome_unknown", "old", false, null, OLD, OLD, OTHERS, "delete_unknown"],
    ["failed", "none", "unanswered", "zernio_unavailable", "fresh", true, null, null, "ok", OTHERS, "delete_unknown"],
    ["failed", "none", "unanswered", "zernio_unavailable", "old", false, null, OLD, OLD, OTHERS, "delete_unknown"],
    ["failed", "none", "lost", "outcome_unknown", "fresh", false, null, null, "outcome_unknown", OTHERS, "delete_unknown"],
    ["failed", "none", "lost", "outcome_unknown", "old", false, null, OLD, OLD, OTHERS, "delete_unknown"],
    ["failed", "none", "parts", "publish_parts_left", "fresh", false, null, null, "publish_parts_left", OTHERS, "delete_unknown"],
    ["failed", "none", "parts", "publish_parts_left", "old", false, null, OLD, OLD, OTHERS, "delete_unknown"],
    ["failed", "none", "refused", "publish_refused", "fresh", false, null, null, "ok", OTHERS, "ok"],
    ["failed", "none", "refused", "publish_refused", "old", false, null, OLD, OLD, OTHERS, "ok"],
    ["failed", "none", "known", null, "fresh", true, null, null, "ok", OTHERS, "ok"],
    ["failed", "none", "known", "reconnect_required", "fresh", true, null, null, "ok", OTHERS, "ok"],
    ["failed", "none", "known", "change_unknown", "old", true, null, OLD, OLD, OTHERS, "ok"],
    // A deletion works on it, or its server stopped.
    ["failed", "future", "none", "video_processing", "fresh", true, "working", null, BUSY, OTHERS, BUSY],
    ["failed", "future", "known", null, "fresh", true, "working", null, BUSY, OTHERS, BUSY],
    ["failed", "over", "none", null, "fresh", false, null, null, "ok", OTHERS, "ok"],
    ["failed", "over", "open", "publish_waiting", "old", true, null, null, "ok", "ok", "publish_waiting"],
    ["failed", "over", "known", null, "fresh", true, null, null, "ok", OTHERS, "ok"],
    ["created", "none", "known", null, "fresh", true, null, null, BUSY, OTHERS, "ok"],
    ["created", "none", "known", "creative_differs", "old", true, null, OLD, OLD, OTHERS, "ok"],
    ["created", "none", "known", "change_unknown", "fresh", true, null, null, BUSY, OTHERS, "ok"],
    ["created", "future", "known", null, "fresh", true, "working", null, BUSY, OTHERS, BUSY],
    ["created", "over", "known", null, "fresh", true, null, null, BUSY, OTHERS, "ok"],
    ["deleted", "none", "none", null, "fresh", false, null, null, BUSY, OTHERS, BUSY],
    ["deleted", "none", "known", null, "fresh", false, null, null, BUSY, OTHERS, BUSY],
    ["deleted", "none", "known", "objects_missing", "old", false, null, OLD, OLD, OTHERS, BUSY],
  ];

  const [HASH, AT] = ["0123456789abcdef0123456789abcdef", { future: "10 minutes", over: "-1 minutes" }];
  const accountOf = (how: Ad) => (how.startsWith("native") ? NATIVE : ZERNIO);
  let otherId: string;
  let base: typeof adPublish.$inferSelect;
  let flow: (typeof adBrief.$inferSelect)["flow"];
  beforeAll(async () => {
    const other = await createMember(`publish.states.${randomBytes(3).toString("hex")}@db-test.example`, "Inna Osoba", "db-test-password-1234");
    if (!other.ok) throw new Error("member");
    otherId = other.userId;
  });
  beforeEach(async () => {
    base = await madeOn(ZERNIO);
    [{ flow }] = await db.select({ flow: adBrief.flow }).from(adBrief).where(eq(adBrief.id, base.briefId ?? ""));
  });
  afterEach(() => db.update(adBrief).set({ flow }).where(eq(adBrief.id, base.briefId ?? "")));

  async function madeOn(account: string) {
    const request = input(account);
    await published(request);
    return publish(request.key);
  }

  /** A publish left like that, the only one its draft has not moved on from. */
  async function left({ state, lease, ad: how, code, old }: Case, single: boolean, since?: SQL) {
    const account = accountOf(how);
    if (base.adAccountId !== account) base = await madeOn(account);
    await db.delete(adPublish).where(and(eq(adPublish.briefId, base.briefId ?? ""), ne(adPublish.id, base.id)));
    [switches, children, writes, unread] = [new Map(), new Map(), [], null];
    const id = randomUUID();
    const age = since ?? (old ? sql`now() - interval '25 hours'` : sql`now() - interval '20 minutes'`);
    const outcome = { none: null, open: null, unanswered: code ? "change_unknown" : null, limited: "provider_limit", nativeOpen: null, nativeLost: "outcome_unknown", lost: "outcome_unknown", parts: "publish_parts_left", refused: "zernio_job_failed", known: null }[how];
    let change = "";
    if (how !== "none") {
      const row = { connectionId: base.connectionId, source: base.source, adAccountId: account, objectType: "ad", objectId: `${id}:ad`, objectName: "Reklama", field: "create", before: "", after: "{}", requestedBy: memberId, idempotencyKey: randomUUID(), requestedAt: age } as const;
      if (how === "limited") {
        const [first] = await db.insert(adChange).values({ ...row, idempotencyKey: randomUUID() }).returning({ id: adChange.id });
        await db.update(adChange).set({ state: "failed", errorCode: "change_unknown" }).where(eq(adChange.id, first.id));
      }
      [{ id: change }] = await db.insert(adChange).values(row).returning({ id: adChange.id });
      if (outcome || how === "known") await db.update(adChange).set(outcome ? { state: "failed", errorCode: outcome } : { state: "applied", readBack: "88003", appliedAt: sql`now()` }).where(eq(adChange.id, change));
    }
    const made = { none: null, unanswered: {}, limited: {}, nativeOpen: {}, nativeLost: {}, refused: { emptied: 1 }, open: { job: "job_1" }, lost: { job: "job_1" }, parts: { job: "job_1" }, known: { job: "job_1", id: "88003" } }[how];
    const progress = { image: { id: HASH, hash: HASH, url: "https://scontent.example.fbcdn.net/z.jpg" }, form: { id: "70001" }, ...(account === NATIVE && { campaign: { id: "88001" }, adset: { id: "88002" }, creative: { id: "88004" } }), ...(made && { ad: { change, ...made } }), ...(how === "known" && { campaign: { id: "88001" }, adset: { id: "88002" } }) };
    await db.insert(adPublish).values({ ...base, id, state, errorCode: code, progress, createdAt: age, updatedAt: age, runningUntil: lease === "none" ? null : sql`now() + ${AT[lease]}::interval` });
    const draft = { ...EMPTY_FIELDS, media: undefined, adsetId: JOINED[ZERNIO].adset, ai: {}, home: versionId, origin: null, closed: false, passed: [base.id], own: { texts: [], headlines: [] } };
    await db.update(adBrief).set({ flow: single ? { ...NO_FLOW, single: draft } : flow }).where(eq(adBrief.id, base.briefId ?? ""));
    return id;
  }
  const said = (result: { ok: true } | { ok: false; error: string }) => (result.ok ? "ok" : result.error);
  const ads = () => writes.filter((w) => w.method === "POST" && /ads$/.test(w.path));

  describe.each([["a draft of one screen", true], ["the five steps", false]])("%s", (_, single) => {
    it.each(rows)("%s, lease %s, ad %s, %s, %s", async (state, lease, how, code, age, holds, work, refused, go, other, del) => {
      const row = { state, lease, ad: how, code, old: age === "old" };
      let id = await left(row, single);
      expect(await publishForPage(id, memberId)).toMatchObject({ work, continueRefused: refused, madeBy: single && holds ? id : null });

      expect(said(await continuePublish(memberId, id))).toBe(go);
      // An ad Zernio took, or was asked for and did not answer about, is asked for under the same key.
      expect(ads().map((w) => w.key)).toEqual(go === "ok" && ["none", "unanswered", "limited", "refused"].includes(how) ? [expect.any(String)] : []);
      if (go === "ok") {
        expect(await publish(id)).toMatchObject({ state: "created", progress: { ad: { id: "88003" } } });
        if (single) expect(await published(input(accountOf(how)))).toEqual({ ok: false, error: "already_made", publish: id });
      }

      // The worker makes and continues nothing, whatever it finds.
      id = await left(row, single);
      await followJobs();
      expect(writes).toEqual([]);

      id = await left(row, single);
      expect(said(await continuePublish(otherId, id))).toBe(other);
      expect(ads()).toEqual([]);

      id = await left(row, single);
      expect(said(await deleteCreated(memberId, id))).toBe(del);
      if (del === "ok") expect((await publish(id)).state).toBe("deleted");

      id = await left(row, single);
      const next = input(accountOf(how));
      expect(await published(next)).toEqual(single && holds ? { ok: false, error: "already_made", publish: id } : { ok: true, id: next.key });
      if (!single) return;
      if (!holds) {
        // The old one makes no second ad.
        await continuePublish(memberId, id);
        expect(ads()).toHaveLength(1);
        return;
      }
      expect(ads()).toEqual([]);
      expect((await nextOneAd(base.briefId ?? "", id, memberId)).ok).toBe(true);
      expect(await published(next)).toEqual({ ok: true, id: next.key });
    });
  });

  describe("the worker's questions about open jobs", () => {
    const lost = { state: "failed", lease: "none", ad: "open", code: "zernio_unavailable", old: true } as const;
    const change = async (id: string) => (await db.select({ state: adChange.state, errorCode: adChange.errorCode }).from(adChange).where(eq(adChange.objectId, `${id}:ad`)))[0];
    const waited = (id: string) => db.update(adPublish).set({ updatedAt: sql`now() - interval '11 minutes'` }).where(eq(adPublish.id, id));
    const isOpen = async (id: string) => expect(await change(id)).toEqual({ state: "pending", errorCode: null });
    async function isLetGo(id: string) {
      expect(await publish(id)).toMatchObject({ state: "failed", errorCode: "outcome_unknown", runningUntil: null });
      expect(await change(id)).toEqual({ state: "failed", errorCode: "outcome_unknown" });
      expect(ads()).toEqual([]);
      jobAnswer = null;
      const next = input(ZERNIO);
      expect(await published(next)).toEqual({ ok: true, id: next.key });
      expect(await followJobs()).toBe(0);
    }

    it.each([false, true])("find what was made, or refused, without anybody pressing (a day old: %s)", async (old) => {
      const made = await left({ ...lost, old }, true);
      expect(await followJobs()).toBe(0);
      expect(await publish(made)).toMatchObject({ state: "created", progress: { ad: { id: "88003" } } });
      const refused = await left({ ...lost, old }, true);
      [jobError, jobDetails] = ["invalid_request", { cleanup: "complete" }];
      expect(await followJobs()).toBe(0);
      expect(await publish(refused)).toMatchObject({ state: "failed", errorCode: "publish_parts_left", runningUntil: null });
      expect(ads()).toEqual([]);
    });

    it("send nothing for a publish without an open job", async () => {
      const id = await left({ ...lost, ad: "none", old: false }, true);
      const as = await publish(id);
      expect(await continuePublish(memberId, id, { follow: true })).toEqual({ ok: false, error: "publish_busy" });
      expect(await publish(id)).toEqual(as);
      expect(writes).toEqual([]);
    });

    /** Asked `answers.length` times, ten minutes apart: each answer of Zernio, and how many ended. */
    async function ask(id: string, answers: ("gone" | "running" | "down" | "limit")[]) {
      const ended = [];
      for (const answer of answers) {
        await waited(id);
        jobAnswer = answer;
        ended.push(await followJobs());
      }
      return ended;
    }

    it("write nothing even when a step before the ad is missing", async () => {
      for (const missing of ["image", "video"] as const) {
        const id = await left({ ...lost, old: false }, true);
        const { progress, plan } = await publish(id);
        await db.update(adPublish).set(missing === "image" ? { progress: { ...progress, image: undefined } } : { plan: { ...plan, video: { id: randomUUID() } as never } }).where(eq(adPublish.id, id));
        expect(await followJobs()).toBe(0);
        expect(writes).toEqual([]);
        expect(await publish(id)).toMatchObject({ state: "failed", errorCode: "publish_waiting", runningUntil: null });
      }
    });

    it("end a job after a day only when Zernio said three times in a row that it has none", async () => {
      const id = await left(lost, true);
      expect(await ask(id, ["gone", "gone", "running", "gone", "down", "gone", "limit"])).toEqual([0, 0, 0, 0, 0, 0, 0]);
      await isOpen(id);
      // Asked just now.
      jobAnswer = "gone";
      expect(await followJobs()).toBe(0);
      expect(await publish(id)).toMatchObject({ state: "failed", runningUntil: null, progress: { ad: { gone: 2 } } });
      expect(await ask(id, ["gone"])).toEqual([1]);
      await isLetGo(id);
    });

    it("end none within the day, nor for want of an answer", async () => {
      const young = await left({ ...lost, old: false }, true);
      expect(await ask(young, ["gone", "gone", "gone", "gone"])).toEqual([0, 0, 0, 0]);
      await isOpen(young);
      const old = await left(lost, true);
      expect(await ask(old, ["down", "limit", "down", "limit", "down", "running"])).toEqual([0, 0, 0, 0, 0, 0]);
      await isOpen(old);
    });

    it.each(["down", "running"] as const)("end any after the three days Zernio keeps it (%s)", async (answer) => {
      const id = await left(lost, true, sql`now() - interval '73 hours'`);
      expect(await ask(id, [answer])).toEqual([1]);
      await isLetGo(id);
    });

    it("end a request without an answer after a day", async () => {
      const id = await left({ ...lost, state: "running", lease: "over", code: null, ad: "unanswered" }, true);
      expect(await followJobs()).toBe(1);
      await isLetGo(id);
    });

    it("leave alone what somebody works on and the five steps, and stop with their worker", async () => {
      for (const [row, single] of [[{ ...lost, state: "running", lease: "future" }, true], [lost, false]] as const) {
        const id = await left(row, single);
        const as = await publish(id);
        expect(await followJobs()).toBe(0);
        expect(await publish(id)).toEqual(as);
        await isOpen(id);
      }
      const id = await left(lost, true);
      await expect(followJobs(AbortSignal.abort())).rejects.toThrow();
      await isOpen(id);
    });
  });

  it("ends five minutes before Zernio forgets the key, in a draft of one screen only", async () => {
    const late = { state: "failed", lease: "none", ad: "unanswered", code: "zernio_unavailable", old: false } as const;
    const since = (minutes: number) => sql`now() - interval '23 hours' - ${`${minutes} minutes`}::interval`;
    for (const [minutes, single, ends] of [[53, true, false], [57, true, true], [57, false, false]] as const) {
      const id = await left(late, single, since(minutes));
      expect(await publishForPage(id, memberId)).toMatchObject({ continueRefused: ends ? OLD : null, madeBy: single ? id : null });
      expect(said(await continuePublish(memberId, id))).toBe(ends ? OLD : "ok");
      expect(ads()).toHaveLength(ends ? 0 : 1);
    }
    // Between the two limits: nothing is sent again, but the first ad may be there.
    const id = await left(late, true, since(57));
    const detail = await publishForPage(id, memberId);
    expect(detail && publishActs(detail)).toMatchObject({ canContinue: false, fields: false, next: true, mayExist: true });
    const next = input(ZERNIO);
    expect(await published(next)).toEqual({ ok: false, error: "already_made", publish: id });
    expect(ads()).toEqual([]);
    expect((await nextOneAd(base.briefId ?? "", id, memberId)).ok).toBe(true);
    expect(await published(next)).toEqual({ ok: true, id: next.key });
  });

  it("an ad whose request had no answer is brought by the same key, and holds its draft until then", async () => {
    await left({ state: "deleted", lease: "none", ad: "none", code: null, old: false }, true);
    const first = input(ZERNIO);
    failing = { edge: "ads", how: "lost" };
    await published(first);
    failing = null;
    expect(await publish(first.key)).toMatchObject({ state: "failed", errorCode: "zernio_unavailable" });
    expect(await published(input(ZERNIO))).toEqual({ ok: false, error: "already_made", publish: first.key });
    expect(await publishForPage(first.key, otherId)).toMatchObject({ madeBy: first.key, continueRefused: OTHERS });
    expect(await continuePublish(memberId, first.key)).toEqual({ ok: true, running: false });
    expect(new Set(ads().map((w) => w.key)).size).toBe(1);
  });
});

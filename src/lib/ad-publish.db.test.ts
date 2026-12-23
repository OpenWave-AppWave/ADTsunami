import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, like, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ad, adAccount, adBrief, adChange, adCopyVersion, adImage, adPublish, adset, appSetting, campaign, changePreview, metaConnection } from "@/db/schema";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import { applyChange, previewChange } from "@/lib/ad-changes";
import { continuePublish, deleteCreated, previewPublish, startPublish } from "@/lib/ad-publish";
import type { PublishInput } from "@/lib/ad-publish-plan";
import { adsWrite, ForbiddenCall } from "@/lib/ads-http";
import { db } from "@/lib/db";
import { appsecretProof } from "@/lib/meta-graph";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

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
let versionId: string;
let imageId: string;

type Write = { method: string; path: string; body: string; key: string | null };
let writes: Write[];
/** The edge that answers badly next ("refuse": Meta's 400, "timeout": no answer), until cleared. */
let failing: { edge: string; how: "refuse" | "timeout" } | null;
/** Switches Meta holds now, by object id (created objects start paused). */
let switches: Map<string, string>;
/** What each campaign and ad set holds natively (its ad sets or ads), by parent id. */
let children: Map<string, string[]>;
/** The account Zernio's live read puts the job's ad set in, and the currency Zernio reports for the account. */
let jobAdsetAccount: string;
let zernioCurrency: string | null;
const BUDGETED = "95001";
let next: number;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function meta(method: string, path: string, body: string) {
  if (method === "GET" && path === "/me/accounts") return json({ data: [{ id: PAGE, name: "Strona testowa", access_token: pageToken }] });
  if (method === "GET") {
    const id = path.slice(1);
    const held = { data: (children.get(id) ?? []).map((c) => ({ id: c })) };
    return json({ id, name: "Obiekt", account_id: NATIVE, status: switches.get(id) ?? "PAUSED", effective_status: switches.get(id) ?? "PAUSED", daily_budget: "0", lifetime_budget: "0", budget_remaining: "0", adsets: held, ads: held });
  }
  const edge = path.split("/").at(-1) as string;
  const fields = new URLSearchParams(body);
  if (/^\/\d+$/.test(path)) {
    switches.set(path.slice(1), fields.get("status") as string);
    return json({ success: true });
  }
  if (edge === "adimages") return json({ images: { bytes: { hash: createHash("md5").update(Buffer.from(fields.get("bytes") ?? "", "base64")).digest("hex"), url: "https://scontent.example.fbcdn.net/i.jpg" } } });
  const id = String(next++);
  if (edge !== "leadgen_forms") switches.set(id, fields.get("status") ?? "PAUSED");
  const parent = fields.get("campaign_id") ?? fields.get("adset_id");
  if (parent && edge !== "adcreatives") children.set(parent, [...(children.get(parent) ?? []), id]);
  return json({ id });
}

function zernio(method: string, path: string) {
  if (method === "POST" && path.endsWith("/images")) return json({ image: { hash: "0123456789abcdef0123456789abcdef", url: "https://scontent.example.fbcdn.net/z.jpg" } }, 201);
  if (method === "POST" && path.endsWith("/lead-forms")) return json({ id: String(next++), name: "F", platform: "meta", pageId: PAGE, adAccountId: null }, 201);
  if (method === "POST" && path.endsWith("/ads")) return json({ id: "job_1", type: "ad_create", status: "queued" }, 202);
  if (path === "/jobs/job_1") return json({ id: "job_1", status: "succeeded", result: { ads: [{ adId: "zad_1", platformAdId: "88003" }], campaignId: null, platformCampaignId: "88001", adSetId: null, platformAdSetId: "88002" }, errors: [] });
  if (method === "DELETE") {
    switches.set(path.split("/").at(-1) as string, "DELETED");
    return json({ success: true });
  }
  if (path.endsWith("/live-status")) return json({ configuredStatus: switches.get(path.split("/")[2]) ?? "PAUSED", platformStatus: "PAUSED", statusReadAt: new Date().toISOString() });
  if (path === `/ad-accounts/act_${ZERNIO}`) return json({ id: "za_1", platformAdAccountId: `act_${ZERNIO}`, currency: zernioCurrency });
  const id = path.split("/").at(-1) as string;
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
  key: randomUUID(),
  versionId,
  adIndex: 0,
  imageId,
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
  jobAdsetAccount = ZERNIO;
  zernioCurrency = "PLN";
  next = 70_000 + Math.floor(Math.random() * 1_000_000) * 100;
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const zernioCall = url.hostname === "api.zernio.com";
    const path = url.pathname.replace(/^\/(v27\.0|v2)/, "");
    if (method !== "GET") {
      writes.push({ method, path, body: String(init.body ?? ""), key: new Headers(init.headers).get("idempotency-key") });
      if (failing && path.endsWith(`/${failing.edge}`)) {
        if (failing.how === "timeout") throw new DOMException("t", "TimeoutError");
        return zernioCall ? json({ error: { code: "invalid_field_value" } }, 400) : json({ error: { message: "no", type: "OAuthException", code: 100 } }, 400);
      }
    }
    return zernioCall ? zernio(method, path) : meta(method, path, String(init.body ?? ""));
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
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: true });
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
    expect(await continuePublish(memberId, request.key)).toEqual({ ok: true });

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

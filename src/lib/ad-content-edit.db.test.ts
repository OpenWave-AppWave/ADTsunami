import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ad, adAccount, adChange, adImage, adMedia, adset, adVideo, appSetting, campaign, changePreview, metaConnection, notification, session } from "@/db/schema";
import type { AdValues } from "@/lib/ad-content";
import { applyAdEdit, loadAdEdit, previewAdEdit } from "@/lib/ad-content-edit";
import type { RawCreative } from "@/lib/ad-edit-text";
import { deleteUnusedPhotos, imageFile, storePhoto } from "@/lib/ad-generator/service";
import { adsWrite, ForbiddenCall } from "@/lib/ads-http";
import { db } from "@/lib/db";
import { sendPendingNotifications } from "@/lib/notifications";
import { allow } from "@/lib/rate-limit";
import { encryptSecret } from "@/lib/secrets";
import { createMember, setTemporaryPassword, stillSignedIn, type Tx } from "@/lib/team";
import { samplePng } from "@/test/media-samples";
import { sentText, storeVideo } from "@/test/own-video";
import { signedIn } from "@/test/signed-in";

// Feature 022, slice D. These tests own the Meta tables; Meta and Zernio are one stubbed world of two ads (111 native,
// 211 through Zernio) and their creatives. Every request that is not a read is kept in `sent`.
const NATIVE = "4201";
const ZERNIO = "4202";
const LINK = "https://sklep.example/zima";
type Sent = { method: string; path: string; body: Record<string, unknown> };
type Ad = { name: string; status: string; creative: string };
let memberId: string;
let ads: Map<string, Ad>;
let creatives: Map<string, RawCreative>;
let sent: Sent[];
let answer: ((call: Sent) => Response | null) | null;
/** What Meta says of the video 9901 (Zernio's job of 9902) in the account's library. */
let videoAnswer: "processing" | "ready";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const refused = (message: string) => json({ error: { message: "Invalid parameter", type: "OAuthException", code: 100, error_user_title: "Cannot save", error_user_msg: message } }, 400);
const parsed = (value: unknown) => (typeof value === "string" && value.startsWith("{") ? JSON.parse(value) : value);
const linkCreative = (id: string, over: object = {}): RawCreative => ({
  id,
  name: "Zima",
  url_tags: "utm_source=meta",
  object_story_spec: { page_id: "5001", link_data: { message: "Stary tekst", name: "Nagłówek", description: "Opis", link: LINK, image_hash: "a".repeat(32), picture: "https://scontent.fbcdn.net/old.png", call_to_action: { type: "SHOP_NOW", value: { link: LINK } }, ...over } },
});
const add = (creative: Record<string, unknown>) => {
  const id = String(900 + creatives.size);
  creatives.set(id, { ...creative, id });
  return id;
};

const videoCreative = (id: string, over: object = {}): RawCreative => ({
  id,
  name: "Film",
  object_story_spec: { page_id: "5001", video_data: { message: "Stary tekst", title: "Nagłówek", video_id: "800", image_hash: "a".repeat(32), call_to_action: { type: "SHOP_NOW", value: { link: LINK } }, ...over } },
});

function meta({ method, path, body }: Sent): Response {
  const [, id, edge] = path.split("/");
  const found = ads.get(id);
  if (path === "/9901") return json({ id, status: { video_status: videoAnswer } });
  if (method === "GET") {
    if (!found) return json({ error: { code: 100, error_subcode: 33 } }, 400);
    const { creative, status, name } = found;
    return json({ id, name, account_id: NATIVE, campaign_id: "100", status, effective_status: status, campaign: { id: "100", name: "Zima" }, adset: { id: "101", name: "Zestaw" }, creative: creatives.get(creative) });
  }
  const { appsecret_proof, execution_options, ...fields } = body;
  expect(appsecret_proof).toMatch(/^[0-9a-f]{64}$/);
  if (edge === "adimages") return json({ images: { bytes: { hash: "e".repeat(32), url: "https://scontent.fbcdn.net/new.png" } } });
  if (edge === "advideos") return json(fields.upload_phase === "start" ? { upload_session_id: "661", video_id: "9901", start_offset: "0", end_offset: "10" } : fields.upload_phase === "transfer" ? { start_offset: "10", end_offset: "10" } : { success: true });
  if (JSON.stringify(fields).includes("refuse")) return refused("Not allowed words");
  if (execution_options) return json({ success: true });
  if (edge === "adcreatives") return json({ id: add(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, parsed(v)]))) });
  ads.set(id, { ...(found as Ad), ...(fields.name ? { name: String(fields.name) } : {}), ...(fields.creative ? { creative: parsed(fields.creative).creative_id } : {}) });
  return json({ success: true });
}

function zernio({ method, path, body }: Sent): Response {
  const [, list, id, edge] = path.split("/");
  if (edge === "lead-forms") return json({ data: [{ id: "6001", name: "Zimowy" }, { id: "6002", name: "Wiosenny" }] });
  if (list === "creatives") return json(creatives.get(id));
  if (edge === "images") return json({ image: { hash: "e".repeat(32), url: "https://scontent.fbcdn.net/new.png" } }, 201);
  if (edge === "validations") return json({ validateOnly: true });
  if (path === "/media/uploads") return json({ id: "upl_1", uploadUrl: "https://z.r2.cloudflarestorage.com/temp/a.mp4", url: "https://media.zernio.com/temp/a.mp4" }, 201);
  if (path === "/media/uploads/upl_1/complete") return json({});
  if (edge === "videos") return json({ id: "vjob_1", status: "queued" }, 202);
  if (path === "/jobs/vjob_1") return json(videoAnswer === "ready" ? { status: "succeeded", result: { platformVideoId: "9902" } } : { status: "running" });
  const found = ads.get(id) as Ad;
  if (edge === "live-status") return json({ configuredStatus: found.status, platformStatus: found.status, statusReadAt: "now" });
  if (edge === "media") return json({ creative: { id: found.creative }, media: [] });
  if (method === "PATCH") {
    const { name, creative } = body as { name?: string; creative?: Record<string, string> };
    if (creative?.body?.includes("refuse")) return json({ error: { code: "platform_api_error", message: "Refused", details: { platformError: { error_user_msg: "Not allowed words" } } } }, 422);
    const before = creatives.get(found.creative) as RawCreative;
    if (creative?.videoId) {
      ads.set(id, { ...found, creative: add(videoCreative("", { video_id: creative.videoId })) });
      return json({ id });
    }
    const story = before.object_story_spec as { link_data: Record<string, unknown> & { call_to_action: { type: string; value: object } } };
    const { body: message, headline, leadGenFormId, imageUrl } = creative ?? {};
    const data = { ...story.link_data, ...(message && { message }), ...(headline && { name: headline }), ...(imageUrl && { picture: imageUrl }), ...(leadGenFormId && { call_to_action: { ...story.link_data.call_to_action, value: { lead_gen_form_id: leadGenFormId } } }) };
    ads.set(id, { ...found, ...(name && { name }), ...(creative && { creative: add({ ...before, object_story_spec: { ...story, link_data: data } }) }) });
    return json({ id });
  }
  return json({ platformAdId: id, name: found.name, platformAdAccountId: `act_${ZERNIO}`, platformAdSetId: "201", adSetName: "Zestaw", platformCampaignId: "200", campaignName: "Zima" });
}

async function clean() {
  await db.execute(sql`delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`);
  await db.delete(appSetting).where(eq(appSetting.name, "zernio"));
  await db.delete(notification).where(eq(notification.kind, "ad_change"));
}

beforeAll(async () => {
  await clean();
  const [nativeId, zernioId] = [randomUUID(), randomUUID()];
  const secret = encryptSecret(JSON.stringify({ appSecret: "a".repeat(32), token: "EAABtoken" }), `meta_connection:${nativeId}:secret`);
  await db.insert(metaConnection).values([
    { id: nativeId, kind: "native", label: "Meta app", appId: "1234567890", secret, canWrite: true },
    { id: zernioId, kind: "zernio", label: "Zernio", zernioAccountId: "zacc_1" },
  ]);
  await db.insert(appSetting).values({ name: "zernio", value: JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" }) });
  const account = { status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true };
  await db.insert(adAccount).values([
    { id: NATIVE, name: "Konto Meta", ...account, connectionId: nativeId },
    { id: ZERNIO, name: "Konto Zernio", ...account, connectionId: zernioId },
  ]);
});

beforeEach(async () => {
  const member = await createMember(`content.${randomBytes(4).toString("hex")}@db-test.example`, "Edit Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
  await db.execute(sql`delete from adset; delete from ad; delete from campaign`);
  creatives = new Map([["900", linkCreative("900")], ["901", linkCreative("901", { link: "http://fb.me/", call_to_action: { type: "SIGN_UP", value: { lead_gen_form_id: "6001" } } })]]);
  ads = new Map([["111", { name: "Reklama", status: "ACTIVE", creative: "900" }], ["211", { name: "Reklama Z", status: "PAUSED", creative: "901" }]]);
  sent = [];
  answer = null;
  videoAnswer = "ready";
  for (const [n, adAccountId] of [["1", NATIVE], ["2", ZERNIO]]) {
    await db.insert(campaign).values({ id: `${n}00`, adAccountId, name: "Zima", status: "active", objective: "OUTCOME_LEADS" });
    await db.insert(adset).values({ id: `${n}01`, campaignId: `${n}00`, adAccountId, name: "Zestaw", ownStatus: "active" });
    await db.insert(ad).values({ id: `${n}11`, adAccountId, campaignId: `${n}00`, adsetId: `${n}01`, name: "Reklama", ownStatus: "active", creativeId: n === "1" ? "900" : "901" });
  }
  vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.hostname.endsWith("fbcdn.net")) return new Response(new Uint8Array(samplePng()), { headers: { "Content-Type": "image/png" } });
    const native = url.hostname === "graph.facebook.com";
    const text = await sentText(init.body);
    if (init.method === "PUT") {
      sent.push({ method: "PUT", path: url.hostname, body: { text } });
      return new Response(null, { status: 200 });
    }
    const call = { method: init.method ?? "GET", path: url.pathname.replace(/^\/v[\d.]+/, ""), body: !text ? {} : native ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text) };
    if (call.method !== "GET") sent.push(call);
    return answer?.(call) ?? (native ? meta(call) : zernio(call));
  });
});

afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await clean();
  await db.$client.end();
});

/** The writes that change something. */
const writes = () => sent.filter((c) => !c.body.execution_options && !c.path.endsWith("/validations"));
const rowOf = async (key: string) => (await db.select().from(adChange).where(eq(adChange.idempotencyKey, key)))[0];
const dataOf = (id: string) => (creatives.get((ads.get(id) as Ad).creative)?.object_story_spec as { link_data: Record<string, unknown> }).link_data;
async function valuesOf(id: string, change: Partial<AdValues>): Promise<AdValues> {
  const loaded = await loadAdEdit(memberId, id);
  if (!loaded.ok) throw new Error(loaded.error);
  return { name: loaded.form.name, ...loaded.form.shape.values, picture: null, video: null, ...change };
}
async function editOf(id: string, change: Partial<AdValues>) {
  const preview = await previewAdEdit(memberId, id, await valuesOf(id, change));
  if (!preview.ok) throw new Error(preview.error);
  return { ...preview, request: { key: preview.key, id } };
}
async function photo() {
  const stored = await storePhoto(memberId, samplePng(700, 600), null);
  if (!stored.ok) throw new Error(stored.error);
  return stored.id;
}

describe("editing an ad natively", () => {
  it("is confirmed only through the service it was shown for", async () => {
    const edit = await editOf("111", { text: "Nowy tekst" });
    sent = [];
    const [before] = await db.select({ connectionId: adAccount.connectionId }).from(adAccount).where(eq(adAccount.id, NATIVE));
    const [other] = await db.select({ connectionId: adAccount.connectionId }).from(adAccount).where(eq(adAccount.id, ZERNIO));
    await db.update(adAccount).set(other).where(eq(adAccount.id, NATIVE));
    expect(await applyAdEdit(memberId, edit.request)).toEqual({ ok: false, error: "preview_expired" });
    expect([sent, await rowOf(edit.key)]).toEqual([[], undefined]);
    await db.update(adAccount).set(before).where(eq(adAccount.id, NATIVE));
    expect(await applyAdEdit(memberId, edit.request)).toMatchObject({ ok: true });
  });

  it("uploads the picture, makes a new creative like the ad's own and sets it, all of one row, and shows the ad anew", async () => {
    const picture = await photo();
    const edit = await editOf("111", { name: "Reklama 2", text: "Nowy tekst", picture });
    expect(edit).toMatchObject({ name: "Reklama", content: true, changes: [{ field: "name" }, { field: "text", before: "Stary tekst", after: "Nowy tekst" }, { field: "picture", after: picture }] });
    // Meta was asked about the creative and the name; nothing is written before the member says yes.
    expect(sent.map((c) => [c.path, c.body.execution_options])).toEqual([[`/act_${NATIVE}/adcreatives`, '["validate_only"]'], ["/111", '["validate_only"]']]);

    expect(await applyAdEdit(memberId, edit.request)).toMatchObject({ ok: true });
    expect(writes().map((w) => w.path)).toEqual([`/act_${NATIVE}/adimages`, `/act_${NATIVE}/adcreatives`, "/111"]);
    expect(Buffer.from(String(writes()[0].body.bytes), "base64")).toEqual((await imageFile(picture))?.bytes);
    expect(dataOf("111")).toEqual({ message: "Nowy tekst", name: "Nagłówek", description: "Opis", link: LINK, image_hash: "e".repeat(32), call_to_action: { type: "SHOP_NOW", value: { link: LINK } } });
    const made = (ads.get("111") as Ad).creative;
    expect(creatives.get(made)).toMatchObject({ url_tags: "utm_source=meta", name: "Zima" });

    const row = await rowOf(edit.key);
    expect(row).toMatchObject({ field: "edit", objectType: "ad", state: "applied", made: { image: "e".repeat(32), creative: made } });
    const [stored] = await db.select().from(ad).where(eq(ad.id, "111"));
    expect(stored).toMatchObject({ name: "Reklama 2", creativeId: made, creative: { body: "Nowy tekst" } });
    expect(stored.creativeFetchedAt).not.toBeNull();
    // The very picture is shown at once, whatever Meta's addresses still answer.
    expect((await db.select().from(adMedia).where(eq(adMedia.adId, "111")))[0].bytes).toEqual((await imageFile(picture))?.bytes);
    // A second click: the stored outcome.
    expect(await applyAdEdit(memberId, edit.request)).toMatchObject({ ok: true });
    expect(writes()).toHaveLength(3);
  });

  it("says Meta's reason before anything is written, and at the write says how far it got with the ad as it was", async () => {
    expect(await previewAdEdit(memberId, "111", await valuesOf("111", { text: "refuse" }))).toEqual({ ok: false, error: "edit_refused", detail: "Cannot save: Not allowed words" });
    expect(await db.select().from(changePreview).where(eq(changePreview.memberId, memberId))).toEqual([]);

    const cases: [path: string, response: () => Response, outcome: { error: string; detail?: string }, made: string[]][] = [
      [`/act_${NATIVE}/adimages`, () => json({ error: { code: 2, message: "try later" } }, 500), { error: "creative_not_made" }, []],
      [`/act_${NATIVE}/adcreatives`, () => refused("Too much text"), { error: "creative_refused", detail: "Cannot save: Too much text" }, ["image", "imageUrl"]],
      ["/111", () => refused("Ad is locked"), { error: "creative_not_set", detail: "Cannot save: Ad is locked" }, ["creative", "image", "imageUrl"]],
    ];
    for (const [path, response, outcome, made] of cases) {
      const edit = await editOf("111", { text: `Tekst ${path}`, picture: await photo() });
      answer = (call) => (call.method === "POST" && call.path === path ? response() : null);
      expect(await applyAdEdit(memberId, edit.request)).toEqual({ ok: false, ...outcome });
      answer = null;
      const row = await rowOf(edit.key);
      expect(row).toMatchObject({ state: "failed", errorCode: outcome.error });
      expect(Object.keys(row.made ?? {}).sort()).toEqual(made);
      expect(ads.get("111")).toMatchObject({ creative: "900", name: "Reklama" });
      // Nothing goes on by itself, and the row's writes cannot be sent again.
      const count = writes().length;
      expect(await applyAdEdit(memberId, edit.request)).toMatchObject({ ok: false });
      expect(writes()).toHaveLength(count);
      await expect(adsWrite(row.id, { bearer: "t", appsecretProof: "a".repeat(64), step: "creative" })).rejects.toThrow(ForbiddenCall);
    }
  });

  it("does not write over a creative that changed while the picture and the new creative were made", async () => {
    for (const [id, step] of [["111", `/act_${NATIVE}/adcreatives`], ["211", `/ad-accounts/act_${ZERNIO}/images`]]) {
      const edit = await editOf(id, { text: "Nowy", picture: await photo() });
      let theirs = "";
      answer = (call) => {
        if (call.path === step) {
          const changed = ads.get(id) as Ad;
          theirs = add(creatives.get(changed.creative) as RawCreative);
          ads.set(id, { ...changed, creative: theirs });
        }
        return null;
      };
      expect(await applyAdEdit(memberId, edit.request)).toEqual({ ok: false, error: "changed_meanwhile" });
      expect(ads.get(id)?.creative).toBe(theirs);
      expect(writes().at(-1)?.path).toBe(step);
      expect(await rowOf(edit.key)).toMatchObject({ state: "failed", errorCode: "changed_meanwhile" });
      answer = null;
    }
  });

  it("does not say the ad is unchanged when Meta did not answer the last write, and finds one that landed late", async () => {
    const silent = await editOf("111", { text: "Nowy" });
    answer = (call) => (call.method === "POST" && call.path === "/111" ? json({ error: { code: 2, message: "try later" } }, 500) : null);
    expect(await applyAdEdit(memberId, silent.request)).toEqual({ ok: false, error: "change_unknown" });
    expect(await rowOf(silent.key)).toMatchObject({ state: "failed", errorCode: "change_unknown", made: { creative: expect.any(String) } });

    const late = await editOf("111", { text: "Nowszy" });
    let reads = 0;
    let wrote: Sent | null = null;
    answer = (call) => {
      if (call.method === "POST" && call.path === "/111") {
        wrote = call;
        return json({ error: { code: 2, message: "try later" } }, 500);
      }
      // The first read after it still shows the old creative.
      if (wrote && call.method === "GET" && call.path === "/111" && ++reads === 2) meta(wrote);
      return null;
    };
    expect(await applyAdEdit(memberId, late.request)).toMatchObject({ ok: true });
    expect(dataOf("111").message).toBe("Nowszy");
  });

  it("tells the member when a new creative loses the enhancements Meta retired, natively only", async () => {
    const enhanced = { degrees_of_freedom_spec: { creative_features_spec: { standard_enhancements: { enroll_status: "OPT_IN" } } } };
    for (const id of ["900", "901"]) creatives.set(id, { ...(creatives.get(id) as RawCreative), ...enhanced });
    expect((await editOf("111", { text: "Nowy" })).enhancements).toBe(true);
    expect((await editOf("111", { name: "Nowa" })).enhancements).toBe(false);
    expect((await editOf("211", { text: "Nowy" })).enhancements).toBe(false);
  });

  it("writes nothing when the ad got another creative or name meanwhile, or the preview is not the member's or is old", async () => {
    const edit = await editOf("111", { text: "Nowy" });
    ads.set("111", { ...(ads.get("111") as Ad), creative: add(linkCreative("x")) });
    expect(await applyAdEdit(memberId, edit.request)).toEqual({ ok: false, error: "changed_meanwhile" });
    const named = await editOf("111", { name: "Nowa" });
    ads.set("111", { ...(ads.get("111") as Ad), name: "Inna" });
    expect(await applyAdEdit(memberId, named.request)).toEqual({ ok: false, error: "changed_meanwhile" });
    const late = await editOf("111", { text: "Nowy" });
    expect(await applyAdEdit(memberId, { ...late.request, id: "211" })).toEqual({ ok: false, error: "preview_expired" });
    await db.update(changePreview).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(changePreview.key, late.key));
    expect(await applyAdEdit(memberId, late.request)).toEqual({ ok: false, error: "preview_expired" });
    expect(writes()).toEqual([]);
  });

  it("makes no creative for a new name, and offers only the name of an ad made from a post", async () => {
    creatives.set("900", { id: "900", object_story_id: "5001_77" });
    const loaded = await loadAdEdit(memberId, "111");
    expect(loaded).toMatchObject({ ok: true, form: { shape: { fixed: "post", can: { text: false } }, campaign: "Zima", pictures: [] } });
    expect(await previewAdEdit(memberId, "111", await valuesOf("111", { text: "Nowy" }))).toEqual({ ok: false, error: "invalid" });
    const edit = await editOf("111", { name: "Nowa" });
    expect(edit.content).toBe(false);
    expect(await applyAdEdit(memberId, edit.request)).toMatchObject({ ok: true });
    expect(writes()).toEqual([{ method: "POST", path: "/111", body: { name: "Nowa", appsecret_proof: expect.any(String) } }]);
  });
});

describe("editing an ad through Zernio", () => {
  it("sends only the changed parts, with a picture uploaded first and a form of the ad's Page", async () => {
    const loaded = await loadAdEdit(memberId, "211");
    expect(loaded).toMatchObject({ ok: true, form: { name: "Reklama Z", status: "paused", forms: [{ id: "6001", name: "Zimowy" }, { id: "6002", name: "Wiosenny" }] } });
    const picture = await photo();
    const edit = await editOf("211", { text: "Nowy tekst", form: "6002", picture });
    expect(edit.changes).toContainEqual({ field: "form", before: { id: "6001", name: "Zimowy" }, after: { id: "6002", name: "Wiosenny" } });
    expect(await applyAdEdit(memberId, edit.request)).toMatchObject({ ok: true });
    expect(writes().map((w) => [w.method, w.path])).toEqual([["POST", `/ad-accounts/act_${ZERNIO}/images`], ["PATCH", "/ads/211"]]);
    expect(writes()[1].body).toEqual({ creative: { body: "Nowy tekst", leadGenFormId: "6002", imageUrl: "https://scontent.fbcdn.net/new.png" } });
    expect((await db.select({ id: ad.creativeId }).from(ad).where(eq(ad.id, "211")))[0].id).toBe((ads.get("211") as Ad).creative);
  });

  it("passes on Meta's refusal, and keeps the ad", async () => {
    const edit = await editOf("211", { text: "refuse" });
    expect(await applyAdEdit(memberId, edit.request)).toEqual({ ok: false, error: "edit_refused", detail: "Not allowed words" });
    expect(ads.get("211")?.creative).toBe("901");
    expect(await previewAdEdit(memberId, "211", await valuesOf("211", { form: "7777" }))).toEqual({ ok: false, error: "form_gone" });
    expect(await previewAdEdit(memberId, "211", await valuesOf("211", { picture: randomUUID() }))).toEqual({ ok: false, error: "picture_gone" });
  });
});

describe("a member's own video in an ad that runs", () => {
  const storyOf = (id: string) => (creatives.get((ads.get(id) as Ad).creative)?.object_story_spec as Record<string, Record<string, unknown>>) ?? {};
  const paths = () => writes().map((w) => w.path);
  const upload = Array(3).fill(`/act_${NATIVE}/advideos`);

  it("replaces another video with its cover, natively", async () => {
    creatives.set("900", videoCreative("900", { caption_ids: ["5"] }));
    const video = await storeVideo(memberId, null);
    const loaded = await loadAdEdit(memberId, "111");
    expect(loaded).toMatchObject({ ok: true, form: { source: "native", shape: { kind: "video", can: { picture: true, video: true } }, videos: expect.arrayContaining([expect.objectContaining({ id: video.id, coverId: video.coverId })]) } });
    const edit = await editOf("111", { video: video.id });
    expect(edit.changes).toEqual(expect.arrayContaining([{ field: "video", before: "800", after: video.id }, { field: "cover", before: null, after: video.coverId }]));
    // Meta was asked about the ad with its present video: the new one is not there yet.
    expect(JSON.parse(String(sent[0].body.object_story_spec)).video_data.video_id).toBe("800");
    expect(writes()).toEqual([]);

    // The member watched the present video first: its many byte ranges are counted by themselves.
    for (let i = 0; i < 30; i++) allow(`ad-video:${memberId}`, 120, 60_000);
    expect(await applyAdEdit(memberId, edit.request)).toMatchObject({ ok: true });
    expect(paths()).toEqual([...upload, `/act_${NATIVE}/adimages`, `/act_${NATIVE}/adcreatives`, "/111"]);
    expect(storyOf("111").video_data).toEqual({ message: "Stary tekst", title: "Nagłówek", video_id: "9901", image_hash: "e".repeat(32), call_to_action: { type: "SHOP_NOW", value: { link: LINK } } });
    expect(await rowOf(edit.key)).toMatchObject({ state: "applied", made: { video: "9901", image: "e".repeat(32) } });
    expect(await db.select().from(adChange).where(eq(adChange.objectId, `${NATIVE}:${video.id}`))).toMatchObject([{ objectType: "video", state: "applied", campaignId: "100", requestedBy: memberId }]);
  });

  it("gives a video ad only another cover, and takes the place of a picture with the ad's own words", async () => {
    creatives.set("900", videoCreative("900"));
    const cover = await editOf("111", { picture: await photo() });
    expect(cover.changes.map((c) => c.field)).toEqual(["cover"]);
    expect(await applyAdEdit(memberId, cover.request)).toMatchObject({ ok: true });
    expect(storyOf("111").video_data).toMatchObject({ video_id: "800", image_hash: "e".repeat(32) });

    ads.set("111", { ...(ads.get("111") as Ad), creative: add(linkCreative("")) });
    const { id } = await storeVideo(memberId, null);
    const edit = await editOf("111", { video: id, text: "Nowy tekst" });
    expect(edit.changes).toContainEqual({ field: "video", before: null, after: id });
    expect(await applyAdEdit(memberId, edit.request)).toMatchObject({ ok: true });
    expect(storyOf("111")).toEqual({ page_id: "5001", video_data: { message: "Nowy tekst", title: "Nagłówek", link_description: "Opis", video_id: "9901", image_hash: "e".repeat(32), call_to_action: { type: "SHOP_NOW", value: { link: LINK } } } });
  });

  it("goes on after the member signed out, and stops with their access: closed as not done, and the team is told", async () => {
    const colleague = await createMember(`colleague.${randomBytes(4).toString("hex")}@db-test.example`, "Colleague", "db-test-password-1234");
    if (!colleague.ok) throw new Error("member");
    const by = await signedIn(memberId);
    const allowed = (tx: Tx) => stillSignedIn(tx, by.id, by.sessionId);
    const after = (path: string, does: () => Promise<unknown>) => {
      let done = false;
      return async (call: Sent) => {
        if (done || call.method === "GET" || call.path !== path || call.body.execution_options) return;
        done = true;
        await does();
      };
    };
    const signOut = () => db.delete(session).where(eq(session.id, by.sessionId));
    const newPassword = async () => void expect(await setTemporaryPassword(colleague.userId, by.id)).toMatchObject({ ok: true });
    const answered = globalThis.fetch;
    const during = (then: (call: Sent) => Promise<void>) =>
      vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit = {}) => {
        const response = await answered(input, init);
        const last = sent.at(-1);
        if (last) await then(last);
        return response;
      });

    const video = await storeVideo(memberId, null);
    const first = await editOf("111", { video: video.id, text: "Pierwszy" });
    during(after(`/act_${NATIVE}/advideos`, signOut));
    expect(await applyAdEdit(memberId, first.request, allowed)).toMatchObject({ ok: true });
    expect(storyOf("111").video_data).toMatchObject({ message: "Pierwszy", video_id: "9901" });

    // The film's first part is gone, and with the next the picture: nothing more goes, and the ad stays as it was.
    for (const [path, rest] of [[`/act_${NATIVE}/advideos`, []], [`/act_${NATIVE}/adimages`, [...upload.slice(1), `/act_${NATIVE}/adimages`]]] as const) {
      const { id } = await storeVideo(memberId, null);
      vi.stubGlobal("fetch", answered);
      const edit = await editOf("111", { video: id, text: "Drugi" });
      const creative = ads.get("111")?.creative;
      sent = [];
      during(after(path, newPassword));
      expect(await applyAdEdit(memberId, edit.request)).toEqual({ ok: false, error: "access_ended" });
      expect([paths(), ads.get("111")?.creative]).toEqual([[`/act_${NATIVE}/advideos`, ...rest], creative]);
      const row = await rowOf(edit.key);
      expect(row).toMatchObject({ state: "failed", errorCode: "access_ended", requestedBy: memberId });
      expect(await db.select({ id: adChange.id }).from(adChange).where(and(eq(adChange.requestedBy, memberId), eq(adChange.state, "pending")))).toEqual([]);
      expect((await db.select().from(notification).where(eq(notification.subjectId, row.id))).length).toBeGreaterThan(0);
    }
    const mails: { subject: string; text: string }[] = [];
    await sendPendingNotifications(async (all) => {
      mails.push(...all);
      return all.map(() => null);
    });
    const stopped = mails.filter((m) => /^(Zatrzymana zmiana w Meta Ads|Change stopped in Meta Ads): /.test(m.subject));
    expect(stopped.length).toBeGreaterThan(0);
    for (const m of stopped) expect(m.text).toMatch(/Zatrzymane i niewykonane|Stopped and not done/);
  });

  it("changes nothing while Meta processes the film, and the same confirmation goes on without sending it again", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      const { id } = await storeVideo(memberId, null);
      const edit = await editOf("111", { video: id });
      videoAnswer = "processing";
      answer = (call) => {
        // A minute passes with the first question.
        if (call.path === "/9901") vi.setSystemTime(Date.now() + 60_000);
        return null;
      };
      expect(await applyAdEdit(memberId, edit.request)).toEqual({ ok: false, error: "video_processing" });
      expect(paths()).toEqual(upload);
      expect(await rowOf(edit.key)).toBeUndefined();
      expect(ads.get("111")?.creative).toBe("900");
      videoAnswer = "ready";
      expect(await applyAdEdit(memberId, edit.request)).toMatchObject({ ok: true });
      expect(paths()).toEqual([...upload, `/act_${NATIVE}/adimages`, `/act_${NATIVE}/adcreatives`, "/111"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("through Zernio replaces a video by its id in the library, and no picture", async () => {
    const { id } = await storeVideo(memberId, null);
    expect(await previewAdEdit(memberId, "211", await valuesOf("211", { video: id }))).toEqual({ ok: false, error: "invalid" });
    creatives.set("901", videoCreative("901"));
    expect(await loadAdEdit(memberId, "211")).toMatchObject({ ok: true, form: { source: "zernio", shape: { can: { picture: false, video: true } } } });
    const edit = await editOf("211", { video: id });
    expect(edit.changes.map((c) => c.field)).toEqual(["video"]);
    expect(await applyAdEdit(memberId, edit.request)).toMatchObject({ ok: true });
    expect(writes().map((w) => [w.method, w.path])).toEqual([["POST", "/media/uploads"], ["PUT", "z.r2.cloudflarestorage.com"], ["POST", "/media/uploads/upl_1/complete"], ["POST", `/ad-accounts/act_${ZERNIO}/videos`], ["PATCH", "/ads/211"]]);
    expect(writes().at(-1)?.body).toEqual({ creative: { videoId: "9902" } });
  });

  it("is refused before anything is sent when it is gone or not checked yet", async () => {
    const { id } = await storeVideo(memberId, null);
    const edit = await editOf("111", { video: id });
    await db.update(adVideo).set({ status: "checking", durationMs: null }).where(eq(adVideo.id, id));
    expect(await previewAdEdit(memberId, "111", await valuesOf("111", { video: id }))).toEqual({ ok: false, error: "video_gone" });
    expect(await applyAdEdit(memberId, edit.request)).toEqual({ ok: false, error: "video_gone" });
    expect(await previewAdEdit(memberId, "111", await valuesOf("111", { video: randomUUID() }))).toEqual({ ok: false, error: "video_gone" });
    expect(writes()).toEqual([]);
  });
});

describe("own photos", () => {
  it("keeps a photo without its metadata, for a running ad or a generated one, and refuses what Meta could not use", async () => {
    const id = await photo();
    expect((await imageFile(id))?.bytes.includes("secret-gps")).toBe(false);
    const [row] = await db.select().from(adImage).where(eq(adImage.createdById, memberId)).orderBy(desc(adImage.createdAt)).limit(1);
    expect(row).toMatchObject({ id, model: "upload", briefId: null, width: 700, height: 600, status: "done", imageType: "image/png" });
    expect(await storePhoto(memberId, samplePng(700, 599), null)).toEqual({ ok: false, error: "photo_too_small" });
    // A few bytes can declare a picture no browser could open, or a number the database could not hold.
    for (const [width, height] of [[8001, 700], [7000, 6000], [4_000_000_000, 700]]) expect(await storePhoto(memberId, samplePng(width, height), null)).toEqual({ ok: false, error: "photo_too_large" });
    expect(await storePhoto(memberId, Buffer.from("GIF89a"), null)).toEqual({ ok: false, error: "photo_invalid" });
    expect(await storePhoto(memberId, Buffer.alloc(3_300_001), null)).toEqual({ ok: false, error: "photo_too_large" });
    expect(await storePhoto(memberId, samplePng(700, 600), { versionId: randomUUID(), adIndex: 0 })).toEqual({ ok: false, error: "not_found" });
    // A picture of a brief says which of its ads it is for; the database holds to it.
    await expect(db.insert(adImage).values({ ...row, id: randomUUID(), taskUuid: randomUUID(), adIndex: 1 })).rejects.toThrow();
  });

  it("deletes a photo nothing used within 7 days, and none that a change names or that is younger", async () => {
    await deleteUnusedPhotos(new Date(Date.now() + 30 * 86_400_000));
    const [unused, used] = [await photo(), await photo()];
    expect(await applyAdEdit(memberId, (await editOf("111", { picture: used })).request)).toMatchObject({ ok: true });
    expect(await deleteUnusedPhotos(new Date(Date.now() + 6 * 86_400_000))).toBe(0);
    expect(await deleteUnusedPhotos(new Date(Date.now() + 8 * 86_400_000))).toBe(1);
    expect(await imageFile(unused)).toBeNull();
    expect(await imageFile(used)).not.toBeNull();
  });
});

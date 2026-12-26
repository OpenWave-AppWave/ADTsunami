import { randomBytes, randomUUID } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn } from "@/test/signed-in";
import { ad, adAccount, adBrief, adCopyVersion, adDay, adImage, appSetting, campaign, generationCost, lead, libraryAd } from "@/db/schema";
import { ideaFor } from "@/lib/ad-library";
import { db } from "@/lib/db";
import { withoutMetadata } from "@/lib/image-metadata";
import type { RunwareOutcome } from "@/lib/runware";
import { createMember } from "@/lib/team";
import { samplePng, sampleWebp } from "@/test/media-samples";
import { writeNow } from "@/test/written";
import {
  type BriefInput,
  deleteBrief,
  exportMarkdown,
  getBrief,
  imageFile,
  pollPendingImages,
  refreshImage,
  removeRunwareKey,
  runwareStatus,
  saveBrief,
  saveRunwareKey,
  setRunwareBudget,
  setUploadReference,
  startImages,
  winnerAds,
} from "./service";
import type { CopyPackage } from "./schema";

// These tests own the generator tables and, for the winners, the ads and leads tables.
const tag = randomBytes(4).toString("hex");
const KEY = "runware-good-key-0001";
let memberId: string;

const adCopy = (headline = "Pełny kalendarz w 30 dni"): CopyPackage["ads"][number] => ({
  angle: "fast",
  hook: "Właściciele salonów w Krakowie",
  primaryText: "Właściciele salonów w Krakowie: 20 nowych klientek w 30 dni albo oddajemy pieniądze. Zostaw kontakt.",
  headline,
  description: "Gwarancja wyniku",
  cta: "get_offer",
  image: { concept: "A busy hair salon on a Saturday morning, owner smiling at the reception.", onImageText: "Pełny kalendarz", style: "natural light" },
  compliance: [],
});
const pkg = (headline?: string): CopyPackage => ({
  analysis: null,
  hooks: Array.from({ length: 8 }, (_, i) => ({ type: "label" as const, text: `Hook ${i}`, bucket: "new" as const })),
  ads: [adCopy(headline), adCopy(), adCopy()],
  form: {
    type: "more_volume",
    reason: "volume first",
    intro: { headline: "Pełny kalendarz", text: "Zostaw kontakt" },
    prefill: ["full_name", "email"],
    questions: [{ text: "Ile masz stanowisk?", kind: "multiple_choice", options: ["1-2", "3+"], qualifying: true, condition: "" }],
    privacyNote: "",
    thankYou: { headline: "Dzięki", text: "Zadzwonimy", cta: "Strona" },
  },
});
const ok = <T,>(value: T): RunwareOutcome<T> => ({ ok: true, value });
const fail = (code: string, retryable = false): RunwareOutcome<never> => ({ ok: false, error: { code, retryable } });
const verified = async () => ok(null);
const PNG = withoutMetadata(samplePng(), "image/png")!;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(32)]);

async function clean() {
  await db.execute(sql`delete from ad_image; delete from ad_copy_version; delete from ad_brief; delete from generation_cost; delete from app_setting where name = 'runware'`);
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad_day; delete from ad; delete from campaign; delete from ad_account_reach; delete from ad_account`);
}

const input = ({ brief, ...rest }: Partial<BriefInput> = {}): BriefInput => ({
  name: "Salon",
  brief: { offer: "20 nowych klientek w 30 dni", avatar: "Właściciele salonów", ...brief },
  accountId: null,
  referenceAdId: null,
  referenceCopy: "",
  dropUpload: false,
  ...rest,
});
async function newBrief(change: Partial<BriefInput> = {}) {
  const created = await saveBrief(null, input(change), memberId);
  if (!created.ok) throw new Error(created.error);
  return created.id;
}

async function newVersion(briefId: string) {
  const generated = await writeNow(briefId, memberId, { text: async () => ok({ text: JSON.stringify(pkg()), cost: 0.02 }) });
  if (!generated.ok) throw new Error(generated.error);
  return generated.versionId;
}

beforeAll(async () => {
  await clean();
  const member = await createMember(`generator.${tag}@db-test.example`, "Generator Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
});

beforeEach(async () => {
  await clean();
  expect(await saveRunwareKey(KEY, 20, await signedIn(memberId), verified)).toEqual({ ok: true });
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

describe("Runware key and budget", () => {
  it("verifies before saving, stores the key encrypted and shows only its last 4", async () => {
    expect(await saveRunwareKey("x", 20, await signedIn(memberId), verified)).toEqual({ ok: false, error: "invalid" });
    expect(await saveRunwareKey(KEY, -1, await signedIn(memberId), verified)).toEqual({ ok: false, error: "invalid" });
    expect(await saveRunwareKey("runware-bad-key-0002", 20, await signedIn(memberId), async () => fail("runware_key_refused"))).toEqual({ ok: false, error: "runware_key_refused" });
    expect(await saveRunwareKey("runware-bad-key-0002", 20, await signedIn(memberId), async () => fail("runware_timeout", true))).toEqual({ ok: false, error: "runware_unavailable" });
    const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "runware"));
    expect(row.value).not.toContain(KEY);
    expect(await runwareStatus()).toMatchObject({ last4: "0001", budgetUsd: 20, monthSpentUsd: 0, updatedBy: "Generator Tester" });
    expect(await setRunwareBudget(10_001, memberId)).toEqual({ ok: false, error: "invalid" });
    expect(await setRunwareBudget(5, memberId)).toEqual({ ok: true });
    expect((await runwareStatus())?.budgetUsd).toBe(5);
    expect(await removeRunwareKey(memberId)).toEqual({ ok: true });
    expect(await runwareStatus()).toBeNull();
    expect(await setRunwareBudget(5, memberId)).toEqual({ ok: false, error: "runware_not_configured" });
    expect(await writeNow(await newBrief(), memberId)).toEqual({ ok: false, error: "ai_not_configured" });
  });

  it("adds up this UTC month's costs from the ledger and stops at the budget", async () => {
    const briefId = await newBrief();
    const versionId = await newVersion(briefId);
    const lastMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1) - 60_000);
    await db.insert(generationCost).values([
      { kind: "copy", memberId, cost: "100", createdAt: lastMonth },
      { kind: "image", memberId, taskUuid: randomUUID(), cost: "0.48" },
      { kind: "image", memberId, taskUuid: randomUUID(), cost: "7", createdAt: lastMonth },
    ]);
    const status = await runwareStatus();
    expect(status?.monthSpentUsd).toBeCloseTo(0.5);
    expect(status?.monthStartsAt.getUTCDate()).toBe(1);

    await setRunwareBudget(0.55, memberId);
    const start = async () => ok(null);
    expect(await writeNow(briefId, memberId)).toEqual({ ok: false, error: "budget_reached" });
    expect(await startImages(versionId, 0, "google:gemini-nano-banana@3", "square", 2, memberId, { start })).toEqual({ ok: false, error: "budget_reached" });
    expect((await startImages(versionId, 0, "google:gemini-nano-banana@3", "square", 1, memberId, { start })).ok).toBe(true);
    await setRunwareBudget(0, memberId);
    expect(await startImages(versionId, 0, "bytedance:seedream@5.5", "square", 1, memberId, { start })).toEqual({ ok: false, error: "budget_reached" });
  });

  it("keeps the month's spend and the hourly image count when a brief is deleted", async () => {
    const briefId = await newBrief();
    const versionId = await newVersion(briefId);
    expect((await startImages(versionId, 0, "google:gemini-nano-banana@3", "square", 4, memberId, { start: async () => ok(null) })).ok).toBe(true);
    const before = (await runwareStatus())?.monthSpentUsd;
    expect(before).toBeCloseTo(0.02 + 4 * 0.05);
    expect(await deleteBrief(briefId)).toEqual({ ok: true });
    expect((await runwareStatus())?.monthSpentUsd).toBeCloseTo(before ?? 0);
    const again = await newVersion(await newBrief());
    const many = Array.from({ length: 9 }, () => startImages(again, 0, "bytedance:seedream@5.5", "square", 4, memberId, { start: async () => ok(null) }));
    const results = await Promise.all(many);
    // 40 images an hour: 4 already counted before the delete, so 9 more batches of 4 fit, a 10th does not.
    expect(results.filter((r) => r.ok)).toHaveLength(9);
    expect(await startImages(again, 0, "bytedance:seedream@5.5", "square", 1, memberId, { start: async () => ok(null) })).toEqual({ ok: false, error: "rate_limited" });
  });
});

describe("briefs", () => {
  it("creates, updates and deletes with versions and images, and says when the texts would be written from something else", async () => {
    expect(await saveBrief(null, input({ brief: { offer: "x" } }), memberId)).toEqual({ ok: false, error: "invalid" });
    const id = await newBrief();
    expect(await saveBrief(id, input(), memberId)).toMatchObject({ ok: true, id, changed: false });
    expect(await saveBrief(id, input({ name: "Salon 2" }), memberId)).toMatchObject({ ok: true, id, changed: false });
    expect(await saveBrief(id, input({ name: "Salon 2", brief: { offer: "Nowa oferta", language: "en", avatar: "" } }), memberId)).toMatchObject({ ok: true, id, changed: true });
    expect(await getBrief(id)).toMatchObject({ name: "Salon 2", brief: { offer: "Nowa oferta", language: "en", avatar: "" }, reference: null, referenceCopy: null, versions: [], images: [] });
    await newVersion(id);
    await newBrief();
    expect((await getBrief(id))?.versions).toHaveLength(1);
    expect(await deleteBrief(id)).toEqual({ ok: true });
    expect(await getBrief(id)).toBeNull();
    expect(await db.select().from(adCopyVersion)).toEqual([]);
    expect(await deleteBrief(id)).toEqual({ ok: false, error: "not_found" });
    expect(await saveBrief(id, input(), memberId)).toEqual({ ok: false, error: "not_found" });
    expect(await getBrief("not-a-uuid")).toBeNull();
  });

  it("names an ad after its offer until a member names it", async () => {
    const id = await newBrief({ name: "" });
    expect((await getBrief(id))?.name).toBe("20 nowych klientek w 30 dni");
    await saveBrief(id, input({ name: "20 nowych klientek w 30 dni", brief: { offer: "Kurs strzyżenia" } }), memberId);
    expect((await getBrief(id))?.name).toBe("Kurs strzyżenia");
    await saveBrief(id, input({ name: "Mój kurs", brief: { offer: "Kurs strzyżenia" } }), memberId);
    await saveBrief(id, input({ name: "Mój kurs", brief: { offer: "Kurs koloryzacji" } }), memberId);
    expect((await getBrief(id))?.name).toBe("Mój kurs");
  });

  it("lets go of another ad's idea with its notes, and keeps notes a member wrote over them", async () => {
    const idea = { hook: "Zaczyna od braku czasu.", promise: "", proof: "", call: "", form: "", takeOver: "Zacznij od kłopotu." };
    await db.insert(libraryAd).values({ id: "9100", pageId: "91", pageName: "Firma", content: { bodies: ["Inne słowa"], titles: [], captions: [], descriptions: [], hosts: [], platforms: [], languages: [], kind: "image" }, active: true, idea, keepUntil: new Date(Date.now() + 86_400_000) });
    const notes = (await ideaFor("9100"))!.notes;
    for (const [hint, left] of [[notes, null], ["Krócej i weselej", "Krócej i weselej"]] as const) {
      const made = await saveBrief(null, input({ inspirationId: "9100", hint }), memberId);
      const id = made.ok ? made.id : "";
      await saveBrief(id, input(), memberId);
      expect(await getBrief(id)).toMatchObject({ inspiration: { id: "9100" }, flow: { hint } });
      await saveBrief(id, input({ inspirationId: null }), memberId);
      expect(await getBrief(id)).toMatchObject({ inspiration: null, flow: { hint: left } });
    }
  });

  it("keeps one reference: a known ad or an uploaded image (checked by its bytes), plus pasted copy", async () => {
    const id = await newBrief();
    await db.insert(ad).values({ id: "777", name: "Winner", thumbnail: JPEG, thumbnailType: "image/jpeg" });
    expect(await saveBrief(id, input({ referenceAdId: "778" }), memberId)).toEqual({ ok: false, error: "not_found" });
    expect(await saveBrief(id, input({ referenceAdId: "777" }), memberId)).toMatchObject({ ok: true, id, changed: true });
    expect((await getBrief(id))?.reference).toEqual({ kind: "winner", adId: "777", adName: "Winner", hasThumbnail: true });

    expect(await setUploadReference(id, { bytes: Buffer.from("<svg onload=alert(1)>"), type: "image/png" }, memberId)).toEqual({ ok: false, error: "image_invalid" });
    expect(await setUploadReference(id, { bytes: Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]), type: "image/png" }, memberId)).toEqual({ ok: false, error: "image_too_large" });
    const brokenWebp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);
    expect(await setUploadReference(id, { bytes: brokenWebp, type: "image/webp" }, memberId)).toEqual({ ok: false, error: "image_invalid" });
    expect(await setUploadReference(id, { bytes: sampleWebp(), type: "" }, memberId)).toEqual({ ok: true });
    const [webp] = await db.select({ image: adBrief.referenceImage, type: adBrief.referenceType }).from(adBrief).where(eq(adBrief.id, id));
    expect(webp.type).toBe("image/webp");
    expect(webp.image?.includes("secret-gps")).toBe(false);
    expect(await setUploadReference(id, { bytes: samplePng(), type: "image/jpeg" }, memberId)).toEqual({ ok: true });
    expect((await getBrief(id))?.reference).toEqual({ kind: "upload", hasImage: true });
    const [stored] = await db.select({ type: adBrief.referenceType, adId: adBrief.referenceAdId, image: adBrief.referenceImage }).from(adBrief).where(eq(adBrief.id, id));
    expect(stored).toEqual({ type: "image/png", adId: null, image: PNG });

    expect(await saveBrief(id, input({ referenceCopy: "x".repeat(5001) }), memberId)).toEqual({ ok: false, error: "invalid" });
    // Saving the step again keeps the picture until the member drops it.
    expect(await saveBrief(id, input({ referenceCopy: "  Zostaw kontakt  " }), memberId)).toMatchObject({ ok: true, id, changed: true });
    expect(await getBrief(id)).toMatchObject({ reference: { kind: "upload" }, referenceCopy: "Zostaw kontakt" });
    expect(await saveBrief(id, input({ referenceCopy: "Zostaw kontakt", dropUpload: true }), memberId)).toMatchObject({ ok: true, id, changed: true });
    expect(await getBrief(id)).toMatchObject({ reference: null, referenceCopy: "Zostaw kontakt" });
  });
});

describe("copy", () => {
  it("sends the brief, the reference image and copy, then stores the limited package with its cost", async () => {
    const id = await newBrief({ referenceCopy: "Stara reklama" });
    await setUploadReference(id, { bytes: PNG }, memberId);
    const calls: { user: string; images?: string[]; model: string }[] = [];
    const long = "Pełny kalendarz w trzydzieści dni bez reklam i bez stresu";
    const result = await writeNow(id, memberId, {
      hint: "więcej o gwarancji",
      text: async (key, input) => {
        expect(key).toBe(KEY);
        calls.push(input);
        return ok({ text: `\`\`\`json\n${JSON.stringify(pkg(long))}\n\`\`\``, cost: null });
      },
    });
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].model).toBe("anthropic:claude@sonnet-4.6");
    expect(calls[0].images).toEqual([`data:image/png;base64,${PNG.toString("base64")}`]);
    expect(calls[0].user).toContain('"Stara reklama"');
    expect(calls[0].user).toContain('"więcej o gwarancji"');
    const [version] = (await getBrief(id))!.versions;
    expect(version).toMatchObject({ n: 1, edited: false, cost: 0.1, flags: [{ ad: 0, field: "headline", message: "trimmed" }] });
    expect(version.pkg.ads[0].headline.length).toBeLessThanOrEqual(40);
  });

  it("repairs one invalid answer, then gives up with generation_invalid", async () => {
    const id = await newBrief();
    const answers = ["Oto reklamy: {not json", JSON.stringify(pkg())];
    const users: string[] = [];
    const repaired = await writeNow(id, memberId, {
      text: async (_key, input) => {
        users.push(input.user);
        return ok({ text: answers[users.length - 1], cost: 0.03 });
      },
    });
    expect(repaired.ok).toBe(true);
    expect(users[1]).toContain("Oto reklamy: {not json");
    expect((await getBrief(id))?.versions[0].cost).toBeCloseTo(0.06);

    let attempts = 0;
    const invalid = await writeNow(id, memberId, {
      text: async () => {
        attempts += 1;
        return ok({ text: '{"hooks": []}', cost: 0.01 });
      },
    });
    expect(invalid).toEqual({ ok: false, error: "generation_invalid" });
    expect(attempts).toBe(2);
    expect(await writeNow(id, memberId, { text: async () => fail("runware_unavailable", true) })).toEqual({ ok: false, error: "runware_unavailable" });
    expect((await getBrief(id))?.versions).toHaveLength(1);
  });

  it("sends what a known ad says when nobody pasted its text", async () => {
    const creative = { format: "image", title: "Zima -30%", body: "Kurtki od 199 zł.", description: null, cta: null, linkUrl: null, pageId: null, leadFormId: null, cards: [], videoId: null, bodies: [], titles: [] } as const;
    await db.insert(ad).values({ id: "777", name: "Winner", creative: { ...creative, cards: [], bodies: [], titles: [] } });
    const users: string[] = [];
    const text = async (_key: string, { user }: { user: string }) => (users.push(user), ok({ text: JSON.stringify(pkg()), cost: 0.01 }));
    await writeNow(await newBrief({ referenceAdId: "777" }), memberId, { text });
    await writeNow(await newBrief({ referenceAdId: "777", referenceCopy: "Wklejony tekst" }), memberId, { text });
    expect(users[0]).toContain(JSON.stringify("Zima -30%\nKurtki od 199 zł."));
    expect(users[1]).toContain('"Wklejony tekst"');
    expect(users[1]).not.toContain("Kurtki");
  });

  it("exports every text as Markdown", async () => {
    const id = await newBrief();
    const markdown = await exportMarkdown(await newVersion(id));
    expect(markdown).toContain("# Salon — version 1");
    expect(markdown).toContain("**Headline:** Pełny kalendarz w 30 dni");
    expect(markdown).toContain("[label · new] Hook 0");
    expect(markdown).toContain("## Instant Form");
    expect(markdown).toContain("Ile masz stanowisk? (multiple_choice; qualifying; options: 1-2 / 3+)");
    expect(await exportMarkdown(randomUUID())).toBeNull();
  });
});

describe("images", () => {
  it("stores the task first, polls until done, downloads the bytes and records the cost", async () => {
    await db.insert(ad).values({ id: "777", name: "Winner", thumbnail: JPEG, thumbnailType: "image/jpeg" });
    const id = await newBrief({ referenceAdId: "777" });
    const versionId = await newVersion(id);
    const sent: { taskUUID: string; width: number; height: number; references: string[]; prompt: string }[] = [];
    const started = await startImages(versionId, 1, "bytedance:seedream@5.5", "portrait", 2, memberId, {
      start: async (_key, request) => {
        const [row] = await db.select({ id: adImage.id }).from(adImage).where(eq(adImage.taskUuid, request.taskUUID));
        expect(row).toBeDefined();
        sent.push(request);
        return ok(null);
      },
    });
    if (!started.ok) throw new Error(started.error);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ width: 1080, height: 1350, references: [`data:image/jpeg;base64,${JPEG.toString("base64")}`] });
    expect(sent[0].prompt).toContain("A busy hair salon");
    expect(await startImages(versionId, 5, "bytedance:seedream@5.5", "portrait", 1, memberId)).toEqual({ ok: false, error: "invalid" });
    expect(await startImages(versionId, 0, "other:model@1", "portrait", 1, memberId)).toEqual({ ok: false, error: "invalid" });

    const [imageId] = started.imageIds;
    let polls = 0;
    const result = async () => (polls++ === 0 ? ok(null) : ok({ url: "https://im.runware.ai/image/x.jpg", seed: 42, cost: 0.03 }));
    const download = async () => ok({ bytes: JPEG, type: "image/jpeg" });
    expect(await refreshImage(imageId, { result, download })).toEqual({ status: "pending", error: null });
    // Checked less than 3 s ago: answered from the database.
    expect(await refreshImage(imageId, { result, download })).toEqual({ status: "pending", error: null });
    expect(polls).toBe(1);
    await db.update(adImage).set({ checkedAt: new Date(Date.now() - 10_000) }).where(eq(adImage.id, imageId));
    expect(await refreshImage(imageId, { result, download })).toEqual({ status: "done", error: null });
    expect(await imageFile(imageId)).toEqual({ bytes: JPEG, type: "image/jpeg" });
    const images = (await getBrief(id))!.images;
    expect(images.find((i) => i.id === imageId)).toMatchObject({ status: "done", cost: 0.03, format: "portrait", adIndex: 1 });
    expect(images.find((i) => i.id !== imageId)).toMatchObject({ status: "pending", cost: 0.028 });
    expect(await imageFile(started.imageIds[1])).toBeNull();
  });

  it("marks refusals uncharged and fails retryable errors after 10 minutes", async () => {
    const id = await newBrief();
    const versionId = await newVersion(id);
    const refusedStart = await startImages(versionId, 0, "google:gemini-nano-banana@3", "story", 1, memberId, { start: async () => fail("runware_content_refused") });
    expect(refusedStart).toEqual({ ok: false, error: "runware_content_refused" });
    const [refused] = (await getBrief(id))!.images;
    expect(refused).toMatchObject({ status: "refused", cost: 0 });

    const started = await startImages(versionId, 0, "google:gemini-nano-banana@3", "story", 2, memberId, { start: async () => ok(null) });
    if (!started.ok) throw new Error(started.error);
    const [a, b] = started.imageIds;
    expect(await refreshImage(a, { result: async () => fail("runware_content_refused") })).toEqual({ status: "refused", error: "runware_content_refused" });
    expect(await refreshImage(b, { result: async () => fail("runware_unavailable", true) })).toEqual({ status: "pending", error: "runware_unavailable" });
    await db.update(adImage).set({ checkedAt: null, createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(adImage.id, b));
    expect(await refreshImage(b, { result: async () => fail("runware_unavailable", true) })).toEqual({ status: "failed", error: "runware_unavailable" });
    // Refused ones cost nothing; what became of the last one nobody knows, so its estimate stays.
    const costs = (await getBrief(id))!.images.map((i) => i.cost);
    expect(costs.sort()).toEqual([0, 0, 0.05]);
  });

  const ledger = async (taskUuid: string) => Number((await db.select({ cost: generationCost.cost }).from(generationCost).where(eq(generationCost.taskUuid, taskUuid)))[0].cost);
  const imageRow = async (id: string) => (await db.select().from(adImage).where(eq(adImage.id, id)))[0];
  const oneImage = async (start: () => Promise<RunwareOutcome<null>>) => {
    const started = await startImages(await newVersion(await newBrief()), 0, "google:gemini-nano-banana@3", "story", 1, memberId, { start });
    if (!started.ok) throw new Error(started.error);
    return started.imageIds[0];
  };

  it("is not asked for while its task is being sent, and stays open when nobody knows whether it was", async () => {
    let during: unknown;
    const imageId = await oneImage(async () => {
      const [row] = await db.select({ id: adImage.id }).from(adImage).where(eq(adImage.status, "pending")).orderBy(desc(adImage.createdAt)).limit(1);
      during = await refreshImage(row.id, { result: async () => fail("runware_taskNotFound") });
      return fail("runware_timeout", true);
    });
    expect(during).toEqual({ status: "pending", error: null });
    const image = await imageRow(imageId);
    expect(image.status).toBe("pending");
    // It had arrived after all.
    expect(await refreshImage(imageId, { result: async () => ok({ url: "https://im.runware.ai/a.jpg", seed: 1, cost: 0.05 }), download: async () => ok({ bytes: JPEG, type: "image/jpeg" }) })).toEqual({ status: "done", error: null });
    expect(await ledger(image.taskUuid)).toBe(0.05);
  });

  it("a finished image that cannot be fetched or stored is paid for, and does not hold up the others", async () => {
    const [bad, good] = [await oneImage(async () => ok(null)), await oneImage(async () => ok(null))];
    const badTask = (await imageRow(bad)).taskUuid;
    const deps = {
      result: async (_key: string, task: string) => ok({ url: "https://im.runware.ai/a.jpg", seed: task === badTask ? 2 ** 70 : 1, cost: 0.05 }),
      download: async () => ok({ bytes: JPEG, type: "image/jpeg" }),
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await pollPendingImages(deps);
    expect([(await imageRow(bad)).status, (await imageRow(good)).status]).toEqual(["pending", "done"]);
    await db.update(adImage).set({ checkedAt: null, createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(adImage.id, bad));
    await pollPendingImages(deps);
    expect((await imageRow(bad)).status).toBe("failed");
    expect(await ledger(badTask)).toBe(0.05);
    quiet.mockRestore();
  });

  it("a check that comes late leaves the settled cost alone", async () => {
    const imageId = await oneImage(async () => ok(null));
    const { taskUuid } = await imageRow(imageId);
    const late = refreshImage(imageId, {
      result: async () => {
        await db.update(adImage).set({ status: "failed", doneAt: new Date() }).where(eq(adImage.id, imageId));
        await db.update(generationCost).set({ cost: "0.02" }).where(eq(generationCost.taskUuid, taskUuid));
        return ok({ url: "https://im.runware.ai/a.jpg", seed: 1, cost: 0.05 });
      },
      download: async () => ok({ bytes: JPEG, type: "image/jpeg" }),
    });
    await late;
    expect(await ledger(taskUuid)).toBe(0.02);
  });
});

describe("winners", () => {
  it("ranks ads with leads in the last 90 days by cost per qualified lead, then CPL", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await db.insert(adAccount).values({ id: "901", name: "Konto", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, storedSince: "2020-01-01", lastSyncedAt: new Date() });
    await db.insert(campaign).values({ id: "c1", adAccountId: "901", name: "Kampania" });
    await db.insert(ad).values([
      { id: "11", adAccountId: "901", campaignId: "c1", name: "A", thumbnail: JPEG, thumbnailType: "image/jpeg" },
      { id: "12", adAccountId: "901", campaignId: "c1", name: "B" },
      { id: "13", adAccountId: "901", campaignId: "c1", name: "C" },
      { id: "14", adAccountId: "901", campaignId: "c1", name: "Old" },
    ]);
    const spend = (adId: string, value: string) => ({ adId, day: today, adAccountId: "901", campaignId: "c1", spend: value, impressions: BigInt(1000), clicks: BigInt(10) });
    await db.insert(adDay).values([spend("11", "100"), spend("12", "100"), spend("13", "30")]);
    const now = new Date();
    const lead_ = (n: string, adId: string, extra: Partial<typeof lead.$inferInsert> = {}) => ({ metaLeadId: `W${n}`, source: "zernio" as const, adId, adAccountId: "901", campaignId: "c1", createdTime: now, ...extra });
    await db.insert(lead).values([
      // A: 100 / 2 leads, 1 qualified → 100 per qualified.
      lead_("1", "11", { qualifiedAt: now }),
      lead_("2", "11"),
      // B: 100 / 4 leads, 2 qualified (1 won) → 50 per qualified: best.
      lead_("3", "12", { qualifiedAt: now, stage: "won" }),
      lead_("4", "12", { qualifiedAt: now }),
      lead_("5", "12"),
      lead_("6", "12"),
      // C: 30 / 1 lead, none qualified → CPL 30, after the qualified ones.
      lead_("7", "13"),
      // Older than 90 days: not a winner.
      lead_("8", "14", { createdTime: new Date(Date.now() - 100 * 86_400_000) }),
    ]);
    const winners = await winnerAds();
    expect(winners.map((w) => w.adId)).toEqual(["12", "11", "13"]);
    expect(winners[0]).toEqual({ adId: "12", name: "B", campaignName: "Kampania", adAccountName: "Konto", currency: "PLN", hasThumbnail: false, spend: 100, leads: 4, qualified: 2, won: 1, cpl: 25, costPerQualified: 50 });
    expect(winners[1]).toMatchObject({ hasThumbnail: true, costPerQualified: 100 });
    expect(winners[2]).toMatchObject({ cpl: 30, costPerQualified: null });
  });
});

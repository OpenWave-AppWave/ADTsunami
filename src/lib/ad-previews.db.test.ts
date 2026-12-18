import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ad, adAccount, adDay, adMedia, lead } from "@/db/schema";
import type { CreativeRead } from "@/lib/ad-preview";
import { adForTeam, adGallery, mediaFor, refreshCreativeNow, refreshCreatives, videoUrlFor } from "@/lib/ad-previews";
import type { Outcome } from "@/lib/ads-types";
import { db } from "@/lib/db";

// Feature 008. These tests own the ads tables.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const now = new Date("2026-12-16T12:00:00Z");
const image = async (url: string) => (url.includes("broken") ? null : { bytes: PNG, type: "image/png" });

const carousel: CreativeRead = {
  status: "active",
  creative: { format: "carousel", title: "Winter", body: "Body", description: null, cta: "LEARN_MORE", linkUrl: "https://shop.example/", pageId: null, leadFormId: null, cards: [{ title: "A", body: null, linkUrl: null }, { title: "B", body: null, linkUrl: null }], videoId: null, bodies: [], titles: [] },
  media: ["https://scontent.fbcdn.net/0.jpg", "https://scontent.fbcdn.net/1.jpg", "https://scontent.fbcdn.net/broken.jpg"],
  videoUrl: null,
};

async function clean() {
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account`);
}

beforeEach(async () => {
  await clean();
  const account = (id: string, tracked: boolean) => ({ id, name: `Account ${id}`, status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked });
  await db.insert(adAccount).values([account("801", true), account("802", false)]);
  await db.insert(ad).values([
    { id: "11", adAccountId: "801", campaignId: "c1", name: "Tracked ad" },
    { id: "12", adAccountId: "801", campaignId: "c1", name: "Fresh ad", creativeFetchedAt: new Date(now.getTime() - 3_600_000) },
    { id: "13", adAccountId: "801", campaignId: "c2", name: "Stale ad", creativeFetchedAt: new Date(now.getTime() - 25 * 3_600_000) },
    { id: "21", adAccountId: "802", name: "Untracked account ad" },
    { id: "31", adAccountId: "999", name: "Someone else's ad" },
    { id: "32", name: "Unresolved ad" },
  ]);
});

afterAll(clean);

describe("refreshCreatives (worker)", () => {
  it("reads missing and day-old creatives of tracked accounts only, and stores their images", async () => {
    const read: string[] = [];
    const result = await refreshCreatives(now, {
      read: async (id) => {
        read.push(id);
        return { ok: true, value: carousel };
      },
      image,
    });
    expect(read.sort()).toEqual(["11", "13"]);
    expect(result).toEqual({ due: 2, read: 2 });
    const [row] = await db.select().from(ad).where(eq(ad.id, "11"));
    expect(row).toMatchObject({ status: "active", creativeFailures: 0, creativeRetryAt: null });
    expect(row.creative?.cards).toHaveLength(2);
    expect(row.creativeFetchedAt?.getTime()).toBe(now.getTime());
    // The broken image (position 2) is skipped; the others are stored.
    const media = await db.select({ position: adMedia.position }).from(adMedia).where(eq(adMedia.adId, "11")).orderBy(adMedia.position);
    expect(media.map((m) => m.position)).toEqual([0, 1]);
  });

  it("drops images of positions the new read no longer has, and keeps an image whose download failed", async () => {
    await db.insert(adMedia).values([0, 1, 2, 3].map((position) => ({ adId: "11", position, bytes: Buffer.from([position]), type: "image/png" })));
    await refreshCreatives(now, { read: async () => ({ ok: true, value: carousel }), image });
    const media = await db.select().from(adMedia).where(eq(adMedia.adId, "11")).orderBy(adMedia.position);
    expect(media.map((m) => m.position)).toEqual([0, 1, 2]);
    expect(media[0].bytes).toEqual(PNG);
    expect(media[2].bytes).toEqual(Buffer.from([2]));
  });

  it("backs failures off and does not retry before the wait is over", async () => {
    const failed: Outcome<CreativeRead | null> = { ok: false, error: { kind: "transient", code: "x" } };
    await refreshCreatives(now, { read: async () => failed, image });
    const [row] = await db.select().from(ad).where(eq(ad.id, "11"));
    expect(row.creativeFailures).toBe(1);
    expect(row.creativeRetryAt?.getTime()).toBe(now.getTime() + 5 * 60_000);
    const again: string[] = [];
    await refreshCreatives(new Date(now.getTime() + 60_000), { read: async (id) => (again.push(id), failed), image });
    expect(again).toEqual([]);
    await refreshCreatives(new Date(now.getTime() + 6 * 60_000), { read: async () => ({ ok: true, value: null }), image });
    const [later] = await db.select().from(ad).where(eq(ad.id, "11"));
    expect(later.creativeFailures).toBe(2);
    expect(later.creativeRetryAt?.getTime()).toBe(now.getTime() + 6 * 60_000 + 10 * 60_000);
  });

  it("counts an ad account without a working connection as a failure", async () => {
    await refreshCreatives(now, { image });
    const rows = await db.select({ id: ad.id, failures: ad.creativeFailures }).from(ad).where(sql`${ad.id} in ('11', '13')`);
    expect(rows.every((r) => r.failures === 1)).toBe(true);
  });

  it("reads at most 20 per tick", async () => {
    await db.insert(ad).values(Array.from({ length: 30 }, (_, i) => ({ id: String(100 + i), adAccountId: "801" })));
    const result = await refreshCreatives(now, { read: async () => ({ ok: true, value: carousel }), image: async () => null });
    expect(result.due).toBe(20);
  });
});

describe("access (ads of ad accounts the team has)", () => {
  it("answers ads of stored ad accounts, nothing for others", async () => {
    expect((await adForTeam("11"))?.adAccountName).toBe("Account 801");
    expect(await adForTeam("21")).not.toBeNull();
    expect(await adForTeam("31")).toBeNull();
    expect(await adForTeam("32")).toBeNull();
    expect(await adForTeam("1; drop table ad")).toBeNull();
  });

  it("serves stored images of the team's ads only", async () => {
    await db.insert(adMedia).values([
      { adId: "11", position: 0, bytes: PNG, type: "image/png" },
      { adId: "31", position: 0, bytes: PNG, type: "image/png" },
      { adId: "13", position: 0, bytes: PNG, type: "text/html" },
    ]);
    expect(await mediaFor("11", 0)).toEqual({ bytes: PNG, type: "image/png" });
    expect(await mediaFor("11", 1)).toBeNull();
    expect(await mediaFor("31", 0)).toBeNull();
    expect(await mediaFor("13", 0)).toBeNull();
    expect(await mediaFor("11", 11)).toBeNull();
  });

  it("refreshes on demand at most 10 times a minute per member, and never for other ads", async () => {
    const deps = { read: async () => ({ ok: true as const, value: carousel }), image };
    expect(await refreshCreativeNow("31", "member-a", deps)).toEqual({ ok: false, error: "not_found" });
    for (let i = 0; i < 10; i++) expect(await refreshCreativeNow("11", "member-a", deps)).toEqual({ ok: true });
    expect(await refreshCreativeNow("11", "member-a", deps)).toEqual({ ok: false, error: "rate_limited" });
    expect(await refreshCreativeNow("11", "member-b", deps)).toEqual({ ok: true });
  });

  it("remembers a failed video address read for a minute and a found one for five", async () => {
    await db.update(ad).set({ creative: { ...carousel.creative, format: "video", cards: [], videoId: "9001" } }).where(eq(ad.id, "12"));
    let reads = 0;
    let answer: string | null = null;
    const read = async () => (reads++, answer);
    const t = now.getTime();
    expect(await videoUrlFor("12", t, { read })).toBeNull();
    expect(await videoUrlFor("12", t + 59_000, { read })).toBeNull();
    expect(reads).toBe(1);
    answer = "https://video.xx.fbcdn.net/v.mp4";
    expect(await videoUrlFor("12", t + 61_000, { read })).toBe(answer);
    expect(await videoUrlFor("12", t + 61_000 + 299_000, { read })).toBe(answer);
    expect(reads).toBe(2);
    expect(await videoUrlFor("31", t, { read })).toBeNull();
    expect(reads).toBe(2);
  });
});

describe("adGallery", () => {
  it("lists ads with results or leads in the window, newest activity first, with filters", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
    const daysAgo = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    await db.update(ad).set({ status: "paused" }).where(eq(ad.id, "13"));
    await db.insert(adDay).values([
      { adId: "11", day: daysAgo(3), adAccountId: "801", campaignId: "c1", spend: "100", impressions: BigInt(1000), clicks: BigInt(10) },
      { adId: "13", day: daysAgo(1), adAccountId: "801", campaignId: "c2", spend: "50", impressions: BigInt(500), clicks: BigInt(5) },
      { adId: "12", day: daysAgo(60), adAccountId: "801", campaignId: "c1", spend: "70", impressions: BigInt(500), clicks: BigInt(5) },
    ]);
    await db.insert(lead).values([
      { metaLeadId: "G1", source: "native", adAccountId: "801", adId: "11", campaignId: "c1", createdTime: new Date(Date.parse(`${daysAgo(2)}T12:00:00Z`)), qualifiedAt: new Date() },
      { metaLeadId: "G2", source: "native", adAccountId: "801", adId: "11", campaignId: "c1", createdTime: new Date(Date.parse(`${daysAgo(2)}T13:00:00Z`)) },
    ]);
    const account = { id: "801", timeZone: "Europe/Warsaw" };
    const all = await adGallery(account, {}, 1);
    expect(all.total).toBe(2);
    expect(all.ads.map((a) => a.id)).toEqual(["13", "11"]);
    expect(all.ads[1]).toMatchObject({ spend: 100, leads: 2, qualified: 1, cpl: 50 });
    expect((await adGallery(account, { status: "paused" }, 1)).ads.map((a) => a.id)).toEqual(["13"]);
    expect((await adGallery(account, { status: "other" }, 1)).ads.map((a) => a.id)).toEqual(["11"]);
    expect((await adGallery(account, { campaign: "c1" }, 1)).ads.map((a) => a.id)).toEqual(["11"]);
    expect((await adGallery(account, { q: "stale" }, 1)).ads.map((a) => a.id)).toEqual(["13"]);
    expect((await adGallery(account, { q: "%" }, 1)).ads).toEqual([]);
  });
});

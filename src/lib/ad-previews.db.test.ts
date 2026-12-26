import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ad, adAccount, adDay, adMedia, metaConnection } from "@/db/schema";
import type { CreativeRead } from "@/lib/ad-preview";
import { adForTeam, makeSmall, mediaFor, refreshCreativeNow, refreshCreatives, videoUrlFor } from "@/lib/ad-previews";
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
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`);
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

  it("makes a small copy of the main picture once, and again only for another picture", async () => {
    const small = async () => {
      const [row] = await db.select({ small: adMedia.small }).from(adMedia).where(and(eq(adMedia.adId, "11"), eq(adMedia.position, 0)));
      return row.small?.toString() ?? null;
    };
    const day = (n: number) => new Date(now.getTime() + n * 25 * 3_600_000);
    const read = async () => ({ ok: true as const, value: carousel });
    await db.insert(adMedia).values({ adId: "11", position: 0, bytes: Buffer.from("old"), type: "image/png" });
    await makeSmall(undefined, async (bytes) => Buffer.from(`small ${Buffer.from(bytes)}`));
    expect(await small()).toBe("small old");
    expect(await mediaFor("11", 0, true)).toEqual({ bytes: Buffer.from("small old"), type: "image/jpeg" });
    expect((await mediaFor("11", 0))?.bytes).toEqual(Buffer.from("old"));
    // Another picture: the old small copy must not outlive it. This one cannot be made smaller, so it stands for itself.
    await refreshCreatives(day(1), { read, image });
    expect(await mediaFor("11", 0, true)).toEqual({ bytes: PNG, type: "image/png" });
    // The same picture again: neither it nor its copy is written.
    await db.update(adMedia).set({ small: Buffer.from("kept") }).where(eq(adMedia.adId, "11"));
    await refreshCreatives(day(2), { read, image });
    expect(await small()).toBe("kept");
    // Whoever writes another picture, also a release that knows no small copies: the copy goes with the old one.
    await db.execute(sql`insert into ad_media (ad_id, position, bytes, type) values ('11', 0, 'other', 'image/png') on conflict (ad_id, position) do update set bytes = excluded.bytes, type = excluded.type`);
    expect(await small()).toBeNull();
  });

  it("tries a picture again when the server could not make it small", async () => {
    await db.insert(adMedia).values({ adId: "11", position: 0, bytes: PNG, type: "image/png" });
    const kept = async () => (await db.select({ small: adMedia.small }).from(adMedia).where(eq(adMedia.adId, "11")))[0].small;
    await makeSmall(undefined, async () => Promise.reject(Object.assign(new Error("killed"), { tool: "ffmpeg", signal: "SIGKILL" })));
    expect(await kept()).toBeNull();
    await makeSmall(undefined, async () => Buffer.from("small"));
    expect(await kept()).toEqual(Buffer.from("small"));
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

  it("asks nothing while the account or its connection waits, and leaves an account that has to wait alone", async () => {
    const connectionId = randomUUID();
    await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Native" });
    await db.update(adAccount).set({ connectionId }).where(eq(adAccount.id, "801"));
    const later = new Date(now.getTime() + 3_600_000);
    const read: string[] = [];
    const works = { read: async (id: string) => (read.push(id), { ok: true as const, value: carousel }), image };
    const wait = async (account: Date | null, connection: Date | null) => {
      await db.update(adAccount).set({ waitUntil: account }).where(eq(adAccount.id, "801"));
      await db.update(metaConnection).set({ waitUntil: connection });
    };
    await wait(later, null);
    expect(await refreshCreatives(now, works)).toEqual({ due: 0, read: 0 });
    await wait(null, later);
    expect(await refreshCreatives(now, works)).toEqual({ due: 0, read: 0 });
    expect(read).toEqual([]);

    // Two accounts: the one that reached its limit is asked once, the other goes on.
    await wait(null, null);
    await db.update(adAccount).set({ tracked: true }).where(eq(adAccount.id, "802"));
    const asked: string[] = [];
    await refreshCreatives(now, { read: async (id, account) => (asked.push(id), account === "801" ? { ok: false, error: { kind: "rate_limited", until: later } } : { ok: true, value: carousel }), image });
    expect(asked.sort()).toEqual(["11", "21"]);
    const [limited] = await db.select().from(adAccount).where(eq(adAccount.id, "801"));
    expect(limited.waitUntil).toEqual(later);
    expect((await db.select().from(ad).where(eq(ad.id, "11")))[0]).toMatchObject({ creativeFailures: 0, creativeRetryAt: null });
    expect(await refreshCreatives(new Date(now.getTime() + 60_000), works)).toEqual({ due: 0, read: 0 });
    expect(await refreshCreatives(new Date(later.getTime() + 1000), works)).toEqual({ due: 2, read: 2 });
  });

  it("reads an ad that is gone until two days after its last results, then never again, and gives up on one Meta no longer has", async () => {
    await db.delete(ad);
    const day = (adId: string, at: string) => ({ adId, day: at, adAccountId: "801", campaignId: "c1", spend: "1", impressions: BigInt(1), clicks: BigInt(0) });
    const gone = { adAccountId: "801", campaignId: "c1", ownStatus: "deleted" as const, effectiveStatus: "DELETED" };
    await db.insert(ad).values([
      { id: "51", ...gone },
      { id: "52", ...gone },
      { id: "53", ...gone, creativeFailures: 7 },
      { id: "54", ...gone, creativeFailures: 8 },
    ]);
    // Older data was fetched for 51, 53 and 54; 52 ran until yesterday.
    await db.insert(adDay).values([day("51", "2024-06-30"), day("52", "2026-12-15"), day("53", "2024-06-30"), day("54", "2024-06-30")]);
    const reads = async (days: number) => {
      const read: string[] = [];
      await refreshCreatives(new Date(now.getTime() + days * 86_400_000), { read: async (id) => (read.push(id), id === "53" ? { ok: true, value: null } : { ok: true, value: carousel }), image: async () => null });
      return read.sort();
    };
    expect(await reads(0)).toEqual(["51", "52", "53"]);
    expect(await reads(1.1)).toEqual(["52"]);
    expect(await reads(2.2)).toEqual([]);
    expect(await reads(30)).toEqual([]);
  });

  it("does not give an ad up because the login was broken, only when Meta has no such ad", async () => {
    await db.delete(ad);
    await db.insert(ad).values({ id: "55", adAccountId: "801", campaignId: "c1", ownStatus: "active", effectiveStatus: "ACTIVE" });
    await db.insert(adDay).values({ adId: "55", day: "2026-12-15", adAccountId: "801", campaignId: "c1", spend: "1", impressions: BigInt(1), clicks: BigInt(0) });
    const answer = async (hours: number, error: { kind: "auth"; scope: "connection"; code: string } | { kind: "invalid"; code: string } | null) => {
      const { due } = await refreshCreatives(new Date(now.getTime() + hours * 3_600_000), { read: async () => (error ? { ok: false, error } : { ok: true, value: carousel }), image: async () => null });
      return [due, (await db.select().from(ad).where(eq(ad.id, "55")))[0].creativeFailures];
    };
    for (let hours = 0; hours < 100; hours += 7) await answer(hours, { kind: "auth", scope: "connection", code: "meta_190" });
    await db.update(ad).set({ ownStatus: "archived", effectiveStatus: "ARCHIVED" });
    expect(await answer(105, { kind: "auth", scope: "connection", code: "meta_190" })).toEqual([1, 7]);
    // The login is repaired.
    expect(await answer(112, null)).toEqual([1, 0]);

    // Without access to the account Meta says of every ad that it does not know it.
    await db.update(ad).set({ creativeFetchedAt: null, creativeFailures: 7, creativeRetryAt: null });
    await db.update(adAccount).set({ access: "no_access" }).where(eq(adAccount.id, "801"));
    expect(await answer(119, { kind: "invalid", code: "meta_100_33" })).toEqual([0, 7]);
    await db.update(adAccount).set({ access: "ok" }).where(eq(adAccount.id, "801"));
    expect(await answer(119, { kind: "invalid", code: "meta_100_33" })).toEqual([1, 8]);
    expect(await answer(200, null)).toEqual([0, 8]);
  });

  it("reads ads that run or have results before the rest, and archived or deleted ones only with results (feature 022)", async () => {
    await db.delete(ad);
    const day = (adId: string) => ({ adId, day: "2026-12-14", adAccountId: "801", campaignId: "c1", spend: "1", impressions: BigInt(1), clicks: BigInt(0) });
    const old = new Date(now.getTime() - 48 * 3_600_000);
    await db.insert(ad).values([
      ...Array.from({ length: 25 }, (_, i) => ({ id: `1${i}`, adAccountId: "801", campaignId: "c1", ownStatus: "paused" as const, effectiveStatus: "PAUSED" })),
      { id: "91", adAccountId: "801", campaignId: "c1", ownStatus: "active", effectiveStatus: "ACTIVE" },
      { id: "92", adAccountId: "801", campaignId: "c1", ownStatus: "archived", effectiveStatus: "ARCHIVED", creativeFetchedAt: old },
      { id: "93", adAccountId: "801", campaignId: "c1", ownStatus: "archived", effectiveStatus: "ARCHIVED" },
      { id: "94", adAccountId: "801", campaignId: "c1", ownStatus: "deleted", effectiveStatus: "DELETED" },
    ]);
    await db.insert(adDay).values(day("92"));
    const read: string[] = [];
    const deps = { read: async (id: string) => (read.push(id), { ok: true as const, value: carousel }), image: async () => null };
    await refreshCreatives(now, deps);
    expect(read.slice(0, 2)).toEqual(["91", "92"]);
    await refreshCreatives(now, deps);
    expect(read).toHaveLength(27);
    expect(read).not.toContain("93");
    expect(read).not.toContain("94");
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
    expect(await mediaFor("31", 0, true)).toBeNull();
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


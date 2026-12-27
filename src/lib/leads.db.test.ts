import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn } from "@/test/signed-in";
import { ad, adAccount, adDay, appSetting, campaign, lead, leadEvent, metaConnection, user } from "@/db/schema";
import { type AdSource, resolveAds } from "@/lib/ad-creatives";
import { applyListing } from "@/lib/ad-accounts";
import type { AdAccountInfo, AdInfo, Outcome } from "@/lib/ads-types";
import { saveNativeConnection } from "@/lib/connections";
import { db } from "@/lib/db";
import { addNote, eraseLead, exportLeadRows, leadDetail, listLeads, logContact, newLeadCount, parseLeadFilters, setFollowUp, updateLead } from "@/lib/leads";
import { checkZernioLeadPages, importZernioLead, pollNativeLeads, pollZernioLeads, storeLead } from "@/lib/leads-import";
import { readCursor, rewindLeadCursors } from "@/lib/lead-cursors";
import type { GraphLead, PageToken } from "@/lib/meta-graph";
import { encryptSecret } from "@/lib/secrets";
import { createMember, type Tx } from "@/lib/team";
import type { ZernioLead } from "@/lib/zernio";
import { applyZernioEvent } from "@/lib/zernio-events";

// These tests own the lead, ad and Meta tables of the local database; stop the compose worker first (it polls leads).
let memberId: string;
let otherId: string;
let goneId: string;
const tag = randomBytes(4).toString("hex");
const digits = () => String(Math.floor(1e11 + Math.random() * 8e11));
const OURS = "500100";
const FOREIGN = "900900";
const account = (id: string): AdAccountInfo => ({ id, name: `Account ${id}`, status: 1, disableReason: 0, currency: "PLN", timeZone: "Europe/Warsaw", amountSpentMinor: null, spendCapMinor: null });
const tx = <T>(work: (t: Tx) => Promise<T>) => db.transaction(work);

const zLead = (extra: Partial<ZernioLead> = {}): ZernioLead => ({
  platform: "meta",
  publisherPlatform: "facebook",
  leadgenId: digits(),
  formId: "3001",
  formName: "Form",
  accountId: "zacc_page",
  adId: null,
  adsetId: null,
  campaignId: null,
  isOrganic: false,
  createdTime: new Date(Date.now() - 60_000).toISOString(),
  fieldData: [
    { name: "full_name", values: ["Anna Secret"] },
    { name: "email", values: ["anna.secret@example.com"] },
    { name: "phone_number", values: ["+48600999111"] },
    { name: "budget", values: ["secret answer"] },
  ],
  contentNotRetained: false,
  ...extra,
});

const source = (read: AdSource["read"], connectionId: string | null = null): AdSource => ({ connectionId, read });
const adInfo = (id: string, adAccountId: string): AdInfo => ({
  id,
  adAccountId,
  name: "Ad",
  adsetId: "61",
  adsetName: "Set",
  campaignId: "71",
  campaignName: "Camp",
  creativeId: "81",
  thumbnailUrl: "https://scontent.fbcdn.net/t.jpg",
});

async function clean() {
  await db.execute(
    sql`delete from lead_event; delete from lead; delete from ad_day; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`,
  );
  await db.delete(appSetting).where(sql`${appSetting.name} in ('zernio', 'leads_cursor_zernio', 'leads_cursor_native')`);
}

/** A Zernio connection that reaches our ad account (OURS). */
async function setUp() {
  const id = randomUUID();
  await db.insert(metaConnection).values({ id, kind: "zernio", label: "Zernio", zernioAccountId: "zacc_ours", accountsListedAt: new Date() });
  await db.transaction((t) => applyListing(t, id, [account(OURS)]));
  return id;
}

/** A stored lead to work with (organic, through our Zernio account). */
async function newLead(extra: Partial<ZernioLead> = {}) {
  const raw = zLead({ isOrganic: true, accountId: "zacc_ours", ...extra });
  await tx((t) => importZernioLead(t, raw));
  const [row] = await db.select().from(lead).where(eq(lead.metaLeadId, raw.leadgenId));
  return row;
}

beforeAll(async () => {
  await clean();
  const a = await createMember(`leads.${tag}@db-test.example`, "Lead Tester", "db-test-password-1234");
  const b = await createMember(`leads2.${tag}@db-test.example`, "Other Tester", "db-test-password-1234");
  const c = await createMember(`leads3.${tag}@db-test.example`, "Gone Tester", "db-test-password-1234");
  if (!a.ok || !b.ok || !c.ok) throw new Error("member");
  memberId = a.userId;
  otherId = b.userId;
  goneId = c.userId;
  await db.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, goneId));
});

beforeEach(async () => {
  await clean();
  await setUp();
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

const spent = (adId: string, now: Date) => ({ adId, day: now.toISOString().slice(0, 10), adAccountId: OURS, campaignId: "71", spend: "10", impressions: BigInt(1), clicks: BigInt(1) });

describe("import", () => {
  it("stores a lead once across sources and fills content a first report lacked", async () => {
    const id = digits();
    await tx((t) => importZernioLead(t, zLead({ leadgenId: id, isOrganic: true, accountId: "zacc_ours", contentNotRetained: true, fieldData: null })));
    const [connection] = await db.select().from(metaConnection);
    const native = await tx((t) =>
      storeLead(t, {
        metaLeadId: id,
        source: "native",
        connectionId: connection.id,
        pageId: "4001",
        formId: "3001",
        formName: "Form",
        adId: null,
        adsetId: null,
        campaignId: null,
        organic: true,
        platform: "instagram",
        createdTime: new Date(),
        content: { fullName: "Jan", email: "jan@example.com", phone: null, answers: [{ key: "q", question: "q", answer: "a" }] },
        consents: null,
      }),
    );
    expect(native).toBe("updated");
    const rows = await db.select().from(lead).where(eq(lead.metaLeadId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "zernio", fullName: "Jan", email: "jan@example.com", contentMissing: false, platform: "facebook", pageId: "4001" });
    expect(await db.select().from(leadEvent).where(eq(leadEvent.leadId, rows[0].id))).toHaveLength(1);
  });

  it("drops leads of a foreign ad account, foreign organic leads and other networks (FR-002)", async () => {
    const foreignAd = digits();
    await db.insert(ad).values({ id: foreignAd, adAccountId: FOREIGN, fetchedAt: new Date() });
    expect(await tx((t) => importZernioLead(t, zLead({ adId: foreignAd })))).toBe("dropped");
    expect(await tx((t) => importZernioLead(t, zLead({ isOrganic: true, accountId: "zacc_someone_else" })))).toBe("dropped");
    expect(await tx((t) => importZernioLead(t, zLead({ platform: "google", isOrganic: true, accountId: "zacc_ours" })))).toBe("dropped");
    expect(await tx((t) => importZernioLead(t, zLead({ isOrganic: true, accountId: "zacc_ours" })))).toBe("stored");
    expect(await db.select().from(lead)).toHaveLength(1);
  });

  it("links a lead through its campaign, queues an unknown ad and settles it when the worker reads the ad", async () => {
    await db.insert(campaign).values({ id: "7001", adAccountId: OURS, name: "Known" });
    const viaCampaign = zLead({ adId: digits(), campaignId: "7001" });
    await tx((t) => importZernioLead(t, viaCampaign));
    expect((await db.select().from(lead).where(eq(lead.metaLeadId, viaCampaign.leadgenId)))[0].adAccountId).toBe(OURS);

    const oursAd = digits();
    const theirsAd = digits();
    const mine = zLead({ adId: oursAd });
    const theirs = zLead({ adId: theirsAd });
    await tx((t) => importZernioLead(t, mine));
    await tx((t) => importZernioLead(t, theirs));
    expect((await db.select().from(lead).where(eq(lead.metaLeadId, mine.leadgenId)))[0].adAccountId).toBeNull();

    const reader = async (id: string): Promise<Outcome<AdInfo | null>> => ({ ok: true, value: adInfo(id, id === theirsAd ? FOREIGN : OURS) });
    const image = { bytes: Buffer.from([0xff, 0xd8, 0xff]), type: "image/jpeg" as const };
    const tick = await resolveAds(new Date(), { sources: [source(reader)], thumbnail: async () => image });
    expect(tick).toEqual({ ads: 3, thumbnails: 2 });
    expect((await db.select().from(lead).where(eq(lead.metaLeadId, mine.leadgenId)))[0]).toMatchObject({ adAccountId: OURS, adsetId: "61" });
    expect(await db.select().from(lead).where(eq(lead.metaLeadId, theirs.leadgenId))).toHaveLength(0);
    const [stored] = await db.select().from(ad).where(eq(ad.id, oursAd));
    expect(stored).toMatchObject({ name: "Ad", adsetName: "Set", thumbnailType: "image/jpeg" });
    expect(stored.thumbnail).toEqual(image.bytes);
    // The foreign ad is remembered: its next lead is dropped at once.
    expect(await tx((t) => importZernioLead(t, zLead({ adId: theirsAd })))).toBe("dropped");
  });

  it("an ad Postgres refuses waits like one that cannot be read, and does not hold up the next", async () => {
    const [bad, nul, good] = [digits(), digits(), digits()];
    for (const adId of [bad, nul, good]) await tx((t) => importZernioLead(t, zLead({ adId })));
    const reader = async (id: string): Promise<Outcome<AdInfo | null>> => ({ ok: true, value: { ...adInfo(id, OURS), ...(id === nul && { thumbnailUrl: "https://x/\0a" }), ...(id === bad && { adsetId: "6\0" }) } });
    await resolveAds(new Date(), { sources: [source(reader)], thumbnail: async () => null });
    const row = async (id: string) => (await db.select().from(ad).where(eq(ad.id, id)))[0];
    expect(await row(bad)).toMatchObject({ failures: 1, fetchedAt: null });
    expect((await row(nul)).thumbnailUrl).toBe("https://x/a");
    expect((await row(good)).fetchedAt).not.toBeNull();
  });

  it("reads unknown ads with a lead first, then those with results, and never ones that are only listed (feature 022)", async () => {
    await db.delete(ad);
    const [listed, withDay, withLead] = [digits(), digits(), digits()];
    const long = new Date(Date.now() - 3_600_000);
    await db.insert(ad).values([listed, withDay].map((id) => ({ id, adAccountId: OURS, campaignId: "51", updatedAt: long })));
    await db.insert(adDay).values({ adId: withDay, day: "2026-12-10", adAccountId: OURS, campaignId: "51", spend: "1", impressions: BigInt(1), clicks: BigInt(0) });
    await tx((t) => importZernioLead(t, zLead({ adId: withLead })));
    const read: string[] = [];
    await resolveAds(new Date(), { sources: [source(async (id) => (read.push(id), { ok: true, value: adInfo(id, OURS) }))], thumbnail: async () => null });
    expect(read).toEqual([withLead, withDay]);
    await db.delete(adDay);
  });

  it("backs off an ad no source can read", async () => {
    const adId = digits();
    await tx((t) => importZernioLead(t, zLead({ adId })));
    await resolveAds(new Date(), { sources: [source(async () => ({ ok: true, value: null }))], thumbnail: async () => null });
    const [row] = await db.select().from(ad).where(eq(ad.id, adId));
    expect(row.failures).toBe(1);
    expect(row.retryAt && row.retryAt > new Date()).toBe(true);
    expect(await db.select().from(lead)).toHaveLength(1);
  });

  it("asks a source that gives no answer once in a tick, begins nothing after the deadline and stops with the job", async () => {
    const ids = [digits(), digits(), digits()];
    for (const adId of ids) await tx((t) => importZernioLead(t, zLead({ adId })));
    const asked = { silent: 0, works: 0 };
    const silent = source(async () => (asked.silent++, { ok: false, error: { kind: "transient", code: "timeout" } }));
    const works = source(async (id) => (asked.works++, { ok: true, value: adInfo(id, OURS) }));
    expect(await resolveAds(new Date(), { sources: [silent, works], thumbnail: async () => null, deadline: Date.now() - 1 })).toEqual({ ads: 0, thumbnails: 0 });
    await expect(resolveAds(new Date(), { sources: [silent, works], thumbnail: async () => null, signal: AbortSignal.abort(new Error("stopped")) })).rejects.toThrow("stopped");
    expect(asked).toEqual({ silent: 0, works: 0 });
    expect(await resolveAds(new Date(), { sources: [silent, works], thumbnail: async () => null })).toMatchObject({ ads: 3 });
    expect(asked).toEqual({ silent: 1, works: 3 });
  });

  it("blames no ad for a source it was not asked about", async () => {
    const ids = [digits(), digits(), digits()];
    for (const adId of ids) await tx((t) => importZernioLead(t, zLead({ adId })));
    const silent = source(async () => ({ ok: false, error: { kind: "transient", code: "timeout" } }));
    const knowsNone = source(async () => ({ ok: true, value: null }));
    const failures = async () => (await db.select().from(ad).where(inArray(ad.id, ids))).map((r) => r.failures).sort();
    await resolveAds(new Date(), { sources: [silent, knowsNone], thumbnail: async () => null });
    // The one that got no answer in time waits; the others were never asked about there: no failure, and all are left alone for 5 minutes.
    expect(await failures()).toEqual([0, 0, 1]);
    const knows = [source(async (id) => ({ ok: true, value: adInfo(id, OURS) }))];
    expect(await resolveAds(new Date(Date.now() + 60_000), { sources: knows, thumbnail: async () => null })).toMatchObject({ ads: 0 });
    expect(await resolveAds(new Date(Date.now() + 301_000), { sources: knows, thumbnail: async () => null })).toMatchObject({ ads: 3 });

    // The native connection waits for its limits, and Zernio does not know the ad.
    const late = digits();
    await tx((t) => importZernioLead(t, zLead({ adId: late })));
    await db.insert(metaConnection).values({ id: randomUUID(), kind: "native", label: "Native", waitUntil: new Date(Date.now() + 3_600_000) });
    await db.insert(appSetting).values({ name: "zernio", value: JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" }) });
    const fetched = vi.fn(async () => new Response(JSON.stringify({ error: "not found" }), { status: 404 }));
    vi.stubGlobal("fetch", fetched);
    await resolveAds(new Date(), { thumbnail: async () => null });
    vi.unstubAllGlobals();
    expect(fetched).toHaveBeenCalledOnce();
    const [waits] = await db.select().from(ad).where(eq(ad.id, late));
    expect(waits.failures).toBe(0);
    expect(waits.retryAt?.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
  });

  it("waits as long as a source says: the ad's account when it is known, else the connection, and asks nothing meanwhile", async () => {
    await db.delete(ad);
    const [connection] = await db.select().from(metaConnection);
    const until = new Date(Date.now() + 3_600_000);
    let asked = 0;
    const limited = source(async () => (asked++, { ok: false, error: { kind: "rate_limited", until } }), connection.id);
    const waits = async () => [(await db.select().from(adAccount).where(eq(adAccount.id, OURS)))[0].waitUntil, (await db.select().from(metaConnection).where(eq(metaConnection.id, connection.id)))[0].waitUntil];

    const [listed, other] = [digits(), digits()];
    await db.insert(ad).values([listed, other].map((id) => ({ id, adAccountId: OURS, campaignId: "51" })));
    await db.insert(adDay).values([listed, other].map((adId) => ({ adId, day: "2026-12-10", adAccountId: OURS, campaignId: "51", spend: "1", impressions: BigInt(1), clicks: BigInt(0) })));
    await resolveAds(new Date(), { sources: [limited], thumbnail: async () => null });
    expect(asked).toBe(1);
    expect(await waits()).toEqual([until, null]);
    await resolveAds(new Date(), { sources: [limited], thumbnail: async () => null });
    expect(asked).toBe(1);

    await tx((t) => importZernioLead(t, zLead({ adId: digits() })));
    await resolveAds(new Date(), { sources: [limited], thumbnail: async () => null });
    expect(asked).toBe(2);
    expect(await waits()).toEqual([until, until]);
    // The connection is asked nothing now: an ad that waits for it alone is not counted as failed.
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const late = digits();
    await tx((t) => importZernioLead(t, zLead({ adId: late })));
    await resolveAds(new Date(), { thumbnail: async () => null });
    vi.unstubAllGlobals();
    expect(fetched).not.toHaveBeenCalled();
    expect((await db.select().from(ad).where(eq(ad.id, late)))[0].failures).toBe(0);
    await db.delete(adDay);
  });

  it("imports lead.received from the webhook; a truncated one makes the next tick poll", async () => {
    const raw = zLead({ isOrganic: true, accountId: "zacc_ours" });
    await tx((t) => applyZernioEvent(t, { id: "evt_1", type: "lead.received", createdAt: new Date().toISOString(), data: { object: raw } }));
    expect(await db.select().from(lead).where(eq(lead.metaLeadId, raw.leadgenId))).toHaveLength(1);
    await db.insert(appSetting).values({ name: "leads_cursor_zernio", value: JSON.stringify({ v: 2, since: 100, polledAt: Date.now() }) });
    await tx((t) => applyZernioEvent(t, { id: "evt_2", type: "lead.received", data: { object: { id: "l1", type: "lead", accountId: "zacc_ours", formId: null } } }));
    const [cursor] = await db.select().from(appSetting).where(eq(appSetting.name, "leads_cursor_zernio"));
    expect(JSON.parse(cursor.value)).toEqual({ v: 2, since: 100, polledAt: 0 });
  });

  it("reads the last 90 days again when a new ad account appears, and after an older cursor", async () => {
    const value = JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" });
    await db.insert(appSetting).values({ name: "zernio", value });
    const now = new Date();
    const back = Math.floor(now.getTime() / 1000) - 90 * 86_400;
    const sinces: number[] = [];
    const api = {
      listLeads: async (_key: string, { since }: { since: number }) => {
        sinces.push(since);
        return { ok: true as const, value: { leads: [] } };
      },
    };
    // A cursor from before 90-day backfills (no version) counts as none: the next poll reaches 90 days back.
    await db.insert(appSetting).values({ name: "leads_cursor_zernio", value: JSON.stringify({ since: Math.floor(now.getTime() / 1000) - 60, polledAt: now.getTime() }) });
    expect(await pollZernioLeads(now, api)).toBe(0);
    expect(sinces[0]).toBe(back - 60);

    // The cursor moved on; a listing with an ad account we did not have rewinds it and makes the next tick poll.
    await db.update(appSetting).set({ value: JSON.stringify({ v: 2, since: Math.floor(now.getTime() / 1000), polledAt: now.getTime() }) }).where(eq(appSetting.name, "leads_cursor_zernio"));
    await db.insert(appSetting).values({ name: "leads_cursor_native", value: JSON.stringify({ v: 2, polledAt: now.getTime(), forms: { "501": Math.floor(now.getTime() / 1000) } }) });
    const [{ id: connection }] = await db.select({ id: metaConnection.id }).from(metaConnection).where(eq(metaConnection.zernioAccountId, "zacc_ours"));
    const NEW = "500999";
    await db.transaction((t) => applyListing(t, connection, [account(OURS), account(NEW)]));
    const cursor = async (name: "leads_cursor_zernio" | "leads_cursor_native") => JSON.parse((await db.select().from(appSetting).where(eq(appSetting.name, name)))[0].value);
    expect((await cursor("leads_cursor_zernio")).since).toBeLessThanOrEqual(back + 5);
    expect((await cursor("leads_cursor_zernio")).polledAt).toBe(0);
    expect((await cursor("leads_cursor_native")).forms["501"]).toBeLessThanOrEqual(back + 5);
    // Zernio's forms are read as new ones: also live before the oldest lead it stored.
    expect((await cursor("leads_cursor_zernio")).forms).toEqual({});

    // Listing the same ad accounts again leaves the cursor alone.
    await db.update(appSetting).set({ value: JSON.stringify({ v: 2, since: 5_000_000_000, polledAt: 1 }) }).where(eq(appSetting.name, "leads_cursor_zernio"));
    await db.transaction((t) => applyListing(t, connection, [account(OURS), account(NEW)]));
    expect(await cursor("leads_cursor_zernio")).toEqual({ v: 2, since: 5_000_000_000, polledAt: 1 });
  });

  it("polls Zernio every 5 minutes from the newest lead seen, with a minute of overlap", async () => {
    const value = JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" });
    await db.insert(appSetting).values({ name: "zernio", value });
    const sinces: number[] = [];
    const created = new Date(Date.now() - 120_000);
    const api = {
      listLeads: async (_key: string, { since }: { since: number }) => {
        sinces.push(since);
        return { ok: true as const, value: { leads: [zLead({ isOrganic: true, accountId: "zacc_ours", createdTime: created.toISOString() })] } };
      },
    };
    const now = new Date();
    expect(await pollZernioLeads(now, api)).toBe(1);
    expect(await pollZernioLeads(new Date(now.getTime() + 60_000), api)).toBeNull();
    expect(await pollZernioLeads(new Date(now.getTime() + 5 * 60_000), api)).toBe(1);
    expect(sinces[1]).toBe(Math.floor(created.getTime() / 1000) - 60);
    expect(await db.select().from(lead)).toHaveLength(2);
  });

  describe("a poll", () => {
    const now = new Date();
    const at = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
    const ours = (createdTime: string, over = {}) => zLead({ isOrganic: true, accountId: "zacc_ours", createdTime, ...over });
    const cursor = async () => JSON.parse((await db.select().from(appSetting).where(eq(appSetting.name, "leads_cursor_zernio")))[0].value);
    beforeEach(async () => {
      await db.delete(lead);
      await db.insert(appSetting).values({ name: "zernio", value: JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" }) });
    });

    it("stores a lead with an impossible time as created now, and is not held up by one Postgres refuses", async () => {
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      const leads = [ours("0000-01-01T00:00:00Z"), ours("-200000-01-01T00:00:00Z"), ours("1969-01-01T00:00:00Z"), ours(at(1), { accountId: "zacc\0" }), ours(at(2))];
      expect(await pollZernioLeads(now, { listLeads: async () => ({ ok: true, value: { leads } }) })).toBe(5);
      const rows = await db.select().from(lead);
      expect(rows).toHaveLength(4);
      expect(rows.filter((r) => r.createdTime.getTime() === now.getTime())).toHaveLength(3);
      expect((await cursor()).polledAt).toBe(now.getTime());
      quiet.mockRestore();
    });

    it("gets every lead of a window that holds more than one read gives, and moves on", async () => {
      const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
      const all = Array.from({ length: 40 }, (_, i) => ours(at(i * 2)));
      const GIVES = 12;
      const api = {
        listLeads: async (_key: string, { since, until = Infinity }: { since: number; until?: number }) => {
          const leads = all.filter((l) => Date.parse(l.createdTime!) / 1000 >= since && Math.floor(Date.parse(l.createdTime!) / 1000) <= until);
          return { ok: true as const, value: leads.length > GIVES ? { leads: leads.slice(0, GIVES), more: true } : { leads } };
        },
      };
      let polls = 0;
      let state: { since: number; until: Record<string, number> };
      do {
        await pollZernioLeads(new Date(now.getTime() + polls++ * 5 * 60_000), api);
        state = await cursor();
      } while (polls < 40 && (state.until.all || (await db.select().from(lead)).length < all.length));
      expect(await db.select().from(lead)).toHaveLength(all.length);
      expect(polls).toBeLessThan(20);
      quiet.mockRestore();
    });

    it("waits as long as a rate limit says", async () => {
      const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
      const until = new Date(now.getTime() + 3_600_000);
      const listLeads = vi.fn(async () => ({ ok: false as const, error: { kind: "rate_limited" as const, until } }));
      await pollZernioLeads(now, { listLeads });
      expect(await pollZernioLeads(new Date(until.getTime() - 60_000), { listLeads })).toBeNull();
      expect(await pollZernioLeads(until, { listLeads })).toBe(0);
      expect(listLeads).toHaveBeenCalledTimes(2);
      quiet.mockRestore();
    });
  });

  it("checks the Pages a Zernio login's lead ads use and reads their forms, live before the oldest stored lead", async () => {
    const value = JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" });
    await db.insert(appSetting).values({ name: "zernio", value });
    const now = new Date();
    const unix = (d: Date) => Math.floor(d.getTime() / 1000);
    await db.insert(appSetting).values({ name: "leads_cursor_zernio", value: JSON.stringify({ v: 2, since: unix(now), polledAt: now.getTime() }) });
    await db.update(adAccount).set({ tracked: true }).where(eq(adAccount.id, OURS));
    await db.insert(campaign).values({ id: "71", adAccountId: OURS, name: "Zima", objective: "OUTCOME_LEADS" });
    // A lead ad on a Page the login was granted (4001) and one on a Page it was not (4009); a traffic ad is not asked about.
    const creative = (pageId: string, leadFormId: string | null) => ({ format: "image", pageId, leadFormId });
    await db.insert(ad).values([
      { id: "8101", adAccountId: OURS, campaignId: "71", creative: creative("4001", "3001") as never },
      { id: "8102", adAccountId: OURS, campaignId: "71", creative: creative("4009", null) as never },
      { id: "8103", adAccountId: OURS, campaignId: null, creative: creative("4777", null) as never },
    ]);
    // Its form is in use, so what came after the newest lead Zernio stored is asked for as well.
    await db.insert(adDay).values(spent("8101", now));
    const stored = zLead({ isOrganic: true, accountId: "zacc_ours", formId: "3001", createdTime: new Date(now.getTime() - 2 * 86_400_000).toISOString() });
    const older = zLead({ isOrganic: true, accountId: "zacc_ours", formId: "3001", createdTime: new Date(now.getTime() - 30 * 86_400_000).toISOString() });
    // What Zernio did not store: its webhook missed it.
    const missed: (typeof stored)[] = [];
    const windows: { since: number; until?: number }[] = [];
    const api = {
      adIdentities: async () => ({ ok: true as const, value: [{ id: "4001", name: "Our Page", instagram: null }] }),
      pageLeadForms: async (_key: string, accountId: string, pageId: string): Promise<Outcome<{ id: string; name: string }[]>> => {
        expect(accountId).toBe("zacc_ours");
        return pageId === "4001" ? { ok: true, value: [{ id: "3001", name: "Form" }] } : { ok: false, error: { kind: "invalid", code: "zernio_invalid_field_value_pageid" } };
      },
      formLeads: async (_key: string, _account: string, pageId: string, formId: string, window: { since: number; until?: number }) => {
        expect([pageId, formId]).toEqual(["4001", "3001"]);
        windows.push(window);
        // Zernio stored the newer lead; the time before it holds nothing stored, so it is read live.
        return { ok: true as const, value: window.until ? { leads: [older], live: true } : window.since > unix(new Date(stored.createdTime!)) ? { leads: missed, live: true } : { leads: [stored], live: false } };
      },
    };
    expect(await checkZernioLeadPages(now, api)).toBe(2);
    expect(windows).toEqual([{ since: unix(now) - 90 * 86_400 - 60 }, { since: unix(now) - 90 * 86_400 - 60, until: unix(new Date(stored.createdTime!)) - 1 }, { since: unix(new Date(stored.createdTime!)) + 1 }]);
    const rows = await db.select().from(lead).where(eq(lead.formId, "3001"));
    expect(rows.map((r) => r.pageId)).toEqual(["4001", "4001"]);
    const [connection] = await db.select().from(metaConnection).where(eq(metaConnection.zernioAccountId, "zacc_ours"));
    expect([...(connection.leadPages ?? [])].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "4001", name: "Our Page", readable: true, campaign: "Zima" },
      { id: "4009", name: "", readable: false, campaign: "Zima" },
    ]);

    // Every 15 minutes; then the form is read from its newest lead on, in one window.
    expect(await checkZernioLeadPages(new Date(now.getTime() + 60_000), api)).toBeNull();
    windows.length = 0;
    expect(await checkZernioLeadPages(new Date(now.getTime() + 15 * 60_000), api)).toBe(1);
    expect(windows).toEqual([{ since: unix(new Date(stored.createdTime!)) - 60 }, { since: unix(new Date(stored.createdTime!)) + 1 }]);
    // The lead poll keeps the form cursors.
    await pollZernioLeads(new Date(now.getTime() + 20 * 60_000), { listLeads: async () => ({ ok: true, value: { leads: [] } }) });
    const cursor = JSON.parse((await db.select().from(appSetting).where(eq(appSetting.name, "leads_cursor_zernio")))[0].value);
    expect(cursor.forms).toEqual({ "3001": unix(new Date(stored.createdTime!)) });
    // Read whole at the last check; a cut or failed read does not count as one.
    const last = now.getTime() + 15 * 60_000;
    expect(cursor.readAt).toEqual({ "3001": last });
    const later = (n: number) => new Date(last + n * 15 * 60_000);
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    await checkZernioLeadPages(later(1), { ...api, formLeads: async () => ({ ok: true as const, value: { leads: [], live: false, more: true } }) });
    await checkZernioLeadPages(later(2), api);
    await checkZernioLeadPages(later(3), { ...api, formLeads: async () => ({ ok: false as const, error: { kind: "transient" as const, code: "zernio_500" } }) });
    quiet.mockRestore();
    expect((await readCursor("leads_cursor_zernio"))?.readAt).toEqual({ "3001": last });
    // A lead Zernio's webhook missed is read live, after the newest one it stored.
    missed.push(zLead({ isOrganic: true, accountId: "zacc_ours", formId: "3001", createdTime: new Date(now.getTime() - 86_400_000).toISOString() }));
    await checkZernioLeadPages(later(4), api);
    await checkZernioLeadPages(later(5), api);
    expect(await db.select().from(lead).where(eq(lead.metaLeadId, missed[0].leadgenId))).toHaveLength(1);
  });

  describe("the forms' own reads", () => {
    const now = new Date();
    const unix = (d: Date) => Math.floor(d.getTime() / 1000);
    const at = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
    const minutes = (n: number) => new Date(now.getTime() + n * 60_000);
    const cursor = async () => (await readCursor("leads_cursor_zernio"))!;
    const formOf = (formId: string, createdTime: string) => zLead({ isOrganic: true, accountId: "zacc_ours", formId, createdTime });
    type Window = { since: number; until?: number };
    const api = (forms: () => string[], leads: (form: string, window: Window) => { leads: ReturnType<typeof formOf>[]; live: boolean; skipped?: number }) => ({
      adIdentities: async () => ({ ok: true as const, value: [] }),
      pageLeadForms: async () => ({ ok: true as const, value: forms().map((id) => ({ id, name: id })) }),
      formLeads: vi.fn(async (_key: string, _account: string, _page: string, form: string, window: Window) => ({ ok: true as const, value: leads(form, window) })),
    });
    const asked = (of: ReturnType<typeof api>) => of.formLeads.mock.calls.map((c) => c[3]);

    // One ad, which spent today, opens form 3001 of Page 4001.
    beforeEach(async () => {
      await db.insert(appSetting).values([
        { name: "zernio", value: JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" }) },
        { name: "leads_cursor_zernio", value: JSON.stringify({ v: 2, since: unix(now), polledAt: now.getTime() }) },
      ]);
      await db.update(adAccount).set({ tracked: true }).where(eq(adAccount.id, OURS));
      await db.insert(ad).values({ id: "8101", adAccountId: OURS, creative: { format: "image", pageId: "4001", leadFormId: "3001" } as never });
      await db.insert(adDay).values(spent("8101", now));
    });

    it("a form Meta no longer lists was read up to its end only when that was lately", async () => {
      let forms = ["3001", "3002"];
      const pages = api(() => forms, () => ({ leads: [], live: true }));
      await checkZernioLeadPages(now, pages);
      forms = ["3002"];
      await checkZernioLeadPages(minutes(15), pages);
      expect((await cursor()).ended).toEqual({ "3001": minutes(15).getTime() });
      // Read whole too long ago; and an empty list says nothing of any form.
      forms = ["3003"];
      await checkZernioLeadPages(minutes(200), pages);
      expect((await cursor()).ended).toEqual({ "3001": minutes(15).getTime() });
      forms = [];
      await checkZernioLeadPages(minutes(215), pages);
      expect((await cursor()).ended).toEqual({ "3001": minutes(15).getTime() });
      // A rewind keeps it: the form cannot be read again.
      await db.transaction((t) => rewindLeadCursors(t, minutes(216)));
      expect((await cursor()).ended).toEqual({ "3001": minutes(15).getTime() });
      forms = ["3001"];
      await checkZernioLeadPages(minutes(230), pages);
      expect((await cursor()).ended).toEqual({});
    });

    it("a rewind made while a poll was reading stays", async () => {
      const back = unix(now) - 80 * 86_400;
      const pages = api(() => ["3001"], () => ({ leads: [], live: true }));
      pages.formLeads.mockImplementationOnce(async () => {
        await db.transaction((t) => rewindLeadCursors(t, now));
        return { ok: true as const, value: { leads: [formOf("3001", at(1))], live: true } };
      });
      await checkZernioLeadPages(now, pages);
      expect(await cursor()).toMatchObject({ polledAt: 0, pagesAt: 0, forms: {} });
      expect((await cursor()).since).toBeLessThan(back);
      await pollZernioLeads(now, {
        listLeads: async () => {
          await db.transaction((t) => rewindLeadCursors(t, minutes(1)));
          return { ok: true as const, value: { leads: [formOf("3001", at(1))] } };
        },
      });
      expect(await cursor()).toMatchObject({ polledAt: 0 });
      expect((await cursor()).since).toBeLessThan(back);
    });

    it("a rewind made during the very first poll stays as well", async () => {
      await db.delete(appSetting).where(eq(appSetting.name, "leads_cursor_zernio"));
      await pollZernioLeads(now, {
        listLeads: async () => {
          await db.transaction((t) => rewindLeadCursors(t, now));
          return { ok: true as const, value: { leads: [formOf("3001", at(1))] } };
        },
      });
      expect(await cursor()).toMatchObject({ polledAt: 0 });
      expect((await cursor()).since).toBeLessThan(unix(now) - 80 * 86_400);
    });

    it("an answer that names no leads and does not say it is live is no whole read", async () => {
      await checkZernioLeadPages(now, api(() => ["3001"], () => ({ leads: [], live: false })));
      expect((await cursor()).readAt).toEqual({});
    });

    it("listing takes half the time at most, and goes on with the Pages it did not get to", async () => {
      await db.insert(ad).values(["4002", "4003"].map((pageId, i) => ({ id: `811${i}`, adAccountId: OURS, creative: { format: "image", pageId, leadFormId: `400${i}` } as never })));
      const clock = vi.spyOn(Date, "now");
      let slow = 0;
      clock.mockImplementation(() => now.getTime() + slow);
      const listed: string[] = [];
      const pages = {
        ...api(() => [], () => ({ leads: [], live: true })),
        pageLeadForms: async (_key: string, _account: string, page: string) => {
          listed.push(page);
          slow += 60_000;
          return { ok: true as const, value: [{ id: `9${page}`, name: "Form" }] };
        },
      };
      await checkZernioLeadPages(now, pages);
      expect(listed).toHaveLength(2);
      // The forms of those are read in what is left.
      expect(pages.formLeads).toHaveBeenCalled();
      slow = 0;
      await checkZernioLeadPages(minutes(1), pages);
      expect(new Set(listed.slice(0, 3)).size).toBe(3);
      // Every Page was listed within the interval, in two ticks: the round is over.
      expect(await checkZernioLeadPages(minutes(2), pages)).toBeNull();
      clock.mockRestore();
    });

    it("waits as long as a rate limit says, also when the time was up", async () => {
      const clock = vi.spyOn(Date, "now");
      let slow = 0;
      clock.mockImplementation(() => now.getTime() + slow);
      await db.insert(ad).values({ id: "8110", adAccountId: OURS, creative: { format: "image", pageId: "4002", leadFormId: "4000" } as never });
      const pages = api(() => ["3001"], () => ({ leads: [], live: true }));
      const until = minutes(60);
      await checkZernioLeadPages(now, {
        ...pages,
        pageLeadForms: async () => ((slow += 80_000), { ok: true as const, value: [{ id: "3001", name: "Form" }] }),
        formLeads: async () => ({ ok: false as const, error: { kind: "rate_limited" as const, until } }),
      });
      slow = 0;
      expect(await checkZernioLeadPages(minutes(5), pages)).toBeNull();
      clock.mockRestore();
    });

    it("a native tick that ran out of time goes on with the forms it did not get to, also those not in use", async () => {
      await db.delete(metaConnection);
      const saved = await saveNativeConnection({ appId: "1234567890", appSecret: "a".repeat(32), token: `EAAB${randomBytes(16).toString("hex")}` }, await signedIn(memberId), {
        debug: async () => ({ ok: true as const, value: { appId: "1234567890", valid: true, scopes: ["ads_read"], expiresAt: null } }),
        list: async () => ({ ok: true, value: [account(OURS)] }),
      });
      expect(saved.ok).toBe(true);
      await db.update(metaConnection).set({ leadScopesOk: true });
      const clock = vi.spyOn(Date, "now");
      let slow = 0;
      clock.mockImplementation(() => now.getTime() + slow);
      const read: string[] = [];
      const pages = {
        listPages: async () => ({ ok: true as const, value: [{ id: "4001", name: "Our Page", token: "PAGE-token-1234567890" }] }),
        leadForms: async () => ({ ok: true as const, value: ["3002", "3001"].map((id) => ({ id, name: id })) }),
        formLeads: async (_secret: string, _token: string, form: string) => {
          read.push(form);
          slow += 200_000;
          return { ok: true as const, value: { leads: [] } };
        },
      };
      await pollNativeLeads(now, pages);
      slow = 0;
      await pollNativeLeads(minutes(1), pages);
      expect(read).toEqual(["3001", "3002"]);
      clock.mockRestore();
    });

    it("a native round ends once every Page was listed within the interval, not in one tick", async () => {
      await db.delete(metaConnection);
      const saved = await saveNativeConnection({ appId: "1234567890", appSecret: "a".repeat(32), token: `EAAB${randomBytes(16).toString("hex")}` }, await signedIn(memberId), {
        debug: async () => ({ ok: true as const, value: { appId: "1234567890", valid: true, scopes: ["ads_read"], expiresAt: null } }),
        list: async () => ({ ok: true, value: [account(OURS)] }),
      });
      expect(saved.ok).toBe(true);
      await db.update(metaConnection).set({ leadScopesOk: true });
      const clock = vi.spyOn(Date, "now");
      let slow = 0;
      clock.mockImplementation(() => now.getTime() + slow);
      const listed: string[] = [];
      const pages = {
        listPages: async () => ({ ok: true as const, value: ["4001", "4002", "4003"].map((id) => ({ id, name: id, token: "PAGE-token-1234567890" })) }),
        leadForms: async (_secret: string, _token: string, page: string) => {
          listed.push(page);
          slow += 40_000;
          return { ok: true as const, value: [] };
        },
        formLeads: async () => ({ ok: true as const, value: { leads: [] } }),
      };
      await pollNativeLeads(now, pages);
      slow = 0;
      expect(await pollNativeLeads(minutes(1), pages)).toBe(0);
      expect(listed).toEqual(["4001", "4002", "4003", "4001"]);
      expect(await pollNativeLeads(minutes(2), pages)).toBeNull();
      clock.mockRestore();
    });

    it("a lead that came in an unknown shape, or that Postgres refused, leaves the form not read whole", async () => {
      const quiet = [vi.spyOn(console, "warn").mockImplementation(() => {}), vi.spyOn(console, "error").mockImplementation(() => {})];
      await checkZernioLeadPages(now, api(() => ["3001"], () => ({ leads: [], live: true, skipped: 1 })));
      expect((await cursor()).readAt).toEqual({});
      await checkZernioLeadPages(minutes(15), api(() => ["3001"], () => ({ leads: [{ ...formOf("3001", at(1)), accountId: "zacc\0" }], live: true })));
      expect((await cursor()).readAt).toEqual({});
      // Both were asked for again: the next window still starts before them.
      const fixed = api(() => ["3001"], () => ({ leads: [], live: true }));
      await checkZernioLeadPages(minutes(30), fixed);
      expect(fixed.formLeads.mock.calls[0][4].since).toBeLessThan(unix(now) - 29 * 86_400);
      expect((await cursor()).readAt).toEqual({ "3001": minutes(30).getTime() });
      quiet.forEach((q) => q.mockRestore());
    });

    it("of a half of a cut window, the time before its oldest and after its newest stored lead are read too", async () => {
      const [since, until] = [unix(now) - 40 * 86_400, unix(now) - 20 * 86_400];
      await db.update(appSetting).set({ value: JSON.stringify({ v: 2, since: unix(now), polledAt: now.getTime(), forms: { "3001": since }, until: { "3001": until } }) }).where(eq(appSetting.name, "leads_cursor_zernio"));
      const stored = formOf("3001", at(30));
      const time = unix(new Date(stored.createdTime!));
      const pages = api(() => ["3001"], (_form, w) => (w.since <= time && time <= w.until! ? { leads: [stored], live: false } : { leads: [], live: true }));
      await checkZernioLeadPages(now, pages);
      expect(pages.formLeads.mock.calls.map((c) => c[4])).toEqual([{ since, until }, { since, until: time - 1 }, { since: time + 1, until }]);
      expect((await cursor()).forms).toEqual({ "3001": until });
    });

    it("asks once more after the newest stored lead only for a form in use; the others are not called read whole by it", async () => {
      const pages = api(() => ["3002", "3001"], (form, w) => (w.since < unix(new Date(at(1))) + 1 ? { leads: [formOf(form, at(1))], live: false } : { leads: [], live: true }));
      await db.update(appSetting).set({ value: JSON.stringify({ v: 2, since: unix(now), polledAt: now.getTime(), forms: { "3001": unix(new Date(at(1))), "3002": unix(new Date(at(1))) } }) }).where(eq(appSetting.name, "leads_cursor_zernio"));
      await checkZernioLeadPages(now, pages);
      expect(asked(pages)).toEqual(["3001", "3001", "3002"]);
      expect(Object.keys((await cursor()).readAt!)).toEqual(["3001"]);
    });

    it("stops when its time is up and goes on with the forms it did not get to, at the next tick", async () => {
      const clock = vi.spyOn(Date, "now");
      let slow = 0;
      clock.mockImplementation(() => now.getTime() + slow);
      const pages = api(() => ["3001", "3002", "3003"], () => {
        slow += 100_000;
        return { leads: [], live: true };
      });
      await checkZernioLeadPages(now, pages);
      expect(asked(pages)).toEqual(["3001", "3002"]);
      slow = 0;
      await checkZernioLeadPages(minutes(1), pages);
      expect(asked(pages)).toEqual(["3001", "3002", "3003"]);
      clock.mockRestore();
      // All of them were asked: the next check is due in its time.
      expect(await checkZernioLeadPages(minutes(2), pages)).toBeNull();
    });
  });

  it("polls the native Pages' forms, records lead permissions and readable Pages", async () => {
    await db.delete(metaConnection);
    const debug = async () => ({ ok: true as const, value: { appId: "1234567890", valid: true, scopes: ["ads_read", "ads_management", "leads_retrieval", "pages_show_list"], expiresAt: null } });
    const saved = await saveNativeConnection({ appId: "1234567890", appSecret: randomBytes(16).toString("hex"), token: `EAAB${randomBytes(16).toString("hex")}` }, await signedIn(memberId), {
      debug,
      list: async () => ({ ok: true, value: [account(OURS)] }),
    });
    expect(saved.ok).toBe(true);
    expect((await db.select().from(metaConnection))[0].leadScopesOk).toBe(false);
    // Leads stay off without the permissions; with them the Pages are read.
    expect(await pollNativeLeads(new Date(), { listPages: async () => ({ ok: true, value: [] }), leadForms: async () => ({ ok: true, value: [] }), formLeads: async () => ({ ok: true, value: { leads: [] } }) })).toBeNull();
    await db.update(metaConnection).set({ leadScopesOk: true });
    const leadId = digits();
    const pages: PageToken[] = [
      { id: "4001", name: "Our Page", token: "PAGE-token-1234567890" },
      { id: "4002", name: "No token", token: null },
    ];
    const graphLead: GraphLead = { id: leadId, created_time: "2026-12-16T10:00:00+0000", is_organic: true, platform: "ig", field_data: [{ name: "email", values: ["n@example.com"] }] };
    const read = await pollNativeLeads(new Date(), {
      listPages: async () => ({ ok: true, value: pages }),
      leadForms: async () => ({ ok: true, value: [{ id: "3001", name: "Form" }] }),
      formLeads: async () => ({ ok: true, value: { leads: [graphLead] } }),
    });
    expect(read).toBe(1);
    const [row] = await db.select().from(lead).where(eq(lead.metaLeadId, leadId));
    expect(row).toMatchObject({ source: "native", pageId: "4001", formName: "Form", organic: true, platform: "instagram", email: "n@example.com" });
    expect((await db.select().from(metaConnection))[0].leadPages).toEqual([
      { id: "4001", name: "Our Page", readable: true },
      { id: "4002", name: "No token", readable: false },
    ]);

    // Forms that can be listed while their leads are refused are not leads that arrive; a limit says nothing new.
    const again = async (minutes: number, error: { kind: "auth"; scope: "connection"; code: string } | { kind: "rate_limited"; until: Date }, where: "leadForms" | "formLeads") => {
      await pollNativeLeads(new Date(Date.now() + minutes * 60_000), {
        listPages: async () => ({ ok: true, value: pages }),
        leadForms: async () => (where === "leadForms" ? { ok: false, error } : { ok: true, value: [{ id: "3001", name: "Form" }] }),
        formLeads: async () => ({ ok: false, error }),
      });
      return (await db.select().from(metaConnection))[0].leadPages?.map((p) => p.readable);
    };
    expect(await again(6, { kind: "rate_limited", until: new Date() }, "leadForms")).toEqual([true, false]);
    expect(await again(30, { kind: "auth", scope: "connection", code: "meta_200" }, "formLeads")).toEqual([false, false]);
  });
});

describe("working a lead", () => {
  it("sets first contact, qualified, won and closed times once and records each change", async () => {
    let row = await newLead();
    let v = row.version;
    const step = async (change: Parameters<typeof updateLead>[3]) => {
      const result = await updateLead(row.id, memberId, v, change);
      if (!result.ok) throw new Error(result.error);
      v = result.version;
      [row] = await db.select().from(lead).where(eq(lead.id, row.id));
      return row;
    };
    const contacted = await step({ stage: "contacted" });
    const first = contacted.firstContactAt;
    expect(first).not.toBeNull();
    expect((await step({ stage: "qualified" })).qualifiedAt).not.toBeNull();
    const qualifiedAt = row.qualifiedAt;
    await step({ stage: "new" });
    await step({ stage: "qualified", inCrm: true, crmRef: "https://crm.example/deal/1" });
    expect(row).toMatchObject({ firstContactAt: first, qualifiedAt, inCrm: true, crmRef: "https://crm.example/deal/1" });
    expect(await updateLead(row.id, memberId, v, { stage: "won" })).toEqual({ ok: false, error: "won_value_required" });
    expect(await updateLead(row.id, memberId, v, { stage: "won", value: "100" })).toEqual({ ok: false, error: "value_invalid" });
    expect(await updateLead(row.id, memberId, v, { stage: "won", value: -1, currency: "PLN" })).toEqual({ ok: false, error: "invalid" });
    expect(await updateLead(row.id, memberId, v, { stage: "won", value: "10", currency: "pln" })).toEqual({ ok: false, error: "invalid" });
    await step({ stage: "won", value: "1500.5", currency: "PLN" });
    expect(row).toMatchObject({ value: "1500.50", currency: "PLN" });
    const closedAt = row.closedAt;
    expect(row.wonAt).not.toBeNull();
    await step({ stage: "lost" });
    expect(row.closedAt).toEqual(closedAt);
    // Changes saved together share their time: compare without their order.
    const history = (await leadDetail(row.id))?.history.map((e) => [e.type, e.fromValue, e.toValue]);
    const expected = [
      ["imported", null, "zernio"],
      ["stage", "new", "contacted"],
      ["stage", "contacted", "qualified"],
      ["stage", "qualified", "new"],
      ["stage", "new", "qualified"],
      ["crm", "false", "true"],
      ["stage", "qualified", "won"],
      ["value", null, "1500.50 PLN"],
      ["stage", "won", "lost"],
    ];
    expect(history).toHaveLength(expected.length);
    expect(history).toEqual(expect.arrayContaining(expected));
  });

  it("refuses a change made on an older version, an inactive owner, a javascript link and In CRM before Qualified", async () => {
    const row = await newLead();
    const first = await updateLead(row.id, memberId, row.version, { ownerId: otherId });
    expect(first).toEqual({ ok: true, version: row.version + 1 });
    expect(await updateLead(row.id, memberId, row.version, { stage: "contacted" })).toEqual({ ok: false, error: "changed" });
    expect(await updateLead(row.id, memberId, row.version + 1, { ownerId: goneId })).toEqual({ ok: false, error: "owner_inactive" });
    expect(await updateLead(row.id, memberId, row.version + 1, { ownerId: "no-such-member" })).toEqual({ ok: false, error: "owner_inactive" });
    expect(await updateLead(row.id, memberId, row.version + 1, { stage: "qualified", inCrm: true, crmRef: "javascript:alert(1)" })).toEqual({ ok: false, error: "invalid" });
    expect(await updateLead(row.id, memberId, row.version + 1, { inCrm: true })).toEqual({ ok: false, error: "crm_needs_qualified" });
    expect(await updateLead(row.id, memberId, row.version + 1, { ownerId: null })).toEqual({ ok: true, version: row.version + 2 });
  });

  it("a logged contact sets the first contact time and moves only a New lead to Contacted", async () => {
    const row = await newLead();
    const logged = await logContact(row.id, memberId, "call", "Called, will think");
    expect(logged.ok).toBe(true);
    const [after] = await db.select().from(lead).where(eq(lead.id, row.id));
    expect(after).toMatchObject({ stage: "contacted" });
    expect(after.firstContactAt).not.toBeNull();
    await updateLead(row.id, memberId, after.version, { stage: "qualified" });
    await logContact(row.id, memberId, "email");
    const [later] = await db.select().from(lead).where(eq(lead.id, row.id));
    expect(later).toMatchObject({ stage: "qualified", firstContactAt: after.firstContactAt });
  });

  it("the same contact sent again, also at the same moment, is one; two with keys of their own are two", async () => {
    const [row, elsewhere] = [await newLead(), await newLead()];
    const contacts = async () => (await leadDetail(row.id))!.history.filter((e) => e.type === "contact").map((e) => e.body);
    const key = randomUUID();
    await Promise.all([logContact(row.id, memberId, "call", "No answer", db, key), logContact(row.id, memberId, "call", "No answer", db, key)]);
    // The form is empty after the first answer.
    expect(await logContact(row.id, memberId, "call", null, db, key)).toMatchObject({ ok: true, again: true });
    expect(await contacts()).toEqual(["No answer"]);
    expect(await logContact(row.id, memberId, "call", null, db, randomUUID())).not.toHaveProperty("again");
    expect(await contacts()).toHaveLength(2);
    expect(await logContact(elsewhere.id, memberId, "call", null, db, key)).toEqual({ ok: false, error: "invalid" });
  });
});

describe("changes from outside", () => {
  const key = { kind: "api_key" as const, id: randomUUID(), name: "Zapier" };

  it("are recorded under the origin's name, never a member's", async () => {
    const row = await newLead();
    expect(await updateLead(row.id, key, row.version, { stage: "qualified", ownerId: otherId })).toMatchObject({ ok: true });
    expect(await addNote(row.id, key, "From outside")).toEqual({ ok: true });
    const contact = await logContact(row.id, key, "call");
    if (!contact.ok) throw new Error(contact.error);
    expect(await setFollowUp(row.id, key, contact.version, new Date(Date.now() + 3_600_000))).toMatchObject({ ok: true });
    const history = (await leadDetail(row.id))!.history.filter((e) => e.type !== "imported");
    expect(history.map((e) => e.type).sort()).toEqual(["contact", "follow_up", "note", "owner", "stage"]);
    for (const e of history) expect(e).toMatchObject({ actorId: null, actorName: null, originKind: "api_key", originName: "Zapier" });
  });

  it("do not find a lead that is not known to be ours; a member still can", async () => {
    const row = await newLead();
    await db.update(lead).set({ organic: false, adAccountId: null }).where(eq(lead.id, row.id));
    const missing = { ok: false, error: "not_found" };
    expect(await updateLead(row.id, key, row.version, { stage: "contacted" })).toEqual(missing);
    expect(await addNote(row.id, key, "x")).toEqual(missing);
    expect(await logContact(row.id, key, "call")).toEqual(missing);
    expect(await setFollowUp(row.id, key, row.version, null)).toEqual(missing);
    expect(await updateLead(row.id, memberId, row.version, { stage: "contacted" })).toMatchObject({ ok: true });
  });

  it("are undone with the caller's transaction", async () => {
    const row = await newLead();
    const undone = db.transaction(async (t) => {
      expect(await updateLead(row.id, key, row.version, { stage: "contacted" }, t)).toMatchObject({ ok: true });
      expect(await addNote(row.id, key, "x", t)).toEqual({ ok: true });
      throw new Error("later step failed");
    });
    await expect(undone).rejects.toThrow("later step failed");
    const detail = await leadDetail(row.id);
    expect(detail?.lead).toMatchObject({ stage: "new", version: row.version });
    expect(detail?.history.some((e) => e.type === "note")).toBe(false);
  });

  it("cannot be stored with a member and an origin, or half an origin", async () => {
    const row = await newLead();
    const add = (extra: Partial<typeof leadEvent.$inferInsert>) => db.insert(leadEvent).values({ leadId: row.id, type: "note", ...extra });
    await expect(add({ actorId: memberId, originKind: key.kind, originId: key.id, originName: key.name })).rejects.toThrow();
    await expect(add({ originKind: key.kind })).rejects.toThrow();
    await expect(add({ originId: key.id, originName: key.name })).rejects.toThrow();
  });
});

describe("updated_at", () => {
  it("moves with every change of a lead and its notes, not with a repeated import or a reminder mark", async () => {
    const fields = [{ name: "full_name", values: ["Anna Secret"] }];
    const raw = zLead({ isOrganic: true, accountId: "zacc_ours", fieldData: fields });
    await tx((t) => importZernioLead(t, raw));
    const read = async () => (await db.select().from(lead).where(eq(lead.metaLeadId, raw.leadgenId)))[0];
    const { id } = await read();
    let last = (await read()).updatedAt.getTime();
    const moved = async () => {
      const at = (await read()).updatedAt.getTime();
      const yes = at > last;
      last = at;
      return yes;
    };
    await tx((t) => importZernioLead(t, raw));
    await db.update(lead).set({ intakeAt: new Date(), slaAlertedAt: new Date(), followUpNotifiedAt: new Date(), meetingRemindedAt: new Date() }).where(eq(lead.id, id));
    expect(await moved()).toBe(false);
    await tx((t) => importZernioLead(t, { ...raw, fieldData: [...fields, { name: "email", values: ["anna.secret@example.com"] }] }));
    expect(await moved()).toBe(true);
    await updateLead(id, memberId, (await read()).version, { stage: "qualified" });
    expect(await moved()).toBe(true);
    await addNote(id, memberId, "note");
    expect(await moved()).toBe(true);
    await eraseLead(id, memberId);
    expect(await moved()).toBe(true);
  });
});

describe("erasing", () => {
  it("leaves no personal data in the lead or its history, keeps the statistics, and stays erased on re-import", async () => {
    const raw = zLead({ isOrganic: true, accountId: "zacc_ours" });
    await tx((t) => importZernioLead(t, raw));
    const [row] = await db.select().from(lead).where(eq(lead.metaLeadId, raw.leadgenId));
    await updateLead(row.id, memberId, row.version, { stage: "qualified", inCrm: true, crmRef: "https://crm.example/anna-secret" });
    await addNote(row.id, memberId, "Anna Secret wants the secret answer");
    await logContact(row.id, memberId, "message", "texted anna.secret@example.com");
    expect(await eraseLead(row.id, memberId)).toEqual({ ok: true });

    await tx((t) => importZernioLead(t, raw));
    const dump = await db.execute<{ text: string }>(sql`select l::text as text from lead l where l.id = ${row.id} union all select e::text from lead_event e where e.lead_id = ${row.id}`);
    for (const secret of ["Anna Secret", "anna.secret@example.com", "+48600999111", "secret answer", "crm.example"]) expect(dump.rows.map((r) => r.text).join("\n")).not.toContain(secret);
    const [after] = await db.select().from(lead).where(eq(lead.id, row.id));
    expect(after).toMatchObject({ stage: "qualified", answers: [], fullName: null });
    expect(after.erasedAt).not.toBeNull();
    expect(after.qualifiedAt).not.toBeNull();
    expect(await addNote(row.id, memberId, "again")).toEqual({ ok: false, error: "erased" });
  });
});

describe("list and export", () => {
  it("filters, pages by 50, counts stages and exports exactly the filtered leads", async () => {
    const base = Date.now() - 10 * 86_400_000;
    for (let i = 0; i < 55; i++) {
      await tx((t) =>
        importZernioLead(t, zLead({ isOrganic: true, accountId: "zacc_ours", createdTime: new Date(base + i * 3_600_000).toISOString(), fieldData: [{ name: "full_name", values: [`Lead ${i}`] }, { name: "city", values: [i === 7 ? "Gdańsk_100%" : "Kraków"] }] })),
      );
    }
    const all = await listLeads({});
    expect(all.total).toBe(55);
    expect(all.rows).toHaveLength(50);
    expect(all.rows[0].fullName).toBe("Lead 54");
    expect((await listLeads({}, 2)).rows).toHaveLength(5);

    const owned = all.rows[0];
    const [v] = await db.select({ version: lead.version }).from(lead).where(eq(lead.id, owned.id));
    await updateLead(owned.id, memberId, v.version, { stage: "contacted", ownerId: memberId });
    const mine = await listLeads(parseLeadFilters(new URLSearchParams("owner=mine"), memberId));
    expect(mine.rows.map((r) => r.id)).toEqual([owned.id]);
    expect((await listLeads({ ownerId: "nobody" })).total).toBe(54);
    const contacted = await listLeads({ stage: "contacted" });
    expect(contacted.total).toBe(1);
    expect(contacted.counts).toMatchObject({ new: 54, contacted: 1, won: 0 });
    expect(await newLeadCount()).toBe(54);

    expect((await listLeads({ q: "gdańsk_100%" })).rows.map((r) => r.fullName)).toEqual(["Lead 7"]);
    expect((await listLeads({ q: "100%" })).total).toBe(1);
    const warsawDay = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(at);
    const day = warsawDay(base);
    const onDay = Array.from({ length: 55 }, (_, i) => warsawDay(base + i * 3_600_000)).filter((d) => d === day).length;
    expect((await listLeads(parseLeadFilters({ from: day, to: day }, memberId))).total).toBe(onDay);

    let exported = 0;
    for await (const batch of exportLeadRows({ ownerId: "nobody" })) exported += batch.length;
    expect(exported).toBe(54);
  });

  it("detail shows owner names in the history", async () => {
    const row = await newLead();
    await updateLead(row.id, memberId, row.version, { ownerId: otherId });
    const detail = await leadDetail(row.id);
    expect(detail?.owner).toEqual({ id: otherId, name: "Other Tester" });
    expect(detail?.history.at(-1)).toMatchObject({ type: "owner", actorName: "Lead Tester", toName: "Other Tester" });
    expect(await leadDetail("not-a-uuid")).toBeNull();
  });
});

describe("meetings (feature 017)", () => {
  const hour = 3_600_000;

  it("books a meeting with a time only, sets meeting booked and no-show once, and records each time change", async () => {
    let row = await newLead();
    let v = row.version;
    const step = async (change: Parameters<typeof updateLead>[3]) => {
      const result = await updateLead(row.id, memberId, v, change);
      if (!result.ok) throw new Error(result.error);
      v = result.version;
      [row] = await db.select().from(lead).where(eq(lead.id, row.id));
      return row;
    };
    expect(await updateLead(row.id, memberId, v, { stage: "meeting_booked" })).toEqual({ ok: false, error: "meeting_required" });
    expect(await updateLead(row.id, memberId, v, { stage: "meeting_booked", meetingAt: new Date(Date.now() - hour).toISOString() })).toEqual({ ok: false, error: "meeting_invalid" });
    expect(await updateLead(row.id, memberId, v, { stage: "meeting_booked", meetingAt: new Date(Date.now() + 400 * 24 * hour).toISOString() })).toEqual({ ok: false, error: "meeting_invalid" });

    const first = new Date(Date.now() + 24 * hour);
    first.setMilliseconds(0);
    await step({ stage: "meeting_booked", meetingAt: first.toISOString() });
    expect(row).toMatchObject({ stage: "meeting_booked", meetingAt: first, meetingRemindedAt: null });
    const bookedAt = row.meetingBookedAt;
    expect(bookedAt).not.toBeNull();
    // A booked meeting counts as a contact.
    expect(row.firstContactAt).not.toBeNull();

    await db.update(lead).set({ meetingRemindedAt: new Date() }).where(eq(lead.id, row.id));
    const later = new Date(first.getTime() + 2 * hour);
    await step({ meetingAt: later.toISOString() });
    expect(row).toMatchObject({ meetingAt: later, meetingRemindedAt: null });
    await step({ stage: "no_show" });
    const noShowAt = row.noShowAt;
    expect(noShowAt).not.toBeNull();
    // Booked again after a no-show: both first times stay.
    await step({ stage: "meeting_booked", meetingAt: first.toISOString() });
    await step({ stage: "no_show" });
    await step({ stage: "qualified" });
    expect(row).toMatchObject({ meetingBookedAt: bookedAt, noShowAt, meetingAt: first, stage: "qualified" });
    await step({ meetingAt: null });
    expect(row.meetingAt).toBeNull();

    const history = (await leadDetail(row.id))?.history.filter((e) => e.type === "meeting").map((e) => [e.fromValue, e.toValue]);
    expect(history).toEqual([
      [null, first.toISOString()],
      [first.toISOString(), later.toISOString()],
      [later.toISOString(), first.toISOString()],
      [first.toISOString(), null],
    ]);
  });

  it("lists upcoming meetings soonest first, then past ones latest first, counts the view and keeps Mine", async () => {
    const now = new Date();
    const book = async (offsetMs: number, ownerId: string | null = null) => {
      const row = await newLead();
      // Past times are set directly: a member can only book from 10 minutes ago on.
      await db.update(lead).set({ stage: "meeting_booked", meetingAt: new Date(now.getTime() + offsetMs), meetingBookedAt: now, ownerId }).where(eq(lead.id, row.id));
      return row.id;
    };
    const soon = await book(hour, memberId);
    const later = await book(48 * hour);
    const recent = await book(-3 * hour);
    const older = await book(-5 * 24 * hour, memberId);
    await book(-40 * 24 * hour);
    await newLead();

    const list = await listLeads(parseLeadFilters({ view: "meetings" }, memberId, now));
    expect(list.rows.map((r) => r.id)).toEqual([soon, later, recent, older]);
    expect(list.views.meetings).toBe(4);
    expect((await listLeads(parseLeadFilters({ view: "meetings", when: "upcoming" }, memberId, now))).rows.map((r) => r.id)).toEqual([soon, later]);
    const past = await listLeads(parseLeadFilters({ view: "meetings", when: "past" }, memberId, now));
    expect(past.rows.map((r) => r.id)).toEqual([recent, older]);
    expect(past.views.meetings).toBe(4);
    expect((await listLeads(parseLeadFilters({ view: "meetings", owner: "mine" }, memberId, now))).rows.map((r) => r.id)).toEqual([soon, older]);
  });
});

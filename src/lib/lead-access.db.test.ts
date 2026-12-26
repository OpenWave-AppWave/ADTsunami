import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ad, adAccount, adAccountGoal, adDay, alertRule, campaign, lead, metaConnection } from "@/db/schema";
import { adAnalysis, parseAnalysisFilters } from "@/lib/ad-analysis";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import { computeScores } from "@/lib/ad-scores";
import { adsTree, parseTreeFilters } from "@/lib/ads-tree";
import { evaluateAlerts, openAlerts } from "@/lib/alerts";
import { db } from "@/lib/db";
import { digestData } from "@/lib/digest";
import { leadKnowledge, leadsOf } from "@/lib/lead-access";
import { readCursor, writeCursor } from "@/lib/lead-cursors";
import { suggestedBudget } from "@/lib/manager/builder";
import { addDays } from "@/lib/report-period";
import { knowLeads } from "@/test/leads-known";

// What nothing may be judged by: leads we do not know ("unknown" is not "zero"), and leads that never come through a form.
// These tests own the ads, leads and alert tables (they start clean).
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
const account = { id: "2301", timeZone: "Europe/Warsaw", currency: "PLN" };
const period = { since: addDays(TODAY, -29), until: TODAY };
let connectionId: string;

const clean = () =>
  db.execute(sql`delete from alert; delete from alert_rule; delete from notification; delete from lead_event; delete from lead; delete from ad_score; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_goal; delete from ad_account_reach; delete from ad_account; delete from meta_connection`);

// Ad 51 of campaign 41 spent 300 for ten leads and ad 52 of campaign 42 spent 300 for none, by forms 3001 and 3002 of Pages
// 4001 and 4002, both read whole; Meta counted the same.
beforeEach(async () => {
  await clean();
  connectionId = randomUUID();
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Meta", leadScopesOk: true, leadPages: [page("4001", true), page("4002", true)] });
  await db.insert(adAccount).values({ ...account, name: "Konto 2301", status: 1, tracked: true, connectionId, lastSyncedAt: new Date(), storedSince: period.since });
  await db.insert(campaign).values(["41", "42"].map((id) => ({ id, adAccountId: account.id, name: `Kampania ${id}`, status: "active" as const, objective: "OUTCOME_LEADS" })));
  await db.insert(ad).values(["1", "2"].map((n) => ({ id: `5${n}`, adAccountId: account.id, campaignId: `4${n}`, adsetId: `6${n}`, name: `Reklama ${n}`, status: "active" as const, creative: creative(n) })));
  await db.insert(adDay).values(["1", "2"].map((n) => ({ adId: `5${n}`, day: TODAY, adAccountId: account.id, campaignId: `4${n}`, adsetId: `6${n}`, spend: "300", impressions: BigInt(1000), clicks: BigInt(20), results: n === "1" ? "10" : "0", resultType: "lead" })));
  await db.insert(lead).values(Array.from({ length: 10 }, () => ({ metaLeadId: randomBytes(6).toString("hex"), source: "native" as const, adAccountId: account.id, adId: "51", campaignId: "41", adsetId: "61", createdTime: new Date(), intakeAt: new Date() })));
  await knowLeads();
  await db.insert(adAccountGoal).values({ adAccountId: account.id, targetCpl: "50", monthlyLeadGoal: 30 });
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

const page = (id: string, readable: boolean) => ({ id, name: `Strona ${id}`, readable });
const connection = (values: Partial<typeof metaConnection.$inferInsert>) => db.update(metaConnection).set(values).where(eq(metaConnection.id, connectionId));
const creative = (n: string, over: object = {}) => ({ format: "image", pageId: `400${n}`, leadFormId: `300${n}`, ...over }) as never;
const known = () => leadsOf(account.id, period);
const unread = async () => (await known()).unread;
/** What was last read of the forms. */
const forms = async (over: object) => writeCursor("leads_cursor_native", { ...(await readCursor("leads_cursor_native"))!, ...over });
const setAd = (id: string, values: Partial<typeof ad.$inferInsert>) => db.update(ad).set(values).where(eq(ad.id, id));
const setDay = (id: string, values: Partial<typeof adDay.$inferInsert>) => db.update(adDay).set(values).where(eq(adDay.adId, id));
const HOUR = 3_600_000;
const analysis = () => adAnalysis(account, parseAnalysisFilters({}, TODAY, null), DEFAULT_SCORE_RULES);
const tree = (level: string) => adsTree(account, parseTreeFilters({ level }, TODAY), DEFAULT_SCORE_RULES);
const scores = async () => Object.fromEntries((await computeScores(account, DEFAULT_SCORE_RULES, TODAY, null)).ads.map((a) => [a.adId, a]));

describe("leadKnowledge", () => {
  it("knows an ad's leads once every form was read whole, and holds only the ad and what contains it when not", async () => {
    expect(await known()).toMatchObject({ unread: null, unsure: [] });
    await forms({ readAt: { "3001": Date.now(), "3002": Date.now() - 61 * 60_000 } });
    const k = await known();
    expect(k.unread).toEqual({ why: "forms", pages: [], ads: 1 });
    expect([[...k.unknown.ad], [...k.unknown.adset], [...k.unknown.campaign]]).toEqual([["52"], ["62"], ["42"]]);
  });

  it("names the Pages and the missing permission as the reason, and takes a form another connection read for known", async () => {
    await forms({ readAt: { "3001": Date.now() } });
    await connection({ leadPages: [page("4001", true), page("4002", false)] });
    expect(await unread()).toEqual({ why: "pages", pages: ["Strona 4002"], ads: 1 });
    await connection({ leadPages: [page("4001", true)] });
    expect(await unread()).toEqual({ why: "pages", pages: ["4002"], ads: 1 });
    await connection({ leadScopesOk: false });
    expect(await unread()).toEqual({ why: "permission", pages: [], ads: 1 });
    // Read whole through Zernio: how the native connection stands says nothing then.
    await writeCursor("leads_cursor_zernio", { since: 1, polledAt: 0, readAt: { "3002": Date.now() } });
    expect(await unread()).toBeNull();
    await db.execute(sql`delete from app_setting where name = 'leads_cursor_zernio'`);
    await db.update(campaign).set({ objective: "OUTCOME_SALES" });
    expect(await unread()).toBeNull();
  });

  it("does not know them while Meta counts more than we hold, of that ad alone, in any of the periods judged", async () => {
    await setDay("52", { results: "1" });
    expect((await known()).unread).toEqual({ why: "missing", pages: [], ads: 1 });
    expect([...(await known()).unknown.ad]).toEqual(["52"]);
    // Two old leads beside the one Meta counts today do not make up for it.
    const old = { source: "native" as const, adAccountId: account.id, adId: "52", campaignId: "42", createdTime: new Date(Date.now() - 20 * 24 * HOUR), intakeAt: new Date() };
    await db.insert(lead).values([{ ...old, metaLeadId: "old1" }, { ...old, metaLeadId: "old2" }]);
    expect((await known()).unread?.why).toBe("missing");
    await db.insert(lead).values({ ...old, metaLeadId: "new1", createdTime: new Date(), excludedAt: new Date() });
    expect(await unread()).toBeNull();
  });

  it("does not take a lead filed under another account for the ad's own, when both are asked for", async () => {
    await db.insert(adAccount).values({ ...account, id: "2302", name: "Konto 2302", status: 1, tracked: true, connectionId, lastSyncedAt: new Date() });
    await db.execute(sql`update lead set ad_account_id = '2302' where meta_lead_id in (select meta_lead_id from lead limit 1)`);
    expect((await leadKnowledge([account.id, "2302"], period)).get(account.id)?.unread).toEqual({ why: "missing", pages: [], ads: 1 });
  });

  it("asks also for the forms the ad's leads came through lately, and for a creative read lately", async () => {
    await db.update(lead).set({ formId: "3009" });
    expect([...(await known()).unknown.ad]).toEqual(["51"]);
    await db.update(lead).set({ createdTime: new Date(Date.now() - 31 * 24 * HOUR) });
    await setDay("51", { results: "0" });
    expect(await unread()).toBeNull();
    await setAd("52", { creativeFetchedAt: new Date(Date.now() - 49 * HOUR) });
    expect([...(await known()).unknown.ad]).toEqual(["52"]);
    await setAd("52", { creativeFetchedAt: new Date(), creative: creative("2", { otherFormIds: ["3008"] }) });
    expect([...(await known()).unknown.ad]).toEqual(["52"]);
  });

  it("knows the leads of a deleted form read up to its end, and of an ad that stopped once its form was read after that", async () => {
    const old = Date.now() - 5 * 24 * HOUR;
    await forms({ readAt: { "3001": Date.now(), "3002": old } });
    await setDay("52", { day: addDays(TODAY, -5) });
    expect((await unread())?.why).toBe("forms");
    await forms({ ended: { "3002": old } });
    await db.update(adAccount).set({ createdAt: new Date(old - 24 * HOUR) });
    // An ad that still runs opens it no more, whatever its last day of spend: only one that is off is taken for done.
    expect((await unread())?.why).toBe("forms");
    await setAd("52", { effectiveStatus: "PAUSED" });
    expect(await unread()).toBeNull();
    // Leads of an account we did not have by then were dropped as not ours.
    await db.update(adAccount).set({ createdAt: new Date() });
    expect((await unread())?.why).toBe("forms");
    await db.update(adAccount).set({ createdAt: new Date(old - 24 * HOUR) });
    // It spent after that: a form it opens now is not the one that ended.
    await setDay("52", { day: addDays(TODAY, -4) });
    expect((await unread())?.why).toBe("forms");
    await forms({ ended: {}, readAt: { "3001": Date.now(), "3002": Date.now() - 24 * HOUR } });
    await setDay("52", { day: addDays(TODAY, -4) });
    await setAd("52", { creativeFetchedAt: new Date(Date.now() - 40 * HOUR) });
    expect(await unread()).toBeNull();
  });

  it("knows an ad made from a post by the forms its stored leads came through, and none without them", async () => {
    await setAd("51", { creative: creative("1", { leadFormId: null }) });
    expect([...(await known()).unknown.ad]).toEqual(["51"]);
    await db.update(lead).set({ formId: "3001" });
    expect(await unread()).toBeNull();
    await forms({ readAt: { "3002": Date.now() } });
    expect([...(await known()).unknown.ad]).toEqual(["51"]);
    // An ad we know nothing of stays unknown, whatever its leads came through.
    await forms({ readAt: { "3001": Date.now(), "3002": Date.now() } });
    await setAd("51", { creative: null });
    expect([...(await known()).unknown.ad]).toEqual(["51"]);
    // Switched to a website or a chat since: the old form says nothing of what comes in now.
    for (const to of [{ linkUrl: "https://sklep.example/zapis" }, { cta: "WHATSAPP_MESSAGE" }]) {
      await setAd("51", { creative: creative("1", { leadFormId: null, ...to }) });
      expect([...(await known()).unknown.ad], JSON.stringify(to)).toEqual(["51"]);
    }
  });

  it("takes an ad for a website or a chat by where it leads, before any result, and by old results no longer", async () => {
    for (const to of [{ linkUrl: "https://sklep.example/zapis" }, { cta: "WHATSAPP_MESSAGE" }]) {
      await setAd("52", { creative: creative("2", { leadFormId: null, ...to }) });
      await setDay("52", { results: null, resultType: null });
      const k = await known();
      expect(k.unread).toBeNull();
      expect([[...k.elsewhere.ad], [...k.elsewhere.campaign], [...k.elsewhereOnly]]).toEqual([["52"], ["42"], ["42"]]);
    }
    // Somewhere at Meta without a form we know: not known.
    await setAd("52", { creative: creative("2", { leadFormId: null, linkUrl: "https://fb.me/" }) });
    expect((await known()).unread?.why).toBe("forms");
    await setAd("52", { creative: creative("2") });
    await db.insert(adDay).values({ adId: "52", day: addDays(TODAY, -40), adAccountId: account.id, campaignId: "42", adsetId: "62", spend: "1", impressions: BigInt(1), clicks: BigInt(1), results: "1", resultType: "offsite_conversion.fb_pixel_lead" });
    expect((await known()).elsewhere.ad.size).toBe(0);
  });
});

describe("while the leads of one ad are not known", () => {
  const lose = () => forms({ readAt: { "3001": Date.now() } });

  it("the analysis, the campaigns view and the scores judge neither it nor what contains it, and everything else as before", async () => {
    expect((await analysis()).rows.map((r) => [r.key, r.verdict.lane]).sort()).toEqual([["51", "scale"], ["52", "stop"]]);
    expect((await scores())["52"].badge).toBe("loser");
    await lose();
    const reasons = [{ kind: "leadsUnread" }];
    const data = await analysis();
    expect(data).toMatchObject({ unread: { why: "forms", ads: 1 }, basis: { cpl: 50 } });
    expect(data.rows.find((r) => r.key === "52")?.verdict).toEqual({ lane: "unknown", reasons });
    expect(data.rows.find((r) => r.key === "51")?.verdict.lane).toBe("scale");
    for (const [level, held, fine] of [["campaign", "42", "41"], ["ad", "52", "51"]]) {
      const view = await tree(level);
      expect(view.totals, level).toMatchObject({ leads: 10, cpl: 60, target: null });
      expect(view.rows.find((r) => r.id === held)?.verdict, level).toEqual({ lane: "unknown", reasons });
      expect(view.rows.find((r) => r.id === fine)?.verdict.lane, level).toBe("scale");
    }
    const after = await scores();
    expect(after["52"]).toMatchObject({ badge: "learning", tired: false, reasons });
    expect(after["51"].reasons).not.toEqual(reasons);
    // The average is that of the ad we know: 300 for ten, not 600.
    expect((await computeScores(account, DEFAULT_SCORE_RULES, TODAY, null)).baseline.cpl).toBe(30);
  });

  it("an ad that does well without the missing leads keeps its verdict", async () => {
    await forms({ readAt: { "3002": Date.now() } });
    expect((await analysis()).rows.find((r) => r.key === "51")?.verdict.lane).toBe("scale");
  });

  it("alerts go by Meta's count when it is higher, and a cost per qualified lead that may lack some is not judged", async () => {
    await db.insert(alertRule).values([{ kind: "cpl_above", threshold: "50", windowDays: 3, channels: ["email"] }]);
    await evaluateAlerts();
    expect((await openAlerts()).rows.map((a) => a.value)).toEqual([60]);
    // Meta counts ten of ad 52 that did not reach us: 600 for twenty.
    await setDay("52", { results: "10" });
    await evaluateAlerts();
    expect((await openAlerts()).count).toBe(0);
    await db.insert(alertRule).values([{ kind: "cost_per_qualified_above", threshold: "50", windowDays: 3, channels: ["email"] }]);
    await evaluateAlerts();
    expect((await openAlerts()).count).toBe(0);
    await setDay("52", { results: "0" });
    await evaluateAlerts();
    expect((await openAlerts()).count).toBe(2);
  });

  it("the digest ranks the others and says how many ads it left out; the suggested budget goes by the known ones", async () => {
    await lose();
    expect(await digestData("weekly", period)).toMatchObject({ leadsUnread: [{ account: "Konto 2301", ads: 1 }], currencies: [{ now: { spend: 600 }, best: [{ id: "51" }], worst: [] }] });
    await db.update(adAccountGoal).set({ targetCpl: null }).where(eq(adAccountGoal.adAccountId, account.id));
    expect(await suggestedBudget(account.id)).toMatchObject({ basis: "average", cpl: 30 });
  });
});

it("the suggested budget takes nothing off for campaigns whose leads all come in on a website", async () => {
  await db.update(campaign).set({ dailyBudget: "20" });
  expect(await suggestedBudget(account.id)).toMatchObject({ why: "goal", running: 40 });
  await setDay("52", { results: "4", resultType: "offsite_conversion.fb_pixel_lead" });
  expect(await suggestedBudget(account.id)).toMatchObject({ why: "goal", running: 20 });
  // A form ad beside it brings some of the month's leads after all.
  await db.insert(ad).values({ id: "53", adAccountId: account.id, campaignId: "42", adsetId: "62", name: "Reklama 3", creative: creative("1"), creativeFetchedAt: new Date() });
  await db.insert(adDay).values({ adId: "53", day: TODAY, adAccountId: account.id, campaignId: "42", adsetId: "62", spend: "1", impressions: BigInt(1), clicks: BigInt(1) });
  expect(await suggestedBudget(account.id)).toMatchObject({ running: 40 });
});

describe("a lead campaign whose leads come in elsewhere", () => {
  it.each(["offsite_conversion.fb_pixel_lead", "onsite_conversion.messaging_conversation_started_7d", "click_to_call_call_confirm"])("is judged nowhere by form leads, in spend or in leads (%s)", async (resultType) => {
    await db.update(adDay).set({ resultType, results: "40" }).where(eq(adDay.adId, "52"));
    const reasons = [{ kind: "otherGoal" }];
    const { rows, basis } = await analysis();
    expect(basis.cpl).toBe(50);
    expect(rows.find((r) => r.key === "52")?.verdict).toEqual({ lane: "unknown", reasons });
    expect(rows.find((r) => r.key === "51")?.verdict.lane).toBe("scale");
    for (const [level, id] of [["campaign", "42"], ["ad", "52"]]) {
      const view = await tree(level);
      expect(view.rows.find((r) => r.id === id)?.verdict, level).toEqual({ lane: "unknown", reasons });
      expect(view.totals).toMatchObject({ spend: 600, cpl: 30, otherSpend: 300 });
    }
    expect((await scores())["52"]).toMatchObject({ badge: "learning", reasons });
    const { currencies } = await digestData("weekly", period);
    expect(currencies[0]).toMatchObject({ now: { spend: 600 }, best: [{ id: "51" }], worst: [] });
  });

  it("counts in an alert of its own by Meta's website leads, and in none of the account's", async () => {
    await db.update(adDay).set({ resultType: "offsite_conversion.fb_pixel_lead", results: "40" }).where(eq(adDay.adId, "52"));
    await db.insert(alertRule).values([
      { kind: "spend_no_leads", threshold: "50", windowDays: 3, channels: ["email"], scopeAccountId: account.id, scopeCampaignId: "42" },
      { kind: "cpl_above", threshold: "20", windowDays: 3, channels: ["email"], scopeAccountId: account.id },
    ]);
    await evaluateAlerts();
    expect((await openAlerts()).rows.map((a) => [a.subjectId, a.value])).toEqual([[account.id, 30]]);
  });
});

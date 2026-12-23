import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ad, adAccount, adAccountGoal, adDay, alertRule, campaign, lead, metaConnection } from "@/db/schema";
import { adAnalysis, parseAnalysisFilters } from "@/lib/ad-analysis";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import { computeScores } from "@/lib/ad-scores";
import { adsTree, parseTreeFilters, TREE_LEVELS } from "@/lib/ads-tree";
import { evaluateAlerts, openAlerts } from "@/lib/alerts";
import { db } from "@/lib/db";
import { digestData } from "@/lib/digest";
import { leadsUnread } from "@/lib/lead-access";
import { suggestedBudget } from "@/lib/manager/builder";
import { addDays } from "@/lib/report-period";

// What nothing may be judged by: leads the app cannot read, and leads that never come through a form. These tests own
// the ads, leads and alert tables (they start clean).
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
const account = { id: "2301", timeZone: "Europe/Warsaw", currency: "PLN" };
const period = { since: addDays(TODAY, -29), until: TODAY };
let connectionId: string;

const clean = () =>
  db.execute(sql`delete from alert; delete from alert_rule; delete from notification; delete from lead_event; delete from lead; delete from ad_score; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_goal; delete from ad_account_reach; delete from ad_account; delete from meta_connection`);

// Campaign 41 spent 300 for ten leads and 42 spent 300 for none we know of, on Pages 4001 and 4002; Meta counted ten each.
beforeEach(async () => {
  await clean();
  connectionId = randomUUID();
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Meta", leadScopesOk: true, leadPages: [page("4001", true), page("4002", true)] });
  await db.insert(adAccount).values({ ...account, name: "Konto 2301", status: 1, tracked: true, connectionId, lastSyncedAt: new Date() });
  await db.insert(campaign).values(["41", "42"].map((id) => ({ id, adAccountId: account.id, name: `Kampania ${id}`, status: "active" as const, objective: "OUTCOME_LEADS" })));
  await db.insert(ad).values(["1", "2"].map((n) => ({ id: `5${n}`, adAccountId: account.id, campaignId: `4${n}`, adsetId: `6${n}`, name: `Reklama ${n}`, status: "active" as const, creative: { format: "image", pageId: `400${n}` } as never })));
  await db.insert(adDay).values(["1", "2"].map((n) => ({ adId: `5${n}`, day: TODAY, adAccountId: account.id, campaignId: `4${n}`, adsetId: `6${n}`, spend: "300", impressions: BigInt(1000), clicks: BigInt(20), results: "10", resultType: "lead" })));
  await db.insert(lead).values(Array.from({ length: 10 }, () => ({ metaLeadId: randomBytes(6).toString("hex"), source: "native" as const, adAccountId: account.id, adId: "51", campaignId: "41", adsetId: "61", createdTime: new Date(), intakeAt: new Date() })));
  await db.insert(adAccountGoal).values({ adAccountId: account.id, targetCpl: "50", monthlyLeadGoal: 30 });
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

const page = (id: string, readable: boolean) => ({ id, name: `Strona ${id}`, readable });
const connection = (values: Partial<typeof metaConnection.$inferInsert>) => db.update(metaConnection).set(values).where(eq(metaConnection.id, connectionId));
const unread = async () => (await leadsUnread([account.id], period)).get(account.id) ?? null;
const analysis = () => adAnalysis(account, parseAnalysisFilters({}, TODAY, null), DEFAULT_SCORE_RULES);
const tree = (level: string) => adsTree(account, parseTreeFilters({ level }, TODAY), DEFAULT_SCORE_RULES);
const scores = async () => Object.fromEntries((await computeScores(account, DEFAULT_SCORE_RULES, TODAY, null)).ads.map((a) => [a.adId, a]));

describe("leadsUnread", () => {
  it("names the Pages of ads that spent, and only while no working connection reads them", async () => {
    expect(await unread()).toBeNull();
    await connection({ leadPages: [page("4001", true), page("4002", false)] });
    expect(await unread()).toEqual({ why: "pages", pages: ["Strona 4002"] });
    // A Page the token does not even list; a list nobody read yet says nothing.
    await connection({ leadPages: [page("4001", true)] });
    expect(await unread()).toEqual({ why: "pages", pages: ["4002"] });
    await connection({ leadPages: null });
    expect(await unread()).toBeNull();

    await connection({ leadPages: [page("4001", true), page("4002", false)] });
    const [other] = await db.insert(metaConnection).values({ id: randomUUID(), kind: "zernio", label: "Zernio", zernioAccountId: "zacc_9", leadPages: [page("4002", true)] }).returning();
    expect(await unread()).toBeNull();
    await db.update(metaConnection).set({ status: "needs_reconnect" }).where(eq(metaConnection.id, other.id));
    expect(await unread()).toEqual({ why: "pages", pages: ["Strona 4002"] });
    await db.delete(adDay).where(eq(adDay.adId, "52"));
    expect(await unread()).toBeNull();
  });

  it("without the permission says so, but not for an account with no ads for form leads", async () => {
    await connection({ leadScopesOk: false });
    expect(await unread()).toMatchObject({ why: "permission" });
    await db.update(campaign).set({ objective: "OUTCOME_SALES" });
    expect(await unread()).toBeNull();
  });
});

describe("while leads cannot be read", () => {
  it("the analysis, the campaigns view and the scores judge no row, and say why; readable, they do", async () => {
    expect((await analysis()).rows.map((r) => [r.key, r.verdict.lane]).sort()).toEqual([["51", "scale"], ["52", "stop"]]);
    expect((await scores())["52"].badge).toBe("loser");
    await connection({ leadPages: [page("4001", true), page("4002", false)] });
    const reasons = [{ kind: "leadsUnread" }];
    const data = await analysis();
    expect(data).toMatchObject({ unread: { pages: ["Strona 4002"] }, basis: { cpl: null } });
    expect(data.rows.map((r) => r.verdict)).toEqual([{ lane: "unknown", reasons }, { lane: "unknown", reasons }]);
    for (const level of TREE_LEVELS) {
      const view = await tree(level);
      expect(view.unread, level).toEqual({ why: "pages", pages: ["Strona 4002"] });
      expect(view.totals, level).toMatchObject({ leads: 10, target: null });
      for (const r of view.rows) expect(r.verdict, `${level} ${r.id}`).toEqual({ lane: "unknown", reasons });
    }
    for (const s of Object.values(await scores())) expect(s).toMatchObject({ badge: "learning", tired: false, reasons });
  });

  it("alerts go by what Meta reports, the digest ranks no ad and names the account, and no average suggests a budget", async () => {
    await db.insert(alertRule).values({ kind: "cpl_above", threshold: "50", windowDays: 3, channels: ["email"] });
    await evaluateAlerts();
    // 600 for the ten leads we hold; Meta counted twenty.
    expect((await openAlerts()).rows.map((a) => a.value)).toEqual([60]);
    await connection({ leadPages: [page("4001", true), page("4002", false)] });
    await evaluateAlerts();
    expect((await openAlerts()).count).toBe(0);

    const digest = await digestData("weekly", period, period);
    expect(digest).toMatchObject({ leadsUnread: ["Konto 2301"], currencies: [{ now: { spend: 600 }, best: [], worst: [] }] });

    await db.update(adAccountGoal).set({ targetCpl: null }).where(eq(adAccountGoal.adAccountId, account.id));
    expect(await suggestedBudget(account.id)).toBeNull();
    await connection({ leadPages: null });
    expect(await suggestedBudget(account.id)).toMatchObject({ basis: "average", cpl: 60 });
  });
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
    const { currencies } = await digestData("weekly", period, period);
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

import { randomBytes } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { ad, adAccount, adDay, alert, campaign, lead, leadEvent, notification } from "@/db/schema";
import { accountTotals, analysisRows } from "@/lib/ad-analysis";
import { winnerAds } from "@/lib/ad-generator/service";
import { adResults } from "@/lib/ad-previews";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import { computeScores } from "@/lib/ad-scores";
import { adsTree, parseTreeFilters } from "@/lib/ads-tree";
import { evaluateAlerts, saveRule } from "@/lib/alerts";
import { bestAds, sideFigures } from "@/lib/compare";
import { db } from "@/lib/db";
import { digestData } from "@/lib/digest";
import { queueLeadReminders } from "@/lib/lead-alerts";
import { endOfToday, listLeads, newLeadCount, setCounted, uncontactedCount, waitingForContact } from "@/lib/leads";
import { formLeads } from "@/lib/lead-forms";
import { DEFAULT_MANAGER_RULES } from "@/lib/manager/engine";
import { loadFacts } from "@/lib/manager/plan";
import { managerAccounts } from "@/lib/manager/view";
import { sendPendingNotifications } from "@/lib/notifications";
import { addDays } from "@/lib/report-period";
import { breakdown, periodTotals, sameTimeYesterday, trend } from "@/lib/stats";
import { createMember } from "@/lib/team";
import { knowLeads } from "@/test/leads-known";

// A lead taken out of the statistics. These tests own the ads, leads and alert tables; stop the compose worker first.
const HOUR = 3_600_000;
const NOW = new Date();
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(NOW);
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);
/** Just after yesterday began: at any hour more than 24 hours ago, and in yesterday's figures. */
const YESTERDAY = new Date(endOfToday(NOW).getTime() - 48 * HOUR + 1000);
const account = { id: "951", name: "Sklep 951", currency: "PLN", timeZone: "Europe/Warsaw" };
let memberId = "";
let trollId = "";

async function clean() {
  await db.execute(sql`delete from alert; delete from alert_rule; delete from notification; delete from lead_event; delete from lead; delete from ad_day; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account`);
}

const paid = (created: Date, extra: Partial<typeof lead.$inferInsert> = {}) => ({ metaLeadId: randomBytes(6).toString("hex"), source: "zernio" as const, adAccountId: "951", adId: "9511", adsetId: "s951", campaignId: "c951", formId: "f951", createdTime: created, intakeAt: created, ...extra });

beforeAll(async () => {
  const made = await createMember(`counted.${randomBytes(4).toString("hex")}@db-test.example`, "Counted", `db-test-${randomBytes(12).toString("hex")}`);
  if (!made.ok) throw new Error(made.error);
  memberId = made.userId;
});

beforeEach(async () => {
  await clean();
  await db.insert(adAccount).values({ ...account, status: 1, tracked: true });
  // Its own daily budget: the plan then reads nothing live.
  await db.insert(campaign).values({ id: "c951", adAccountId: "951", name: "Zima", status: "active", dailyBudget: "100" });
  await db.insert(ad).values({ id: "9511", adAccountId: "951", campaignId: "c951", adsetId: "s951", name: "Zima - karuzela", creativeId: "cr951", status: "active" });
  await db.insert(adDay).values(Array.from({ length: 10 }, (_, i) => ({ adId: "9511", day: addDays(TODAY, -i), adAccountId: "951", campaignId: "c951", adsetId: "s951", spend: "100", impressions: BigInt(1000), clicks: BigInt(20), results: "2", resultType: "link_click" })));
  await db.insert(lead).values([
    paid(ago(30), { firstContactAt: ago(29), qualifiedAt: ago(28), meetingBookedAt: ago(28), stage: "won", wonAt: ago(27), value: "1000", currency: "PLN" }),
    paid(ago(50), { firstContactAt: ago(48), stage: "contacted" }),
    paid(ago(52), { firstContactAt: ago(47), stage: "won", wonAt: ago(40), value: "500", currency: "PLN" }),
    paid(ago(75), { firstContactAt: ago(74), stage: "won", wonAt: ago(70), value: "700", currency: "PLN" }),
  ]);
  const rule = await saveRule(memberId, null, { kind: "cpl_above", scope: "account:951", threshold: 1, windowDays: 3, channels: ["email"], active: true });
  if (!rule.ok) throw new Error(rule.error);
  await knowLeads();
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

/** Every figure, verdict and fact the app takes from leads, by the place that shows or uses it. */
async function figures() {
  const period = { since: addDays(TODAY, -9), until: TODAY };
  const scope = { kind: "account", id: "951" } as const;
  const object = { kind: "campaign" as const, id: "c951", name: "Zima", accountId: "951", accountName: "Sklep 951", currency: "PLN" } as Parameters<typeof sideFigures>[0];
  const facts = await loadFacts(account, DEFAULT_MANAGER_RULES, NOW);
  const tree = await adsTree(account, parseTreeFilters({ level: "ad" }, TODAY), DEFAULT_SCORE_RULES);
  const openCampaign = await adsTree(account, parseTreeFilters({ campaign: "c951" }, TODAY), DEFAULT_SCORE_RULES);
  const adPage = await adResults({ id: "9511", adAccountId: "951", timeZone: account.timeZone, currency: "PLN" });
  await db.delete(alert);
  await evaluateAlerts(NOW, { reach: async () => ({ ok: true, value: {} }) as never });
  const digest = await digestData("weekly", period, { since: addDays(TODAY, -19), until: addDays(TODAY, -10) });
  return {
    totals: await periodTotals(scope, period, false),
    currencyTotals: await periodTotals({ kind: "currency", currency: "PLN" }, period, true),
    yesterday: await sameTimeYesterday(scope, TODAY, NOW),
    byCampaign: await breakdown("campaign", scope, period),
    byAdset: await breakdown("adset", scope, period),
    byAd: await breakdown("ad", scope, period),
    byCreative: await breakdown("creative", scope, period),
    trend: await trend(scope, period),
    analysis: await analysisRows(account, { period, level: "ad", campaign: null, adset: null, status: null, format: null, tired: false }),
    analysisTotals: await accountTotals(account, period),
    treeRows: tree.rows,
    treeTotals: tree.totals,
    treeCampaign: [openCampaign.rows, openCampaign.totals],
    scores: await computeScores(account, DEFAULT_SCORE_RULES, TODAY, null),
    compare: await sideFigures(object, period),
    bestAds: await bestAds(object, period),
    alerts: await db.select({ subject: alert.subjectId, value: alert.value }).from(alert),
    generatorWinners: await winnerAds(),
    adPage: adPage.totals,
    adPageTrend: adPage.trend,
    digest: digest.currencies,
    digestWaiting: digest.uncontacted,
    planAds: facts.ads,
    planBudgets: facts.budgets,
    planTotals: [facts.leads14, facts.leads30],
    planCare: [facts.medianContactMinutes, facts.uncontactedOver24h],
    managerAccounts: (await managerAccounts()).filter((a) => a.id === "951"),
    form: (await formLeads(["f951"])).get("f951"),
    newLeads: await newLeadCount(),
    uncontacted: await uncontactedCount(),
    waiting: await waitingForContact(memberId, NOW),
  };
}

it("no figure, verdict, alert or plan changes when a lead that does not count comes in, and every one does when it counts", async () => {
  const without = await figures();
  // Everything a lead can carry, on the same ad, yesterday at a time that has passed: each figure would move.
  const [troll, waiting] = await db
    .insert(lead)
    .values([paid(YESTERDAY, { firstContactAt: ago(1), qualifiedAt: YESTERDAY, meetingBookedAt: YESTERDAY, noShowAt: YESTERDAY, inCrm: true, stage: "won", wonAt: YESTERDAY, value: "99999", currency: "PLN" }), paid(YESTERDAY, { ownerId: memberId, followUpAt: ago(2) })])
    .returning({ id: lead.id });
  const counted = await figures();
  expect((Object.keys(without) as (keyof typeof without)[]).filter((k) => JSON.stringify(without[k]) === JSON.stringify(counted[k]))).toEqual([]);
  expect(await setCounted([troll.id, waiting.id], false, memberId)).toEqual({ ok: true, ids: [troll.id, waiting.id].sort() });
  expect(await figures()).toEqual(without);
  expect(await setCounted([troll.id, waiting.id], true, memberId)).toMatchObject({ ok: true });
  expect(await figures()).toEqual(counted);
}, 60_000);

it("keeps the lead on the list with its own view, moves its version, says who did it, and changes nothing twice", async () => {
  const [row] = await db.insert(lead).values(paid(ago(2), { fullName: "Troll" })).returning();
  trollId = row.id;
  expect(await setCounted([trollId], false, memberId)).toEqual({ ok: true, ids: [trollId] });
  expect(await setCounted([trollId], false, memberId)).toEqual({ ok: true, ids: [] });
  const [after] = await db.select().from(lead).where(eq(lead.id, trollId));
  expect(after).toMatchObject({ version: row.version + 1, stage: "new", fullName: "Troll" });
  expect(after.excludedAt).not.toBeNull();
  expect(after.updatedAt.getTime()).toBeGreaterThan(row.updatedAt.getTime());
  expect(await db.select({ type: leadEvent.type, actorId: leadEvent.actorId, to: leadEvent.toValue }).from(leadEvent).where(eq(leadEvent.leadId, trollId))).toEqual([{ type: "counted", actorId: memberId, to: "false" }]);
  const all = await listLeads({});
  expect(all).toMatchObject({ total: 5, views: { all: 5, excluded: 1, uncontacted: 0 } });
  expect((await listLeads({ view: "excluded" })).rows.map((r) => r.id)).toEqual([trollId]);
  for (const bad of [[], ["x"], Array.from({ length: 51 }, () => trollId)]) expect(await setCounted(bad, false, memberId)).toEqual({ ok: false, error: "invalid" });
});

it("reminds nobody of a lead that does not count, also when the message was already waiting", async () => {
  const rows = await db.insert(lead).values([paid(ago(2)), paid(ago(3), { stage: "contacted", firstContactAt: ago(2), followUpAt: ago(1) }), paid(ago(4), { stage: "meeting_booked", firstContactAt: ago(3), meetingAt: ago(-0.5) })]).returning({ id: lead.id });
  const ids = rows.map((r) => r.id);
  await setCounted(ids, false, memberId);
  expect(await queueLeadReminders(NOW)).toEqual({ followUps: 0, sla: 0, meetings: 0 });
  await setCounted(ids, true, memberId);
  expect(await queueLeadReminders(NOW)).toEqual({ followUps: 1, sla: 1, meetings: 1 });
  await setCounted(ids, false, memberId);
  const sent: unknown[] = [];
  await sendPendingNotifications((async (mails: unknown[]) => {
    sent.push(...mails);
    return mails.map(() => null);
  }) as never);
  expect(sent).toEqual([]);
  expect(await db.$count(notification, inArray(notification.subjectId, ids))).toBe(3);
});

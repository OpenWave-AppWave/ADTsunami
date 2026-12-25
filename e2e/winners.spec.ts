import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, posted, signIn, test, toasts } from "./fixtures";
import { compose, knowLeads, sql } from "./mail";

// Winners and creative fatigue (feature 012) against the fake Meta in its `winners` scenario (e2e/fake-ads/server.mjs,
// WINNER_DAYS): Sklep Online (act_1001) over 14 days, 7101 PLN 210 with CTR falling in the last 3 days and frequency
// 3.5, 7102 PLN 280, 7103 PLN 140, 7104 PLN 10 today. With the leads stored here (7101: 10, 7102: 4, 7103: 7 with 2
// qualified) the account's CPL is 630 / 21 = PLN 30.00 (7104 is not for leads): 7103 (PLN 20) is a winner, 7101 (PLN 21) a tired winner,
// 7102 (PLN 70) a loser, 7104 is not judged. Runs last in the shared ads chain.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const t = en.winners;
const n = en.newAd.offer;
const badges = en.scores.badges;
const run = `${Date.now()}`;
const SHOTS = "e2e/results/screenshots";

const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const cli = (...args: string[]) => compose("exec", "-T", "web", "node", "cli.mjs", ...args).trim().split("\n").at(-1) ?? "";
// Each row's hand-off links name their ad for screen readers.
const link = (action: string, ad: string) => new RegExp(`^${action}\\W+${ad}$`);
const plain = (s: string) => s.replace(/[\u00a0\u202f\u2009\u2212]/g, (c) => (c === "\u2212" ? "-" : " "));

let page: Page;

async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

/** The tooltip a badge shows on keyboard focus (the badge's description while open), as plain text. */
async function reasonsOnFocus(badge: Locator) {
  // Radix closes a tooltip when the page scrolls: bring the badge into view before focusing it.
  await badge.scrollIntoViewIfNeeded();
  await badge.focus();
  let id: string | null = null;
  await expect.poll(async () => (id = await badge.getAttribute("aria-describedby"))).toBeTruthy();
  const tip = page.locator(`[id="${id}"]`);
  await expect(tip).toHaveRole("tooltip");
  const text = plain(await tip.innerText());
  await page.keyboard.press("Escape");
  return text;
}

let member: ReturnType<typeof createMember>;
test.beforeAll(async ({ browser }) => {
  sql(
    "delete from alert_rule; delete from ad_score; delete from ad_window; delete from lead; delete from ad; delete from adset; delete from reach_cache; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from zernio_delivery; delete from app_setting where name in ('zernio', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'ad_scoring'); update notification set sent_at = now() where sent_at is null;",
  );
  await fetch(`${FAKE}/__reset`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  await fetch(`${FAKE}/__scenario`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scenario: "winners" }) });
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.212.0.1" } });
  page = await context.newPage();
  member = createMember("winners");
  await signIn(page, member);
});

test.afterAll(async () => {
  await fetch(`${FAKE}/__scenario`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scenario: "ok" }) });
  sql("delete from app_setting where name = 'ad_scoring';");
});

test("after a sync the worker scores the ads: a winner, a tired winner, a loser and one without enough data", async () => {
  test.setTimeout(180_000);
  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill("0123456789abcdef0123456789abcdef");
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();

  const utc = "(now() at time zone 'utc')";
  sql(
    `insert into lead (meta_lead_id, source, ad_id, adset_id, campaign_id, ad_account_id, created_time, intake_at, sla_alerted_at, stage, first_contact_at, qualified_at)
      select 'w${run}-' || a.ad || '-' || g, 'native', a.ad, a.adset, '9001', '1001', ${utc} - (g % 14) * interval '1 day', now(), now(),
        case when g < a.q then 'qualified' else 'contacted' end, ${utc}, case when g < a.q then ${utc} end
      from (values ('7101', '8101', 10, 0), ('7102', '8101', 4, 0), ('7103', '8102', 7, 2)) a(ad, adset, n, q), generate_series(0, a.n - 1) g;`,
  );
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect.poll(() => value("select tracked from ad_account where id = '1001';")).toBe("t");
  cli("ads-sync");
  knowLeads();
  sql("update ad_account set scored_at = null;");
  cli("ads-sync");
  await expect.poll(() => value("select string_agg(ad_id || ':' || badge || ':' || tired, ',' order by ad_id) from ad_score where ad_account_id = '1001';"), { timeout: 120_000, intervals: [2_000] }).toBe(
    "7101:winner:true,7102:loser:false,7103:winner:false,7104:learning:false",
  );
  // Frequency from one ad-level reach read for the last 7 days.
  expect(value("select frequency from ad_score where ad_id = '7101';")).toBe("3.5000");
});

test("gallery cards show the badges, with their reasons on keyboard focus", async () => {
  await page.goto("/analysis/details?account=1001&view=cards");
  const gallery = page.getByRole("region", { name: en.adAccount.analysis.results.titles.ad, exact: true });
  const card = (name: string) => gallery.getByRole("listitem").filter({ has: page.getByRole("link", { name }) });
  const winner = card("Zima - remarketing").getByRole("button", { name: badges.winner });
  // A winner by both CPL and cost per qualified lead (2 qualified: PLN 70.00 vs 630 / 2).
  expect((await reasonsOnFocus(winner)).split("\n").filter(Boolean)).toEqual([
    "CPL PLN 20.00 vs account average PLN 30.00 (-33%)",
    "Cost per qualified lead PLN 70.00 vs account average PLN 315.00 (-78%)",
  ]);
  await expect(card("Zima - wideo").getByRole("button", { name: badges.loser })).toBeVisible();
  // Cards carry the analysis verdict too, in place of the same words from the score: an awareness ad is not judged by leads.
  await expect(card("Marka - film")).toContainText(en.adAccount.analysis.lanes.otherGoal);
  await expect(card("Marka - film").getByRole("button", { name: badges.learning })).toHaveCount(0);
  const tired = card("Zima - karuzela").getByRole("button", { name: badges.tired });
  await expect(card("Zima - karuzela").getByRole("button", { name: badges.winner })).toBeVisible();
  const why = await reasonsOnFocus(tired);
  expect(why).toContain("Frequency over 7 days: 3.5");
  expect(why).toContain("CTR over 3 days 1.2% vs 3% in the 7 days before (-60%)");
  // The ad page lists every reason in words.
  await card("Zima - karuzela").getByRole("link").click();
  const score = page.getByRole("region", { name: en.ads.score.title });
  await expect(score.getByRole("listitem")).toHaveCount(3);
  await expect(score).toContainText("CPL PLN 21.00 vs account average PLN 30.00");
});

test("statistics by ad and the dashboard show the same badges", async () => {
  await page.goto("/stats?scope=account%3A1001&level=ad");
  const row = (name: string) => page.getByRole("main").getByRole("table").locator("tbody tr").filter({ has: page.getByRole("link", { name, exact: true }) });
  await expect(row("Zima - wideo").getByRole("button", { name: badges.loser })).toBeVisible();
  await expect(row("Zima - remarketing").getByRole("button", { name: badges.winner })).toBeVisible();
  await expect(row("Zima - karuzela").getByRole("button", { name: badges.tired })).toBeVisible();
  await page.goto("/?scope=account%3A1001");
  const ads = page.getByRole("region", { name: en.dashboard.ads.title, exact: true });
  await expect(ads.getByRole("list", { name: en.dashboard.ads.top, exact: true }).getByRole("button", { name: badges.winner }).first()).toBeVisible();
});

test("the winners page lists winners most improved first, with filters", async () => {
  await page.goto("/");
  await page.getByRole("navigation", { name: en.nav.label }).getByRole("link", { name: en.nav.campaigns }).click();
  await page.getByRole("navigation", { name: en.campaigns.sections.label }).getByRole("link", { name: en.campaigns.sections.winners }).click();
  await expect(page).toHaveURL(/\/winners$/);
  const rows = page.getByRole("main").getByRole("table").locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Zima - remarketing");
  await expect(rows.first()).toContainText("Sklep Online");
  await expect(rows.nth(1)).toContainText("Zima - karuzela");
  await expect(rows.nth(1).getByRole("button", { name: badges.tired })).toBeVisible();
  await expect(rows.nth(1).getByRole("link", { name: link(t.refresh, "Zima - karuzela") })).toBeVisible();
  await expect(rows.first().getByRole("link", { name: new RegExp(t.refresh) })).toHaveCount(0);

  await page.getByRole("checkbox", { name: t.filters.hideTired, exact: true }).check();
  await expect(page).toHaveURL(/tired=hide/);
  await expect(rows).toHaveCount(1);
  // Over the last 7 days the account's CPL is 315 / 18 = PLN 17.50: only 7103 (PLN 10) is a winner.
  await choose(page, t.filters.window, "7");
  await expect(page).toHaveURL(/window=7/);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("PLN 10.00");
});

test("“Make one like it” starts a new ad from the winner", async () => {
  await page.goto("/winners");
  await page.getByRole("link", { name: link(t.use, "Zima - remarketing") }).click();
  await expect(page).toHaveURL(/\/generator\/new\?winner=7103$/);
  // What it starts from is open.
  await expect(page.getByLabel(n.startFrom.ad, { exact: true })).toContainText("Zima - remarketing");
  await page.getByLabel(n.label, { exact: true }).fill("Remarketing koszyka z rabatem na zimę.");
  // "Next" without an AI key, which other specs may leave or not.
  await page.locator('main button[type="submit"]').click();
  await expect(page).toHaveURL(/\/generator\/[0-9a-f-]{36}\?step=text$/);
  expect(value(`select reference_ad_id from ad_brief where name = 'Based on: Zima - remarketing' order by created_at desc limit 1;`)).toBe("7103");
});

test("“Refresh creative” on a tired winner asks for a new variant of it", async () => {
  await page.goto("/winners");
  await page.getByRole("link", { name: link(t.refresh, "Zima - karuzela") }).click();
  await expect(page).toHaveURL(/\/generator\/new\?winner=7101&refresh=1$/);
  await expect(page.getByText(n.startFrom.refresh)).toBeVisible();
  await page.getByText(n.details.title, { exact: true }).click();
  await expect(page.getByLabel(n.details.name, { exact: true })).toHaveValue("Refresh: Zima - karuzela");
  await expect(page.getByLabel(en.generator.fields.industryNotes, { exact: true })).toHaveValue(/^New variant of the ad “Zima - karuzela”/);
});

test("the team sets the scoring rules on the lead settings page", async () => {
  knowLeads();
  await page.goto("/settings/leads");
  const section = page.getByRole("region", { name: en.leadSettings.scoring.title });
  await expect(posted(section, "windowDays")).toHaveValue("14");
  await section.getByLabel(en.leadSettings.scoring.fields.tiredFrequency, { exact: true }).fill("4");
  await section.getByRole("button", { name: en.leadSettings.scoring.save }).click();
  await expect(section.getByText(en.leadSettings.scoring.saved)).toBeVisible();
  expect(JSON.parse(value("select value from app_setting where name = 'ad_scoring';"))).toMatchObject({ windowDays: 14, tiredFrequency: 4, winnerRatio: 0.8 });
  // Every account is scored again at the next round (the worker's or this one): frequency 3.5 is no longer tired.
  cli("ads-sync");
  await expect.poll(() => value("select tired from ad_score where ad_id = '7101';")).toBe("f");
  sql("delete from app_setting where name = 'ad_scoring'; update ad_account set scored_at = null;");
  cli("ads-sync");
  await expect.poll(() => value("select tired from ad_score where ad_id = '7101';")).toBe("t");
});

test("the new pages have no WCAG 2.1 AA violations and fit a phone screen", async () => {
  test.setTimeout(150_000);
  const pages = { winners: "/winners", gallery: "/analysis/details?account=1001&view=cards", ad: "/ads/7101", settings: "/settings/leads#ad-scoring", handoff: "/generator/new?winner=7101&refresh=1" };
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const path of Object.values(pages)) {
      await page.goto(path);
      await audit();
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, path] of Object.entries(pages)) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}`).toBe(true);
      const file = `${SHOTS}/012-${name}-${width}.png`;
      // The scoring rules are one section of a long settings page.
      await (name === "settings" ? page.locator("#ad-scoring").screenshot({ path: file }) : page.screenshot({ path: file, fullPage: true }));
    }
  }
});

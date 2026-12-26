import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, type Member, posted, signIn, test, toasts } from "./fixtures";
import { compose, knowLeads, sql } from "./mail";
import { FAKE } from "./stack";

// The home dashboard (feature 011) against the fake Meta (compose.dev.yaml, service fake-ads). Sklep Online (act_1001,
// native) is tracked and synced: PLN 120.50 yesterday and PLN 109.50 today (e2e/fake-ads/server.mjs, AD_DAYS), PLN
// 230.00 over 7 days. Four leads are stored here: ad 7101 two days and 90 minutes ago, ad 7102 ten minutes ago (all
// three never contacted), ad 7103 twenty minutes ago (contacted, the member's follow-up an hour overdue). Cost per lead
// over 7 days: PLN 50.00 of the campaign for leads (PLN 200.00; Brand awareness is for something else), 7103 PLN 34.50, 7101 PLN 55.00, 7102 PLN 55.50.
test.describe.configure({ mode: "serial" });

const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const t = en.dashboard;
const ts = en.stats;
const run = `${Date.now()}`;
const HOME = "/?scope=account%3A1001";
const TILES = ["spend", "leads", "cpl", "meetings", "costPerMeeting", "qualified", "costPerQualified", "won", "cac"] as const;

const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const cli = (...args: string[]) => compose("exec", "-T", "web", "node", "cli.mjs", ...args).trim().split("\n").at(-1) ?? "";
const plain = (s: string) => s.replace(/[\u00a0\u202f\u2009]/g, " ");

let page: Page;
let member: Member;

const tile = (name: string) => page.getByRole("group", { name, exact: true });
const card = (title: string) => page.getByRole("region", { name: title, exact: true });

async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

/** The value shown on each /stats tile, to compare with the dashboard's. */
async function statsValues(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const key of TILES) out[key] = plain(await tile(ts.tiles[key]).locator("p").nth(1).innerText());
  return out;
}

/** The dashboard shows meetings, qualified and won as funnel steps, the rest as figures. */
const FUNNEL_STEPS = new Set<string>(["meetings", "qualified", "won"]);
const funnelStep = (label: string) => page.getByRole("list", { name: t.funnel.title }).getByRole("listitem").filter({ hasText: new RegExp(`^\\s*${label}`) });

async function expectTiles(values: Record<string, string>) {
  for (const key of TILES) {
    if (FUNNEL_STEPS.has(key)) {
      await expect(funnelStep(ts.tiles[key]).getByText(values[key], { exact: true }).first(), ts.tiles[key]).toBeVisible();
      continue;
    }
    const shown: Locator = tile(ts.tiles[key]).locator("p").nth(1);
    await expect.poll(async () => plain(await shown.innerText()), ts.tiles[key]).toContain(values[key]);
  }
}

test.beforeAll(async ({ browser }) => {
  sql(
    "delete from alert_rule; delete from lead; delete from ad; delete from adset; delete from reach_cache; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from zernio_delivery; delete from app_setting where name in ('zernio', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', 'ad_scoring'); update notification set sent_at = now() where sent_at is null;",
  );
  await fetch(`${FAKE}/__reset`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.207.0.1" } });
  page = await context.newPage();
  member = createMember("dashboard");
  await signIn(page, member);
});

test.afterAll(() => {
  sql("delete from alert_rule; delete from app_setting where name = 'ad_scoring'; update meta_connection set status = 'ok', problem = null;");
});

test("the empty states lead from connecting Meta to tracking an account and its first sync", async () => {
  test.setTimeout(180_000);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(t.title);
  await expect(page.getByRole("heading", { name: t.empty.connectTitle })).toBeVisible();
  await page.getByRole("link", { name: t.empty.connectAction }).click();
  await expect(page).toHaveURL(/\/integrations$/);

  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill("0123456789abcdef0123456789abcdef");
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();

  await page.goto("/");
  await expect(page.getByRole("heading", { name: t.empty.trackTitle })).toBeVisible();
  await expect(page.getByRole("link", { name: t.empty.trackAction })).toHaveAttribute("href", "/accounts");

  // Held so the worker cannot finish the first sync while the page is checked.
  sql("update ad_account set sync_locked_until = now() + interval '10 minutes' where id = '1001';");
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  // The box ticks at once; the save follows.
  await expect.poll(() => value("select tracked from ad_account where id = '1001';")).toBe("t");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: t.empty.syncTitle })).toBeVisible();

  sql("update ad_account set sync_locked_until = null where id = '1001';");
  cli("ads-sync");
  await expect.poll(() => value("select count(*) from ad_account where id = '1001' and last_synced_at is not null;"), { timeout: 90_000, intervals: [2_000] }).toBe("1");
  const memberId = value(`select id from "user" where email = '${member.email}';`);
  const utc = "(now() at time zone 'utc')";
  sql(
    `insert into lead (meta_lead_id, source, ad_id, adset_id, campaign_id, ad_account_id, created_time, intake_at, form_name, full_name, email, stage, first_contact_at, owner_id, follow_up_at) values
      ('${run}1', 'native', '7101', '8101', '9001', '1001', ${utc} - interval '3000 minutes', now(), 'Formularz zimowy', 'Ala Pulpitowa', 'ala.${run}@example.com', 'new', null, null, null),
      ('${run}2', 'native', '7101', '8101', '9001', '1001', ${utc} - interval '90 minutes', now(), 'Formularz zimowy', 'Bartek Pulpitowy', 'bartek.${run}@example.com', 'new', null, null, null),
      ('${run}3', 'native', '7102', '8101', '9001', '1001', ${utc} - interval '10 minutes', now(), null, 'Celina Pulpitowa', 'celina.${run}@example.com', 'new', null, null, null),
      ('${run}4', 'native', '7103', '8102', '9001', '1001', ${utc} - interval '20 minutes', now(), 'Formularz zimowy', 'Darek Pulpitowy', 'darek.${run}@example.com', 'contacted', ${utc}, '${memberId}', ${utc} - interval '1 hour');`,
  );
  // The worker reads what an ad shows a little later; ads that lead to a website have no part in the cost of a lead.
  knowLeads();
});

test("the last 7 days: the key numbers match the statistics for the same window", async () => {
  await page.goto("/");
  await choose(page, t.filters.scope, "account:1001");
  await expect(page).toHaveURL(/scope=account%3A1001/);
  await expect(posted(page, "period")).toHaveValue("7d");
  await expect(page.getByLabel(t.filters.periodsLabel, { exact: true })).toHaveText(t.filters.periods["7d"]);
  await expect(page.getByRole("region", { name: t.filters.label }).getByText("vs the previous 7 days")).toBeVisible();
  await expect(tile(ts.tiles.spend)).toContainText("PLN 230.00");
  await expect(tile(ts.tiles.leads)).toContainText("4");
  await expect(tile(ts.tiles.cpl)).toContainText("PLN 50.00");

  await page.getByRole("link", { name: t.statsLink }).click();
  await expect(page).toHaveURL(/\/stats\?scope=account%3A1001&period=7d$/);
  const stats = await statsValues();
  expect(stats.spend).toBe("PLN 230.00");
  await page.goto(HOME);
  await expectTiles(stats);
  await expect(page.getByRole("region", { name: new RegExp(`^${t.trend.title}`) })).toBeVisible();
});

test("the funnel runs from leads in the stage colours, and the spend bars read out a day by keyboard and as a table @screen:home @component:funnel @component:day-bars", async () => {
  await page.goto(HOME);
  const steps = page.getByRole("list", { name: t.funnel.title }).getByRole("listitem");
  await expect(steps.first()).toContainText(ts.tiles.leads);
  await expect(steps.first()).toContainText("100% of leads");
  await expect(steps.nth(1)).toContainText(ts.tiles.meetings);

  const trend = page.getByRole("region", { name: new RegExp(`^${t.trend.title}`) });
  const bars = trend.getByRole("group", { name: /^Daily spend, / });
  await expect(trend).toContainText("Total in the period: PLN 230.00");
  await bars.focus();
  await page.keyboard.press("Home");
  await expect(trend.locator("[aria-live=polite]")).toHaveText(/^.+: PLN\s\d/);
  await page.keyboard.press("ArrowRight");
  await expect(trend.locator("[aria-live=polite]")).not.toContainText("Total in the period");

  await trend.getByRole("button", { name: en.chart.showTable }).click();
  await expect(trend.getByRole("table")).toBeVisible();
  await expect(trend.getByRole("table").getByRole("row").first()).toContainText("PLN");
});

test("today: compared with yesterday at this time, numbers as the statistics show for today", async () => {
  await page.goto(HOME);
  await choose(page, t.filters.periodsLabel, "today");
  await expect(page).toHaveURL(/period=today/);
  await expect(page.getByRole("region", { name: t.filters.label }).getByText(t.compare.today)).toBeVisible();
  await expect(tile(ts.tiles.spend)).toContainText("PLN 109.50");
  // Leads are compared up to this hour; how much of a day is spent by now nobody knows, and the page says so.
  await expect(page.getByText(en.analysis.sameHourLeads)).toBeVisible();
  await expect(tile(ts.tiles.spend).getByText(/vs yesterday at this time/)).toHaveCount(0);

  const today = value("select to_char(now() at time zone 'Europe/Warsaw', 'YYYY-MM-DD');");
  await page.getByRole("link", { name: t.statsLink }).click();
  await expect(page).toHaveURL(new RegExp(`/stats\\?scope=account%3A1001&period=custom&since=${today}&until=${today}$`));
  const stats = await statsValues();
  await page.goto(`${HOME}&period=today`);
  await expectTiles(stats);
});

test("wider periods: 30 days and a custom range match the statistics, a broken range falls back to 7 days", async () => {
  await page.goto(HOME);
  await choose(page, t.filters.periodsLabel, "30d");
  await expect(page).toHaveURL(/period=30d/);
  await expect(page.getByRole("region", { name: t.filters.label }).getByText("vs the previous 30 days")).toBeVisible();
  await page.getByRole("link", { name: t.statsLink }).click();
  await expect(page).toHaveURL(/\/stats\?scope=account%3A1001&period=30d$/);
  const month = await statsValues();
  await page.goto(`${HOME}&period=30d`);
  await expectTiles(month);

  // A custom range: the dates appear, the numbers match the statistics for the same days.
  const today = value("select to_char(now() at time zone 'Europe/Warsaw', 'YYYY-MM-DD');");
  const since = value("select to_char((now() at time zone 'Europe/Warsaw')::date - 2, 'YYYY-MM-DD');");
  await choose(page, t.filters.periodsLabel, "custom");
  // Typed dates are read on Enter (DateField, owner #28), as a native date input committed its value.
  await page.getByLabel(ts.filters.since, { exact: true }).fill(since);
  await page.getByLabel(ts.filters.since, { exact: true }).press("Enter");
  await expect(posted(page, "since")).toHaveValue(since);
  await page.getByLabel(ts.filters.until, { exact: true }).fill(today);
  await page.getByLabel(ts.filters.until, { exact: true }).press("Enter");
  await expect(page).toHaveURL(new RegExp(`period=custom&since=${since}&until=${today}`));
  await expect(page.getByRole("region", { name: t.filters.label }).getByText("vs the previous 3 days")).toBeVisible();
  await page.getByRole("link", { name: t.statsLink }).click();
  await expect(page).toHaveURL(new RegExp(`/stats\\?scope=account%3A1001&period=custom&since=${since}&until=${today}$`));
  const custom = await statsValues();
  await page.goto(`${HOME}&period=custom&since=${since}&until=${today}`);
  await expectTiles(custom);

  // The end after the start: the last 7 days are shown and the range is marked.
  await page.goto(`${HOME}&period=custom&since=${today}&until=${since}`);
  // Scoped to the region: right after a load React can still hold the streamed page in a hidden copy.
  await expect(page.getByRole("region", { name: t.filters.label }).getByText(t.filters.rangeInvalid)).toBeVisible();
  await expect(page.getByLabel(ts.filters.since, { exact: true })).toHaveAttribute("aria-invalid", "true");
  await expect(tile(ts.tiles.spend)).toContainText("PLN 230.00");
});

test("waiting for contact: counts by waiting time, overdue follow-ups and the oldest leads by first name only @screen:home", async () => {
  await page.goto(HOME);
  const waiting = card(t.waiting.title);
  const ages = waiting.getByRole("list", { name: t.waiting.agesLabel });
  await expect(ages.getByRole("link", { name: /^3 leads over 5 min$/ })).toBeVisible();
  await expect(ages.getByRole("link", { name: /^2 leads over 1 h$/ })).toBeVisible();
  await expect(ages.getByRole("link", { name: /^1 lead over 24 h$/ })).toBeVisible();
  await expect(waiting.getByRole("link", { name: `${t.waiting.followUps} 1` })).toHaveAttribute("href", "/leads?view=today&owner=mine");
  const oldest = waiting.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Formularz zimowy" }) });
  await expect(oldest.first()).toContainText(/waiting 2 d \d+ h/);
  // A person is recognised by first name; the surname and contact data stay on the lead page.
  await expect(oldest.first()).toContainText("Ala");
  await expect(waiting).not.toContainText("Pulpitow");
  await expect(waiting).not.toContainText("@example.com");

  await ages.getByRole("link", { name: /over 1 h$/ }).click();
  await expect(page).toHaveURL(/\/leads\?view=uncontacted&age=1h$/);
  await expect(page.getByRole("main").locator("tbody tr")).toHaveCount(2);
});

test("best and worst ads by cost per lead, among ads with enough data by the team's rules, link to the ad page @screen:home @component:thumb", async () => {
  // Only ads whose leads are known are ranked.
  knowLeads();
  await page.goto(HOME);
  const ads = card(t.ads.title);
  // Default rules: enough data from 2 × PLN 50.00 spend or 5 leads, which only 7101 has (PLN 110.00).
  const top = ads.getByRole("list", { name: t.ads.top, exact: true }).getByRole("listitem");
  await expect(top).toHaveCount(1);
  await expect(top).toContainText("Zima - karuzela");
  // From half the average cost per lead (PLN 25.00): every ad with a lead counts.
  sql(`insert into app_setting (name, value) values ('ad_scoring', '{"minSpendMultiple":0.5}');`);
  await page.reload();
  const best = ads.getByRole("listitem").filter({ hasText: "Zima - remarketing" });
  await expect(best).toContainText("CPL PLN 34.50");
  // Best first, worst first: 7103, 7101 on top; 7102 at the bottom; 7104 has no lead.
  const bottom = ads.getByRole("list", { name: t.ads.bottom, exact: true }).getByRole("listitem");
  await expect(top).toHaveCount(2);
  await expect(top.first()).toContainText("Zima - remarketing");
  await expect(top.nth(1)).toContainText("Zima - karuzela");
  await expect(bottom).toHaveCount(1);
  await expect(bottom).toContainText("Zima - wideo");
  await expect(ads).not.toContainText("Marka - film");
  // Every ad shows its picture or a named tile, never an empty box: a broken image falls through to the next source.
  for (const item of await ads.getByRole("listitem").all()) {
    const pic = item.getByRole("img").first();
    await expect(pic).toHaveAccessibleName(/\S/);
    await expect.poll(() => pic.evaluate((el) => !(el instanceof HTMLImageElement) || (el.complete && el.naturalWidth > 0))).toBe(true);
  }
  await best.getByRole("link", { name: "Zima - remarketing" }).click();
  await expect(page).toHaveURL(/\/ads\/7103$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Zima - remarketing");
});

test("alerts: all clear, then an open alert with a link to its account", async () => {
  test.setTimeout(120_000);
  knowLeads();
  await page.goto(HOME);
  const alerts = card(t.alerts.title);
  await expect(alerts.getByText(t.alerts.ok)).toBeVisible();

  // The lead campaigns' cost per lead over 7 days is PLN 50 (the awareness campaign's spend is left out): a PLN 40 rule holds.
  sql(`insert into alert_rule (kind, scope_account_id, threshold, window_days, channels) values ('cpl_above', '1001', 40, 7, '{email}');`);
  cli("evaluate-alerts");
  await page.reload();
  await expect(alerts.getByRole("listitem")).toHaveCount(1);
  await expect(alerts).toContainText(en.alerts.kinds.cpl_above.name);
  await expect(alerts.getByRole("link", { name: "Account: Sklep Online" })).toHaveAttribute("href", "/accounts/1001");
  await alerts.getByRole("link", { name: t.alerts.all.replace("{count}", "1") }).click();
  await expect(page).toHaveURL(/\/alerts$/);
});

test("sync: the last sync per connection, and a connection that needs reconnecting links to Integrations", async () => {
  await page.goto(HOME);
  const sync = card(t.sync.title);
  await expect(sync.getByText(t.sync.kinds.native)).toBeVisible();
  await expect(sync).toContainText(/Last sync/);

  sql("update meta_connection set status = 'needs_reconnect' where kind = 'native';");
  try {
    await page.reload();
    await expect(sync.getByText(t.sync.needsReconnect)).toBeVisible();
    await sync.getByRole("link", { name: t.sync.reconnect }).click();
    await expect(page).toHaveURL(/\/integrations$/);
  } finally {
    sql("update meta_connection set status = 'ok', problem = null where kind = 'native';");
  }
});

test("the dashboard has no WCAG 2.1 AA violations and fits a phone screen", async () => {
  test.setTimeout(120_000);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(HOME);
    await audit();
    await page.goto(`${HOME}&period=today`);
    await audit();
  }
  await page.emulateMedia({ colorScheme: "light" });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(HOME);
    await page.waitForLoadState("networkidle");
    // The page never scrolls sideways (DESIGN.md: tables scroll inside their own panel).
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await test.info().attach(`dashboard-${width}.png`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
});

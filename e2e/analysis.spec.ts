import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, openFields, signIn, test, toasts } from "./fixtures";
import { compose, knowLeads, sql } from "./mail";

// The analysis panel (feature 027) against the fake Meta. This week, from the sync: the winter campaign (9001) spent
// PLN 200.00 and the awareness one (9002) PLN 30.00. The week before is written here: PLN 120.00 of the winter campaign
// for 12 leads and PLN 60.00 of "Wiosna" (9003), stopped since, for 2. With 10 leads now, a lead went from PLN 12.86
// (180 / 14) to PLN 20.00.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const SHOTS = "e2e/results/screenshots";
const t = en.analysis;
const fake = (path: string, body: object) => fetch(`${FAKE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const plain = (text: string | null) => (text ?? "").replace(/[\u00a0\u202f]/g, " ").replace(/\s+/g, " ").trim();

let page: Page;
const region = (name: string) => page.getByRole("region", { name, exact: true });
const figure = (name: string) => region(t.resultTitle).getByRole("group", { name, exact: true });
const tabs = () => page.getByRole("navigation", { name: t.tabs.label });
async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}
const ADDED = "delete from lead where meta_lead_id like 'e2e-panel-%'; delete from ad_day where ad_id = '7190'; delete from ad where id = '7190'; delete from campaign where id = '9003'; delete from analysis_view where name = 'Panel: stop';";

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  sql(
    "delete from ad_score; delete from ad_window; delete from lead; delete from ad_day; delete from campaign_day; delete from adset; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from app_setting where name in ('zernio', 'zernio_webhook');",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.227.0.1" } });
  page = await context.newPage();
  const member = createMember("panel");
  await signIn(page, member);
  await page.goto("/analysis");
  await expect(page.getByRole("heading", { name: en.campaigns.empty.noAccountsTitle })).toBeVisible();

  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await openFields(meta);
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill("0123456789abcdef0123456789abcdef");
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText(/Connected to Meta/).first()).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await expect
    .poll(() => {
      compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync");
      return value("select last_synced_at is not null and sync_requested_at is null from ad_account where id = '1001';");
    })
    .toBe("t");
  sql(`${ADDED}
    insert into campaign (id, ad_account_id, name, objective, status) values ('9003', '1001', 'Wiosna', 'OUTCOME_LEADS', 'paused');
    insert into ad (id, ad_account_id, campaign_id, adset_id, name, status) values ('7190', '1001', '9003', '8190', 'Wiosna - obraz', 'paused');
    insert into ad_day (ad_id, day, ad_account_id, campaign_id, adset_id, spend, impressions, clicks, link_clicks)
      select x.ad, (now() at time zone 'Europe/Warsaw')::date - 9, '1001', x.campaign, x.adset, x.spend, x.spend * 50, x.spend, x.spend from (values ('7101', '9001', '8101', 80), ('7103', '9001', '8102', 40), ('7190', '9003', '8190', 60)) x(ad, campaign, adset, spend)
      on conflict (ad_id, day) do update set spend = excluded.spend;
    insert into lead (meta_lead_id, source, ad_id, adset_id, campaign_id, ad_account_id, created_time)
      select 'e2e-panel-' || x.ad || '-' || x.back || '-' || g, 'native', x.ad, x.adset, x.campaign, '1001', now() at time zone 'utc' - x.back * interval '1 day'
      from (values ('7101', '8101', '9001', 0, 4), ('7102', '8101', '9001', 0, 1), ('7103', '8102', '9001', 0, 5), ('7101', '8101', '9001', 9, 8), ('7103', '8102', '9001', 9, 4), ('7190', '8190', '9003', 9, 2)) x(ad, adset, campaign, back, n), generate_series(1, x.n) g;`);
  knowLeads();
});

test.afterAll(() => {
  sql(ADDED);
});

test("the menu opens the overview: one sentence, the figures with their change, reach read afterwards", async () => {
  await page.goto("/");
  await page.getByRole("navigation", { name: en.nav.label }).getByRole("link", { name: en.nav.analysis, exact: true }).click();
  await expect(page).toHaveURL(/\/analysis$/);
  await expect(page.getByText("Worse: a lead costs PLN 20.00, about 56% more, and there are 10 leads from forms, 4 fewer.")).toBeVisible();
  await expect(figure(en.campaigns.columns.spend)).toContainText("230.00");
  await expect(figure(en.campaigns.columns.cpl)).toContainText(en.stats.delta.worse);
  await expect(figure(en.campaigns.columns.reach)).toContainText("12,345");
  // Today is not over: people reached have no fair period to be held against.
  await expect(figure(en.campaigns.columns.reach)).toContainText(t.reach.running);
  await expect(page.getByText(t.sameHour)).toBeVisible();
  // Awareness spends too, which says nothing about the cost of a lead.
  await expect(region(t.resultTitle)).toContainText("PLN 30.00");
  await audit();
});

test("what changed adds up to the account's change; every part opens what it is about", async () => {
  const changes = region(t.changes.title);
  const rows = changes.getByRole("table").locator("tbody tr:visible");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "Wiosna" })).toContainText(t.changes.kinds.stopped);
  const cost = async (row: ReturnType<typeof rows.nth>) => Number(plain(await row.locator("td").nth(1).innerText()).match(/^([+-]?)PLN ([\d.]+)/)?.slice(1).join(""));
  const total = changes.getByRole("table").locator("tfoot tr:visible");
  expect(await cost(total)).toBe(7.14);
  expect((await cost(rows.nth(0))) + (await cost(rows.nth(1)))).toBeCloseTo(7.14, 1);
  await expect(rows.getByRole("link", { name: "Zimowa wyprzedaż" })).toHaveAttribute("href", "/campaigns?account=1001&period=7d&level=adset&campaign=9001");

  await expect(region(t.funnel.title).getByRole("listitem")).toHaveCount(6);
  await expect(region(t.ads.title).getByRole("listitem").filter({ hasText: "Zima - remarketing" }).getByRole("link")).toHaveAttribute("href", "/ads/7103");
  // The account also pays for awareness, so Meta's results are of two kinds and are not judged.
  await expect(region(t.segments.title)).toContainText(t.segments.mixed);
  // Read from Meta only once someone gets there.
  await expect(region(t.segments.title).getByRole("button", { name: en.ads.breakdown.show })).toBeVisible();
  await region(t.segments.title).scrollIntoViewIfNeeded();
  await expect(region(t.segments.title).getByRole("row", { name: /Facebook Feed/ })).toContainText("PLN 60.00");
});

test("the period and the account are in the address, and stay between the tabs", async () => {
  await choose(page, t.period, "30d");
  await expect(page).toHaveURL(/account=1001&period=30d|period=30d/);
  // Synced a moment ago, the account has its last 30 days and nothing before them.
  await expect(region(t.changes.title)).toContainText(t.changes.noBefore);
  await expect(page.getByRole("link", { name: t.stored.fetch })).toHaveAttribute("href", "/accounts/1001#backfill-title");
  await tabs().getByRole("link", { name: t.tabs.details }).click();
  await expect(page).toHaveURL(/\/analysis\/details\?account=1001&period=30d$/);
  await expect(page.getByRole("region", { name: en.adAccount.analysis.title, exact: true })).toBeVisible();
  await audit();
  await page.goto("/analysis?account=424242");
  await expect(page.getByRole("heading", { name: t.unknownAccount.title })).toBeVisible();
});

test("an old address of the analysis keeps its filters, and a saved view opens in the new place", async () => {
  await page.goto("/accounts/1001?level=campaign&period=7d&sort=cpl&utm=x");
  await expect(page).toHaveURL(/\/analysis\/details\?account=1001&period=7d&level=campaign&sort=cpl$/);
  await expect(page.getByRole("table").locator("th[aria-sort]")).toContainText(en.adAccount.analysis.results.columns.cpl);
  await page.goto("/accounts/1001?level=ad&period=7d&view=cards&page=3");
  await expect(page).toHaveURL(/\/analysis\/details\?.*page=3/);
  sql("insert into analysis_view (name, query) values ('Panel: stop', 'period=7d&lane=stop');");
  await page.goto("/analysis/details?account=1001");
  await page.getByRole("link", { name: "Panel: stop", exact: true }).click();
  await expect(page).toHaveURL(/\/analysis\/details\?account=1001&period=7d&lane=stop$/);
  await expect(page.getByRole("link", { name: "Panel: stop", exact: true })).toHaveAttribute("aria-current", "true");

  // Without filters the account's page stays, and leads here.
  await page.goto("/accounts/1001");
  await page.getByRole("main").getByRole("link", { name: en.nav.analysis, exact: true }).click();
  await expect(page).toHaveURL(/\/analysis\?account=1001$/);
});

test("a read of Meta that fails says so in its own place and leaves the rest", async () => {
  sql("delete from period_cache; delete from breakdown_cache;");
  await fake("/__scenario", { scenario: "period_fails" });
  await page.route("**/api/breakdowns?*", (route) => route.fulfill({ status: 502, json: { ok: false, error: "meta_unavailable" } }));
  await page.goto("/analysis?account=1001&period=this_month");
  await expect(figure(en.campaigns.columns.reach)).toContainText(t.reach.unavailable);
  await region(t.segments.title).scrollIntoViewIfNeeded();
  await expect(region(t.segments.title).getByText(en.ads.breakdown.errors.meta_unavailable)).toBeVisible();
  await expect(figure(en.campaigns.columns.spend)).toContainText("PLN");
  await fake("/__scenario", { scenario: "ok" });
  await page.unroute("**/api/breakdowns?*");
  await region(t.segments.title).getByRole("button", { name: en.ads.breakdown.retry }).click();
  await expect(region(t.segments.title).getByRole("table")).toBeVisible();
});

test("it reads well on a phone and a wide screen, in light and dark, and the menu fits", async () => {
  test.setTimeout(120_000);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto("/analysis?account=1001");
      await audit();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}`).toBe(true);
      await page.screenshot({ path: `${SHOTS}/027-analysis-${width}-${colorScheme}.png`, fullPage: true });
      if (width === 390) {
        await page.getByRole("button", { name: en.shell.menu, exact: true }).click();
        for (const name of [en.nav.analysis, en.nav.team]) await expect(page.getByRole("dialog").getByRole("link", { name, exact: true })).toBeInViewport({ ratio: 1 });
        await page.keyboard.press("Escape");
      } else expect(await page.locator("aside > div").evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
});

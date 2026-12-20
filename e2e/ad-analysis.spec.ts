import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { createMember, expect, signIn, test, type FakeRequest } from "./fixtures";
import { compose, sql } from "./mail";

// Ad analysis, phase A (feature 020) against the fake Meta (e2e/fake-ads/server.mjs). Sklep Online (act_1001, native) is
// tracked and synced: the video ad 7102 ("Zima - wideo") has PLN 55.50, 4,000 impressions and 105 clicks over the two
// synced days, so the fake's new fields give 63 link clicks, 42 landing page views, 1,200 3-second plays and 400
// ThruPlays (hook rate 30 %, hold rate 33.33 %, CPM PLN 13.88). Its breakdowns are the fake's fixed three segments per
// dimension. Older data exists back to the first day of the month two months before this one (UTC), and the month
// before that is empty. Runs in the shared ads chain (it resets the ads tables and the fake).
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const tb = en.adAccount.backfill;
const tm = en.ads.page.metrics;
const tp = en.ads.breakdown;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const adsSync = () => JSON.parse(compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync").trim().split("\n").at(-1) ?? "{}");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

let page: Page;

async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

/** The value of a result tile on the ad page. */
const tile = (label: string) =>
  page
    .getByRole("region", { name: en.ads.page.resultsTitle })
    .locator("dt", { hasText: new RegExp(`^${escape(label)}$`) })
    .locator("xpath=following-sibling::dd");

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  // Leads stay (the responsive spec at the end of the chain opens one); ad accounts cascade to their days, backfill
  // and cached breakdowns.
  sql(
    "delete from ad_score; delete from ad_window; delete from reach_cache; delete from ad_day; delete from campaign_day; delete from adset; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from app_setting where name in ('zernio', 'zernio_webhook');",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.220.0.1" } });
  page = await context.newPage();
  await signIn(page, createMember("analysis"));

  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill("0123456789abcdef0123456789abcdef");
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(meta.getByText("Connected: 2 ad accounts")).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await expect
    .poll(() => {
      adsSync();
      return value("select count(*) from ad_day where ad_account_id = '1001';");
    })
    .toBe("7");
});

test("the ad page shows link clicks, landing page views, CPM and the video's hook and hold rates", async () => {
  await page.goto("/ads/7102");
  await expect(page.getByRole("heading", { name: "Zima - wideo", level: 1 })).toBeVisible();
  // Hook and hold rate show for video ads: read the creative now (the worker would within minutes).
  await page.getByRole("button", { name: en.ads.page.refresh }).click();
  await expect(page.getByText(en.ads.page.refreshed).first()).toBeVisible();
  await page.reload();
  await expect(tile(tm.linkClicks)).toHaveText("63");
  await expect(tile(tm.landingPageViews)).toHaveText("42");
  await expect(tile(tm.linkCtr)).toHaveText(/^1\.5[78]%$/);
  expect(plain(await tile(tm.cpm).innerText())).toBe("PLN 13.88");
  await expect(tile(tm.hookRate)).toHaveText("30%");
  await expect(tile(tm.holdRate)).toHaveText("33.33%");
});

test("the Breakdown panel reads placement, age and gender only when asked, with the note about CRM leads", async () => {
  await page.goto("/ads/7102");
  const panel = page.getByRole("region", { name: tp.title });
  await expect(panel.getByText(tp.intro)).toBeVisible();
  const reads = async () => ((await fake("/__log")) as FakeRequest[]).filter((r) => r.path === "/meta/act_1001/insights" && r.query.includes("breakdowns")).length;
  expect(await reads()).toBe(0);

  await panel.getByRole("button", { name: tp.show }).click();
  const table = panel.getByRole("table", { name: "Breakdown by Placement" });
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(table.getByRole("row", { name: /Facebook · Feed/ })).toContainText("PLN 60.00");
  await expect(table.getByRole("row", { name: /Instagram · Stories/ })).toBeVisible();
  await expect(table.getByRole("row", { name: /Instagram · Reels/ })).toContainText("—");
  await expect(panel.getByText(new RegExp(escape(tp.crmNote)))).toBeVisible();
  await expect(panel.getByRole("button", { name: tp.dimensions.placement })).toHaveAttribute("aria-pressed", "true");
  await audit();

  await panel.getByRole("button", { name: tp.dimensions.age }).click();
  const ages = panel.getByRole("table", { name: "Breakdown by Age" });
  await expect(ages.locator("tbody tr").first()).toContainText("25-34");
  await expect(ages.locator("tbody tr")).toHaveCount(3);
  await panel.getByRole("button", { name: tp.dimensions.gender }).click();
  const genders = panel.getByRole("table", { name: "Breakdown by Gender" });
  await expect(genders.locator("tbody tr").first()).toContainText(tp.genders.female);
  await expect(genders.getByRole("row", { name: new RegExp(tp.genders.male) })).toBeVisible();
  // Each dimension is read once; going back to one already shown reads nothing.
  await panel.getByRole("button", { name: tp.dimensions.placement }).click();
  await expect(table).toBeVisible();
  expect(await reads()).toBe(3);
});

test("a breakdown of an ad account the team does not track is refused", async () => {
  const today = value("select to_char(now() at time zone 'Europe/Warsaw', 'YYYY-MM-DD');");
  const response = await page.request.get(`/api/breakdowns?account=2001&level=account&dimension=age&since=${today}&until=${today}`);
  expect(response.status()).toBe(404);
  expect(await response.json()).toEqual({ ok: false, error: "not_found" });
});

test("Fetch older data fills older months on the account page without touching the synced window", async () => {
  const windowSince = value("select min(day) from ad_day where ad_account_id = '1001';");
  const windowRows = `select string_agg(ad_id || '@' || day || '@' || fetched_at, ',' order by ad_id, day) from ad_day where ad_account_id = '1001' and day >= '${windowSince}';`;
  const before = value(windowRows);
  // The account waits (as after a rate limit), so the run stays in progress until the test lets it go on.
  sql("update ad_account set wait_until = now() + interval '1 hour' where id = '1001';");
  await page.goto("/accounts/1001");
  const section = page.getByRole("region", { name: tb.title });
  await expect(section.getByText(tb.intro)).toBeVisible();
  await audit();
  await section.getByRole("button", { name: tb.request }).click();
  await expect(page.getByText(tb.requested).first()).toBeVisible();
  await expect(section.getByRole("status")).toHaveText(tb.starting);
  await expect(section.getByRole("button", { name: tb.request })).toHaveCount(0);
  adsSync();
  expect(value("select status || ' ' || coalesce(fetched_since::text, '-') from ad_backfill where ad_account_id = '1001';")).toBe("running -");

  sql("update ad_account set wait_until = null where id = '1001';");
  // The worker reads up to 3 months a round; the CLI runs a round now (the worker may run one meanwhile).
  await expect
    .poll(() => {
      adsSync();
      return value("select status from ad_backfill where ad_account_id = '1001';");
    })
    .toBe("done");
  const now = new Date();
  const oldest = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1));
  expect(value("select min(day) from ad_day where ad_account_id = '1001';")).toBe(oldest.toISOString().slice(0, 10));
  expect(value(windowRows)).toBe(before);
  expect(Number(value(`select count(*) from ad_day where ad_account_id = '1001' and day < '${windowSince}' and link_clicks is not null;`))).toBeGreaterThanOrEqual(4);

  await page.reload();
  const date = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" }).format(oldest);
  await expect(section.getByText(tb.done.replace("{date}", date))).toBeVisible();
  await expect(section.getByRole("button", { name: tb.again })).toBeVisible();
  await audit();
});

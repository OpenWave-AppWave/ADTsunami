import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, posted, signIn, test, toasts } from "./fixtures";
import { compose, knowLeads, sql } from "./mail";
import { FAKE } from "./stack";

// The comparison panel (feature 016) against the fake Meta and Zernio (e2e/fake-ads/server.mjs). Sklep Online (act_1001,
// native, PLN) is tracked first, so it holds the fake's campaigns; Zernio Shop (act_2001, EUR) brings its own ad sets
// and ads. Over the two synced days (AD_DAYS):
//
//   campaign 9001 Zimowa wyprzedaż (ads 7101–7103)  PLN 200.00 (120.50 the day before, 79.50 the last day), 15,000
//                                                  impressions, 400 clicks, reach 6,000; 3 leads → CPL PLN 66.67
//   campaign 9002 Brand awareness (ad 7104)         PLN 30.00, 20,000 impressions, 100 clicks, reach 8,000; 1 lead, no CPL
//   ad set 8101 Polska 25-45 (PLN)                  PLN 165.50, 12,500 impressions, 335 clicks
//   ad set 8001 Polska 25-45 (Zernio Shop, EUR)     €200.00, 15,000 impressions, 400 clicks
//
// Leads are stored directly (created now, the last synced day).
test.describe.configure({ mode: "serial" });

const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SHOTS = "e2e/results/screenshots";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";
const t = en.compare;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
/** Syncs a just-tracked account now; the running worker may take the claim first, so this waits for either. */
async function synced(accountId: string) {
  await expect
    .poll(() => {
      compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync");
      return value(`select last_synced_at is not null and sync_requested_at is null from ad_account where id = '${accountId}';`);
    })
    .toBe("t");
}
// Intl's no-break spaces and the line breaks between flex items as single spaces.
const plain = (s: string) => s.replace(/[\s\u00a0\u202f]+/g, " ").trim();

let page: Page;
let since: string;
let until: string;
let campaigns: string;

let member: ReturnType<typeof createMember>;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  sql(
    "delete from ad_score; delete from ad_window; delete from reach_cache; delete from lead; delete from ad; delete from adset; delete from ad_day; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name in ('zernio', 'zernio_webhook');",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.216.0.1" }, acceptDownloads: true });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  page = await context.newPage();
  member = createMember("compare");
  await signIn(page, member);

  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill(APP_SECRET);
  await meta.getByLabel("Access token", { exact: true }).fill(GOOD_TOKEN);
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await synced("1001");

  const zernio = page.getByRole("region", { name: "Zernio" });
  await page.goto("/integrations");
  await zernio.getByLabel("Zernio API key").fill("zernio-good-key-0001");
  await zernio.getByLabel("Your ADTsunami password").fill(member.password);
  await zernio.getByRole("button", { name: "Check and save" }).click();
  await expect(zernio.getByText(/••••0001/)).toBeVisible();
  await zernio.getByRole("button", { name: "Connect a business account" }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(page).toHaveURL(/\/integrations\?zernio=ok/);

  since = value("select min(day) from ad_day where ad_account_id = '1001';");
  until = value("select max(day) from ad_day where ad_account_id = '1001';");
  // The fake runs the same campaigns in both accounts, so a sync of Zernio Shop would collide with Sklep Online's
  // campaign days: its ad set 8001 and ads are stored as the sync would store them, and the worker leaves it alone.
  const zernioDays = [
    ["7001", since, "80.50", 7000, 170],
    ["7004", since, "40.00", 3000, 80],
    ["7001", until, "50.00", 3000, 100],
    ["7004", until, "29.50", 2000, 50],
  ];
  sql(
    `update ad_account set tracked = true, last_synced_at = now(), stored_since = '${since}', wait_until = now() + interval '1 day' where id = '2001';
     insert into adset (id, campaign_id, ad_account_id, name) values ('8001', '9001', '2001', 'Polska 25-45');
     insert into ad (id, ad_account_id, campaign_id, adset_id, name, adset_name, campaign_name) values
       ('7001', '2001', '9001', '8001', 'Zima -30% karuzela', 'Polska 25-45', 'Zimowa wyprzedaż'), ('7004', '2001', '9001', '8001', 'Zima -30% stories', 'Polska 25-45', 'Zimowa wyprzedaż');
     insert into ad_day (ad_id, day, ad_account_id, campaign_id, adset_id, spend, impressions, clicks) values ${zernioDays
       .map(([ad, day, spend, impressions, clicks]) => `('${ad}', '${day}', '2001', '9001', '8001', ${spend}, ${impressions}, ${clicks})`)
       .join(", ")};`,
  );
  expect(value("select ad_account_id from campaign where id = '9001';")).toBe("1001");
  // Leads of today (the last synced day): three of Zimowa wyprzedaż, one of Brand awareness; routing already done.
  const leads = [
    ["7101", "8101", "9001"],
    ["7102", "8101", "9001"],
    ["7103", "8102", "9001"],
    ["7104", "8103", "9002"],
  ];
  sql(
    `insert into lead (meta_lead_id, source, ad_id, adset_id, campaign_id, ad_account_id, created_time, intake_at) values ${leads
      .map(([ad, adset, campaign], i) => `('e2e-compare-${Date.now()}-${i}', 'native', '${ad}', '${adset}', '${campaign}', '1001', now(), now())`)
      .join(", ")};`,
  );
  knowLeads();
  campaigns = `/compare?kind=campaign&a=9001&b=9002&from=${since}&to=${until}`;
});

const region = (name: string) => page.getByRole("region", { name, exact: true });
const kpi = () => region(t.kpi.title);
/** One row of a table by its row header. */
const row = (scope: ReturnType<Page["getByRole"]>, header: string) => scope.getByRole("row").filter({ has: page.getByRole("rowheader", { name: header, exact: true }) });
// A cell as a screen reader hears it: a change chip's shown "−85%" is aria-hidden, its words ("Down 85% on A") are not.
const cells = async (scope: ReturnType<Page["getByRole"]>, header: string) =>
  (
    await row(scope, header)
      .getByRole("cell")
      .evaluateAll((cs) =>
        cs.map((c) => {
          const hidden = [...c.querySelectorAll<HTMLElement>("[aria-hidden=true]")];
          hidden.forEach((h) => (h.style.display = "none"));
          const text = (c as HTMLElement).innerText;
          hidden.forEach((h) => (h.style.display = ""));
          return text;
        }),
      )
  ).map(plain);

async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

test("two campaigns picked in the pickers: key numbers with the difference and the better side", async () => {
  await page.goto("/compare");
  await expect(page.getByRole("heading", { name: t.empty.title })).toBeVisible();
  const pickerA = page.getByRole("combobox", { name: "A (campaign)" });
  await pickerA.fill("zimowa");
  await page.getByRole("option", { name: /Zimowa wyprzedaż/ }).click();
  await expect(page).toHaveURL(/[?&]a=9001(&|$)/);
  const pickerB = page.getByRole("combobox", { name: "B (campaign)" });
  await pickerB.fill("brand");
  await pickerB.press("Enter");
  await expect(page).toHaveURL(/[?&]b=9002(&|$)/);
  await choose(page, t.filters.period, "custom");
  // Typed dates are read on Enter (DateField, owner #28), as a native date input committed its value.
  await page.getByLabel(t.filters.since, { exact: true }).fill(since);
  await page.getByLabel(t.filters.since, { exact: true }).press("Enter");
  await page.getByLabel(t.filters.until, { exact: true }).fill(until);
  await page.getByLabel(t.filters.until, { exact: true }).press("Enter");
  await expect(page).toHaveURL(new RegExp(`from=${since}&to=${until}`));

  await expect.poll(() => cells(kpi(), "Spend")).toEqual(["PLN 200.00", "PLN 30.00", "Down 85% on A", "—"]);
  // Brand awareness is not for leads: its lead has no cost, so there is nothing to compare.
  expect(await cells(kpi(), "CPL")).toEqual(["PLN 66.67", "—", t.delta.none, "—"]);
  expect(await cells(kpi(), "CTR")).toEqual(["2.67%", "0.5%", "Down 81.3% on A, worse", "A"]);
  await expect.poll(() => cells(kpi(), "Reach")).toEqual(["6,000", "8,000", "Up 33.3% on A, better", "B"]);
  expect(await cells(kpi(), "Leads")).toEqual(["3", "1", "Down 66.7% on A, worse", "A"]);

  const significance = region(t.significance.title);
  expect(await cells(significance, t.significance.rows.ctr)).toEqual(["2.67%", "0.5%", `${t.significance.verdicts["95"]} A is better`]);
  expect((await cells(significance, t.significance.rows.cpl))[2]).toBe("—");

  const funnel = region(t.funnel.title);
  expect(await cells(funnel, t.funnel.steps.leads)).toEqual(["3", "1"]);
  expect(await cells(funnel, t.funnel.steps.contacted)).toEqual(["0 (0% of previous)", "0 (0% of previous)"]);

  const best = region(t.ads.title);
  await expect(best.getByRole("list", { name: "Best ads of A" }).getByRole("listitem")).toHaveCount(3);
  await expect(best.getByRole("list", { name: "Best ads of B" }).getByRole("link", { name: "Marka - film" })).toHaveAttribute("href", "/ads/7104");

  // Setup read from Meta: the rows that differ first, the same ones behind "show all".
  const setup = region(t.setup.title);
  await expect(setup.getByText(t.setup.live)).toBeVisible();
  expect(await cells(setup, t.setup.fields.objective)).toEqual(["Outcome leads", "Outcome awareness", t.setup.differs]);
  expect(await cells(setup, t.setup.fields.budget)).toEqual(["PLN 150.00 a day", "PLN 1,000.00 in total", t.setup.differs]);
  await expect(row(setup, t.setup.fields.buyingType)).toBeHidden();
  await setup.getByText(/^Show the 2 settings that are the same$/).click();
  await expect.poll(() => cells(setup, t.setup.fields.buyingType)).toEqual(["Auction", "Auction", t.setup.same]);
});

test("the trend shows both sides for the chosen metric, with the data as a table", async () => {
  await page.goto(campaigns);
  const trend = region(t.trend.title);
  await choose(trend, t.trend.metric, "spend");
  await expect(page).toHaveURL(/metric=spend/);
  await expect(page).toHaveURL(/a=9001/);
  await trend.getByText(t.trend.showTable).click();
  const day = await page.evaluate((iso) => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`)), until);
  await expect.poll(() => cells(trend, day)).toEqual(["PLN 79.50", "PLN 30.00"]);
});

test("Compare with… on the campaign page and the account's campaign rows prefills A", async () => {
  await page.goto("/accounts/1001");
  await expect(page.getByRole("link", { name: /^Compare with…\W+Brand awareness$/ })).toHaveAttribute("href", "/compare?kind=campaign&a=9002");
  await page.goto("/campaigns/9001");
  await page.getByRole("link", { name: en.campaignPage.compareWith }).click();
  await expect(page).toHaveURL(/\/compare\?kind=campaign&a=9001$/);
  await expect(page.getByRole("combobox", { name: "A (campaign)" })).toHaveValue("Zimowa wyprzedaż");
  const pickerB = page.getByRole("combobox", { name: "B (campaign)" });
  await pickerB.click();
  await pickerB.press("ArrowDown");
  await page.getByRole("option", { name: /Brand awareness/ }).click();
  await expect(page).toHaveURL(/b=9002/);
  await expect(row(kpi(), "Spend")).toBeVisible();
});

test("ticking two campaigns in Statistics opens their comparison over the same period", async () => {
  await page.goto(`/stats?scope=account%3A1001&period=custom&since=${since}&until=${until}`);
  const button = page.getByRole("button", { name: en.stats.breakdown.compare.button, exact: true });
  await expect(button).toBeDisabled();
  await page.getByRole("checkbox", { name: "Select Zimowa wyprzedaż for comparison" }).check();
  await expect(page.getByText("1 of 2 ticked.")).toBeVisible();
  await page.getByRole("checkbox", { name: "Select Brand awareness for comparison" }).check();
  await button.click();
  await expect(page).toHaveURL(`/compare?kind=campaign&a=9001&b=9002&from=${since}&to=${until}`);
  await expect.poll(() => cells(kpi(), "Spend")).toEqual(["PLN 200.00", "PLN 30.00", "Down 85% on A", "—"]);
});

test("the same campaign in two periods, each with its own range", async () => {
  await page.goto(`/compare?kind=campaign&a=9001&b=9001&from=${since}&to=${until}`);
  await page.getByRole("checkbox", { name: t.filters.split }).check();
  await expect(page).toHaveURL(/split=1/);
  await page.getByLabel("A to", { exact: true }).fill(since);
  await page.getByLabel("A to", { exact: true }).press("Enter");
  await expect(page).toHaveURL(new RegExp(`aTo=${since}`));
  await page.getByLabel("B from", { exact: true }).fill(until);
  await page.getByLabel("B from", { exact: true }).press("Enter");
  await expect(page).toHaveURL(new RegExp(`bFrom=${until}`));
  await expect.poll(() => cells(kpi(), "Spend")).toEqual(["PLN 120.50", "PLN 79.50", "Down 34% on A", "—"]);
  // Different days: the chart counts days instead of dates.
  await expect(region(t.trend.title).getByText("Day 1", { exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: t.filters.perDay }).check();
  await expect(page).toHaveURL(/per=day/);
  await expect(kpi().getByText(t.kpi.captionPerDay)).toBeVisible();
});

test("ad sets of two ad accounts: amounts in two currencies are not diffed, rates are", async () => {
  await page.goto(`/compare?kind=adset&a=8101&b=8001&from=${since}&to=${until}`);
  await expect(kpi().getByText("A is in PLN and B in EUR: amounts are not compared, rates are.")).toBeVisible();
  expect(await cells(kpi(), "Spend")).toEqual(["PLN 165.50", "€200.00", t.kpi.differentCurrencies, "—"]);
  expect((await cells(kpi(), "CTR"))[0]).toBe("2.68%");
  expect((await cells(kpi(), "CTR"))[3]).toMatch(/^[AB]$/);
  const setup = region(t.setup.title);
  expect(await cells(setup, t.setup.fields.countries)).toEqual(["PL", "AT, DE", t.setup.differs]);
  expect(await cells(setup, t.setup.fields.genders)).toEqual(["Everyone", "Women", t.setup.differs]);
});

test("two ads show their previews side by side and where their texts differ", async () => {
  for (const id of ["7101", "7102"]) {
    await page.goto(`/ads/${id}`);
    await page.getByRole("button", { name: en.ads.page.refresh }).click();
    await expect(page.getByText(en.ads.page.refreshed).first()).toBeVisible();
  }
  await page.goto("/ads/7101");
  await page.getByRole("link", { name: en.ads.page.compareWith }).click();
  await expect(page).toHaveURL(/\/compare\?kind=ad&a=7101$/);
  const pickerB = page.getByRole("combobox", { name: "B (ad)" });
  await pickerB.fill("wideo");
  await pickerB.press("Enter");
  await expect(page).toHaveURL(/b=7102/);
  const previews = region(t.previews.title);
  await expect(previews.getByRole("group", { name: "A: Zima - karuzela" }).getByRole("article", { name: "Preview of the ad Zima - karuzela" })).toBeVisible();
  await expect(previews.getByRole("group", { name: "B: Zima - wideo" }).getByRole("article", { name: "Preview of the ad Zima - wideo" })).toBeVisible();
  expect(await cells(previews, t.previews.fields.format)).toEqual(["Carousel", "Video", t.differs]);
  expect((await cells(previews, t.previews.fields.link))[2]).toBe(t.same);
  // Ads compare the setup of the ad set they run in: here the same one.
  await expect(region(t.setup.adsetTitle).getByText(t.setup.allSame)).toBeVisible();
});

test("Copy link gives an address that reopens the same view", async () => {
  // The test before reads the ads' creatives again.
  knowLeads();
  await page.goto(`${campaigns}&metric=ctr`);
  await page.getByRole("button", { name: t.copyLink }).click();
  await expect(page.getByText(t.linkCopied)).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(new URL(link).pathname).toBe("/compare");
  expect(Object.fromEntries(new URL(link).searchParams)).toEqual({ kind: "campaign", a: "9001", b: "9002", from: since, to: until, metric: "ctr" });
  await page.goto("/");
  await page.goto(link);
  await expect.poll(() => cells(kpi(), "Spend")).toEqual(["PLN 200.00", "PLN 30.00", "Down 85% on A", "—"]);
  await expect(posted(region(t.trend.title), "metric")).toHaveValue("ctr");
  await expect(region(t.trend.title).getByLabel(t.trend.metric, { exact: true })).toHaveText(t.trend.metrics.ctr);
});

test("Export CSV downloads one row per metric with A, B, the difference and the significance", async () => {
  knowLeads();
  await page.goto(campaigns);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: t.export }).click()]);
  expect(download.suggestedFilename()).toBe("porownanie-campaign-9001-9002.csv");
  const lines = readFileSync(await download.path(), "utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  expect(lines.slice(0, 2)).toEqual(['"metric","a","b","difference","significance"', '"name","Zimowa wyprzedaż","Brand awareness",,']);
  expect(lines).toContain('"spend",200,30,-0.85,');
  expect(lines).toContain('"ctr",0.026667,0.005,-0.8125,"significant_95"');
  expect(lines).toContain('"cpl",66.666667,,,');
});

test("results of a campaign for leads and one for traffic have no better side, and the page says why", async () => {
  const counts = (campaign: string, kind: string, results: number) => sql(`update ad_day set results = ${results}, result_type = '${kind}' where campaign_id = '${campaign}' and ad_account_id = '1001' and day = '${until}';`);
  // Three ads of Zimowa wyprzedaż ran that day, one of Brand awareness.
  counts("9001", "lead", 1);
  counts("9002", "link_click", 300);
  await page.goto(campaigns);
  await expect.poll(() => cells(kpi(), t.kpi.metrics.results)).toEqual(["3", "300", t.kpi.differentResults, "—"]);
  await expect(kpi().getByText(t.kpi.resultKinds)).toBeVisible();
  counts("9002", "lead", 6);
  await page.reload();
  await expect.poll(async () => (await cells(kpi(), t.kpi.metrics.results))[3]).toBe("B");
  await expect(kpi().getByText(t.kpi.resultKinds)).toHaveCount(0);
  knowLeads();
});

test("the comparison has no WCAG 2.1 AA violations and fits a phone screen", async () => {
  test.setTimeout(150_000);
  const pages = { campaign: campaigns, ad: `/compare?kind=ad&a=7101&b=7102&from=${since}&to=${until}`, empty: "/compare?kind=adset" };
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const path of Object.values(pages)) {
      await page.goto(path);
      await audit();
    }
    // The picker's list open.
    await page.goto(campaigns);
    await page.getByRole("combobox", { name: "B (campaign)" }).fill("a");
    await expect(page.getByRole("listbox", { name: "B (campaign)" })).toBeVisible();
    await audit();
  }
  await page.emulateMedia({ colorScheme: "light" });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, path] of Object.entries(pages)) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}`).toBe(true);
      await page.screenshot({ path: `${SHOTS}/016-compare-${name}-${width}.png`, fullPage: true });
    }
  }
});

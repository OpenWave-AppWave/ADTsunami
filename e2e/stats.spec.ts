import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { accountSynced, choose, createMember, expect, posted, signIn, test, toasts } from "./fixtures";
import { compose, knowLeads, sql } from "./mail";

// The statistics panel (feature 005) against the fake Meta (compose.dev.yaml, service fake-ads on 127.0.0.1:3002).
// Sklep Online (act_1001, native) is tracked and synced; the fake reports, for the last two days of the sync window
// (e2e/fake-ads/server.mjs, AD_DAYS):
//
//   ad    name                 ad set        campaign          creative  spend   impressions  clicks
//   7101  Zima - karuzela      Polska 25-45  Zimowa wyprzedaż  17100     110.00        8,500     230
//   7102  Zima - wideo         Polska 25-45  Zimowa wyprzedaż  17100      55.50        4,000     105
//   7103  Zima - remarketing   Remarketing   Zimowa wyprzedaż  17103      34.50        2,500      65
//   7104  Marka - film         Szeroka       Brand awareness   17104      30.00       20,000     100
//   total                                                                230.00       35,000     500
//
// and reach 12,345 for any period. Three native leads arrive today (one per ad 7101–7103); the one of 7101 is worked
// to Won with PLN 1,150. Over the two synced days: CTR 500 / 35,000 = 1.43%, CPC 230 / 500 = PLN 0.46, and of the
// 200 in the campaign for leads (Brand awareness is for something else) CPL 200 / 3 = PLN 66.67, CAC PLN 200.00, ROAS
// 1,150 / 200 = 5.75×; funnel 3 leads → 1 contacted → 1 qualified → 0 in
// CRM → 1 won. One native connection exists per deployment, so this runs after the other ads specs, in order.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const APP_ID = "1234567890";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";
const t = en.stats;
const tl = en.leads;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
/** One value from a single-column query (psql's unaligned, tuples-only output). */
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
// The worker runs the leads sync (native poll, ads' creatives and thumbnails) every minute.
const WORKER_TICK = { timeout: 150_000, intervals: [5_000] };

const run = `${Date.now()}`;
const LEADS = [
  { ad: "7101", adset: "8101", name: "Ewa Zielińska", email: `ewa.${run}@example.com` },
  { ad: "7102", adset: "8101", name: "Jan Wiśniewski", email: `jan.${run}@example.com` },
  { ad: "7103", adset: "8102", name: "Ola Mazur", email: `ola.${run}@example.com` },
];
const WON_VALUE = "1150";

let page: Page;
/** The panel for Sklep Online over exactly the two synced days. */
let statsPath: string;
let since: string;
let until: string;

let member: ReturnType<typeof createMember>;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  sql(
    "delete from lead; delete from ad; delete from adset; delete from reach_cache; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from zernio_delivery; delete from app_setting where name in ('zernio', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native'); update notification set sent_at = now() where sent_at is null;",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.203.0.1" }, acceptDownloads: true });
  page = await context.newPage();
  member = createMember("stats");
  await signIn(page, member);

  // Native, as meta-connection.spec.ts saves it; Sklep Online tracked and synced at ad level.
  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill(APP_ID);
  await meta.getByLabel("App secret", { exact: true }).fill(APP_SECRET);
  await meta.getByLabel("Access token", { exact: true }).fill(GOOD_TOKEN);
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await accountSynced(value, "1001");
  since = value("select min(day) from ad_day where ad_account_id = '1001';");
  until = value("select max(day) from ad_day where ad_account_id = '1001';");
  expect(value("select count(*) from ad_day where ad_account_id = '1001';")).toBe("7");
  statsPath = `/stats?scope=account%3A1001&period=custom&since=${since}&until=${until}`;

  // Three native leads of the Page's form; polls run every 5 minutes, so make the native one due on every check.
  for (const lead of LEADS) {
    await fake("/fake/leads", {
      source: "native",
      ad_id: lead.ad,
      adset_id: lead.adset,
      campaign_id: "9001",
      field_data: [
        { name: "full_name", values: [lead.name] },
        { name: "email", values: [lead.email] },
      ],
    });
  }
  await expect
    .poll(() => {
      sql("update app_setting set value = jsonb_set(value::jsonb, '{polledAt}', '0')::text where name = 'leads_cursor_native';");
      return value("select count(*) from lead where ad_account_id = '1001';");
    }, WORKER_TICK)
    .toBe("3");
});

const tile = (name: string) => page.getByRole("group", { name, exact: true });
const breakdown = () => page.getByRole("main").getByRole("table").filter({ has: page.getByRole("columnheader", { name: t.breakdown.columns.spend }) });
const bodyRows = () => breakdown().locator("tbody tr");
const thumbs = () => breakdown().getByRole("img", { name: /^Preview of / });

test("the first lead is worked to Won with a value through the lead page", async () => {
  const [first] = LEADS;
  await page.goto("/leads");
  await page.getByRole("main").getByRole("row").filter({ hasText: first.email }).getByRole("link", { name: first.name }).click();
  await expect(page.getByRole("heading", { name: first.name, level: 1 })).toBeVisible();
  const stage = page.getByLabel(tl.detail.stage, { exact: true });
  // The stage shows a change at once; the next change waits for the server's history entry, as a change in flight ignores another.
  const history = page.getByRole("region", { name: tl.detail.history.title });
  const moved = (from: string, to: string) => tl.detail.history.stage.split("{actor}")[1].replace("{from}", from).replace("{to}", to).trim();
  await choose(page, tl.detail.contact.kind, "call");
  await page.getByRole("button", { name: tl.detail.contact.save }).click();
  await expect(history).toContainText(moved(tl.stages.new, tl.stages.contacted));
  await choose(page, tl.detail.stage, "qualified");
  await expect(history).toContainText(moved(tl.stages.contacted, tl.stages.qualified));
  await choose(page, tl.detail.stage, "won");
  const won = page.getByRole("alertdialog", { name: tl.detail.won.title });
  await won.getByLabel(tl.detail.won.value).fill(WON_VALUE);
  await won.getByRole("button", { name: tl.detail.won.save }).click();
  await expect(stage).toHaveText(tl.stages.won);
});

test("the key numbers of the account and period match the fake's data", async () => {
  // ROAS shows only while every ad's leads are known.
  knowLeads();
  await page.goto(statsPath);
  const expected: [string, string][] = [
    [t.tiles.spend, "PLN 230.00"],
    [t.tiles.impressions, "35,000"],
    [t.tiles.reach, "12,345"],
    [t.tiles.cpm, "PLN 6.57"],
    [t.tiles.ctr, "1.43%"],
    [t.tiles.cpc, "PLN 0.46"],
    [t.tiles.leads, "3"],
    [t.tiles.cpl, "PLN 66.67"],
    [t.tiles.won, "1"],
    [t.tiles.cac, "PLN 200.00"],
    [t.tiles.revenue, "PLN 1,150.00"],
    [t.tiles.roas, "5.75×"],
    [t.tiles.averageDeal, "PLN 1,150.00"],
  ];
  for (const [name, shown] of expected) await expect(tile(name), name).toContainText(shown);
  await expect(page.getByText(en.campaigns.otherSpend.replace("{amount}", "PLN 30.00"))).toBeVisible();
});

test("the funnel shows the counts of each step", async () => {
  await page.goto(statsPath);
  const funnel = page.getByRole("list", { name: t.funnel.listLabel });
  const steps: [string, number][] = [
    [t.funnel.steps.leads, 3],
    [t.funnel.steps.contacted, 1],
    [t.funnel.steps.qualified, 1],
    [t.funnel.steps.inCrm, 0],
    [t.funnel.steps.won, 1],
  ];
  for (const [label, count] of steps) {
    await expect(funnel.getByRole("listitem").filter({ hasText: new RegExp(`^\\s*${label}`) }).getByText(String(count), { exact: true }).first(), label).toBeVisible();
  }
});

test("the breakdown by ad and by creative shows each row with its thumbnail; sorting by spend ascending reorders it", async () => {
  test.setTimeout(180_000);
  await page.goto(statsPath);
  await expect(bodyRows().first()).toContainText("Zimowa wyprzedaż");
  await page.getByRole("navigation", { name: "Breakdown level" }).getByRole("link", { name: t.breakdown.levels.ad }).click();
  await expect(page).toHaveURL(/level=ad(&|$)/);
  // The worker reads the ads' creatives and thumbnails on its next tick.
  await expect
    .poll(async () => {
      await page.reload();
      // The table streams in after the page has loaded.
      await expect(bodyRows().first()).toBeVisible();
      return thumbs().count();
    }, WORKER_TICK)
    .toBe(4);
  await expect(bodyRows()).toHaveCount(4);
  await expect(bodyRows().first()).toContainText("Zima - karuzela");
  await expect(bodyRows().first()).toContainText("PLN 110.00");
  const src = await thumbs().first().getAttribute("src");
  expect(src).toMatch(/^\/api\/ads\/\d+\/thumbnail$/);
  const image = await page.request.get(new URL(src ?? "", page.url()).href);
  expect(image.status()).toBe(200);
  expect(image.headers()["content-type"]).toMatch(/^image\//);

  await breakdown().getByRole("columnheader", { name: t.breakdown.columns.spend }).getByRole("link").click();
  await expect(page).toHaveURL(/sort=spend/);
  await expect(page).toHaveURL(/dir=asc/);
  await expect(bodyRows().first()).toContainText("Marka - film");
  await expect(bodyRows().first()).toContainText("PLN 30.00");

  // Creatives: 7101 and 7102 share one, so three rows; the shared one leads by spend.
  await page.goto(`${statsPath}&level=creative`);
  await expect(bodyRows()).toHaveCount(3);
  await expect(thumbs()).toHaveCount(3);
  await expect(bodyRows().first()).toContainText("PLN 165.50");
});

test("Export CSV downloads the breakdown with a header row", async () => {
  await page.goto(`${statsPath}&level=ad`);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: t.export }).click()]);
  const csv = readFileSync(await download.path(), "utf8");
  const [header, ...rows] = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  expect(header.replaceAll('"', "")).toMatch(/^level,key,name,campaign,ads,currency,spend,impressions,clicks,/);
  expect(rows).toHaveLength(4);
  expect(rows[0]).toContain("7101");
  expect(rows[0]).toContain("Zima - karuzela");
  expect(rows[0]).toContain("110");
});

test("the scope and period survive a reload", async () => {
  await page.goto(statsPath);
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`since=${since}.*until=${until}`));
  // Ocean Select and DateField (owner #28) post through named hidden inputs: those carry what the native fields held.
  const filters = page.getByRole("search", { name: t.filters.label });
  await expect(posted(filters, "scope")).toHaveValue("account:1001");
  await expect(posted(filters, "period")).toHaveValue("custom");
  await expect(page.getByLabel("Period", { exact: true })).toHaveText(t.filters.presets.custom);
  await expect(posted(filters, "since")).toHaveValue(since);
  await expect(posted(filters, "until")).toHaveValue(until);
  await expect(page.getByLabel("From", { exact: true })).not.toHaveValue("");
  await expect(tile(t.tiles.spend)).toContainText("PLN 230.00");
});

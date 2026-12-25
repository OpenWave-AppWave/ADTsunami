import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { accountSynced, adWrites, createMember, expect, type FakeRequest, openFields, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// Runs against the fake Meta and Zernio APIs (compose.dev.yaml, service fake-ads on 127.0.0.1:3002). One native
// connection exists per deployment, so these tests run in order and start from empty Meta tables.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const adsSync = () => JSON.parse(compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync").trim().split("\n").at(-1) ?? "{}");
const APP_ID = "1234567890";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";

let page: Page;

let member: ReturnType<typeof createMember>;
test.beforeAll(async ({ browser }) => {
  sql("delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name = 'zernio';");
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.200.0.1" } });
  page = await context.newPage();
  member = createMember("ads");
  await signIn(page, member);
});

const meta = () => page.getByRole("region", { name: "Meta Ads (native)" });
const zernio = () => page.getByRole("region", { name: "Zernio" });

async function saveNative(secret: string, token: string) {
  await openFields(meta());
  await meta().getByLabel("App ID", { exact: true }).fill(APP_ID);
  await meta().getByLabel("App secret", { exact: true }).fill(secret);
  await meta().getByLabel("Access token", { exact: true }).fill(token);
  await meta().getByLabel("Your ADTsunami password").fill(member.password);
  await meta().getByRole("button", { name: "Check and save" }).click();
}

test("native connection: wrong secret, wrong app and a token without ads_read are refused; a good token lists the ad accounts", async () => {
  await page.goto("/integrations");
  await saveNative("ffffffffffffffffffffffffffffffff", GOOD_TOKEN);
  await expect(meta().getByText(en.errors.meta_app_refused)).toBeVisible();
  await saveNative(APP_SECRET, "EAABfakeOtherAppToken000000000002");
  await expect(meta().getByText(en.errors.token_wrong_app)).toBeVisible();
  await saveNative(APP_SECRET, "EAABfakeNoAdsToken000000000000004");
  await expect(meta().getByText(en.errors.permission_missing)).toBeVisible();
  await saveNative(APP_SECRET, GOOD_TOKEN);
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();
  await expect(meta().getByText(/••••0001/)).toBeVisible();
  // The secret and the token never come back to the browser.
  expect(await page.content()).not.toContain(APP_SECRET);
  expect(await page.content()).not.toContain(GOOD_TOKEN);
});

test("ad accounts are listed untracked; tracking one syncs its 30-day campaign results", async () => {
  await page.goto("/accounts");
  await expect(page.getByRole("link", { name: "Sklep Online" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Brand JPY/ }).getByText("Disabled")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).not.toBeChecked();
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await accountSynced(value, "1001");

  await page.goto("/accounts/1001");
  await expect(page.getByRole("heading", { name: "Sklep Online", level: 1 })).toBeVisible();
  // The account page also shows the ad analysis (feature 020); campaigns have their own section.
  const campaigns = page.getByRole("region", { name: en.adAccount.campaignsTitle, exact: true }).getByRole("table");
  await expect(campaigns.getByRole("row", { name: /Zimowa wyprzedaż/ })).toContainText("PLN 200.00");
  await expect(campaigns.getByRole("row", { name: /Zimowa wyprzedaż/ })).toContainText("20");
  await expect(campaigns.getByRole("row", { name: /Brand awareness/ })).toContainText("PLN 30.00");
  await expect(page.getByText("PLN 230.00").first()).toBeVisible();

  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByText(en.errors.refresh_too_soon).first()).toBeVisible();
});

test("Zernio: a read-only key is refused; the hosted login connects and its ad accounts appear", async () => {
  await page.goto("/integrations");
  await zernio().getByLabel("Zernio API key").fill("zernio-read-only-0002");
  await zernio().getByLabel("Your ADTsunami password").fill(member.password);
  await zernio().getByRole("button", { name: "Check and save" }).click();
  await expect(zernio().getByText(en.errors.zernio_key_read_only)).toBeVisible();
  await zernio().getByLabel("Zernio API key").fill("zernio-good-key-0001");
  await zernio().getByLabel("Your ADTsunami password").fill(member.password);
  await zernio().getByRole("button", { name: "Check and save" }).click();
  await expect(zernio().getByText(/••••0001/)).toBeVisible();

  await zernio().getByRole("button", { name: "Connect a business account" }).click();
  await expect(page.getByRole("heading", { name: "Fake Zernio login" })).toBeVisible();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(page).toHaveURL(/\/integrations\?zernio=ok/);
  await expect(zernio().getByText(/Connected through Zernio/)).toBeVisible();

  await page.goto("/accounts");
  await expect(page.getByRole("link", { name: "Zernio Shop" })).toBeVisible();
});

test("Zernio: a personal account connects beside the business one, on its own Zernio profile", async () => {
  await page.goto("/integrations");
  await zernio().getByRole("button", { name: "Connect a personal account" }).click();
  await expect(page.getByRole("heading", { name: "Fake Zernio login" })).toBeVisible();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(page).toHaveURL(/\/integrations\?zernio=ok/);
  const personal = zernio().getByRole("listitem").filter({ hasText: "Zernio · Jan Prywatny" });
  await expect(personal.getByText("Personal", { exact: true })).toBeVisible();
  await expect(zernio().getByRole("listitem").filter({ hasText: "Zernio · Fake Business" }).getByText("Business", { exact: true })).toBeVisible();
  expect(sql("select count(distinct zernio_profile_id) from meta_connection where kind = 'zernio';")).toMatch(/\b2\b/);
});

test("a forged or replayed return from Zernio connects nothing", async () => {
  await page.goto(`/api/zernio/callback?state=${"A".repeat(32)}`);
  await expect(page).toHaveURL(/zernio=zernio_connect_expired/);
  await expect(zernio().getByText(en.errors.zernio_connect_expired)).toBeVisible();
  expect(sql("select count(*) from meta_connection where kind = 'zernio';")).toMatch(/\b2\b/);
});

test("a revoked token shows needs reconnect and keeps the old figures; a new save fixes it", async () => {
  await fake("/__scenario", { scenario: "revoked" });
  sql("update ad_account set last_synced_at = null, sync_requested_at = null where id = '1001';");
  adsSync();
  await page.goto("/accounts/1001");
  await expect(page.getByText("Needs reconnect").first()).toBeVisible();
  await expect(page.getByText("PLN 230.00").first()).toBeVisible();
  await expect(page.getByText(/needs reconnecting/).first()).toBeVisible();

  await fake("/__scenario", { scenario: "ok" });
  await page.goto("/integrations");
  await saveNative("", "");
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();
  await expect(meta().getByText("Working")).toBeVisible();
});

test("removing the native connection deletes its credentials and keeps the results, marked disconnected", async () => {
  await page.goto("/integrations");
  await meta().getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove connection" }).click();
  await expect(meta().getByText("Not set up")).toBeVisible();
  expect(sql("select count(*) from meta_connection where kind = 'native';")).toMatch(/\b0\b/);
  await page.goto("/accounts");
  await expect(page.getByRole("row", { name: /Sklep Online/ }).getByText("Disconnected")).toBeVisible();
  await page.goto("/accounts/1001");
  await expect(page.getByText("PLN 230.00").first()).toBeVisible();
});

test("no request to Meta or Zernio changed anything (SR-008)", async () => {
  const log: FakeRequest[] = await fake("/__log");
  expect(log.length).toBeGreaterThan(0);
  // Changes reach an ad account only after a member confirms them (feature 014, campaign-control.spec.ts); none here.
  expect(adWrites(log)).toEqual([]);
  expect(log.filter((r) => r.path.startsWith("/meta/") && r.method !== "GET")).toEqual([]);
});

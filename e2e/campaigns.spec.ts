import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, choose, createMember, expect, openFields, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// The campaigns view (feature 022) against the fake Meta: campaigns → ad sets → ads in one place, a switch and several
// rows at once, each written only after its dialog.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const SHOTS = "e2e/results/screenshots";
const t = en.campaigns;
const controls = en.changes.controls;
const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();

let page: Page;

test.beforeAll(async ({ browser }) => {
  sql(
    "delete from ad_score; delete from ad_window; delete from lead; delete from ad; delete from adset; delete from ad_day; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name in ('zernio', 'zernio_webhook', 'change_notifications');",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.222.0.1" } });
  page = await context.newPage();
  const member = createMember("campaigns");
  await signIn(page, member);
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await page.goto("/integrations");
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
});

const table = () => page.getByRole("main").getByRole("table");
const row = (name: string) => table().locator("tbody tr").filter({ has: page.getByRole("link", { name, exact: true }) });
const level = (name: string) => page.getByRole("navigation", { name: t.levels.label }).getByRole("link", { name: new RegExp(`^${name}`) });
const dialog = () => page.getByRole("alertdialog");

test("the menu opens the account's campaigns; a campaign opens its ad sets, an ad set its ads", async () => {
  await page.goto("/");
  await page.getByRole("navigation", { name: en.nav.label }).getByRole("link", { name: en.nav.campaigns }).click();
  await expect(page.getByRole("heading", { name: t.title, level: 1 })).toBeVisible();
  await expect(row("Zimowa wyprzedaż").getByRole("switch")).toHaveAttribute("aria-checked", "true");
  await page.screenshot({ path: `${SHOTS}/campaigns-1440.png`, fullPage: true });

  await row("Zimowa wyprzedaż").getByRole("link", { name: "Zimowa wyprzedaż", exact: true }).click();
  await expect(row("Polska 25-45")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/campaigns-adsets-1440.png`, fullPage: true });
  await row("Polska 25-45").getByRole("link", { name: "Polska 25-45", exact: true }).click();
  await expect(row("Zima - wideo")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/campaigns-ads-1440.png`, fullPage: true });
  await expect(row("Zima - wideo").getByRole("link", { name: "Zima - wideo", exact: true })).toHaveAttribute("href", "/ads/7102");

  await page.getByRole("navigation", { name: t.scope.label }).getByRole("link", { name: t.scope.all }).click();
  await expect(row("Zimowa wyprzedaż")).toBeVisible();
  await page.getByRole("navigation", { name: t.sections.label }).getByRole("link", { name: t.sections.changes }).click();
  await expect(page).toHaveURL(/\/changes$/);
});

test("the switch of an ad set writes only after its dialog, and its ads then say their ad set is paused", async () => {
  await page.goto("/campaigns?level=adset&campaign=9001");
  const toggle = row("Polska 25-45").getByRole("switch");
  await toggle.click();
  await expect(dialog()).toContainText("Polska 25-45");
  // The page behind an open dialog is hidden from the accessibility tree.
  await expect(page.locator('[role="switch"][aria-checked="false"]')).toHaveCount(0);
  expect(adWrites(await fake("/__log"))).toEqual([]);
  await dialog().getByRole("button", { name: /^Pause/ }).click();
  await expect(dialog()).toBeHidden();
  await expect(row("Polska 25-45").getByRole("switch")).toHaveAttribute("aria-checked", "false");
  expect(adWrites(await fake("/__log"))).toHaveLength(1);

  await level(t.levels.ad).click();
  await expect(row("Zima - wideo").getByRole("switch")).toHaveAttribute("aria-checked", "true");
  await expect(row("Zima - wideo")).toContainText(/ad set paused/i);
});

test("several ads are paused at once, then the state filter finds them", async () => {
  await page.goto("/campaigns?level=ad");
  const before = adWrites(await fake("/__log")).length;
  for (const name of ["Zima - wideo", "Zima - karuzela"]) await row(name).getByRole("checkbox").check();
  const bar = page.getByRole("region", { name: t.selection.label });
  await bar.getByRole("button", { name: controls.pause, exact: true }).click();
  await expect(dialog()).toContainText("Zima - karuzela");
  expect(adWrites(await fake("/__log"))).toHaveLength(before);
  await dialog().getByRole("button", { name: /^Pause/ }).click();
  await dialog().getByRole("button", { name: en.adAccount.analysis.bulk.close }).click({ timeout: 15_000 });
  expect(adWrites(await fake("/__log"))).toHaveLength(before + 2);
  await choose(page, t.filters.state, "off");
  await expect(row("Zima - wideo")).toBeVisible();
  await expect(row("Marka - film")).toHaveCount(0);
});

test("the view has no accessibility violations and fits a phone", async () => {
  for (const [scheme, width] of [["light", 1440], ["dark", 1440], ["light", 390], ["dark", 390]] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/campaigns", "/campaigns?level=ad", "/winners"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(violations.map((v) => `${path} ${scheme} ${width}: ${v.id} ${v.nodes[0].html}`)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      if (path !== "/winners") await page.screenshot({ path: `${SHOTS}/campaigns-${path.includes("ad") ? "ads-" : ""}${scheme}-${width}.png`, fullPage: true });
    }
  }
});

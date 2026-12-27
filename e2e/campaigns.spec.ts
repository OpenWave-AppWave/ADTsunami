import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { accountSynced, adWrites, choose, createMember, expect, openFields, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";
import { FAKE } from "./stack";

// The campaigns view (feature 022) against the fake Meta: campaigns → ad sets → ads in one place, a switch and several
// rows at once, each written only after its dialog.
test.describe.configure({ mode: "serial" });

const SHOTS = "e2e/results/screenshots";
const t = en.campaigns;
const controls = en.changes.controls;
const edit = en.adEdit;
const actions = en.adActions;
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
  // Brand awareness spends too, which says nothing about the cost of a lead.
  await expect(page.getByRole("region", { name: t.totals })).toContainText(t.otherSpend.replace("{amount}", "").trim());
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

test("the table as it is filtered is saved as CSV, and a refresh can be asked for", async () => {
  test.setTimeout(60_000);
  await page.goto("/campaigns?level=ad&q=zima");
  const file = page.waitForEvent("download");
  await page.getByRole("link", { name: t.export, exact: true }).click();
  const download = await file;
  expect(download.suggestedFilename()).toMatch(/^ads-1001-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv$/);
  const lines = (await readFile(await download.path(), "utf8")).trim().split("\r\n");
  expect(lines).toHaveLength(4);
  expect(lines[0]).toContain('"level","id","name"');
  // Reach is read for the file too: 8,500 impressions of the carousel shown 3.5 times to each person.
  const cells = lines.map((line) => line.split(",").map((cell) => cell.replaceAll('"', "")));
  const carousel = cells.find((line) => line.includes("Zima - karuzela")) ?? [];
  expect(["reach", "outbound_clicks", "unique_outbound_clicks", "purchases", "purchase_value"].map((name) => carousel[cells[0].indexOf(name)])).toEqual(["2429", "115", "92", "4", "400"]);
  expect(lines.join()).toContain("Zima - remarketing");
  expect(lines.join()).not.toContain("Marka - film");

  // On an account of its own: a refresh is allowed once per account in 5 minutes, and `meta-connection.spec.ts` asks for
  // one of Sklep Online. This spec twice within that time on one stack is refused, as a member would be.
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Brand JPY" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Brand JPY" })).toBeChecked();
  await accountSynced(value, "1002");
  await page.goto("/campaigns?account=1002");
  await expect(page.getByText(/^Data from /)).toBeVisible();
  // The worker stands still until the page has said that it refreshes: it may be done sooner than the page is drawn.
  compose("pause", "worker");
  try {
    await page.getByRole("button", { name: en.adAccount.refresh, exact: true }).click();
    await expect(toasts(page).getByText(en.adAccount.refreshRequested)).toBeVisible();
    await expect(page.getByText(en.adAccount.refreshing)).toBeVisible();
  } finally {
    compose("unpause", "worker");
  }
  // It starts at once instead of with the worker's next round, and the page brings the figures by itself.
  await expect(page.getByText(en.adAccount.refreshing)).toBeHidden({ timeout: 15_000 });
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Brand JPY" }).uncheck();
  await expect(toasts(page).getByText(en.accounts.untracked.replace("{name}", "Brand JPY"))).toBeVisible();
});

const card = (name: string) => page.getByRole("list", { name: t.levels.ad, exact: true }).getByRole("listitem").filter({ has: page.getByRole("link", { name, exact: true }) });
const picker = () => page.getByRole("dialog", { name: t.stats.open });
/** A pick remembered in this browser from an earlier visit. */
const pickBefore = (stats: string[]) => page.context().addCookies([{ name: "campaign_stats", value: stats.join("."), url: page.url() }]);

test("cards and the picked statistics are remembered, and the same in the table", async () => {
  await pickBefore(["spend", "leads", "cpl", "cpm"]);
  await page.goto("/campaigns?level=ad");
  await expect(table().getByRole("columnheader", { name: t.columns.cpm })).toBeVisible();
  await expect(table().getByRole("row").filter({ hasText: t.listed })).toContainText("PLN");
  await page.getByRole("radio", { name: en.adAccount.analysis.results.cards }).click();
  await expect(page).toHaveURL(/view=cards/);
  await expect(card("Zima - wideo").getByRole("switch")).toHaveAttribute("aria-checked", "true");
  await expect(card("Zima - wideo")).toContainText(t.columns.cpm);

  await page.getByRole("button", { name: t.stats.open, exact: true }).click();
  await picker().getByRole("button", { name: t.stats.sets.video, exact: true }).click();
  await picker().getByRole("checkbox", { name: t.columns.cpm, exact: true }).uncheck();
  await page.keyboard.press("Escape");
  await expect(card("Zima - wideo")).toContainText(t.columns.hookRate);
  await expect(card("Zima - wideo")).not.toContainText(t.columns.cpm);

  // Without the view in the address: the last choice.
  await page.goto("/campaigns?level=ad");
  await expect(card("Zima - wideo")).toContainText(t.columns.hookRate);
  await expect(card("Zima - wideo")).not.toContainText(t.columns.cpm);
  await choose(page, t.sort.label, "hookRate");
  await expect(page).toHaveURL(/sort=hookRate/);
  await page.getByRole("radio", { name: en.adAccount.analysis.results.table }).click();
  await expect(table().getByRole("columnheader", { name: t.columns.hookRate })).toHaveAttribute("aria-sort", "descending");
  await expect(table().getByRole("columnheader", { name: t.columns.cpm })).toHaveCount(0);

  await page.getByRole("button", { name: t.stats.open, exact: true }).click();
  await picker().getByRole("button", { name: t.stats.sets.basic, exact: true }).click();
  await page.keyboard.press("Escape");
});

/** What a row, or the line with the totals, says under a header of the table. */
async function figure(line: ReturnType<typeof row>, column: string) {
  // The table comes after the page's skeleton, and a throw inside `expect.poll` would end the waiting.
  await expect(table().getByRole("columnheader", { name: column, exact: true })).toBeVisible();
  const at = (await table().getByRole("columnheader").allTextContents()).findIndex((text) => text.trim() === column);
  return (await line.locator("td, th").nth(at).textContent())?.replace(/\s+/g, " ").trim();
}
const totalsLine = () => table().getByRole("row").filter({ hasText: t.listed });

test("reach, frequency and ROAS stand in the table; people are never added up, and a read that fails says so", async () => {
  // Wider than the basic set.
  await pickBefore(["spend", "leads", "cpl", "maxCpl", "verdict", "qualified", "roasLeads", "roasMeta", "results", "impressions", "reach", "frequency", "cpm", "linkClicks", "linkCtr", "costPerLinkClick", "uniqueOutboundCtr"]);
  await page.goto("/campaigns");
  const winter = row("Zimowa wyprzedaż");
  await expect.poll(() => figure(winter, t.columns.reach)).toBe("6,000");
  expect(await figure(winter, t.columns.frequency)).toBe("2.5");
  expect(await figure(winter, t.columns.uniqueOutboundCtr)).toBe("2.67%");
  // Four purchases of 100.00, which Meta lists under three types at once, for PLN 200.00.
  expect(await figure(winter, t.columns.roasMeta)).toBe("2.00×");
  expect(await figure(row("Brand awareness"), t.columns.roasMeta)).toBe("—");
  // Meta's own row of the account: its campaigns reached 6,000 and 8,000.
  expect(await figure(totalsLine(), t.columns.reach)).toBe("12,345");
  await expect(page.getByText(t.period.loading)).toHaveCount(0);

  await page.goto("/campaigns?q=zimowa&sort=reach");
  await expect.poll(() => figure(row("Zimowa wyprzedaż"), t.columns.reach)).toBe("6,000");
  expect(await figure(totalsLine(), t.columns.reach)).toBe("—");
  await expect(table().getByRole("columnheader", { name: t.columns.reach, exact: true })).toHaveAttribute("aria-sort", "descending");

  // Older than what was fetched: part of a period does not stand as all of it, and one line says where to get the rest.
  await page.goto("/campaigns?period=90d");
  const partial = page.getByText(t.partial.split("<link>")[0].trim());
  await expect(partial.getByRole("link")).toHaveAttribute("href", "/accounts/1001#backfill-title");
  expect(await figure(row("Zimowa wyprzedaż"), t.columns.roasMeta)).toBe("—");

  // The name and the menu stay in view at the end of a wide table.
  await page.goto("/campaigns");
  await expect(row("Zimowa wyprzedaż")).toBeVisible();
  const box = table().locator("xpath=..");
  await box.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
  const [frame, name, menuButton] = await Promise.all([box.boundingBox(), row("Zimowa wyprzedaż").getByRole("link", { name: "Zimowa wyprzedaż", exact: true }).boundingBox(), row("Zimowa wyprzedaż").getByRole("button", { name: t.actions.menu.replace("{name}", "Zimowa wyprzedaż") }).boundingBox()]);
  expect(name!.x).toBeGreaterThanOrEqual(frame!.x);
  expect(menuButton!.x + menuButton!.width).toBeLessThanOrEqual(frame!.x + frame!.width);
  await page.screenshot({ path: `${SHOTS}/campaigns-wide-1440.png` });

  await fake("/__scenario", { scenario: "period_fails" });
  try {
    await page.goto("/campaigns?level=ad&period=7d");
    await expect(page.getByText(t.period.unavailable)).toBeVisible();
    expect(await figure(row("Zima - karuzela"), t.columns.reach)).toBe("—");
    expect(await figure(row("Zima - karuzela"), t.columns.spend)).toContain("110.00");
  } finally {
    await fake("/__scenario", { scenario: "ok" });
  }
});

test("a figure from Meta picked where none was shown is brought in", async () => {
  await page.goto("/campaigns");
  await page.getByRole("button", { name: t.stats.open, exact: true }).click();
  await picker().getByRole("button", { name: t.stats.sets.sales, exact: true }).click();
  await expect(picker().getByRole("checkbox", { name: t.columns.reach, exact: true })).not.toBeChecked();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(table().getByRole("columnheader", { name: t.columns.purchaseValue, exact: true })).toBeVisible();
  expect(await figure(row("Zimowa wyprzedaż"), t.columns.purchaseValue)).toBe("PLN 400.00");
  await page.getByRole("button", { name: t.stats.open, exact: true }).click();
  await picker().getByRole("checkbox", { name: t.columns.reach, exact: true }).check();
  await page.keyboard.press("Escape");
  await expect.poll(() => figure(row("Zimowa wyprzedaż"), t.columns.reach)).toBe("6,000");
  await page.getByRole("button", { name: t.stats.open, exact: true }).click();
  await picker().getByRole("button", { name: t.stats.sets.basic, exact: true }).click();
  await page.keyboard.press("Escape");
});

test("a campaign's card shows the ads it spent most on", async () => {
  await page.goto("/campaigns?view=cards");
  const campaign = page.getByRole("list", { name: t.levels.campaign, exact: true }).getByRole("listitem").filter({ has: page.getByRole("link", { name: "Zimowa wyprzedaż", exact: true }) });
  await expect(campaign.getByRole("list", { name: t.creatives.label }).getByRole("listitem").first()).toBeVisible();
});

test("cards are picked for a bulk change too, which is only read until it is confirmed", async () => {
  await page.goto("/campaigns?level=ad&view=cards");
  // A tick before the page is interactive is lost.
  await page.waitForLoadState("networkidle");
  const before = adWrites(await fake("/__log")).length;
  for (const name of ["Zima - wideo", "Zima - karuzela"]) await card(name).getByRole("checkbox").check();
  await page.getByRole("region", { name: t.selection.label }).getByRole("button", { name: controls.pause, exact: true }).click();
  await expect(dialog()).toContainText("Zima - karuzela");
  await dialog().getByRole("button", { name: en.common.cancel }).click();
  await expect(dialog()).toBeHidden();
  expect(adWrites(await fake("/__log"))).toHaveLength(before);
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

const menu = async (name: string, item: string) => {
  await row(name).getByRole("button", { name: t.actions.menu.replace("{name}", name) }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};
test("an ad goes on with its ad set and campaign after one confirmation; a run that stops says what is on and goes on after a new look", async () => {
  const s = en.switchOn;
  await page.goto("/campaigns");
  await row("Zimowa wyprzedaż").getByRole("switch").click();
  await dialog().getByRole("button", { name: /^Pause/ }).click();
  await expect(row("Zimowa wyprzedaż").getByRole("switch")).toHaveAttribute("aria-checked", "false");
  // Its neighbour is on again by itself: it waits for the same ad set and campaign.
  await page.goto("/campaigns?level=ad&campaign=9001");
  await row("Zima - karuzela").getByRole("switch").click();
  await dialog().getByRole("button", { name: /^Turn on/ }).click();
  await expect(row("Zima - karuzela").getByRole("switch")).toHaveAttribute("aria-checked", "true");
  const before = adWrites(await fake("/__log")).length;

  await menu("Zima - wideo", t.actions.switchOn);
  await expect(dialog()).toContainText("1 other ad starts too");
  await expect(dialog()).toContainText("Zima - karuzela");
  await expect(dialog()).toContainText(s.startsNow);
  await expect(dialog().getByRole("button", { name: s.confirm })).toBeEnabled();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOTS}/032-switch-on-${width}.png` });
  }
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => `${v.id} ${v.nodes[0].html}`)).toEqual([]);
  // Left with the keyboard, nothing was sent and the focus is back on the menu's button.
  await page.keyboard.press("Escape");
  await expect(row("Zima - wideo").getByRole("button", { name: t.actions.menu.replace("{name}", "Zima - wideo") })).toBeFocused();
  expect(adWrites(await fake("/__log"))).toHaveLength(before);

  await fake("/__scenario", { scenario: "ok", refuse: "9001" });
  await menu("Zima - wideo", t.actions.switchOn);
  await dialog().getByRole("button", { name: s.confirm }).click();
  await expect(dialog().getByRole("status").filter({ hasText: s.runs.no })).toContainText(s.campaignLeft, { timeout: 15_000 });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: `${SHOTS}/032-switch-on-partial-${width}.png` });
  }
  await fake("/__scenario", { scenario: "ok" });
  await dialog().getByRole("button", { name: s.goOn }).click();
  await expect(dialog().getByText(s.already)).toHaveCount(2);
  await dialog().getByRole("button", { name: s.confirm }).click();
  await expect(toasts(page).getByText(/^Turned on: Campaign/)).toBeVisible({ timeout: 15_000 });
  await expect(dialog()).toBeHidden();
  await expect(row("Zima - wideo").getByRole("switch")).toHaveAttribute("aria-checked", "true");
  const writes = adWrites(await fake("/__log")).slice(before);
  expect(writes.map((w) => `${w.path} ${(w.body as { status: string }).status}`)).toEqual(["/meta/7102 ACTIVE", "/meta/8101 ACTIVE", "/meta/9001 ACTIVE", "/meta/9001 ACTIVE"]);

  // Everything is on: there is nothing left for the one button to do.
  await row("Zima - wideo").getByRole("button", { name: t.actions.menu.replace("{name}", "Zima - wideo") }).click();
  await expect(page.getByRole("menuitem", { name: t.actions.edit, exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: t.actions.switchOn, exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

// Without Meta's own checks before a review, which change nothing.
const bodies = async () =>
  adWrites(await fake("/__log"))
    .map((w) => ({ path: w.path, body: w.body as Record<string, string> }))
    .filter((w) => w.body.execution_options !== '["validate_only"]');

test("an ad set's audience is changed only after a review, and Meta's own words explain a refusal", async () => {
  await page.goto("/campaigns?level=adset&campaign=9001");
  const before = (await bodies()).length;
  await menu("Remarketing", t.actions.edit);
  await expect(page).toHaveURL(/\/campaigns\/edit\/adset\/8102/);
  const name = page.getByRole("textbox", { name: edit.name, exact: true });
  await name.fill("please refuse");
  await page.getByRole("button", { name: edit.review.open }).click();
  await expect(page.getByText(/Meta refuses this name/)).toBeVisible();
  expect(await bodies()).toHaveLength(before);

  await name.fill("Remarketing 30+");
  await page.getByLabel(edit.audience.ageMin).fill("30");
  await page.screenshot({ path: `${SHOTS}/campaigns-edit-1440.png`, fullPage: true });
  await page.getByRole("button", { name: edit.review.open }).click();
  await expect(dialog().getByRole("group", { name: edit.review.list })).toContainText("Remarketing 30+");
  await page.screenshot({ path: `${SHOTS}/campaigns-edit-review-1440.png` });
  expect(await bodies()).toHaveLength(before);
  await dialog().getByRole("button", { name: edit.review.save }).click();
  await expect(row("Remarketing 30+")).toBeVisible();
  const [write, ...more] = (await bodies()).slice(before);
  expect(more).toEqual([]);
  expect(write.path).toBe("/meta/8102");
  expect(Object.keys(write.body).sort()).toEqual(["appsecret_proof", "name", "targeting"]);
  expect(JSON.parse(write.body.targeting)).toMatchObject({ age_min: 30 });
});

test("a copy is made paused, then deleted only after typing its name", async () => {
  await page.goto("/campaigns?level=ad&campaign=9001");
  const before = (await bodies()).length;
  await menu("Zima - remarketing", t.actions.copy);
  await dialog().getByLabel(actions.copy.name).fill("Zima - kopia testowa");
  await page.screenshot({ path: `${SHOTS}/campaigns-copy-1440.png` });
  // The copy is made, but its answer is lost: asking again brings the result and makes no second copy.
  await page.route(
    "**/api/run/applyCopy",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await dialog().getByRole("button", { name: "Duplicate ad", exact: true }).click();
  await expect(dialog().getByRole("link", { name: /Ads Manager/ })).toBeVisible({ timeout: 15_000 });
  await expect(dialog().getByLabel(actions.copy.name)).toBeDisabled();
  await dialog().getByRole("button", { name: actions.copy.askAgain, exact: true }).click();
  await expect(dialog()).toBeHidden({ timeout: 15_000 });
  await page.goto("/campaigns?level=ad&q=kopia");
  await expect(row("Zima - kopia testowa").getByRole("switch")).toHaveAttribute("aria-checked", "false");
  const [copy, ...more] = (await bodies()).slice(before);
  expect(more.filter((w) => w.path.endsWith("/copies"))).toEqual([]);
  expect(copy).toMatchObject({ path: "/meta/7103/copies", body: { status_option: "PAUSED" } });

  await menu("Zima - kopia testowa", t.actions.remove);
  await dialog().getByRole("radio", { name: /Delete/ }).check();
  const confirm = dialog().getByRole("button", { name: "Delete ad", exact: true });
  await dialog().getByLabel(/^Type/).fill("something else");
  await expect(confirm).toBeDisabled();
  await dialog().getByLabel(/^Type/).fill("Zima - kopia testowa");
  await page.screenshot({ path: `${SHOTS}/campaigns-remove-1440.png` });
  await confirm.click();
  await expect(dialog()).toBeHidden({ timeout: 15_000 });
  await expect(row("Zima - kopia testowa")).toHaveCount(0);
  expect((await bodies()).at(-1)?.body.status).toBe("DELETED");
  await page.goto("/changes");
  await expect(page.getByRole("table")).toContainText("Zima - kopia testowa");
  await expect(page.getByRole("table")).toContainText("Remarketing 30+");
  await page.screenshot({ path: `${SHOTS}/changes-1440.png` });
});

test("something switched on is paused from the delete dialog first, which then goes on without a reload", async () => {
  await page.goto("/campaigns?level=ad");
  const name = "Marka - film";
  await expect(row(name).getByRole("switch")).toHaveAttribute("aria-checked", "true");
  const before = (await bodies()).length;
  await menu(name, t.actions.remove);
  await expect(dialog()).toContainText("The ad is switched on, so it cannot be archived or deleted yet.");
  await expect(dialog().getByRole("button", { name: "Delete ad", exact: true })).toHaveCount(0);
  await dialog().getByRole("button", { name: controls.pause, exact: true }).click();
  await page.getByRole("button", { name: "Pause ad", exact: true }).click();
  const typed = dialog().getByLabel(`Type “${name}” to confirm`);
  await expect(typed).toBeVisible({ timeout: 15_000 });
  await dialog().getByRole("radio", { name: /Archive/ }).check();
  await typed.fill(name);
  await expect(dialog().getByRole("button", { name: "Archive ad", exact: true })).toBeEnabled();
  await dialog().getByRole("button", { name: en.common.cancel, exact: true }).click();
  await expect(row(name).getByRole("switch")).toHaveAttribute("aria-checked", "false");
  expect((await bodies()).slice(before).map((w) => [w.path, w.body.status])).toEqual([["/meta/7104", "PAUSED"]]);
});

test("a campaign gets its maximum cost per lead from three numbers, shown beside its cost, and an alert rule", async () => {
  const m = t.maxCpl;
  const name = "Zimowa wyprzedaż";
  const fields = async (...numbers: string[]) => {
    for (const [i, key] of (["customerValue", "marketingPct", "closeRate"] as const).entries()) await dialog().getByLabel(m.fields[key].replace("{currency}", "PLN")).fill(numbers[i]);
  };
  const before = (await bodies()).length;
  await page.goto("/campaigns");
  await row(name).getByRole("button", { name: new RegExp(`^${m.set}.*${name}`) }).click();
  const save = dialog().getByRole("button", { name: m.save, exact: true });
  await expect(dialog().getByLabel(m.fields.closeRate)).toBeVisible();
  await expect(save).toBeDisabled();
  await fields("5000", "20", "101");
  await expect(dialog()).toContainText(m.percentInvalid);
  await expect(save).toBeDisabled();
  await fields("5,000", "20", "2,5");
  await expect(dialog()).toContainText(m.amountInvalid);
  await expect(save).toBeDisabled();
  await fields("5000", "20", "2,5");
  await expect(dialog()).toContainText("PLN 25.00");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(violations.map((v) => `${width}: ${v.id} ${v.nodes[0].html}`)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/campaigns-max-cpl-${width}.png` });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await save.click();
  await expect(dialog()).toBeHidden();
  const set = row(name).getByRole("button", { name: new RegExp(`^PLN 25.00.*${name}`) });
  await expect(set).toBeVisible();
  await page.goto("/campaigns?level=adset");
  await expect(row("Polska 25-45")).toContainText("PLN 25.00");
  const { campaign } = JSON.parse(value(`select json_build_object('campaign', id) from campaign where name = '${name}'`));
  await page.goto(`/campaigns/${campaign}`);
  await expect(page.getByRole("region", { name: en.campaignPage.statusTitle })).toContainText("PLN 5,000.00 × 20% × 2.5%");
  await page.screenshot({ path: `${SHOTS}/campaigns-page-max-cpl-1440.png`, fullPage: true });
  await page.goto("/alerts");
  await expect(page.getByRole("main")).toContainText(name);
  await expect(page.getByRole("main")).toContainText("PLN 25.00");

  // From the menu too; removing it asks first, as it takes the rule and its alerts along, or only turns the rule off.
  sql("insert into alert (rule_id, subject_type, subject_id, value, threshold, resolved_at) select id, 'campaign', scope_campaign_id, 30, 25, now() from alert_rule where kind = 'cpl_above'");
  await page.goto("/campaigns");
  await menu(name, t.actions.maxCpl);
  await expect(dialog().getByLabel(m.fields.closeRate)).toHaveValue("2.5");
  const question = page.getByRole("alertdialog", { name: m.removeTitle.replace("{name}", name) });
  await dialog().getByRole("button", { name: m.remove, exact: true }).click();
  await expect(question.getByRole("button", { name: en.common.cancel, exact: true })).toBeFocused();
  await expect(question).toContainText("1 alert.");
  await question.getByRole("button", { name: en.common.cancel, exact: true }).click();
  await expect(dialog().getByRole("button", { name: m.remove, exact: true })).toBeFocused();
  await dialog().getByRole("button", { name: m.remove, exact: true }).click();
  await question.getByRole("button", { name: m.switchOff, exact: true }).click();
  await expect(dialog()).toBeHidden();
  await expect(set).toBeVisible();
  expect(value("select active || ' ' || (select count(*) from alert a where a.rule_id = r.id) from alert_rule r where kind = 'cpl_above'")).toBe("false 1");
  await menu(name, t.actions.maxCpl);
  await expect(dialog().getByLabel(m.notify)).not.toBeChecked();
  await dialog().getByRole("button", { name: m.remove, exact: true }).click();
  await expect(question).toContainText("1 alert.");
  await expect(question.getByRole("button", { name: m.switchOff, exact: true })).toHaveCount(0);
  await question.getByRole("button", { name: m.remove, exact: true }).click();
  await expect(dialog()).toBeHidden();
  await expect(row(name).getByRole("button", { name: new RegExp(`^${m.set}.*${name}`) })).toBeVisible();
  expect(value("select count(*) from alert_rule where kind = 'cpl_above'")).toBe("0");
  expect((await bodies()).length).toBe(before);
});

test("the view has no accessibility violations and fits a phone", async () => {
  test.setTimeout(120_000);
  for (const [scheme, width] of [["light", 1440], ["dark", 1440], ["light", 390], ["dark", 390]] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/campaigns", "/campaigns?level=ad", "/campaigns?view=cards", "/campaigns?level=ad&view=cards", "/campaigns/edit/campaign/9001", "/campaigns/edit/adset/8102", "/winners"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(violations.map((v) => `${path} ${scheme} ${width}: ${v.id} ${v.nodes[0].html}`)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      if (path !== "/winners") await page.screenshot({ path: `${SHOTS}/campaigns${path.replace("/campaigns", "").replace(/\W+/g, "-")}-${scheme}-${width}.png`, fullPage: true });
    }
  }
});

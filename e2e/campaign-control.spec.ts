import { createHmac } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, choose, createMember, expect, type FakeRequest, type Member, openFields, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// Campaign control (feature 014) against the fake Meta and Zernio (e2e/fake-ads/server.mjs): a read-only token shows
// the notice; natively and through Zernio a confirmed change sends exactly one write with exactly its body, and the
// history lists it. Runs last in the shared ads chain (it resets the fake and the ads tables).
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SHOTS = "e2e/results/screenshots";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";
const READ_ONLY_TOKEN = "EAABfakeReadOnlyToken000000000003";
const t = en.changes;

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
// Intl's no-break spaces as plain ones.
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
// A control names its object for screen readers ("Pause", then the name).
const control = (action: string, name: string) => new RegExp(`^${action}\\W+${name}$`);

let page: Page;
let member: Member;
let memberId: string;

test.beforeAll(async ({ browser }) => {
  sql(
    "delete from ad_score; delete from ad_window; delete from lead; delete from ad; delete from adset; delete from ad_day; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name in ('zernio', 'zernio_webhook', 'change_notifications');",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.214.0.1" } });
  page = await context.newPage();
  member = createMember("control");
  await signIn(page, member);
  memberId = value(`select id from "user" where email = '${member.email}';`);
});

test.afterAll(async () => {
  await fake("/__scenario", { scenario: "ok" });
});

const meta = () => page.getByRole("region", { name: "Meta Ads (native)" });
// The account page's campaigns (its ad analysis lists ads of the same campaigns below).
const campaignRows = () => page.getByRole("region", { name: en.adAccount.campaignsTitle, exact: true }).getByRole("table");
const dialog = () => page.getByRole("alertdialog");

async function saveNative(token: string) {
  await page.goto("/integrations");
  await openFields(meta());
  await meta().getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta().getByLabel("App secret", { exact: true }).fill(APP_SECRET);
  await meta().getByLabel("Access token", { exact: true }).fill(token);
  await meta().getByLabel("Your ADTsunami password").fill(member.password);
  await meta().getByRole("button", { name: "Check and save" }).click();
}

async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

test("a token without ads_management connects read-only: pages show the notice instead of the controls", async () => {
  await saveNative(READ_ONLY_TOKEN);
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();
  await expect(meta().getByText(en.integrations.meta.changes.readOnly)).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await synced("1001");

  for (const path of ["/accounts/1001", "/campaigns/9001", "/ads/7101"]) {
    await page.goto(path);
    await expect(page.getByRole("main").getByText(t.controls.readOnly)).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(`^(${t.controls.pause}|${t.controls.resume}|${t.controls.budget})\\b`) })).toHaveCount(0);
  }
  expect(adWrites(await fake("/__log"))).toEqual([]);
});

test("natively, pausing a campaign shows its live state and effect, then writes once with exactly status=PAUSED", async () => {
  await saveNative(GOOD_TOKEN);
  await expect(meta().getByText(en.integrations.meta.changes.ok)).toBeVisible();
  await page.goto("/accounts/1001");
  const row = campaignRows().getByRole("row", { name: /Zimowa wyprzedaż/ });
  await row.getByRole("button", { name: control("Pause", "Zimowa wyprzedaż") }).click();

  await expect(dialog().getByRole("heading", { name: "Pause “Zimowa wyprzedaż”?" })).toBeVisible();
  // Read live from Meta now; today's spend comes from the last sync (PLN 40.00 + 25.00 + 14.50).
  await expect.poll(async () => plain(await dialog().innerText())).toContain("The campaign stops showing ads. Spent today so far: PLN 79.50.");
  await expect(dialog()).toContainText(`${t.dialog.now}${t.values.active}`);
  await expect(dialog()).toContainText(`${t.dialog.after}${t.values.paused}`);
  expect(adWrites(await fake("/__log"))).toEqual([]);
  await dialog().getByRole("button", { name: "Pause campaign" }).click();

  await expect(page.getByText("Paused: Zimowa wyprzedaż.", { exact: true })).toBeVisible();
  await expect(dialog()).toBeHidden();
  await expect(row).toContainText(en.adAccount.campaignStatus.paused);
  await expect(row.getByRole("button", { name: control(en.changes.controls.resume, "Zimowa wyprzedaż") })).toBeVisible();

  const proof = createHmac("sha256", APP_SECRET).update(GOOD_TOKEN).digest("hex");
  expect(adWrites(await fake("/__log"))).toEqual([{ method: "POST", path: "/meta/9001", query: [], body: { status: "PAUSED", appsecret_proof: proof }, contentType: "application/x-www-form-urlencoded" }]);
  expect(value(`select state || ' ' || before || ' ' || after || ' ' || read_back from ad_change where requested_by = '${memberId}';`)).toBe("applied active paused paused");
});

test("a refused budget keeps the typed amount, gives Meta's own words and reads the campaign anew", async () => {
  await page.goto("/campaigns/9001");
  await page.getByRole("button", { name: control("Change budget", "Zimowa wyprzedaż") }).click();
  const amount = dialog().getByLabel("New daily budget (PLN)");
  await amount.fill("160");
  await page.route("**/api/run/applyAdChange", (route) => route.fulfill({ json: { ok: false, error: "budget_refused", detail: "The minimum is PLN 200.00" } }));
  const again = page.waitForRequest("**/api/run/previewAdChange");
  await dialog().getByRole("button", { name: t.dialog.confirmBudget, exact: true }).click();
  await again;
  await expect(dialog().getByRole("alert")).toHaveText(en.errors.budget_refused);
  await expect(dialog()).toContainText("The minimum is PLN 200.00");
  await expect(amount).toHaveValue("160");
  await expect(dialog().getByRole("button", { name: t.dialog.confirmBudget, exact: true })).toBeEnabled();
  await page.unroute("**/api/run/applyAdChange");
  await dialog().getByRole("button", { name: en.common.cancel }).click();
});

test("natively, a large budget change needs the campaign's name; the history lists both changes", async () => {
  await page.goto("/campaigns/9001");
  await expect(page.getByRole("heading", { name: "Zimowa wyprzedaż", level: 1 })).toBeVisible();
  await expect.poll(async () => plain(await page.getByRole("region", { name: en.campaignPage.statusTitle }).innerText())).toContain("PLN 150.00 a day");
  await expect(page.getByRole("region", { name: en.campaignPage.adsetsTitle }).getByRole("row", { name: /Polska 25-45/ })).toBeVisible();
  await page.getByRole("button", { name: control("Change budget", "Zimowa wyprzedaż") }).click();

  const amount = dialog().getByLabel("New daily budget (PLN)");
  await expect(amount).toHaveValue("150.00");
  await amount.fill("300");
  await expect.poll(async () => plain(await dialog().innerText())).toContain("Daily budget: PLN 150.00 → PLN 300.00 (+100%). Meta spends about PLN 300.00 a day on average");
  const confirm = dialog().getByRole("button", { name: t.dialog.confirmBudget, exact: true });
  await expect(confirm).toBeDisabled();
  await dialog().getByLabel("Type “Zimowa wyprzedaż” to confirm").fill("zimowa  wyprzedaż");
  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expect(page.getByText("Budget changed: Zimowa wyprzedaż.", { exact: true })).toBeVisible();
  await expect.poll(async () => plain(await page.getByRole("region", { name: en.campaignPage.statusTitle }).innerText())).toContain("PLN 300.00 a day");
  const proof = createHmac("sha256", APP_SECRET).update(GOOD_TOKEN).digest("hex");
  expect(adWrites(await fake("/__log")).map((w) => w.body)).toEqual([
    { status: "PAUSED", appsecret_proof: proof },
    { daily_budget: "30000", appsecret_proof: proof },
  ]);
  const recent = page.getByRole("region", { name: t.recent.title });
  // The history outlives test runs: this run's member made two of them.
  await expect(recent.getByRole("listitem").filter({ hasText: member.name })).toHaveCount(2);

  await page.getByRole("navigation", { name: en.nav.label }).getByRole("link", { name: en.nav.campaigns }).click();
  await page.getByRole("navigation", { name: en.campaigns.sections.label }).getByRole("link", { name: en.campaigns.sections.changes }).click();
  await expect(page.getByRole("heading", { name: t.title, level: 1 })).toBeVisible();
  await choose(page, t.filters.member, memberId);
  const history = page.getByRole("table");
  await expect(history.getByRole("row")).toHaveCount(3);
  await expect.poll(async () => plain(await history.innerText())).toContain("Daily budget: PLN 150.00 → PLN 300.00");
  await expect(history.getByRole("row", { name: /Status: Active → Paused/ })).toContainText(t.states.applied);
  await expect(history.getByRole("row").nth(1)).toContainText(member.name);
  await choose(page, t.filters.object, "adset");
  await expect(page.getByText(t.empty.filtered)).toBeVisible();
  expect(Number(value(`select count(*) from account_event where actor_id = '${memberId}' and type = 'ad_change_applied';`))).toBe(2);
  expect(Number(value(`select count(*) from notification n join ad_change c on c.id::text = n.subject_id where c.requested_by = '${memberId}' and n.kind = 'ad_change' and n.channel = 'email';`))).toBe(2);
});

test("through Zernio, a refused change is recorded as failed; a paused campaign is one PATCH with only the status and the dialog's key", async () => {
  test.setTimeout(90_000);
  const zernio = page.getByRole("region", { name: "Zernio" });
  await page.goto("/integrations");
  await zernio.getByLabel("Zernio API key").fill("zernio-good-key-0001");
  await zernio.getByLabel("Your ADTsunami password").fill(member.password);
  await zernio.getByRole("button", { name: "Check and save" }).click();
  await expect(zernio.getByText(/••••0001/)).toBeVisible();
  await zernio.getByRole("button", { name: "Connect a business account" }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(page).toHaveURL(/\/integrations\?zernio=ok/);
  // The fake runs the same campaigns in both accounts (Meta's campaign ids never move between accounts): only Zernio
  // Shop is tracked from here on, and Sklep Online's copies of those campaigns go.
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).uncheck();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).not.toBeChecked();
  sql("delete from campaign_day; delete from ad_day; delete from campaign;");
  await page.getByRole("checkbox", { name: "Track Zernio Shop" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Zernio Shop" })).toBeChecked();
  await synced("2001");

  await fake("/__scenario", { scenario: "write_forbidden" });
  await page.goto("/accounts/2001");
  const row = campaignRows().getByRole("row", { name: /Brand awareness/ });
  await row.getByRole("button", { name: control("Pause", "Brand awareness") }).click();
  await expect.poll(async () => plain(await dialog().innerText())).toContain("The campaign stops showing ads. Spent today so far: €30.00.");
  await dialog().getByRole("button", { name: "Pause campaign" }).click();
  await expect(dialog().getByRole("alert")).toHaveText(en.errors.no_write_permission);
  await dialog().getByRole("button", { name: en.common.cancel }).click();
  await expect(dialog()).toBeHidden();

  await fake("/__scenario", { scenario: "ok" });
  await row.getByRole("button", { name: control("Pause", "Brand awareness") }).click();
  await dialog().getByRole("button", { name: "Pause campaign" }).click();
  await expect(page.getByText("Paused: Brand awareness.", { exact: true })).toBeVisible();
  await expect(row).toContainText(en.adAccount.campaignStatus.paused);

  const zernioWrites = adWrites(await fake("/__log")).filter((w) => w.path.startsWith("/zernio/"));
  const keys = value(`select idempotency_key from ad_change where requested_by = '${memberId}' and source = 'zernio' order by requested_at;`).split("\n");
  expect(value(`select string_agg(state || ':' || coalesce(error_code, '-'), ' ' order by requested_at) from ad_change where requested_by = '${memberId}' and source = 'zernio';`)).toBe(
    "failed:no_write_permission applied:-",
  );
  expect(zernioWrites).toEqual(keys.map((key) => ({ method: "PATCH", path: "/zernio/campaigns/9002", query: [], body: { status: "paused" }, idempotencyKey: key })));

  await page.goto("/changes");
  await choose(page, t.filters.member, memberId);
  const rows = page.getByRole("table").getByRole("row", { name: /Brand awareness/ });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(t.states.applied);
  await expect(rows.nth(1)).toContainText(`${t.states.failed}${en.errors.no_write_permission}`);
});

test("every change that reached Meta or Zernio is one a member confirmed (SR-008)", async () => {
  const writes: FakeRequest[] = adWrites(await fake("/__log"));
  const confirmed = value(`select object_id from ad_change where requested_by = '${memberId}' and state <> 'pending' order by requested_at;`).split("\n");
  expect(writes.map((w) => w.path.split("/").at(-1))).toEqual(confirmed);
  // Nothing besides the switch and the budget was ever sent.
  for (const w of writes) expect(Object.keys(w.body ?? {}).filter((k) => k !== "appsecret_proof")).toEqual([expect.stringMatching(/^(status|daily_budget|lifetime_budget)$/)]);
});

test("the new pages and the dialog have no WCAG 2.1 AA violations and fit a phone screen", async () => {
  test.setTimeout(150_000);
  const pages = { account: "/accounts/2001", campaign: "/campaigns/9002", changes: "/changes", settings: "/settings/leads#campaign-changes" };
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const path of Object.values(pages)) {
      await page.goto(path);
      await audit();
    }
    await page.goto("/campaigns/9002");
    await page.getByRole("button", { name: control("Change budget", "Brand awareness") }).click();
    await dialog().getByLabel("New lifetime budget (EUR)").fill("3000");
    await expect(dialog().getByLabel("Type “Brand awareness” to confirm")).toBeVisible();
    await audit();
    await page.keyboard.press("Escape");
  }
  await page.emulateMedia({ colorScheme: "light" });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, path] of Object.entries(pages)) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}`).toBe(true);
      // On a phone the result has no column of its own, but a change that failed says so.
      if (name === "changes") await expect(page.getByRole("row", { name: /Brand awareness/ }).getByText(t.states.failed, { exact: true }).locator("visible=true").first()).toBeVisible();
      const file = `${SHOTS}/014-${name}-${width}.png`;
      await (name === "settings" ? page.locator("#campaign-changes").screenshot({ path: file }) : page.screenshot({ path: file, fullPage: true }));
    }
    await page.goto("/campaigns/9002");
    await page.getByRole("button", { name: control("Change budget", "Brand awareness") }).click();
    await dialog().getByLabel("New lifetime budget (EUR)").fill("3000");
    await expect(dialog().getByLabel("Type “Brand awareness” to confirm")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/014-dialog-${width}.png` });
    await page.keyboard.press("Escape");
  }
  // Nothing was confirmed in the dialogs above: still the four writes of the changes confirmed before.
  expect(adWrites(await fake("/__log"))).toHaveLength(4);
});

import { createHmac } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, choose, createMember, expect, type FakeRequest, type Member, posted, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// Publishing from the generator (feature 015) against the fake Runware, Meta and Zernio (e2e/fake-ads/server.mjs): a
// package generated in the app is published from the wizard, natively and through Zernio; exactly the expected paused
// creates reach the fake, each one an `ad_change` row; activation goes through the 014 confirmation. Runs last in the
// shared ads chain (it resets the fake and the ads tables, and needs the Runware key the generator spec leaves).
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SHOTS = "e2e/results/screenshots";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";
const PAGE_TOKEN = "EAABfakePageToken0000000000000009";
const WEBSITE = "https://ogrody.example/oferta";
const PRIVACY = "https://ogrody.example/prywatnosc";
const t = en.publish;
const tg = en.generator;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const proof = (token: string) => createHmac("sha256", APP_SECRET).update(token).digest("hex");

let page: Page;
let member: Member;
let memberId: string;
let briefPath: string;

test.beforeAll(async ({ browser }) => {
  sql(
    "delete from ad_publish; delete from ad_score; delete from ad_window; delete from lead; delete from ad; delete from adset; delete from ad_day; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name in ('zernio', 'zernio_webhook', 'publish_pages');",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.215.0.1" } });
  page = await context.newPage();
  // Meta's preview is an iframe from facebook.com: the test never leaves the machine.
  await page.route(/^https:\/\/(www|business)\.facebook\.com\//, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Meta preview</title>" }));
  member = createMember("publish");
  await signIn(page, member);
  memberId = value(`select id from "user" where email = '${member.email}';`);
});

const dialog = () => page.getByRole("alertdialog");
const section = (name: string) => page.getByRole("region", { name });

async function audit(label: string) {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${label}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

/** The wizard filled for the first ad of the package, ready to create. */
async function fillWizard(currency: string, budget: string) {
  await expect(posted(page, "publish-page")).toHaveValue("5001");
  await expect(page.getByLabel(t.fields.instagram.replace("{username}", "sklep_online"))).toBeChecked();
  await page.getByLabel(t.fields.budget.replace("{currency}", currency)).fill(budget);
  await expect(page.getByRole("radio", { name: t.fields.imageOption.replace("{n}", "1") })).toBeChecked();
  await page.getByLabel(t.fields.website).fill(WEBSITE);
  await page.getByLabel(t.fields.privacy).fill(PRIVACY);
}

test("a generated package: Runware key, a brief, its copy and one image", async () => {
  test.setTimeout(180_000);
  const runware = page.getByRole("region", { name: en.integrations.runware.title });
  await page.goto("/integrations");
  if (!(await runware.getByText(/••••0001/).isVisible())) {
    await runware.getByLabel(en.integrations.runware.fields.key, { exact: true }).fill("runware-good-key-0001");
    await runware.getByLabel("Your ADTsunami password").fill(member.password);
    await runware.getByRole("button", { name: en.integrations.runware.save }).click();
    await expect(toasts(page).getByText(en.integrations.runware.saved)).toBeVisible();
  }
  await runware.getByLabel(en.integrations.runware.fields.budget).fill("20");
  await runware.getByRole("button", { name: en.integrations.runware.saveBudget }).click();
  await expect(runware.getByText(en.integrations.runware.budgetSaved)).toBeVisible();

  await page.goto("/generator/new");
  await page.getByLabel(tg.fields.name, { exact: true }).fill(`Ogrody ${Date.now()}`);
  await page.getByLabel(tg.fields.offer, { exact: true }).fill("Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.");
  await page.getByRole("button", { name: tg.createBrief }).click();
  await expect(page).toHaveURL(/\/generator\/[0-9a-f-]{36}$/);
  briefPath = new URL(page.url()).pathname;
  await page.getByRole("button", { name: tg.generateCopy }).click();
  const first = page.getByRole("region", { name: tg.ad.title.replace("{n}", "1") });
  await expect(first).toBeVisible({ timeout: 60_000 });
  await first.getByRole("button", { name: tg.generateImages }).click();
  await expect(first.getByRole("link", { name: tg.images.download })).toHaveCount(1, { timeout: 90_000 });
});

test("natively: the wizard previews the ad, waits for the compliance ticks and creates exactly six paused objects", async () => {
  test.setTimeout(300_000);
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await page.goto("/integrations");
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill(APP_SECRET);
  await meta.getByLabel("Access token", { exact: true }).fill(GOOD_TOKEN);
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(meta.getByText(en.integrations.meta.changes.ok)).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();

  // A full load of the wizard (axe waits for the network to settle, which a client navigation does not report).
  await page.goto(briefPath);
  await page.goto((await page.getByRole("link", { name: t.open }).getAttribute("href")) ?? "");
  await expect(page.getByRole("heading", { name: t.title, level: 1 })).toBeVisible();
  await fillWizard("PLN", "50");
  await expect(page.getByLabel(t.fields.campaignName)).toHaveValue(/^ADTsunami · Ogrody \d+ · \d{4}-\d{2}-\d{2}$/);
  const campaignName = await page.getByLabel(t.fields.campaignName).inputValue();

  // Meta's preview of the ad before it exists: a read.
  await page.getByRole("button", { name: en.ads.meta.show }).click();
  await expect(page.locator("iframe")).toHaveAttribute("src", /facebook\.com\/ads\/api\/preview_iframe\.php/);
  expect((await fake("/__log")).some((r: FakeRequest) => r.method === "GET" && r.path === "/meta/act_1001/generatepreviews")).toBe(true);

  // The compliance note must be ticked first.
  await page.getByRole("button", { name: t.create }).click();
  await expect(section(t.sections.compliance).getByRole("alert")).toHaveText(t.ticks);
  await expect(dialog()).toBeHidden();
  await section(t.sections.compliance).getByRole("checkbox", { name: /Gwarancja wymaga jasnych warunków/ }).check();

  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await audit(`wizard ${scheme}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `wizard at ${width}`).toBe(true);
    await page.screenshot({ path: `${SHOTS}/015-wizard-${width}.png`, fullPage: width > 390 });
  }
  // On a phone the preview and the checklist come after the form.
  await page.setViewportSize({ width: 390, height: 900 });
  await section(t.sections.compliance).screenshot({ path: `${SHOTS}/015-wizard-390-checklist.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(adWrites(await fake("/__log"))).toEqual([]);

  await page.getByRole("button", { name: t.create }).click();
  await expect(dialog().getByRole("heading", { name: t.confirm.title.replace("{account}", "Sklep Online") })).toBeVisible();
  await expect(dialog()).toContainText(`${campaignName} (new)`);
  await expect(dialog()).toContainText(/PLN\s50\.00 a day from [A-Z][a-z]{2} \d{1,2}, \d{4}, PL, age 18–65/);
  // The dialog's entrance animation fades its colours: check them once it has settled.
  await dialog().evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await audit("confirmation");
  await page.screenshot({ path: `${SHOTS}/015-confirm-1440.png` });
  await dialog().getByRole("button", { name: t.confirm.submit }).click();

  await expect(page).toHaveURL(/\/generator\/publish\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const publishId = page.url().split("/").at(-1) as string;
  await expect(page.getByRole("heading", { name: `Publish: ${campaignName}`, level: 1 })).toBeVisible();
  await expect(page.getByText(t.result.states.created, { exact: true })).toBeVisible();

  const writes = adWrites(await fake("/__log"));
  expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
    "POST /meta/act_1001/adimages",
    "POST /meta/5001/leadgen_forms",
    "POST /meta/act_1001/campaigns",
    "POST /meta/act_1001/adsets",
    "POST /meta/act_1001/adcreatives",
    "POST /meta/act_1001/ads",
  ]);
  const [image, form, campaign, adset, creative, ad] = writes.map((w) => w.body as Record<string, string>);
  const progress = JSON.parse(value(`select progress from ad_publish where id = '${publishId}';`));
  expect(Object.keys(image)).toEqual(["bytes", "appsecret_proof"]);
  expect(form).toMatchObject({ locale: "PL_PL", is_optimized_for_quality: "true", follow_up_action_url: WEBSITE, appsecret_proof: proof(PAGE_TOKEN) });
  expect(JSON.parse(form.privacy_policy)).toEqual({ url: PRIVACY, link_text: "Polityka prywatności" });
  expect(JSON.parse(form.questions).map((q: { type: string }) => q.type)).toEqual(["FULL_NAME", "PHONE", "EMAIL", "CUSTOM", "CUSTOM"]);
  expect(campaign).toEqual({ name: campaignName, objective: "OUTCOME_LEADS", status: "PAUSED", special_ad_categories: "[]", is_adset_budget_sharing_enabled: "false", appsecret_proof: proof(GOOD_TOKEN) });
  expect(adset).toMatchObject({ campaign_id: progress.campaign.id, daily_budget: "5000", billing_event: "IMPRESSIONS", optimization_goal: "LEAD_GENERATION", destination_type: "ON_AD", status: "PAUSED", promoted_object: '{"page_id":"5001"}' });
  expect(JSON.parse(creative.object_story_spec)).toMatchObject({
    page_id: "5001",
    instagram_user_id: "17841400000000001",
    link_data: { image_hash: progress.image.hash, link: WEBSITE, name: "Ogród bez pracy w 1 dzień", call_to_action: { type: "SIGN_UP", value: { lead_gen_form_id: progress.form.id } } },
  });
  expect(ad).toEqual({ name: expect.stringContaining(campaignName), adset_id: progress.adset.id, creative: JSON.stringify({ creative_id: progress.creative.id }), status: "PAUSED", appsecret_proof: proof(GOOD_TOKEN) });
  expect(value(`select string_agg(object_type || ':' || field || ':' || state, ' ' order by requested_at) from ad_change where requested_by = '${memberId}';`)).toBe(
    "image:create:applied form:create:applied campaign:create:applied adset:create:applied creative:create:applied ad:create:applied",
  );

  // A fresh load of the result page (axe waits for the network to settle, which a client navigation does not report).
  await page.goto(page.url());
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await audit(`result ${scheme}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `result at ${width}`).toBe(true);
    await page.screenshot({ path: `${SHOTS}/015-result-${width}.png`, fullPage: true });
  }
});

test("natively: activating goes through the 014 confirmation, one switch at a time", async () => {
  test.setTimeout(90_000);
  const activation = section(t.result.activateTitle);
  for (const [label, confirm] of [
    [t.result.steps.ad, "Resume ad"],
    [t.result.steps.adset, "Resume ad set"],
    [t.result.steps.campaign, "Resume campaign"],
  ] as const) {
    const row = activation.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
    await row.getByRole("button", { name: /^Activate\W/ }).click();
    await expect(dialog()).toContainText(`${en.changes.dialog.now}${en.changes.values.paused}`);
    await dialog().getByRole("button", { name: confirm }).click();
    await expect(dialog()).toBeHidden();
    await expect(row.getByRole("button", { name: /^Pause\W/ })).toBeVisible();
  }
  const writes = adWrites(await fake("/__log")).slice(6);
  const ids = JSON.parse(value(`select progress from ad_publish where created_by_id = '${memberId}';`));
  expect(writes).toEqual(
    [ids.ad.id, ids.adset.id, ids.campaign.id].map((id) => ({ method: "POST", path: `/meta/${id}`, query: [], body: { status: "ACTIVE", appsecret_proof: proof(GOOD_TOKEN) }, contentType: "application/x-www-form-urlencoded" })),
  );
});

test("through Zernio: one image, one form and one paused ad job, each with its step's key; the Page's addresses are remembered", async () => {
  test.setTimeout(120_000);
  const zernio = page.getByRole("region", { name: "Zernio" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/integrations");
  await zernio.getByLabel("Zernio API key").fill("zernio-good-key-0001");
  await zernio.getByLabel("Your ADTsunami password").fill(member.password);
  await zernio.getByRole("button", { name: "Check and save" }).click();
  await expect(zernio.getByText(/••••0001/)).toBeVisible();
  await zernio.getByRole("button", { name: "Connect a business account" }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(page).toHaveURL(/\/integrations\?zernio=ok/);
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Zernio Shop" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Zernio Shop" })).toBeChecked();

  await page.goto(briefPath);
  await page.getByRole("link", { name: t.open }).click();
  await choose(page, t.fields.account, "2001");
  await expect(page.getByLabel(t.fields.account, { exact: true })).toHaveText("Zernio Shop");
  await expect(posted(page, "publish-page")).toHaveValue("5001");
  // Remembered for the Page from the native publish.
  await expect(page.getByLabel(t.fields.privacy)).toHaveValue(PRIVACY);
  await expect(page.getByLabel(t.fields.website)).toHaveValue(WEBSITE);
  await page.getByLabel(t.fields.budget.replace("{currency}", "EUR")).fill("40");
  await section(t.sections.compliance).getByRole("checkbox").check();
  await page.getByRole("button", { name: t.create }).click();
  await dialog().getByRole("button", { name: t.confirm.submit }).click();
  await expect(page).toHaveURL(/\/generator\/publish\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const publishId = page.url().split("/").at(-1) as string;
  await expect(page.getByText(t.result.states.created, { exact: true })).toBeVisible();

  const writes = adWrites(await fake("/__log")).filter((w) => w.path.startsWith("/zernio/"));
  const login = value("select zernio_account_id from meta_connection where kind = 'zernio';");
  expect(writes.map((w) => `${w.method} ${w.path} ${w.idempotencyKey}`)).toEqual([
    `POST /zernio/ad-accounts/act_2001/images ${publishId}:image`,
    `POST /zernio/accounts/${login}/lead-forms ${publishId}:form`,
    `POST /zernio/ad-accounts/act_2001/ads ${publishId}:ad`,
  ]);
  expect(writes[0].query).toEqual(["connectionId"]);
  expect(writes[0].body).toMatchObject({ imageBase64: expect.stringMatching(/^data:image\/jpeg;base64,\/9j\//), filename: expect.stringMatching(/^adtsunami-/) });
  expect(writes[1].body).toMatchObject({ platform: "meta", pageId: "5001", privacyPolicyUrl: PRIVACY, thankYouWebsiteUrl: WEBSITE, isOptimizedForQuality: true });
  const progress = JSON.parse(value(`select progress from ad_publish where id = '${publishId}';`));
  expect(writes[2].body).toMatchObject({
    goal: "lead_generation",
    status: "PAUSED",
    budgetAmount: 40,
    budgetType: "daily",
    countries: ["PL"],
    leadGenFormId: progress.form.id,
    imageUrl: expect.stringMatching(/^https:\/\//),
    pageId: "5001",
    instagramAccountId: "17841400000000001",
    callToAction: "SIGN_UP",
  });

  // The ad switched on through Zernio, after the 014 confirmation.
  const row = section(t.result.activateTitle).getByRole("listitem").filter({ has: page.getByText(t.result.steps.ad, { exact: true }) });
  await row.getByRole("button", { name: /^Activate\W/ }).click();
  await dialog().getByRole("button", { name: "Resume ad" }).click();
  await expect(row.getByRole("button", { name: /^Pause\W/ })).toBeVisible();
  const last = adWrites(await fake("/__log")).at(-1);
  expect(last).toMatchObject({ method: "PATCH", path: `/zernio/ads/${progress.ad.id}`, body: { status: "active" } });
});

test("every write that reached Meta or Zernio is a change a member confirmed (SR-008), listed in the history", async () => {
  const writes = adWrites(await fake("/__log"));
  expect(writes).toHaveLength(13);
  expect(Number(value(`select count(*) from ad_change where requested_by = '${memberId}' and state = 'applied';`))).toBe(writes.length);
  // Nothing but paused creates and switches confirmed one by one.
  expect(writes.filter((w) => w.method === "POST" && /\/(campaigns|adsets|ads)$/.test(w.path)).every((w) => w.body?.status === "PAUSED")).toBe(true);

  await page.goto("/changes");
  await choose(page, en.changes.filters.member, memberId);
  await expect(page.getByRole("table").getByRole("row").filter({ hasText: en.changes.fields.create })).toHaveCount(9);
  await page.getByRole("table").getByRole("row").filter({ hasText: en.changes.fields.create }).first().getByRole("link").click();
  await expect(page).toHaveURL(/\/generator\/publish\/[0-9a-f-]{36}$/);
});

import { createHmac } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, choose, createMember, expect, type FakeRequest, type Member, nextStep, posted, saveKey, signIn, step, test } from "./fixtures";
import { compose, sql } from "./mail";
import { FAKE } from "./stack";

// A new ad from its offer to Meta (features 015 and 024) against the fake Runware, Meta and Zernio
// (e2e/fake-ads/server.mjs): the texts and the picture made in the app are published, natively and through Zernio; exactly the expected paused
// creates reach the fake, each one an `ad_change` row; activation goes through the 014 confirmation. It resets
// the fake and the ads tables.
test.describe.configure({ mode: "serial" });

const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SHOTS = "e2e/results/screenshots";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";
const PAGE_TOKEN = "EAABfakePageToken0000000000000009";
const WEBSITE = "https://ogrody.example/oferta";
const PRIVACY = "https://ogrody.example/prywatnosc";
const t = en.publish;
const n = en.newAd;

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
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${label}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

/** "Change" on one of the choices that stand as a line. */
const change = (label: string) => page.getByRole("button", { name: new RegExp(`^${n.change}\\W+${label}$`) }).click();

/** The fourth step with this spec's own budget, audience and addresses (the account may have a last campaign by now). */
async function fillPlace(currency: string, budget: string) {
  await expect(posted(page, "ad-page")).toHaveValue("5001");
  await page.getByLabel(n.place.budget.replace("{currency}", currency)).fill(budget);
  await change(n.place.audience.title);
  await page.getByLabel(n.place.audience.countries).fill("PL");
  await page.getByLabel(n.place.audience.from).fill("18");
  await page.getByLabel(n.place.audience.to).fill("65");
  await change(n.place.form.title);
  await page.getByText(n.place.more.title, { exact: true }).click();
  await expect(page.getByLabel(n.place.more.instagram.replace("{username}", "sklep_online"))).toBeChecked();
}

test("the text and the picture: one description, the first version, one generated picture", async () => {
  test.setTimeout(180_000);
  const runware = page.getByRole("region", { name: en.integrations.runware.title });
  await page.goto("/integrations");
  await saveKey(page, "runware", member);
  await runware.getByLabel(en.integrations.runware.fields.budget).fill("20");
  await runware.getByRole("button", { name: en.integrations.runware.saveBudget }).click();
  await expect(runware.getByText(en.integrations.runware.budgetSaved)).toBeVisible();

  await page.goto("/generator/new");
  await page.getByLabel(n.offer.label, { exact: true }).fill("Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.");
  await page.getByText(n.offer.details.title, { exact: true }).click();
  await page.getByLabel(n.offer.details.name, { exact: true }).fill(`Ogrody ${Date.now()}`);
  await choose(page, en.generator.fields.language, "pl");
  await nextStep(page, "text", n.offer.write);
  briefPath = new URL(page.url()).pathname;
  await expect(page.getByRole("radio").first()).toBeChecked({ timeout: 60_000 });
  await nextStep(page, "image");
  await page.getByRole("button", { name: "Generate a picture" }).click();
  await expect(page.getByRole("radio", { name: n.image.generated.replace("{n}", "1") })).toBeChecked({ timeout: 90_000 });
  // Without an ad account the ad waits, saved, for one.
  await nextStep(page, "place");
  await expect(page.getByText(n.noAccounts.title)).toBeVisible();
});

test("natively: the summary previews the ad, waits for the compliance ticks and creates exactly six paused objects", async () => {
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

  await page.goto(briefPath);
  await expect(step(page, "place")).toBeVisible();
  await fillPlace("PLN", "50");
  await page.getByLabel(n.place.form.privacy).fill(PRIVACY);
  await page.getByLabel(n.place.more.website).fill(WEBSITE);
  await expect(page.getByLabel(n.place.more.campaignName)).toHaveValue(/^ADTsunami · Ogrody \d+ · \d{4}-\d{2}-\d{2}$/);
  const campaignName = await page.getByLabel(n.place.more.campaignName).inputValue();
  await nextStep(page, "check");
  // A full load of the summary (axe waits for the network to settle, which a client navigation does not report).
  await page.goto(briefPath);
  await page.waitForLoadState("networkidle");
  const summary = page.getByRole("form", { name: n.check.form });
  await expect(summary).toContainText(n.check.new.replace("{name}", campaignName));
  await expect(summary).toContainText(/PLN\s50\.00 a day from [A-Z][a-z]{2} \d{1,2}, \d{4}/);
  await expect(summary).toContainText("Poland, aged 18–65");

  // Meta's preview of the ad before it exists: a read.
  await page.getByText(n.check.metaPreview, { exact: true }).click();
  await page.getByRole("button", { name: en.ads.meta.show }).click();
  await expect(page.locator("iframe")).toHaveAttribute("src", /facebook\.com\/ads\/api\/preview_iframe\.php/);
  expect((await fake("/__log")).some((r: FakeRequest) => r.method === "GET" && r.path === "/meta/act_1001/generatepreviews")).toBe(true);

  // The compliance note must be ticked first.
  await page.getByRole("button", { name: n.check.create }).click();
  await expect(summary.getByRole("alert")).toHaveText(n.check.ticks);
  const note = summary.getByRole("checkbox", { name: /Gwarancja wymaga jasnych warunków/ });
  await expect(note).toBeFocused();
  await note.check();

  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await audit(`summary ${scheme}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `summary at ${width}`).toBe(true);
    await page.screenshot({ path: `${SHOTS}/024-summary-${width}.png`, fullPage: true });
  }
  expect(adWrites(await fake("/__log"))).toEqual([]);

  // A note that came since is shown with the refusal, beside the tick there was, and nothing is created.
  const added = "Podaj, dla kogo jest rabat.";
  const pickOf = `from ad_brief b where b.id = '${briefPath.split("/").at(-1)}' and v.id = (b.flow->'pick'->>'versionId')::uuid;`;
  const notes = "array['ads', b.flow->'pick'->>'adIndex', 'compliance']";
  sql(`update ad_copy_version v set content = jsonb_set(content, ${notes}, content #> ${notes} || '[{"severity":"warning","issue":"${added}","fix":""}]') ${pickOf}`);
  await page.getByRole("button", { name: n.check.create }).click();
  const late = summary.getByRole("checkbox", { name: new RegExp(added) });
  await expect(late).not.toBeChecked();
  await expect(note).toBeChecked();
  expect(adWrites(await fake("/__log"))).toEqual([]);
  await late.check();

  // The page is the summary: its one button creates the ad.
  await page.getByRole("button", { name: n.check.create }).click();

  await expect(page).toHaveURL(/\/generator\/publish\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  sql(`update ad_copy_version v set content = content #- (${notes} || '-1'::text) ${pickOf}`);
  const publishId = page.url().split("/").at(-1) as string;
  await expect(page.getByRole("heading", { name: "Ogród bez pracy w 1 dzień", level: 1 })).toBeVisible();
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
    link_data: { image_hash: progress.image.hash, link: WEBSITE, name: "Ogród bez pracy w 1 dzień", call_to_action: { type: "GET_QUOTE", value: { lead_gen_form_id: progress.form.id } } },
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
    [t.result.steps.ad, "Turn on ad"],
    [t.result.steps.adset, "Turn on ad set"],
    [t.result.steps.campaign, "Turn on campaign"],
  ] as const) {
    const row = activation.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
    await row.getByRole("button", { name: new RegExp(`^${en.changes.controls.activate}\\W`) }).click();
    await expect(dialog()).toContainText(`${en.changes.dialog.now}${en.changes.values.paused}`);
    // Whichever is switched on, it is the new ad set's budget that starts spending.
    await expect(dialog()).toContainText(/PLN\s50\.00 a day/);
    await dialog().getByRole("button", { name: confirm }).click();
    await expect(dialog()).toBeHidden();
    await expect(row.getByRole("button", { name: /^Pause\W/ })).toBeVisible();
    // The page says which level still keeps the ad from running.
    await expect(activation).toContainText(label === t.result.steps.ad ? "Still paused: campaign, ad set." : label === t.result.steps.adset ? "Still paused: campaign." : t.result.allOn);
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

  // The same ad for another account: the text and the picture stay, the place starts anew.
  await page.goto(`${briefPath}?step=offer`);
  await choose(page, n.offer.account, "2001");
  await nextStep(page, "text");
  await nextStep(page, "image");
  await nextStep(page, "place");
  await fillPlace("EUR", "40");
  // Remembered for the Page from the native publish.
  await expect(page.getByLabel(n.place.form.privacy)).toHaveValue(PRIVACY);
  await expect(page.getByLabel(n.place.more.website)).toHaveValue(WEBSITE);
  await nextStep(page, "check");
  await expect(page.getByRole("link", { name: "Ogród bez pracy w 1 dzień" })).toHaveAttribute("href", /^\/generator\/publish\//);
  await page.getByRole("form", { name: n.check.form }).getByRole("checkbox").check();
  await page.getByRole("button", { name: n.check.create }).click();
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
    callToAction: "GET_QUOTE",
  });

  // The ad switched on through Zernio, after the 014 confirmation.
  const row = section(t.result.activateTitle).getByRole("listitem").filter({ has: page.getByText(t.result.steps.ad, { exact: true }) });
  await row.getByRole("button", { name: new RegExp(`^${en.changes.controls.activate}\\W`) }).click();
  await expect(dialog()).toContainText("It may spend the ad set's budget: €40.00 a day.");
  await dialog().getByRole("button", { name: "Turn on ad" }).click();
  await expect(row.getByRole("button", { name: /^Pause\W/ })).toBeVisible();
  const last = adWrites(await fake("/__log")).at(-1);
  expect(last).toMatchObject({ method: "PATCH", path: `/zernio/ads/${progress.ad.id}`, body: { status: "active" } });

  // What still holds it back, with the one button (feature 032): the ad set, then the campaign.
  await section(t.result.activateTitle).getByRole("button", { name: en.switchOn.button, exact: true }).click();
  await expect(dialog()).toContainText("€40.00 a day");
  await expect(dialog()).toContainText(en.switchOn.noOthers);
  await dialog().getByRole("button", { name: en.switchOn.confirm }).click();
  await expect(section(t.result.activateTitle)).toContainText(t.result.allOn, { timeout: 15_000 });
  await expect(page.getByRole("button", { name: en.switchOn.button, exact: true })).toHaveCount(0);
  expect(adWrites(await fake("/__log")).slice(-2)).toMatchObject([
    { method: "PATCH", path: `/zernio/ad-sets/${progress.adset.id}`, body: { status: "active" } },
    { method: "PATCH", path: `/zernio/campaigns/${progress.campaign.id}`, body: { status: "active" } },
  ]);
});

test("every write that reached Meta or Zernio is a change a member confirmed (SR-008), listed in the history", async () => {
  const writes = adWrites(await fake("/__log"));
  expect(writes).toHaveLength(15);
  expect(Number(value(`select count(*) from ad_change where requested_by = '${memberId}' and state = 'applied';`))).toBe(writes.length);
  // Nothing but paused creates and switches confirmed one by one.
  expect(writes.filter((w) => w.method === "POST" && /\/(campaigns|adsets|ads)$/.test(w.path)).every((w) => w.body?.status === "PAUSED")).toBe(true);

  await page.goto("/changes");
  await choose(page, en.changes.filters.member, memberId);
  // A form says only "Created": it has nothing to pause.
  await expect(page.getByRole("table").getByRole("row").filter({ hasText: en.changes.fields.createForm })).toHaveCount(9);
  await page.getByRole("table").getByRole("row").filter({ hasText: en.changes.fields.create }).first().getByRole("link").click();
  await expect(page).toHaveURL(/\/generator\/publish\/[0-9a-f-]{36}$/);
});

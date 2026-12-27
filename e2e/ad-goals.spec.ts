import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, choose, createMember, expect, type FakeRequest, type Member, nextStep, posted, saveKey, signIn, test } from "./fixtures";
import { compose, sql } from "./mail";
import { FAKE } from "./stack";

// New ads for visits, sales and messages (feature 022, slice E) against the fake Runware, Meta and Zernio
// (e2e/fake-ads/server.mjs): one description becomes an ad for each goal, natively and through Zernio. Exactly the
// paused creates of that goal reach the fake, each one a change the member confirmed. It resets the
// fake and the ads tables, and leaves no campaign for another goal behind.
test.describe.configure({ mode: "serial" });

const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SHOTS = "e2e/results/screenshots";
const WEBSITE = "https://ogrody.example/oferta";
const PIXEL = "61001";
const n = en.newAd;
const t = en.publish.result;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();

let page: Page;
let member: Member;
let briefPath: string;
/** Writes checked so far: every test looks only at its own. */
let seen = 0;

test.beforeAll(async ({ browser }) => {
  sql(
    "delete from ad_publish; delete from ad_score; delete from ad_window; delete from lead; delete from ad; delete from adset; delete from ad_day; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name in ('zernio', 'zernio_webhook');",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.216.0.1" } });
  page = await context.newPage();
  // Nothing leaves the machine: Meta's preview is an iframe from facebook.com.
  await page.route(/^https:\/\/([\w-]+\.)*facebook\.com\//, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Meta</title>" }));
  member = createMember("goals");
  await signIn(page, member);
});

test.afterAll(() => {
  // A new ad starts with the goal of the account's last campaign: the specs after this one expect leads.
  const others = "(select id from campaign where objective in ('OUTCOME_TRAFFIC', 'OUTCOME_SALES', 'OUTCOME_ENGAGEMENT'))";
  sql(`delete from ad where campaign_id in ${others}; delete from adset where campaign_id in ${others}; delete from campaign where id in ${others};`);
});

/** axe on the page as it is now, then no sideways scrolling at 390 px. */
async function audit(label: string) {
  await page.waitForLoadState("networkidle");
  // After a move inside the app the title arrives a moment behind the page.
  await expect(page).toHaveTitle(/\S/);
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${label}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${label} at ${width}`).toBe(true);
    await page.screenshot({ path: `${SHOTS}/022-goals-${label}-${width}.png`, fullPage: true });
  }
}

/** "Change" on one of the choices that stand as a line. */
const change = (label: string) => page.getByRole("button", { name: new RegExp(`^${n.change}\\W+${label}$`) }).click();
type Goal = "traffic" | "sales" | "messages";
const goalOption = (goal: Goal | "leads") => page.getByRole("radio", { name: n.offer.goals[goal], exact: true });

/** The same ad for a goal on an account, with its texts and the picture chosen: at its fourth step. */
async function toPlace(goal: Goal, account: string) {
  await page.goto(`${briefPath}?step=offer`);
  await choose(page, n.offer.account, account);
  const other = !(await goalOption(goal).isChecked());
  await goalOption(goal).check();
  await nextStep(page, "text", other ? n.offer.write : "Next");
  await expect(page.getByRole("radio").first()).toBeChecked({ timeout: 60_000 });
  await nextStep(page, "image");
  await page.getByRole("radio", { name: n.image.generated.replace("{n}", "1") }).check();
  await nextStep(page, "place");
  await expect(posted(page, "ad-page")).toHaveValue("5001");
}

/** Ticks every note of the summary and creates the ad; the writes that made it, and its publish. */
async function create() {
  const summary = page.getByRole("form", { name: n.check.form });
  await expect(summary).toBeVisible();
  for (const note of await summary.getByRole("checkbox").all()) await note.check();
  await page.getByRole("button", { name: n.check.create }).click();
  return result();
}
/** What a publish sent, from its own page. */
async function result() {
  await expect(page).toHaveURL(/\/generator\/publish\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByText(t.states.created, { exact: true })).toBeVisible();
  const all = adWrites(await fake("/__log"));
  const writes = all.slice(seen);
  seen = all.length;
  const id = page.url().split("/").at(-1) as string;
  return { id, writes, bodies: writes.map((w) => w.body as Record<string, string>), progress: JSON.parse(value(`select progress from ad_publish where id = '${id}';`)) };
}
const paths = (writes: FakeRequest[]) => writes.map((w) => `${w.method} ${w.path}`);
const NATIVE = ["adimages", "campaigns", "adsets", "adcreatives", "ads"].map((edge) => `POST /meta/act_1001/${edge}`);
const viaZernio = (edge: "ads" | "messaging-ads") => ["images", edge].map((e) => `POST /zernio/ad-accounts/act_2001/${e}`);

test("set up: both ways to Meta, and one ad with its text and picture", async () => {
  test.setTimeout(240_000);
  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill("0123456789abcdef0123456789abcdef");
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(meta.getByText(en.integrations.meta.changes.ok)).toBeVisible();
  await saveKey(page, "runware", member);
  const zernio = page.getByRole("region", { name: "Zernio" });
  await zernio.getByLabel("Zernio API key").fill("zernio-good-key-0001");
  await zernio.getByLabel("Your ADTsunami password").fill(member.password);
  await zernio.getByRole("button", { name: "Check and save" }).click();
  await expect(zernio.getByText(/••••0001/)).toBeVisible();
  await zernio.getByRole("button", { name: "Connect a business account" }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(page).toHaveURL(/\/integrations\?zernio=ok/);
  await page.goto("/accounts");
  for (const account of ["Sklep Online", "Zernio Shop"]) {
    await page.getByRole("checkbox", { name: `Track ${account}` }).check();
    await expect(page.getByRole("checkbox", { name: `Track ${account}` })).toBeChecked();
  }
  await expect.poll(() => value("select count(*) from ad_account where tracked;")).toBe("2");

  // Leads by default, as before there was a choice.
  await page.goto("/generator/new?account=1001");
  await expect(goalOption("leads")).toBeChecked();
  await audit("offer");
  await page.getByLabel(n.offer.label, { exact: true }).fill("Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.");
  await goalOption("traffic").check();
  await nextStep(page, "text", n.offer.write);
  briefPath = new URL(page.url()).pathname;
  await expect(page.getByRole("radio").first()).toBeChecked({ timeout: 60_000 });
  await nextStep(page, "image");
  await page.getByRole("button", { name: "Generate a picture" }).click();
  await expect(page.getByRole("radio", { name: n.image.generated.replace("{n}", "1") })).toBeChecked({ timeout: 90_000 });
});

test("visits: asks for the address, never for a form, and makes a campaign for traffic", async () => {
  test.setTimeout(180_000);
  await toPlace("traffic", "1001");
  await expect(page.getByText(n.place.form.title, { exact: true })).toHaveCount(0);
  await page.getByLabel(n.place.budget.replace("{currency}", "PLN")).fill("50");
  await page.getByLabel(n.place.site.label).fill("");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("form", { name: n.place.label }).getByRole("alert")).toHaveText(n.place.missing.replace("{fields}", n.place.site.label));
  await page.getByLabel(n.place.site.label).fill(WEBSITE);
  await audit("traffic-place");
  await nextStep(page, "check");
  await expect(page.getByRole("form", { name: n.check.form })).toContainText(n.offer.goals.traffic);
  await expect(page.getByRole("form", { name: n.check.form })).toContainText("@sklep_online");
  await audit("traffic-check");
  const { writes, bodies, progress } = await create();
  expect(paths(writes)).toEqual(NATIVE);
  const [, campaign, adset, creative, ad] = bodies;
  expect(campaign).toMatchObject({ objective: "OUTCOME_TRAFFIC", status: "PAUSED", special_ad_categories: "[]" });
  expect(adset).toMatchObject({ campaign_id: progress.campaign.id, optimization_goal: "LINK_CLICKS", destination_type: "WEBSITE", billing_event: "IMPRESSIONS", daily_budget: "5000", status: "PAUSED" });
  expect(adset).not.toHaveProperty("promoted_object");
  expect(JSON.parse(creative.object_story_spec).link_data).toMatchObject({ link: WEBSITE, call_to_action: { type: "GET_QUOTE", value: { link: WEBSITE } } });
  expect(ad.status).toBe("PAUSED");
});

test("visits through Zernio: one image and one paused ad job, with the address remembered", async () => {
  test.setTimeout(180_000);
  await toPlace("traffic", "2001");
  await expect(page.getByLabel(n.place.site.label)).toHaveValue(WEBSITE);
  await page.getByLabel(n.place.budget.replace("{currency}", "EUR")).fill("40");
  // Zernio runs the ad as the Page's Instagram account also when it is not chosen: the summary says so.
  await page.getByText(n.place.more.title, { exact: true }).click();
  await page.getByRole("checkbox", { name: n.place.more.instagram.replace("{username}", "sklep_online") }).uncheck();
  await nextStep(page, "check");
  await expect(page.getByRole("form", { name: n.check.form })).toContainText("@sklep_online");
  const { writes } = await create();
  expect(paths(writes)).toEqual(viaZernio("ads"));
  expect(writes[1].body).toMatchObject({ goal: "traffic", status: "PAUSED", budgetAmount: 40, linkUrl: WEBSITE, callToAction: "GET_QUOTE" });
  expect(writes[1].body).not.toHaveProperty("leadGenFormId");
});

/** The parameters most teams add, as Meta takes them natively. */
const TAGS = "utm_source={{site_source_name}}&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_content={{ad.name}}";
/** In the campaigns view: "Add ad" in the menu of the ad set a publish made, and the ad on its one screen (feature 035) with parameters of its address, by the AI. */
async function intoAdset(account: string, { campaign, adset }: { campaign: { id: string }; adset: { id: string } }) {
  const one = en.oneAd;
  await page.goto(`/campaigns?account=${account}&level=adset&campaign=${campaign.id}&delivery=all`);
  await expect(page.getByRole("link", { name: en.campaigns.actions.addAdset, exact: true })).toHaveAttribute("href", `/generator/new?account=${account}&campaign=${campaign.id}`);
  await audit(`campaigns-${account}`);
  await page.getByRole("button", { name: /^Actions: / }).first().click();
  await page.getByRole("menuitem", { name: en.campaigns.actions.addAd }).click();
  await expect(page).toHaveURL(`/campaigns/new-ad/${adset.id}`);
  await page.getByLabel(one.fields.description, { exact: true }).fill("Automatyczne nawadnianie z montażem w jeden dzień.");
  await page.getByRole("button", { name: one.ai.prepare, exact: true }).click();
  await expect(page.getByAltText(one.media.chosen)).toBeVisible({ timeout: 90_000 });
  await page.getByLabel(one.fields.websiteUrl, { exact: true }).fill(`${WEBSITE}?utm_medium=wlasne`);
  await page.locator("summary", { hasText: one.tags.title }).click();
  await expect(page.getByText(one.tags.taken.replace("{names}", "utm_medium"))).toBeVisible();
  await page.getByLabel(one.fields.websiteUrl, { exact: true }).fill(WEBSITE);
  await page.getByRole("button", { name: one.tags.usual, exact: true }).click();
  await expect(page.getByText(`${WEBSITE}?${TAGS}`, { exact: true })).toBeVisible();
  await audit(`join-${account}`);
  await page.getByRole("button", { name: one.create.open, exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(`${WEBSITE}?${TAGS}`);
  // A window that still fades in has weaker colours.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === 1).map((a) => a.finished.catch(() => null))));
  await audit(`join-summary-${account}`);
  for (const note of await dialog.getByRole("checkbox").all()) await note.check();
  await dialog.getByRole("button", { name: one.create.confirm, exact: true }).click();
  await expect(page.getByRole("heading", { name: one.result.states.created })).toBeVisible({ timeout: 30_000 });
  await audit(`join-result-${account}`);
  await page.getByRole("link", { name: one.result.details, exact: true }).click();
  return result();
}
/** One more ad for an ad set of chats on its one screen: with the greeting and the questions of the newest one, which the dialog shows before anything is made. */
async function anotherChat(adsetId: string) {
  const one = en.oneAd;
  await page.goto(`/campaigns/new-ad/${adsetId}`);
  await expect(page.getByText(one.opens.chat.replace("{app}", n.place.chat.apps.instagram), { exact: true })).toBeVisible();
  await expect(page.getByLabel(one.fields.greeting, { exact: true })).toHaveValue("Dzień dobry!");
  await page.getByLabel(one.fields.greeting, { exact: true }).fill("Dzień dobry, w czym pomóc?");
  await page.locator("summary", { hasText: one.fields.questions }).click();
  await expect(page.getByLabel(n.place.chat.question.replace("{n}", "1"), { exact: true })).toHaveValue("Ile kosztuje montaż w Poznaniu?");
  await page.getByLabel(one.fields.description, { exact: true }).fill("Automatyczne nawadnianie z montażem w jeden dzień.");
  await page.getByRole("button", { name: one.ai.prepare, exact: true }).click();
  await expect(page.getByAltText(one.media.chosen)).toBeVisible({ timeout: 90_000 });
  await audit("chat");
  await page.getByRole("button", { name: one.create.open, exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Dzień dobry, w czym pomóc?");
  await expect(dialog).toContainText("Ile kosztuje montaż w Poznaniu?");
  for (const note of await dialog.getByRole("checkbox").all()) await note.check();
  await dialog.getByRole("button", { name: one.create.confirm, exact: true }).click();
  await expect(page.getByRole("heading", { name: one.result.states.created })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: one.result.details, exact: true }).click();
  const { writes, bodies } = await result();
  expect(paths(writes)).toEqual(["adimages", "adcreatives", "ads"].map((edge) => `POST /meta/act_1001/${edge}`));
  expect(bodies[2]).toMatchObject({ adset_id: adsetId, status: "PAUSED" });
  const { link_data: post } = JSON.parse(bodies[1].object_story_spec);
  expect(post.call_to_action).toEqual({ type: "INSTAGRAM_MESSAGE", value: { app_destination: "INSTAGRAM_DIRECT" } });
  expect(JSON.parse(post.page_welcome_message).text_format.message).toEqual({ text: "Dzień dobry, w czym pomóc?", ice_breakers: [{ title: "Ile kosztuje montaż w Poznaniu?" }] });
}
/** "Delete created": what it sends. */
async function deleted() {
  await page.getByText(t.stepsTitle, { exact: true }).click();
  await page.getByRole("button", { name: t.delete }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(t.deleteAdBody);
  await dialog.getByRole("button", { name: t.deleteConfirm }).click();
  await expect(page.getByText(t.states.deleted, { exact: true })).toBeVisible();
  const removed = adWrites(await fake("/__log")).slice(seen);
  seen += removed.length;
  return removed;
}
const lastPublish = (account: string) => JSON.parse(value(`select progress from ad_publish where ad_account_id = '${account}' and state = 'created' order by created_at desc limit 1;`));

test("an ad for an ad set that is there already: only the picture, the creative and the ad, and only the ad is deleted", async () => {
  test.setTimeout(240_000);
  const made = lastPublish("1001");
  const { writes, bodies, progress } = await intoAdset("1001", made);
  expect(paths(writes)).toEqual(["adimages", "adcreatives", "ads"].map((edge) => `POST /meta/act_1001/${edge}`));
  expect(bodies[1].url_tags).toBe(TAGS);
  expect(bodies[2]).toMatchObject({ adset_id: made.adset.id, status: "PAUSED" });
  expect(progress).not.toHaveProperty("adset");
  await expect(page.getByText(t.existingAdset.split("{name}")[0], { exact: false })).toBeVisible();
  await audit("join-result");
  expect(await deleted()).toEqual([expect.objectContaining({ path: `/meta/${progress.ad.id}`, body: expect.objectContaining({ status: "DELETED" }) })]);
});

test("an ad for an existing ad set through Zernio names only the ad set", async () => {
  test.setTimeout(240_000);
  const made = lastPublish("2001");
  const { writes, progress } = await intoAdset("2001", made);
  expect(paths(writes)).toEqual(viaZernio("ads"));
  expect(writes[1].body).toMatchObject({ adSetId: made.adset.id, status: "PAUSED", linkUrl: WEBSITE });
  for (const key of ["goal", "budgetAmount", "countries", "adSetName", "existingCampaignId"]) expect(writes[1].body).not.toHaveProperty(key);
  expect(progress).not.toHaveProperty("adset");
  expect(await deleted()).toEqual([expect.objectContaining({ method: "DELETE", path: `/zernio/ads/${progress.ad.id}` })]);
});

test("sales: counts them by the account's pixel, a purchase unless another event is chosen", async () => {
  test.setTimeout(240_000);
  await toPlace("sales", "1001");
  await page.getByLabel(n.place.budget.replace("{currency}", "PLN")).fill("60");
  await expect(page.getByText(n.place.pixel.value.replace("{name}", "Piksel sklepu").replace("{event}", n.place.pixel.events.PURCHASE))).toBeVisible();
  await change(n.place.pixel.title);
  await audit("sales-place");
  await nextStep(page, "check");
  await audit("sales-check");
  const native = await create();
  expect(paths(native.writes)).toEqual(NATIVE);
  expect(native.bodies[1]).toMatchObject({ objective: "OUTCOME_SALES", status: "PAUSED" });
  expect(native.bodies[2]).toMatchObject({ optimization_goal: "OFFSITE_CONVERSIONS", destination_type: "WEBSITE", promoted_object: JSON.stringify({ pixel_id: PIXEL, custom_event_type: "PURCHASE" }), status: "PAUSED" });
  expect(JSON.parse(native.bodies[3].object_story_spec).link_data.call_to_action).toEqual({ type: "SHOP_NOW", value: { link: WEBSITE } });

  // What this publish made goes as a whole, after its own confirmation.
  await page.getByText(t.stepsTitle, { exact: true }).click();
  await page.getByRole("button", { name: t.delete }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.deleteConfirm }).click();
  await expect(page.getByText(t.states.deleted, { exact: true })).toBeVisible();
  const removed = adWrites(await fake("/__log")).slice(seen);
  seen += removed.length;
  expect(removed).toEqual([expect.objectContaining({ method: "POST", path: `/meta/${native.progress.campaign.id}`, body: expect.objectContaining({ status: "DELETED" }) })]);

  await toPlace("sales", "2001");
  await page.getByLabel(n.place.budget.replace("{currency}", "EUR")).fill("40");
  await change(n.place.pixel.title);
  await choose(page, n.place.pixel.event, "INITIATED_CHECKOUT");
  await nextStep(page, "check");
  const { writes } = await create();
  expect(paths(writes)).toEqual(viaZernio("ads"));
  expect(writes[1].body).toMatchObject({ goal: "conversions", status: "PAUSED", promotedObject: { pixelId: PIXEL, customEventType: "INITIATED_CHECKOUT" }, linkUrl: WEBSITE, callToAction: "SHOP_NOW" });
});

test("messages: opens a chat in the chosen app with a greeting and ready questions", async () => {
  test.setTimeout(240_000);
  await toPlace("messages", "1001");
  await page.getByLabel(n.place.budget.replace("{currency}", "PLN")).fill("30");
  await change(n.place.chat.title);
  await choose(page, n.place.chat.app, "instagram");
  await page.getByLabel(n.place.chat.greeting).fill("Dzień dobry!");
  await page.getByLabel(n.place.chat.question.replace("{n}", "1")).fill("Ile kosztuje montaż w Poznaniu?");
  await page.getByLabel(n.place.chat.question.replace("{n}", "2")).fill("");
  await audit("messages-place");
  await nextStep(page, "check");
  await expect(page.getByRole("form", { name: n.check.form })).toContainText("Ile kosztuje montaż w Poznaniu?");
  await audit("messages-check");
  const native = await create();
  expect(paths(native.writes)).toEqual(NATIVE);
  expect(native.bodies[1]).toMatchObject({ objective: "OUTCOME_ENGAGEMENT", status: "PAUSED" });
  expect(native.bodies[2]).toMatchObject({ optimization_goal: "CONVERSATIONS", destination_type: "INSTAGRAM_DIRECT", promoted_object: '{"page_id":"5001"}', status: "PAUSED" });
  const post = JSON.parse(native.bodies[3].object_story_spec);
  expect(post).toMatchObject({ page_id: "5001", instagram_user_id: "17841400000000001", link_data: { call_to_action: { type: "INSTAGRAM_MESSAGE", value: { app_destination: "INSTAGRAM_DIRECT" } } } });
  expect(JSON.parse(post.link_data.page_welcome_message).text_format.message).toEqual({ text: "Dzień dobry!", ice_breakers: [{ title: "Ile kosztuje montaż w Poznaniu?" }] });
  await anotherChat(native.progress.adset.id);

  await toPlace("messages", "2001");
  await page.getByLabel(n.place.budget.replace("{currency}", "EUR")).fill("40");
  await change(n.place.chat.title);
  await choose(page, n.place.chat.app, "whatsapp");
  await nextStep(page, "check");
  const { writes } = await create();
  expect(paths(writes)).toEqual(viaZernio("messaging-ads"));
  expect(writes[1].body).toMatchObject({ destinations: ["whatsapp"], status: "PAUSED", budgetAmount: 40, welcomeMessage: { quickReplies: [{}, {}] } });
  for (const key of ["goal", "callToAction", "linkUrl"]) expect(writes[1].body).not.toHaveProperty(key);
});

test("the next ad starts with the goal of the account's last campaign, and every write was confirmed", async () => {
  await page.goto("/generator/new?account=1001");
  await expect(goalOption("messages")).toBeChecked();
  // A link that asks for more ads for leads says so itself.
  await page.goto("/generator/new?account=1001&goal=leads");
  await expect(goalOption("leads")).toBeChecked();
  const writes = adWrites(await fake("/__log"));
  expect(writes).toHaveLength(seen);
  expect(value(`select count(*) from ad_change c join "user" u on u.id = c.requested_by where u.email = '${member.email}' and c.state = 'applied';`)).toBe(String(writes.length));
});

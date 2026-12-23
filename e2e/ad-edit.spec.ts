import { createHmac } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, choose, createMember, expect, type Member, nextStep, openFields, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// Editing what an ad shows (feature 022) against the fake Meta and Zernio: texts, an own photo and a lead ad's form are
// written only after the review, as a new creative like the ad's own; what cannot change is not offered.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const SHOTS = "e2e/results/screenshots";
const APP_SECRET = ["01234567", "89abcdef"].join("").repeat(2);
const PAGE_TOKEN = "EAABfakePageToken0000000000000009";
const t = en.adContent;
const review = en.adEdit.review;
const fields = en.changes.edit.fields;
const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-qtAc", statement).trim();
/** Syncs a just-tracked account now; the running worker may take the claim first, so this waits for either. */
const synced = (accountId: string) =>
  expect
    .poll(() => {
      compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync");
      return value(`select last_synced_at is not null and sync_requested_at is null from ad_account where id = '${accountId}';`);
    })
    .toBe("t");

let page: Page;
let member: Member;

test.beforeAll(async ({ browser }) => {
  sql(
    "delete from ad_score; delete from ad_window; delete from lead; delete from ad; delete from adset; delete from ad_day; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name in ('zernio', 'zernio_webhook', 'change_notifications');",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.223.0.1" } });
  page = await context.newPage();
  member = createMember("adedit");
  await signIn(page, member);
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await page.goto("/integrations");
  await openFields(meta);
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill(APP_SECRET);
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText(/Connected to Meta/).first()).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await synced("1001");
});

const dialog = () => page.getByRole("alertdialog");
const field = (label: string) => page.getByRole("textbox", { name: label, exact: true });
const open = () => page.getByRole("button", { name: review.open }).click();
const settled = () => dialog().evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
/** What was written, without Meta's and Zernio's own checks before a review. */
const writes = async () =>
  adWrites(await fake("/__log"))
    .map((w) => ({ path: w.path, body: w.body as Record<string, string> }))
    .filter((w) => w.body.execution_options !== '["validate_only"]' && !w.path.endsWith("/validations"));
const upload = (buffer: Buffer, mimeType: string) => page.locator('input[accept^="image"]').setInputFiles({ name: `photo.${mimeType.slice(6)}`, mimeType, buffer });
const audit = async (label: string) => {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => `${label}: ${v.id} ${v.nodes[0].html}`)).toEqual([]);
};

test("an ad gets a new text and an own photo: reviewed first, then one picture, one creative and the ad", async () => {
  test.setTimeout(90_000);
  await page.goto("/campaigns?level=ad&campaign=9001");
  const name = "Zima - remarketing";
  await page.getByRole("button", { name: en.campaigns.actions.menu.replace("{name}", name) }).click();
  await page.getByRole("menuitem", { name: en.campaigns.actions.edit, exact: true }).click();
  await expect(page).toHaveURL(/\/campaigns\/edit\/ad\/7103/);

  await field(fields.text).fill("please refuse this");
  await open();
  await expect(page.getByText(/Meta refuses this text/)).toBeVisible();
  await expect(dialog()).toBeHidden();

  await field(fields.text).fill("Wróć po swój koszyk.\nRabat tylko do piątku.");
  await expect(page.getByRole("region", { name: t.preview, exact: true })).toContainText("Rabat tylko do piątku.");
  await page.getByRole("button", { name: t.picture.change }).click();
  await upload(await page.screenshot({ clip: { x: 0, y: 0, width: 500, height: 500 } }), "image/png");
  await expect(page.getByText(en.errors.photo_too_small)).toBeVisible();
  await upload(await page.screenshot({ type: "jpeg", clip: { x: 0, y: 0, width: 700, height: 700 } }), "image/jpeg");
  await expect(page.getByRole("radio", { name: t.picture.option.replace("{n}", "1"), exact: true })).toBeChecked();
  await expect(page.getByText(en.errors.photo_too_small)).toBeHidden();
  await page.screenshot({ path: `${SHOTS}/ad-edit-1440.png`, fullPage: true });

  await open();
  await expect(dialog().getByRole("group", { name: review.list })).toContainText("Rabat tylko do piątku.");
  await expect(dialog().getByRole("img")).toHaveCount(2);
  await expect(dialog()).toContainText(t.reviewedAgain);
  await expect(dialog()).toContainText(t.enhancements);
  await settled();
  await page.screenshot({ path: `${SHOTS}/ad-edit-review-1440.png` });
  expect(await writes()).toEqual([]);

  await dialog().getByRole("button", { name: review.save }).click();
  await expect(page).toHaveURL(/\/campaigns\?level=ad/, { timeout: 20_000 });
  const [picture, creative, set, ...more] = await writes();
  expect(more).toEqual([]);
  expect([picture.path, creative.path, set.path]).toEqual(["/meta/act_1001/adimages", "/meta/act_1001/adcreatives", "/meta/7103"]);
  // The parts the form does not show go along; the bundle Meta retired does not.
  expect(creative.body).toMatchObject({ url_tags: "utm_campaign=zima", adlabels: '[{"id":"31001"}]', degrees_of_freedom_spec: '{"creative_features_spec":{"image_touchups":{"enroll_status":"OPT_OUT"}}}' });
  expect(JSON.parse(creative.body.object_story_spec)).toMatchObject({ link_data: { message: "Wróć po swój koszyk.\nRabat tylko do piątku.", name: "Twój rabat czeka", image_hash: expect.stringMatching(/^[0-9a-f]{40}$/) } });
  expect(Object.keys(set.body).sort()).toEqual(["appsecret_proof", "creative"]);

  // The new look is there at once, with the photo itself (the fake's own pictures are PNGs).
  await page.goto("/ads/7103");
  await expect(page.getByText("Rabat tylko do piątku.").first()).toBeVisible();
  expect((await page.request.get("/api/ads/7103/media/0")).headers()["content-type"]).toBe("image/jpeg");
  await page.goto("/changes");
  await expect(page.getByRole("table")).toContainText(`${fields.picture}: ${en.changes.edit.oldPicture} → ${en.changes.edit.newPicture}`);
});

test("a lead ad has no link, and opens another form of its Page", async () => {
  const proof = createHmac("sha256", APP_SECRET).update(PAGE_TOKEN).digest("hex");
  const made = await fetch(`${FAKE}/meta/5001/leadgen_forms`, {
    method: "POST",
    headers: { Authorization: `Bearer ${PAGE_TOKEN}` },
    body: new URLSearchParams({ name: "Formularz wiosenny", questions: '[{"type":"EMAIL"}]', privacy_policy: '{"url":"https://sklep.example/p"}', appsecret_proof: proof }),
  });
  const { id: formId } = (await made.json()) as { id: string };
  const before = (await writes()).length;

  await page.goto("/ads/7003");
  await page.getByRole("link", { name: en.ads.page.edit, exact: true }).click();
  await expect(page).toHaveURL(/\/campaigns\/edit\/ad\/7003/);
  await expect(field(fields.text)).toBeVisible();
  await expect(field(fields.link)).toHaveCount(0);
  await choose(page, fields.form, formId);
  await open();
  await expect(dialog().getByRole("group", { name: review.list })).toContainText("Formularz wiosenny");
  await dialog().getByRole("button", { name: review.save }).click();
  await expect(page).toHaveURL(/\/ads\/7003$/, { timeout: 20_000 });
  const [creative, set, ...more] = (await writes()).slice(before);
  expect(more).toEqual([]);
  expect(JSON.parse(creative.body.object_story_spec).link_data.call_to_action.value.lead_gen_form_id).toBe(formId);
  expect(set.path).toBe("/meta/7003");
});

test("a carousel offers only its text, a video another one and its cover", async () => {
  await page.goto("/campaigns/edit/ad/7101");
  await expect(field(fields.text)).toBeVisible();
  await expect(page.getByText(t.only.carousel)).toBeVisible();
  for (const label of [fields.headline, fields.description, fields.link]) await expect(field(label)).toHaveCount(0);
  await expect(page.getByRole("button", { name: t.picture.change })).toHaveCount(0);

  await page.goto("/campaigns/edit/ad/7102");
  await expect(field(fields.link)).toBeVisible();
  await expect(page.getByRole("button", { name: t.video.change })).toBeVisible();
  await expect(page.getByText(t.video.noPicture)).toBeVisible();
  await expect(page.getByRole("button", { name: t.picture.changeCover })).toBeVisible();
  await expect(page.getByRole("button", { name: t.picture.change })).toHaveCount(0);
});

test("the page and its review have no accessibility violations and fit a phone", async () => {
  test.setTimeout(120_000);
  for (const [scheme, width] of [["light", 1440], ["dark", 1440], ["light", 390], ["dark", 390]] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/campaigns/edit/ad/7103");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: t.picture.change }).click();
    await expect(page.getByRole("radio").first()).toBeVisible();
    await audit(`form ${scheme} ${width}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOTS}/ad-edit-${scheme}-${width}.png`, fullPage: true });

    await page.getByRole("radio").first().check();
    await field(fields.headline).fill("Twój rabat czeka tylko do piątku, potem wraca zwykła cena");
    await open();
    await expect(dialog()).toBeVisible();
    await settled();
    await audit(`review ${scheme} ${width}`);
    await page.screenshot({ path: `${SHOTS}/ad-edit-review-${scheme}-${width}.png` });
    await dialog().getByRole("button", { name: review.keepEditing }).click();
    await expect(dialog()).toBeHidden();
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("an ad from before the flow opens at its text, and takes an own photo", async () => {
  const ad = { angle: "fast", hook: "h", primaryText: "Nawadnianie w jeden dzień.", headline: "Ogród bez pracy", description: "Montaż gratis", cta: "get_offer", image: { concept: "A garden.", onImageText: "", style: "natural" }, compliance: [] };
  const form = { type: "more_volume", reason: "r", intro: { headline: "h", text: "t" }, prefill: ["email"], questions: [], privacyNote: "", thankYou: { headline: "h", text: "t", cta: "c" } };
  const content = JSON.stringify({ analysis: null, hooks: [], ads: [ad, ad, ad], form });
  const briefId = value(`insert into ad_brief (name, brief) values ('Ogrody ze zdjęciem', '{"offer":"Nawadnianie","language":"pl"}') returning id;`);
  const versionId = value(`insert into ad_copy_version (brief_id, n, content, model) values ('${briefId}', 1, '${content}', 'e2e') returning id;`);

  await page.goto(`/generator/${briefId}`);
  await expect(page.getByRole("radio").first()).toBeChecked();
  await nextStep(page, "image");
  await upload(await page.screenshot({ type: "jpeg", clip: { x: 0, y: 0, width: 700, height: 700 } }), "image/jpeg");
  await expect(page.getByRole("radio", { name: en.newAd.image.own.replace("{n}", "1"), exact: true })).toBeChecked();
  expect(value(`select model || ' ' || ad_index from ad_image where copy_version_id = '${versionId}';`)).toBe("upload 0");
  await page.screenshot({ path: `${SHOTS}/024-own-photo-1440.png`, fullPage: true });
  sql(`delete from ad_brief where id = '${briefId}';`);
});

test("through Zernio, Meta's refusal at the write leaves the ad as it was; then only the changed text is sent", async () => {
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
  const before = (await writes()).length;

  await page.goto("/campaigns/edit/ad/7004");
  // Text typed before the page is ready would be joined with the ad's own.
  await page.waitForLoadState("networkidle");
  await field(fields.text).fill("please refuse this");
  await open();
  await dialog().getByRole("button", { name: review.save }).click();
  await expect(dialog()).toBeHidden();
  await expect(page.getByText(/Meta refuses this text/)).toBeVisible();
  // What was typed is still there to be put right.
  await expect(field(fields.text)).toHaveValue("please refuse this");
  await field(fields.text).fill("Stories: Winter -40%.");
  await open();
  await dialog().getByRole("button", { name: review.save }).click();
  await expect(page).toHaveURL(/\/ads\/7004$/, { timeout: 20_000 });
  await expect(page.getByText("Stories: Winter -40%.").first()).toBeVisible();
  expect((await writes()).slice(before)).toEqual(["please refuse this", "Stories: Winter -40%."].map((body) => ({ path: "/zernio/ads/7004", body: { creative: { body } } })));
});

import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { accountSynced, adWrites, createMember, expect, type FakeRequest, type Member, newUserPage, openFields, saveKey, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";
import { FAKE } from "./stack";

// One ad into an ad set on one screen (feature 035) against the fake Runware and Meta: by hand, by the AI and both at once.
// Zimowa wyprzedaż (9001) of Sklep Online is tracked natively; its ad sets 8101 and 8102 collect leads, 8103 has a goal new
// ads do not have. Ads for visits, with parameters of their address, are in ad-goals.spec.ts. It resets the fake and the
// ads tables.
test.describe.configure({ mode: "serial" });

const t = en.oneAd;
const f = t.fields;
const OFFER = "Montujemy automatyczne nawadnianie w jeden dzień.";
const DRAFT = /\?ad=[0-9a-f-]{36}$/;
/** What the fake AI writes first. */
const AI = { text: /^Chcesz zielony trawnik bez weekendów z kosiarką\?/, headline: "Ogród bez pracy w 1 dzień" };

let member: Member;
let page: Page;
/** Writes to Meta checked so far. */
let seen = 0;

const fake = (path: string, body?: object) => fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const writes = async () => {
  const all = adWrites((await fake("/__log")) as FakeRequest[]);
  const own = all.slice(seen);
  seen = all.length;
  return own.map((w) => ({ path: w.path, body: w.body as Record<string, string> }));
};
/** What the AI was paid for, by kind. */
const paid = (kind: "copy" | "image") => Number(value(`select count(*) from generation_cost c join "user" u on u.id = c.member_id where u.email = '${member.email}' and c.kind = '${kind}';`));
/** The team's own change at Meta, past the app. */
const atMeta = async (id: string, fields: Record<string, string>, token = "EAABfakeGoodToken0000000000000001") => {
  const proof = createHmac("sha256", "0123456789abcdef0123456789abcdef").update(token).digest("hex");
  const answer = await fetch(`${FAKE}/meta/${id}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: new URLSearchParams({ ...fields, appsecret_proof: proof }) });
  expect(answer.ok).toBe(true);
  await writes();
};

const button = (name: string | RegExp, on = page) => on.getByRole("button", { name, exact: typeof name === "string" });
const text = (on = page) => on.getByLabel(f.texts, { exact: true });
const headline = (on = page) => on.getByLabel(f.headlines, { exact: true });
const addition = () => page.getByLabel(f.addition, { exact: true });
const describe = () => page.getByLabel(f.description, { exact: true });
const picture = () => page.getByAltText(t.media.chosen);
const dialog = () => page.getByRole("alertdialog");
const other = (what: string, on = page) => button(new RegExp(`^${t.versions.other} ?: ${what}$`), on);
const anew = (what: string) => button(new RegExp(`^${t.versions.write}, about .* ?: ${what}$`));
/** Into a page that has just opened: React may take the field over while it is being filled. */
const typeIn = (field: Locator, words: string) =>
  expect(async () => {
    await field.fill(words);
    await expect(field).toHaveValue(words, { timeout: 500 });
  }).toPass();
const saved = () => expect(page.getByRole("form", { name: t.form }).getByText(en.newAd.saving.saved, { exact: true })).toBeVisible();
const photo = () => execFileSync("docker", ["compose", "exec", "-T", "web", "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=800x800:duration=1:rate=1", "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"]);
const film = () => execFileSync("docker", ["compose", "exec", "-T", "web", "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x640:rate=15:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "frag_keyframe+empty_moov", "-f", "mov", "-"]);
const upload = (label: string, name: string, mimeType: string, buffer: Buffer) => page.getByLabel(label, { exact: true }).and(page.locator("input")).setInputFiles({ name, mimeType, buffer });
const finished = () => expect(page.getByText(t.ai.writing, { exact: true }).or(page.getByText(t.ai.drawing, { exact: true }))).toHaveCount(0, { timeout: 90_000 });

/** axe on the page as it is, then no sideways scrolling from a phone to a desktop. */
async function audit(label: string) {
  // After a move inside the app the title arrives a moment behind the page.
  await expect(page).toHaveTitle(/\S/);
  // A window that still fades in has weaker colours.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === 1).map((a) => a.finished.catch(() => null))));
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((x) => `${label}: ${x.id} ${x.nodes[0].html}`)).toEqual([]);
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${label} at ${width}`).toBe(true);
  }
}
/** "Create ad" and its confirmation, pressed twice as an impatient member does; the id of the publish. */
async function create() {
  await button(t.create.open).click();
  await expect(dialog()).toContainText(t.create.body);
  expect(await writes()).toEqual([]);
  for (const note of await dialog().getByRole("checkbox").all()) await note.check();
  await dialog().getByRole("button", { name: t.create.confirm, exact: true }).dblclick();
  await expect(page).toHaveURL(/\?made=[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: t.result.states.created })).toBeVisible({ timeout: 30_000 });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  sql(
    "delete from ad_publish; delete from ad_score; delete from ad_window; delete from ad_day; delete from campaign_day; delete from adset; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from app_setting where name in ('zernio', 'zernio_webhook', 'runware', 'openrouter');",
  );
  await fake("/__reset", {});
  await fake("/fake/ai", {});
  member = createMember("one-ad");
  page = await newUserPage(browser);
  await signIn(page, member);
  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await openFields(meta);
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill("0123456789abcdef0123456789abcdef");
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText(/^Connected to Meta/).first()).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await accountSynced(value, "1001");
  await expect.poll(() => value("select count(*) from ad where adset_id = '8101' and own_status = 'active';"), { timeout: 60_000 }).not.toBe("0");
});
test.afterAll(async () => {
  await fake("/fake/ai", {});
  // A new ad takes the language of the account's last one: the specs after this one have their own.
  const own = `(select id from "user" where email = '${member.email}')`;
  sql(`delete from ad_publish where brief_id in (select id from ad_brief where created_by_id in ${own}); delete from ad_brief where created_by_id in ${own};`);
});

test("by hand, without any AI: two texts and a picture, and the ad is there, paused", async () => {
  test.setTimeout(120_000);
  await page.goto("/campaigns?account=1001&level=adset&campaign=9001&delivery=all");
  await button(en.campaigns.actions.menu.replace("{name}", "Polska 25-45")).click();
  await page.getByRole("menuitem", { name: en.campaigns.actions.addAd, exact: true }).click();
  await expect(page).toHaveURL("/campaigns/new-ad/8101");
  await expect(page.getByRole("link", { name: en.newAd.ai.setUp })).toBeVisible();
  await expect(describe()).toHaveCount(0);
  // The form of the ad set's newest ad, and no draft for only looking.
  await expect(page.getByLabel(f.formId, { exact: true })).toHaveText("Formularz zimowy");
  await audit("start");

  // What is missing is said where it is missing, and nothing is asked of Meta.
  await button(t.create.open).click();
  for (const lack of [t.missing.media.required, t.missing.texts.required, t.missing.headlines.required]) await expect(page.getByText(lack, { exact: true })).toBeVisible();
  await expect(page.locator("#one-ad-media")).toBeFocused();
  await audit("missing");
  expect(value(`select count(*) from ad_brief b join "user" u on u.id = b.created_by_id where u.email = '${member.email}';`)).toBe("0");

  await text().fill("Montujemy nawadnianie w jeden dzień.");
  await headline().fill("Ogród bez pracy");
  await upload(en.photoUpload.choose, "ogrod.png", "image/png", photo());
  await expect(picture()).toBeVisible();
  await create();
  const made = await writes();
  expect(made.map((w) => w.path)).toEqual(["adimages", "adcreatives", "ads"].map((edge) => `/meta/act_1001/${edge}`));
  expect(made[2].body).toMatchObject({ adset_id: "8101", status: "PAUSED" });
  const { link_data: sent } = JSON.parse(made[1].body.object_story_spec);
  expect(sent).toMatchObject({ message: "Montujemy nawadnianie w jeden dzień.", name: "Ogród bez pracy", call_to_action: { value: { lead_gen_form_id: "6001" } } });
  await audit("result");
});

test("the ad that was made is switched on, and the next one starts from it", async () => {
  test.setTimeout(90_000);
  await page.reload();
  await button(t.result.switchOn).click();
  await dialog().getByRole("button", { name: en.switchOn.button, exact: true }).click();
  await expect(page.getByRole("heading", { name: t.result.states.on })).toBeVisible({ timeout: 30_000 });
  await expect(button(t.result.switchOn)).toHaveCount(0);
  expect((await writes()).map((w) => w.body.status)).toEqual(["ACTIVE"]);

  // The second ad is as good as the first: made, and only once.
  await button(t.result.another).click();
  await expect(page).toHaveURL(DRAFT);
  await expect(headline()).toHaveValue("Ogród bez pracy");
  await headline().fill("Druga reklama");
  await create();
  const second = await writes();
  expect(second.at(-1)).toMatchObject({ path: "/meta/act_1001/ads", body: { adset_id: "8101", status: "PAUSED" } });
  expect(second.filter((w) => w.path.endsWith("/ads"))).toHaveLength(1);

  await button(t.result.another).click();
  await expect(page).toHaveURL(DRAFT);
  await expect(headline()).toHaveValue("Druga reklama");
  await headline().fill("Drugi nagłówek");
  await saved();
  // It waits among the unfinished ads, and at the ad set itself.
  await page.goto("/generator");
  await page.locator('main a[href^="/campaigns/new-ad/8101?ad="]').first().click();
  await expect(headline()).toHaveValue("Drugi nagłówek");
  await page.goto("/campaigns/new-ad/8101");
  await expect(page.getByText(t.goesOn)).toBeVisible();
  await expect(headline()).toHaveValue("Drugi nagłówek");
  await button(t.over.label).click();
  await dialog().getByRole("button", { name: t.over.confirm, exact: true }).click();
  await expect(page.getByText(t.goesOn)).toHaveCount(0);
  await expect(headline()).toHaveValue("");
  await expect(page).toHaveURL("/campaigns/new-ad/8101");
});

test("the AI fills the empty fields after one press, also through a reload, and leaves the member's words", async () => {
  test.setTimeout(150_000);
  await page.goto("/integrations");
  await saveKey(page, "runware", member);
  await fake("/fake/ai", { pace: 250 });
  await page.goto("/campaigns/new-ad/8102");
  await button(t.ai.prepare).click();
  await expect(page.getByText(t.errors.description_required)).toBeVisible();
  await expect(describe()).toBeFocused();
  await describe().fill(OFFER);
  await button(t.ai.prepare).dblclick();
  await expect(page.getByText(t.ai.writing, { exact: true })).toBeVisible();
  await expect(text()).not.toHaveValue("", { timeout: 30_000 });
  await expect(button(t.create.open)).toBeDisabled();
  await addition().fill("Moje słowa");
  await saved();
  await audit("writing");
  await page.reload();
  await expect(page.getByText(t.ai.writing, { exact: true })).toBeVisible();
  await expect(describe()).toHaveValue(OFFER);
  await fake("/fake/ai", {});
  await finished();
  await expect(text()).toHaveValue(AI.text);
  await expect(headline()).toHaveValue(AI.headline);
  await expect(addition()).toHaveValue("Moje słowa");
  await expect(picture()).toBeVisible();
  expect([paid("copy"), paid("image")]).toEqual([1, 1]);
  expect(await writes()).toEqual([]);
  await audit("filled");
});

test("another version is free while there is one, and then one paid press writes new ones for that field", async () => {
  test.setTimeout(120_000);
  const words = await text().inputValue();
  await expect(anew(f.headlines)).toHaveCount(0);
  await other(f.headlines).click();
  await expect(headline()).not.toHaveValue(AI.headline);
  await other(f.headlines).click();
  await expect(anew(f.headlines)).toBeVisible();
  // Round again: the free button never turns into the paid one.
  await other(f.headlines).click();
  await expect(headline()).toHaveValue(AI.headline);
  await expect(anew(f.headlines)).toHaveCount(0);
  expect(paid("copy")).toBe(1);

  await other(f.headlines).click();
  await other(f.headlines).click();
  await anew(f.headlines).dblclick();
  await finished();
  await expect.poll(() => paid("copy")).toBe(2);
  await expect(text()).toHaveValue(words);
  expect(paid("image")).toBe(1);
});

test("the member's own words stand among the versions, every one of them, also after a reload", async () => {
  test.setTimeout(90_000);
  const mine = ["Pierwszy własny tekst.", "Drugi własny tekst."];
  for (const words of mine) {
    await text().fill(words);
    await other(f.texts).click();
    await expect(text()).not.toHaveValue(words);
  }
  await saved();
  await page.reload();
  const seenWords = new Set<string>();
  for (let i = 0; i < 12; i += 1) {
    const now = await text().inputValue();
    if (mine.includes(now)) await expect(page.getByText(/^\d+ of \d+, yours$/).first()).toBeVisible();
    seenWords.add(now);
    await other(f.texts).click();
    await expect(text()).not.toHaveValue(now);
  }
  for (const words of mine) expect(seenWords).toContain(words);
  await saved();

  // A tab closed right after the press.
  const tab = await page.context().newPage();
  await tab.goto(page.url());
  await typeIn(text(tab), "Trzeci własny tekst.");
  await other(f.texts, tab).click();
  await tab.close({ runBeforeUnload: true });
  await expect.poll(() => value(`select count(*) from ad_brief where flow->'single'->'own'->'texts' ? 'Trzeci własny tekst.';`)).toBe("1");
});

test("asked again, the AI writes over only what the member ticked; a stop ends it", async () => {
  test.setTimeout(120_000);
  await text().fill("Własny tekst.");
  await headline().fill("Własny nagłówek");
  await saved();
  const before = paid("copy");
  await button(t.ai.again).click();
  await expect(dialog()).toContainText(t.overwrite.title);
  await audit("overwrite");
  for (const box of await dialog().getByRole("checkbox").all()) await expect(box).not.toBeChecked();
  await dialog().getByRole("checkbox", { name: f.headlines, exact: true }).check();
  await dialog().getByRole("button", { name: new RegExp(`^${t.ai.prepare}`) }).click();
  await expect.poll(() => paid("copy"), { timeout: 60_000 }).toBe(before + 1);
  await finished();
  await expect(headline()).not.toHaveValue("Własny nagłówek");
  await expect(text()).toHaveValue("Własny tekst.");
  // The picture was the AI's own, so it drew another one, as the price beside the button said.
  expect(paid("image")).toBe(2);

  await fake("/fake/ai", { pace: 400 });
  await button(t.ai.again).click();
  await dialog().getByRole("checkbox", { name: f.texts, exact: true }).check();
  await dialog().getByRole("button", { name: new RegExp(`^${t.ai.prepare}`) }).click();
  await expect(page.getByText(t.ai.writing, { exact: true })).toBeVisible();
  await button(en.newAd.text.stop).click();
  await finished();
  await fake("/fake/ai", {});
  await expect(text()).toHaveValue("Własny tekst.");
  await expect(button(t.create.open)).toBeEnabled();
});

test("the same field changed in two tabs: neither is lost without a word", async ({ browser }) => {
  const second = await browser.newContext({ storageState: await page.context().storageState(), extraHTTPHeaders: { "x-forwarded-for": "10.235.0.1" } });
  const tab = await second.newPage();
  await tab.goto(page.url());
  await expect(text(tab)).toHaveValue("Własny tekst.");
  await text().fill("Z pierwszej karty.");
  await saved();
  await text(tab).fill("Z drugiej karty.");
  const asks = tab.getByText(t.changedElsewhere.split("{fields}")[0], { exact: false });
  await expect(asks).toBeVisible();
  await tab.getByRole("button", { name: en.newAd.saving.theirs, exact: true }).click();
  await expect(text(tab)).toHaveValue("Z pierwszej karty.");
  await expect(asks).toHaveCount(0);
  await second.close();
});

test("the dialog shows the ad itself, also what somebody else changed a moment ago", async ({ browser }) => {
  test.setTimeout(90_000);
  const second = await browser.newContext({ storageState: await page.context().storageState(), extraHTTPHeaders: { "x-forwarded-for": "10.235.0.2" } });
  const tab = await second.newPage();
  await tab.goto(page.url());
  const savedThere = () => expect(tab.getByText(en.newAd.saving.saved, { exact: true })).toBeVisible();
  await typeIn(text(tab), "Słowa z drugiej karty.");
  await savedThere();
  await button(t.create.open).click();
  const look = dialog().getByRole("region", { name: t.create.look });
  await expect(look).toContainText("Słowa z drugiej karty.");
  await expect(look).toContainText(await headline().inputValue());
  await expect(look.getByAltText(t.media.chosen)).toBeVisible();

  // The longest text there can be scrolls inside, and the buttons stay in reach on a phone.
  await dialog().getByRole("button", { name: en.common.cancel, exact: true }).click();
  const longest = "Montujemy nawadnianie ogrodów. ".repeat(97).slice(0, 2999).trimEnd();
  await text(tab).fill(longest);
  await savedThere();
  await page.setViewportSize({ width: 390, height: 844 });
  await button(t.create.open).click();
  await expect(look).toContainText(longest);
  await expect(dialog().getByRole("button", { name: t.create.confirm, exact: true })).toBeInViewport({ ratio: 1 });
  await expect(dialog().getByRole("button", { name: en.common.cancel, exact: true })).toBeInViewport({ ratio: 1 });
  await audit("dialog");

  await headline(tab).fill("Nagłówek po zmianie");
  await savedThere();
  for (const note of await dialog().getByRole("checkbox").all()) await note.check();
  await dialog().getByRole("button", { name: t.create.confirm, exact: true }).click();
  await expect(dialog().getByRole("alert")).toContainText(t.create.changed.replace("{fields}", `${f.headlines} and ${f.name}`));
  await expect(look).toContainText("Nagłówek po zmianie");
  expect(await writes()).toEqual([]);
  await dialog().getByRole("button", { name: en.common.cancel, exact: true }).click();
  await expect(headline()).toHaveValue("Nagłówek po zmianie");
  await text().fill("Z pierwszej karty.");
  await saved();
  await second.close();
});

test("a film takes the picture's place once it is checked; an ad made without an answer, or in another tab, is not offered again", async ({ browser }) => {
  test.setTimeout(150_000);
  await upload(en.videoUpload.choose, "film.mov", "video/quicktime", film());
  await expect(page.getByAltText(t.media.film)).toBeVisible({ timeout: 60_000 });
  await saved();
  await page.reload();
  await expect(page.getByAltText(t.media.film)).toBeVisible();
  await other(f.media).click();
  await expect(picture()).toBeVisible();
  await saved();
  const second = await browser.newContext({ storageState: await page.context().storageState(), extraHTTPHeaders: { "x-forwarded-for": "10.235.0.3" } });
  const tab = await second.newPage();
  await tab.goto("/campaigns/new-ad/8102");
  await expect(text(tab)).toHaveValue("Z pierwszej karty.");
  // The ad is made, and the answer is lost on the way.
  await page.route("**/api/run/createAd", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await create();
  await page.unroute("**/api/run/createAd");
  await expect(tab).toHaveURL(/\?made=[0-9a-f-]{36}$/, { timeout: 30_000 });
  await second.close();
  const made = await writes();
  expect(made.map((w) => w.path)).toEqual(["adimages", "adcreatives", "ads"].map((edge) => `/meta/act_1001/${edge}`));
  expect(made[2].body).toMatchObject({ adset_id: "8102", status: "PAUSED" });
  expect(JSON.parse(made[1].body.object_story_spec).link_data.message).toBe("Z pierwszej karty.");
});

test("an ad Meta shows with another form than was confirmed is not switched on from here; what goes on with a publish is said, never a circle", async () => {
  test.setTimeout(300_000);
  await fake("/__scenario", { scenario: "other_form" });
  await page.goto("/campaigns/new-ad/8102");
  await text().fill("Montujemy nawadnianie w jeden dzień.");
  await headline().fill("Inny formularz");
  await upload(en.photoUpload.choose, "ogrod.png", "image/png", photo());
  await expect(picture()).toBeVisible();
  // The only picture, back in the film's place: a second press of the free button orders nothing.
  await upload(en.videoUpload.choose, "film.mov", "video/quicktime", film());
  await expect(page.getByAltText(t.media.film)).toBeVisible({ timeout: 60_000 });
  const pictures = paid("image");
  const free = await other(f.media).boundingBox();
  await other(f.media).dblclick();
  await expect(picture()).toBeVisible();
  await expect(other(f.media)).toBeDisabled();
  expect((await other(f.media).boundingBox())?.x).toBe(free?.x);
  await saved();
  expect(paid("image")).toBe(pictures);

  await create();
  await expect(page.getByText(t.errors.creative_differs, { exact: true })).toBeVisible();
  await expect(button(t.result.switchOn)).toHaveCount(0);
  await audit("differs");
  await page.getByRole("link", { name: t.result.details, exact: true }).click();
  await expect(page.getByText(t.errors.creative_differs, { exact: true })).toBeVisible();
  await expect(button(en.switchOn.button)).toHaveCount(0);
  await expect(button(/^(Activate|Turn on)/)).toHaveCount(0);
  await fake("/__scenario", {});
  await writes();
  const id = page.url().split("/").at(-1);
  const result = `/campaigns/new-ad/8102?made=${id}`;
  const draft = `/campaigns/new-ad/8102?ad=${value(`select brief_id from ad_publish where id = '${id}';`)}`;
  const back = page.getByRole("link", { name: t.result.back, exact: true });
  const reason = page.getByText(en.errors.reconnect_required);
  const failed = "state = 'failed', error_code = 'reconnect_required', progress = '{}'";
  const made = value(`select progress from ad_publish where id = '${id}';`);
  const lease = "running_until = now() + interval '10 minutes'";
  const set = (part: string) => sql(`update ad_publish set ${part} where id = '${id}';`);

  // Somebody continues it, or deletes it: it goes on, on both pages, with nothing to press, and the draft leads there.
  const paths = [result, draft, `/generator/publish/${id}`];
  const goesOn = async (name: string) => {
    for (const path of paths) {
      await page.goto(path);
      await expect(page.getByRole("progressbar", { name })).toBeVisible();
      await expect(reason).toHaveCount(0);
      for (const press of [en.publish.result.continue, en.publish.result.delete, t.result.switchOn, en.switchOn.button]) await expect(button(press)).toHaveCount(0);
      for (const link of [t.result.back, en.publish.result.back, en.publish.result.newSummary]) await expect(page.getByRole("link", { name: link, exact: true })).toHaveCount(0);
    }
  };
  set(`state = 'running', error_code = null, progress = '{}', ${lease}`);
  await goesOn(en.publish.progress.label);
  const { working } = en.publish.progress;
  set(`state = 'created', ${lease}`);
  await goesOn(working);
  set(`${failed}, ${lease}`);
  await goesOn(working);
  await page.goto(draft);
  await expect(page).toHaveURL(result);
  await expect(page.getByRole("progressbar", { name: working })).toBeVisible();
  await audit("goes-on");
  // The lease is over: the page says by itself what came of it, and the link opens the fields.
  set("running_until = now() - interval '1 second'");
  await expect(reason).toBeVisible({ timeout: 15_000 });
  await back.click();
  await expect(headline()).toHaveValue("Inny formularz");
  await page.goto(`/generator/publish/${id}`);
  await expect(reason).toBeVisible();

  // Its job is still open: the draft is held, so no link that would only lead back here, but the job can be asked about.
  const job = value(`insert into ad_change (source, ad_account_id, object_type, object_id, object_name, field, before, after, idempotency_key, requested_by, connection_id) select source, ad_account_id, object_type, object_id || '-job', object_name, field, before, after, gen_random_uuid(), requested_by, connection_id from ad_change where object_id = '${id}:ad' returning id;`).split("\n")[0];
  for (const code of ["publish_waiting", "zernio_unavailable"]) {
    set(`state = 'failed', error_code = '${code}', running_until = null, progress = jsonb_build_object('ad', jsonb_build_object('change', '${job}', 'job', 'job-1'))`);
    await page.goto(draft);
    await expect(page).toHaveURL(result);
    await expect(page.getByRole("heading", { name: t.result.states.waiting })).toBeVisible();
    for (const press of [en.publish.result.continue, t.result.another]) await expect(button(press)).toBeVisible();
    await expect(back).toHaveCount(0);
    await expect(page.getByText(en.publish.result.mayExist)).toBeVisible();
  }
  // The specs after this one expect no change on its way.
  sql(`update ad_change set state = 'failed', error_code = 'outcome_unknown' where id = '${job}';`);
  const manager = page.getByRole("link", { name: new RegExp(`^${en.publish.result.openAdsManager}`) });

  // Nobody learned what became of it: where to look first, and the way back to the fields.
  set("state = 'failed', error_code = 'outcome_unknown', progress = '{}'");
  await page.goto(result);
  await expect(page.getByRole("heading", { name: t.result.states.unknown })).toBeVisible();
  await expect(manager).toHaveAttribute("href", /adsets\?act=1001&selected_adset_ids=8102$/);
  await audit("unknown");
  await back.click();
  await expect(headline()).toHaveValue("Inny formularz");

  // A later try of the same draft made the ad: this one leads there, and makes no second.
  const later = value(`insert into ad_publish select (jsonb_populate_record(p, jsonb_build_object('id', gen_random_uuid(), 'state', 'created', 'error_code', null, 'created_at', now(), 'updated_at', now(), 'progress', '${made}'::jsonb))).* from ad_publish p where id = '${id}' returning id;`).split("\n")[0];
  await page.goto(result);
  await expect(page.getByRole("heading", { name: t.result.states.other })).toBeVisible();
  await expect(button(en.publish.result.continue)).toHaveCount(0);
  await expect(back).toHaveCount(0);
  await page.getByRole("link", { name: t.result.seeMade, exact: true }).click();
  await expect(page).toHaveURL(`/campaigns/new-ad/8102?made=${later}`);
  await expect(page.getByRole("heading", { name: t.result.states.created })).toBeVisible();
  sql(`delete from ad_publish where id = '${later}';`);

  // Another run of it broke off and nobody went on with it: its fields are still within reach.
  sql(`update ad_publish set state = 'running', error_code = null, progress = '{}', running_until = now() - interval '1 day', updated_at = now() - interval '1 day' where id = '${id}';`);
  await page.goto(result);
  await back.click();
  await expect(headline()).toHaveValue("Inny formularz");
});

test("a Page without a form: it is made on the way, and what was filled in waits", async () => {
  test.setTimeout(120_000);
  await atMeta("6001", { status: "ARCHIVED" }, "EAABfakePageToken0000000000000009");
  await page.goto("/campaigns/new-ad/8101");
  await expect(page.getByText(/ has no form yet, and this ad needs one\./)).toBeVisible();
  await headline().fill("Czeka na formularz");
  await saved();
  await audit("no-form");
  await page.getByRole("link", { name: t.opens.makeForm, exact: true }).click();
  await expect(page).toHaveURL(/\/campaigns\/forms\/new\?page=5001&back=/);
  await page.locator("#form-name").fill("Formularz z reklamy");
  await button(en.forms.builder.check).click();
  await dialog().getByRole("button", { name: en.forms.builder.review.create, exact: true }).click();
  await expect(page).toHaveURL(DRAFT, { timeout: 30_000 });
  await expect(headline()).toHaveValue("Czeka na formularz");
  await expect(page.getByLabel(f.formId, { exact: true })).toHaveText("Formularz z reklamy");
  await saved();
  expect((await writes()).map((w) => w.path)).toEqual(["/meta/5001/leadgen_forms"]);
});

test("an ad set that takes no ad says why instead of showing the fields", async () => {
  await page.goto("/campaigns/new-ad/8103");
  await expect(page.getByText(t.refused)).toBeVisible();
  await expect(page.getByText(t.errors.target_goal)).toBeVisible();
  await expect(headline()).toHaveCount(0);
  await audit("refused");
  // Archived while its screen is open.
  await page.goto("/campaigns/new-ad/8101");
  await text().fill("Tekst do zestawu.");
  await upload(en.photoUpload.choose, "ogrod.png", "image/png", photo());
  await expect(picture()).toBeVisible();
  await atMeta("8101", { status: "ARCHIVED" });
  await button(t.create.open).click();
  await expect(page.getByText(`${t.refusedNamed.replace("{adset}", "Polska 25-45")} ${t.errors.adset_gone}`)).toBeVisible();
  await page.goto("/campaigns/new-ad/8101");
  await expect(page.getByText(t.refused)).toBeVisible();
  await expect(headline()).toHaveCount(0);
  // Every change at Meta was one a member confirmed.
  expect(await writes()).toEqual([]);
});

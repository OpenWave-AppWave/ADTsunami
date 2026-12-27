import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, type Member, newUserPage, nextStep, openFields, saveKey, signIn, step, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";
import { FAKE } from "./stack";

// Inspirations (feature 031): ads of others from Meta's Ad Library, played by the fake Zernio (`/ad-library`, POST
// /fake/library). The limits of the hour and the followed Pages are the team's, so the spec starts and ends without any.
// It starts without connections and keys, saves those it needs, and takes its own rows away again.
// The web server remembers answers for 10 minutes: run again sooner, it needs a restart first.
test.describe.configure({ mode: "serial" });

const t = en.inspirations;
/** Asked only here: the app answers the same question from its memory for a while. */
const once = (word: string) => `${word} ${Date.now()}`;

let member: Member;
let page: Page;

const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const library = (settings: { fail?: "rate" | "no_card" | "closed" | null; ads?: object[]; stopped?: string[] }) => fetch(`${FAKE}/fake/library`, { method: "POST", body: JSON.stringify(settings) });
const empty = () => sql("delete from library_saved; delete from library_page; update ad_brief set inspiration_id = null; delete from library_ad; delete from library_call;");
const button = (name: string) => page.getByRole("button", { name, exact: true });
const words = () => page.getByLabel(t.search.label, { exact: true });
const cards = (name?: string) => page.getByRole("article", name ? { name, exact: true } : {});
const found = (count: number) => expect(page.getByRole("heading", { name: t.search.found.replace("{count}", String(count)), exact: true })).toBeVisible({ timeout: 20_000 });
async function search(q: string) {
  await words().fill(q);
  await words().press("Enter");
}
async function audit() {
  // Between two pages the title is gone for a moment.
  await expect(page).toHaveTitle(/./);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => `${v.id} (${v.nodes.length})`)).toEqual([]);
}

test.beforeAll(async ({ browser }) => {
  empty();
  sql(
    "delete from ad_publish; delete from ad_score; delete from ad_window; delete from lead; delete from ad_day; delete from campaign_day; delete from ad; delete from adset; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name in ('zernio', 'zernio_webhook', 'runware', 'openrouter', 'ai_text', 'publish_pages');",
  );
  await fetch(`${FAKE}/__reset`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  member = createMember("inspirations");
  page = await newUserPage(browser);
  await signIn(page, member);
});
test.afterAll(async () => {
  await library({ fail: null, ads: [], stopped: [] });
  sql(`delete from ad_brief where created_by_id = (select id from "user" where email = '${member.email}');`);
  empty();
});

test("without a Zernio key the page says so and leads to where it is saved", async () => {
  await page.goto("/inspirations");
  await expect(page.getByText(t.problems.library_no_key.title)).toBeVisible();
  await expect(page.getByRole("link", { name: t.problems.library_no_key.action })).toHaveAttribute("href", "/integrations#zernio");
  await expect(words()).toHaveCount(0);
});

test("words find ads; the address keeps the search, and the next page joins the order", async () => {
  await page.goto("/integrations");
  await saveKey(page, "zernio", member);
  await page.goto("/inspirations");
  await expect(page.getByText(t.search.start.title)).toBeVisible();
  await audit();
  await search("ogród");
  await expect(page).toHaveURL(/\?q=ogr%C3%B3d$/);
  await found(25);
  await expect(page.getByText(t.truth)).toBeVisible();
  // A break in the middle keeps what is loaded, and the button for when it is over.
  await library({ fail: "rate" });
  await button(t.more).click();
  await expect(page.getByText(t.problems.library_wait.title)).toBeVisible({ timeout: 20_000 });
  await library({ fail: null });
  sql("delete from library_call;");
  const spent = value("select count(*) from library_call;");
  await button(t.more).click();
  await found(31);
  await expect(page.locator("#library-card-25")).toBeFocused();
  await expect(button(t.more)).toHaveCount(0);
  await expect(page.getByText(t.problems.library_wait.title)).toHaveCount(0);
  await expect(cards().first()).toContainText("Running for 108 days");
  await choose(page, t.search.order, "newest");
  await expect(page).toHaveURL(/order=newest$/);
  await expect(cards().first()).toContainText("Running since today");
  await audit();
  // The way back to the page asks Meta nothing again.
  await page.getByRole("link", { name: t.tabs.saved, exact: true }).click();
  await expect(page.getByText(t.saved.empty.title)).toBeVisible();
  await page.goBack();
  await found(31);
  expect(Number(value("select count(*) from library_call;"))).toBe(Number(spent) + 1);
});

test("a changed filter waits for the button, and a link to a company finds its ads", async () => {
  await page.goto("/inspirations?q=robot");
  await expect(cards()).toHaveCount(3, { timeout: 20_000 });
  await choose(page, t.search.media, "video");
  await expect(page.getByText(t.search.changed)).toBeVisible();
  await button(t.search.submit).click();
  await expect(page).toHaveURL(/media=video$/);
  await expect(cards()).toHaveCount(1);
  await expect(cards()).toContainText(t.card.kinds.video);

  await page.goto("/inspirations");
  await search("https://www.facebook.com/ads/library/?country=PL&view_all_page_id=70002");
  await expect(cards("Trawnik Pro")).toHaveCount(3, { timeout: 20_000 });
  await search("https://www.facebook.com/somebody");
  await expect(page.locator("#library-words-error")).toHaveText(en.errors.library_words);
});

test("other words typed while a search runs take its place", async () => {
  await page.route("**/api/run/searchLibrary", async (route) => {
    if (route.request().postData()?.includes("ogrod")) await new Promise((later) => setTimeout(later, 4000));
    await route.continue();
  });
  await page.goto("/inspirations");
  await search("ogrod");
  await expect(page).toHaveURL(/q=ogrod$/);
  await words().fill("kuchnia");
  await button(t.search.submit).click();
  await expect(page).toHaveURL(/q=kuchnia$/);
  await expect(cards("Studio Kuchni")).toHaveCount(2, { timeout: 20_000 });
  await page.unrouteAll({ behavior: "wait" });
  await expect(cards("Studio Kuchni")).toHaveCount(2);
});

test("the words of others are only text, and a missing picture is said", async () => {
  let alerted = false;
  page.on("dialog", (dialog) => {
    alerted = true;
    void dialog.dismiss();
  });
  await page.goto("/inspirations?q=kuchnia");
  await expect(cards()).toHaveCount(2, { timeout: 20_000 });
  await expect(cards().first()).toContainText("<script>alert('kuchnia')</script>");
  await expect(cards().first().getByRole("img", { name: t.card.noPicture })).toBeVisible();
  // Meta's address with its token never reaches the browser.
  expect(await page.content()).not.toContain("access_token");
  expect(alerted).toBe(false);
});

test("nothing found, no card, a closed archive and a break each say what to do", async () => {
  await page.goto("/inspirations");
  await search(once("nothing"));
  await expect(page.getByText(t.search.none.title)).toBeVisible({ timeout: 20_000 });
  for (const [fail, code] of [["no_card", "library_no_card"], ["closed", "library_closed"]] as const) {
    await library({ fail });
    await search(once(fail));
    await expect(page.getByText(t.problems[code].title)).toBeVisible({ timeout: 20_000 });
  }
  await library({ fail: null });
  await button(t.problems.retry).click();
  await expect(page.getByText(t.search.none.title)).toBeVisible({ timeout: 20_000 });
  await library({ fail: "rate" });
  await search(once("rate"));
  await expect(page.getByText(t.problems.library_wait.title)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/You can search again from \d{1,2}:\d{2}/)).toBeVisible();
  await expect(button(t.problems.retry)).toHaveCount(0);
  await library({ fail: null });
  sql("delete from library_call;");
});

test("a member's 20 searches of the hour end with the time they go on", async () => {
  sql(`insert into library_call (by, member_id, at) select 'member', (select id from "user" where email = '${member.email}'), (now() at time zone 'UTC') - interval '20 minutes' from generate_series(1, 20);`);
  await page.goto("/inspirations");
  await expect(page.getByText(t.problems.library_member_limit.title)).toBeVisible();
  await expect(page.getByText(/You can search again from \d{1,2}:\d{2}/)).toBeVisible();
  sql("delete from library_call;");
});

test("a teammate's saved ad and note stay, a changed note is never written over, and taking away can be undone", async ({ browser }) => {
  const mine = cards("Trawnik Pro").filter({ hasText: "Nie masz czasu na ogród?" });
  const other = await newUserPage(browser);
  const teammate = createMember("inspirations-two");
  await signIn(other, teammate);
  const theirs = other.getByRole("article", { name: "Trawnik Pro" }).filter({ hasText: "Nie masz czasu na ogród?" });
  for (const on of [page, other]) {
    await on.goto("/inspirations?q=robot");
    await expect(on.getByRole("article").first()).toBeVisible({ timeout: 20_000 });
  }
  const write = async (on: Page, note: string) => {
    await on.getByLabel(t.note.label).fill(note);
    await on.getByRole("alertdialog").getByRole("button", { name: en.common.save, exact: true }).click();
  };
  await mine.getByRole("button", { name: t.card.save }).click();
  await mine.getByRole("button", { name: t.card.addNote }).click();
  await write(page, "Strong first question");
  await expect(mine).toContainText("Strong first question");
  await expect(mine.getByRole("button", { name: t.card.changeNote })).toBeFocused();

  // Saved already: the row that is there is shown.
  await theirs.getByRole("button", { name: t.card.save }).click();
  await expect(theirs).toContainText("Strong first question");
  await expect(theirs).toContainText(member.name);
  // Both change it: the second one is told, sees the other note and decides.
  await mine.getByRole("button", { name: t.card.changeNote }).click();
  await write(page, "Strong first question, short");
  await expect(mine).toContainText("question, short");
  await theirs.getByRole("button", { name: t.card.changeNote }).click();
  await write(other, "Mine");
  await expect(other.getByRole("alertdialog")).toContainText(t.note.changed.replace("{note}", "Strong first question, short"));
  expect(value("select note from library_saved;")).toBe("Strong first question, short");
  await write(other, "Strong first question, short. Mine");
  await expect(theirs).toContainText("short. Mine");

  await other.goto("/inspirations/saved?page=70001");
  await expect(other.getByText(t.saved.noMatch.title)).toBeVisible();
  await other.goto("/inspirations/saved");
  await expect(other.getByRole("article")).toHaveCount(1);
  // The other tab of the search still holds the ad as saved: on the way back it knows better.
  await page.getByRole("link", { name: t.tabs.saved, exact: true }).click();
  await expect(page).toHaveURL(/\/inspirations\/saved$/);
  await expect(page.getByRole("article")).toHaveCount(1);
  await audit();
  await other.getByRole("article").getByRole("button", { name: t.card.remove }).click();
  await expect(other.getByRole("article")).toHaveCount(0);
  await expect(other.locator("#main")).toBeFocused();
  await page.goBack();
  await expect(mine.getByRole("button", { name: t.card.save })).toBeVisible();
  // "Undo" brings back who saved it and when.
  await toasts(other).getByRole("button", { name: en.toast.undo }).click();
  await expect(other.getByRole("article")).toContainText("short. Mine");
  await expect(other.getByRole("article")).toContainText(member.name);
  await other.context().close();
});

test("a note half typed waits in its dialog while the member is in another tab", async ({ playwright }) => {
  // The full browser: the headless shell of the other tests keeps every page focused, and so does Playwright until it is
  // told not to. The page then loses its focus as with a person; only `visibilityState` stays "visible" in any headless one.
  const browser = await playwright.chromium.launch({ channel: "chromium" });
  try {
    const mine = await newUserPage(browser);
    await signIn(mine, member);
    await mine.goto("/inspirations/saved");
    await mine.getByRole("article").getByRole("button", { name: t.card.changeNote }).click();
    const note = mine.getByRole("alertdialog", { name: t.note.title }).getByLabel(t.note.label);
    await note.fill("Half a thought");
    await (await mine.context().newCDPSession(mine)).send("Emulation.setFocusEmulationEnabled", { enabled: false });
    const focused = () => mine.evaluate(() => document.hasFocus());
    await expect.poll(focused).toBe(true);

    const elsewhere = await mine.context().newPage();
    await elsewhere.goto("/alerts");
    await elsewhere.bringToFront();
    await expect.poll(focused).toBe(false);
    await expect(note).toHaveValue("Half a thought");
    await mine.bringToFront();
    await expect.poll(focused).toBe(true);
    await expect(note).toBeFocused();
    await mine.keyboard.type(", and the rest");
    await expect(note).toHaveValue("Half a thought, and the rest");
  } finally {
    await browser.close();
  }
});

test("without a connection a member hears that nothing was saved", async () => {
  await page.goto("/inspirations?q=robot");
  const card = cards("Trawnik Pro").filter({ hasText: "Film:" });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await page.context().setOffline(true);
  await card.getByRole("button", { name: t.card.save }).click();
  await expect(toasts(page).getByText(en.errors.generic)).toBeVisible();
  await page.context().setOffline(false);
  await expect(card.getByRole("button", { name: t.card.save })).toBeVisible();
});

test("a company is followed and read by itself, its first ads are no news, and the daily message has its switches", async () => {
  await page.goto("/inspirations/competitors");
  await expect(page.getByText(t.competitors.empty.title)).toBeVisible();
  await page.getByLabel(t.competitors.link, { exact: true }).fill("https://example.com");
  await button(t.competitors.add).click();
  await expect(page.getByText(en.errors.library_page_link)).toBeVisible();
  await page.getByLabel(t.competitors.link, { exact: true }).fill("https://www.facebook.com/ads/library/?view_all_page_id=70002");
  await button(t.competitors.add).click();
  await expect(page).toHaveURL(/\/inspirations\/competitors\/70002$/);
  // Without a reload.
  await expect(cards()).toHaveCount(3, { timeout: 40_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Trawnik Pro" })).toBeVisible();
  await audit();
  await page.getByRole("link", { name: new RegExp(`^${t.page.views.new}`) }).click();
  await expect(page.getByText(t.page.none.new.title)).toBeVisible();

  await page.goto("/inspirations/competitors");
  await audit();
  const mail = page.getByRole("switch", { name: t.news.mail });
  await expect(mail).toBeChecked();
  await mail.click();
  await expect.poll(() => value(`select library_news from member_preference where user_id = (select id from "user" where email = '${member.email}');`)).toBe("f");
  // Pressed once more it asks, and stays off.
  await mail.click();
  await page.getByRole("alertdialog", { name: t.news.askTitle }).getByRole("button", { name: en.common.cancel, exact: true }).click();
  await page.reload();
  await expect(mail).not.toBeChecked();
  await mail.click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.news.turnOn, exact: true }).click();
  await expect(mail).toBeChecked();
  await expect.poll(() => value(`select library_news from member_preference where user_id = (select id from "user" where email = '${member.email}');`)).toBe("t");
});

test("a failed reading can be tried again once the cause is gone", async () => {
  sql("update library_page set error = 'library_no_card', failures = 3, retry_at = now() + interval '6 hours', read_at = now() - interval '2 days';");
  await page.goto("/inspirations/competitors");
  await expect(page.getByText(t.problems.library_no_card.title, { exact: true })).toBeVisible();
  await button(t.problems.retry).click();
  await expect(toasts(page).getByText(t.problems.retrying)).toBeVisible();
  await expect(page.getByText(t.problems.library_no_card.title, { exact: true })).toHaveCount(0);
  await expect(page.locator("#followed-title")).toBeFocused();
  await expect.poll(() => value("select read_at > now() - interval '1 hour' and error is null from library_page;"), { timeout: 30_000 }).toBe("t");
});

test("a long list opens 50 at a time, with counts of all, and a company let go leaves no trace in the search", async () => {
  sql(`insert into library_ad (id, page_id, page_name, content, started_on, stopped_on, active, followed_seen_at, followed_ended_at, keep_until)
    select 990000 + n, '70002', 'Trawnik Pro', '{"bodies":["Old ad"],"titles":[],"captions":[],"descriptions":[],"hosts":[],"platforms":[],"languages":[],"kind":"text"}', current_date - 90, current_date - 10, false, now() - interval '60 days', now() - interval '10 days', now() + interval '1 day' from generate_series(1, 120) n;`);
  await page.goto("/inspirations/competitors/70002?view=ended");
  await expect(page.getByRole("link", { name: new RegExp(`^${t.page.views.ended} 120`) })).toBeVisible();
  await expect(cards()).toHaveCount(50);
  await page.getByRole("link", { name: t.more, exact: true }).click();
  await expect(cards()).toHaveCount(100);
  await page.getByRole("link", { name: t.more, exact: true }).click();
  await expect(cards()).toHaveCount(120);
  await expect(page.locator("#library-card-100")).toBeFocused();
  await expect(page.getByRole("link", { name: t.more, exact: true })).toHaveCount(0);

  await page.goto("/inspirations?q=robot");
  await expect(cards("Trawnik Pro").first().getByRole("link", { name: t.card.followed })).toBeVisible({ timeout: 20_000 });
  await cards("Trawnik Pro").first().getByRole("link", { name: t.card.followed }).click();
  await button(t.page.stop).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.page.stop, exact: true }).click();
  await expect(page).toHaveURL(/\/inspirations\/competitors$/);
  await expect(page.getByText(t.competitors.empty.title)).toBeVisible();
  await expect(page.locator("#main")).toBeFocused();
  await page.getByRole("link", { name: t.tabs.search, exact: true }).click();
  await search("robot");
  await expect(cards("Trawnik Pro").first().getByRole("button", { name: t.card.follow })).toBeVisible({ timeout: 20_000 });
});

test("an idea becomes an own ad, and words of the other ad are marked until they change", async () => {
  test.setTimeout(120_000);
  // Without a key for the AI the way to it is shown.
  await page.goto("/inspirations/saved");
  await cards().getByRole("button", { name: t.card.takeApart }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: t.idea.toSettings })).toBeVisible({ timeout: 20_000 });
  await page.goto("/integrations");
  await saveKey(page, "runware", member);
  await page.goto("/inspirations/saved");
  await cards().getByRole("button", { name: t.card.takeApart }).click();
  await expect(page.getByRole("dialog", { name: t.idea.title })).toContainText(t.idea.takeOver, { timeout: 30_000 });
  await audit();
  await page.getByRole("link", { name: t.idea.own }).click();
  await expect(step(page, "offer")).toBeVisible();
  await expect(page.getByText(en.newAd.offer.idea.from.replace("{name}", "Trawnik Pro"))).toBeVisible();
  await expect(page.getByText(en.newAd.offer.costMost.replace("{cost}", "$0.20")).last()).toBeVisible();
  await page.getByLabel(en.newAd.offer.label, { exact: true }).fill("Automatic watering and a robot mower, installed in one day.");
  await nextStep(page, "text", en.newAd.offer.write);
  const mark = page.getByText(en.newAd.copied.title);
  await expect(mark).toHaveCount(1, { timeout: 60_000 });
  await audit();
  await page.getByRole("button", { name: en.newAd.text.edit, exact: true }).click();
  await page.getByLabel(en.newAd.text.primaryText, { exact: true }).fill("Our own words about watering and mowing.");
  await expect(mark).toHaveCount(0);
  await nextStep(page, "image");
  await expect(mark).toHaveCount(0);

  // The idea is let go of for good, also when the member leaves by the steps at the top.
  await page.getByRole("link", { name: en.newAd.steps.offer.short }).click();
  await button(en.newAd.offer.idea.drop).click();
  await page.getByRole("link", { name: en.newAd.steps.text.short }).click();
  await expect(step(page, "text")).toBeVisible();
  await expect.poll(() => value(`select inspiration_id is null and flow ->> 'hint' is null from ad_brief where created_by_id = (select id from "user" where email = '${member.email}');`)).toBe("t");
});

test("a picture just ordered is the chosen one, and the form's mark follows the words as they are saved", async () => {
  test.setTimeout(240_000);
  const n = en.newAd;
  const theirs = "Odpowiedz na 2 pytania, a przygotujemy bezpłatną wycenę";
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await page.goto("/integrations");
  await openFields(meta);
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill("0123456789abcdef0123456789abcdef");
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(meta.getByText(en.integrations.meta.changes.ok)).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await library({ ads: [{ id: "950001", pageId: "70002", days: 9, body: `Storczyki. ${theirs}.` }] });
  await page.goto("/inspirations?q=storczyki");
  await cards().getByRole("button", { name: t.card.takeApart }).click();
  await page.getByRole("link", { name: t.idea.own }).click({ timeout: 30_000 });
  await page.getByLabel(n.offer.label, { exact: true }).fill("Automatic watering and a robot mower, installed in one day.");
  await nextStep(page, "text", n.offer.write);
  await expect(page.getByRole("radio").first()).toBeChecked({ timeout: 60_000 });
  await nextStep(page, "image");

  const pictures = page.getByRole("group", { name: n.image.legend }).getByRole("radio");
  const order = () => page.getByRole("button", { name: "Generate a picture" }).click();
  const finished = async (count: number) => expect(pictures).toHaveCount(count, { timeout: 60_000 });
  await order();
  await finished(1);
  await nextStep(page, "place");
  await page.getByRole("link", { name: n.steps.image.short }).click();
  await finished(1);
  await expect(pictures.first()).toBeChecked();
  // The new one stands first and takes the place of the one kept; one picked while others are made stays.
  await order();
  await finished(2);
  await expect(pictures.first()).toBeChecked();
  await order();
  await expect(page.getByText(n.image.pending)).toBeVisible();
  await pictures.last().check();
  await finished(3);
  await expect(pictures.last()).toBeChecked();
  // A click on the one that is marked already keeps it, too.
  await order();
  await expect(page.getByText(n.image.pending)).toBeVisible();
  await pictures.last().click();
  await finished(4);
  await expect(pictures.last()).toBeChecked();
  await nextStep(page, "place");

  const mark = page.getByText(n.copied.form.replace("{passage}", theirs));
  await expect(page.getByLabel(/^Daily budget/).first()).toBeVisible({ timeout: 20_000 });
  await page.getByLabel(/^Daily budget/).first().fill("50");
  await page.getByRole("button", { name: new RegExp(`^${n.change}\\W+${n.place.form.title}$`) }).click();
  await choose(page, n.place.form.which, "");
  await expect(mark).toBeVisible();
  await page.getByLabel(n.place.form.privacy).fill("https://ogrody.example/prywatnosc");
  await page.getByText(n.place.more.title, { exact: true }).click();
  await page.getByLabel(n.place.more.website).fill("https://ogrody.example/oferta");
  const intro = page.getByLabel(n.place.form.introText, { exact: true });
  await intro.fill("Two short questions.");
  await expect(mark).toHaveCount(0, { timeout: 15_000 });
  await expect(intro).toBeFocused();
  await expect(intro).toHaveValue("Two short questions.");
  await intro.fill(`${theirs}!`);
  await expect(mark).toBeVisible({ timeout: 15_000 });
  await nextStep(page, "check");
  await expect(mark).toBeVisible();
  await page.getByRole("link", { name: n.copied.toForm }).click();
  await expect(page.getByLabel(n.place.form.which, { exact: true })).toBeFocused({ timeout: 20_000 });
  await intro.fill("Two short questions.");
  await expect(mark).toHaveCount(0, { timeout: 15_000 });
  await intro.fill(`${theirs}!`);
  await expect(mark).toBeVisible({ timeout: 15_000 });

  // Whoever keeps their words says so before the ad is made: a tick like beside every other note, each said once.
  await nextStep(page, "check");
  await expect(mark).toHaveCount(1);
  await audit();
  const boxes = page.getByRole("group", { name: n.check.notes }).getByRole("checkbox");
  const theirWords = page.getByRole("checkbox", { name: new RegExp(theirs) });
  for (const box of await boxes.all()) await box.check();
  await theirWords.uncheck();
  await page.getByRole("button", { name: n.check.create, exact: true }).click();
  await expect(page.getByText(n.check.ticks, { exact: true })).toBeVisible();
  await expect(theirWords).toBeFocused();
  await theirWords.check();
  await page.getByRole("button", { name: n.check.create, exact: true }).click();
  await expect(page).toHaveURL(/\/generator\/publish\//, { timeout: 60_000 });
  await library({ ads: [] });
});

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, type Member, newUserPage, nextStep, openFields, signIn, step, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// Inspirations (feature 031): ads of others from Meta's Ad Library, played by the fake Zernio (`/ad-library`, POST
// /fake/library). The limits of the hour and the followed Pages are the team's, so the spec starts and ends without any.
// It saves the keys it needs, runs in the shared ads chain after the live texts, and takes its own rows away again.
test.describe.configure({ mode: "serial" });

const FAKE = "http://localhost:3002";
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
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => `${v.id} (${v.nodes.length})`)).toEqual([]);
}
async function saveKey(service: string, label: string, key: string, save: string) {
  await page.goto("/integrations");
  const region = page.getByRole("region", { name: service, exact: true });
  if (await region.getByText(/••••0001/).isVisible()) return;
  await openFields(region);
  await region.getByLabel(label, { exact: true }).fill(key);
  await region.getByLabel("Your ADTsunami password").fill(member.password);
  await region.getByRole("button", { name: save, exact: true }).click();
  await expect(region.getByText(/••••0001/)).toBeVisible({ timeout: 15_000 });
}

test.beforeAll(async ({ browser }) => {
  empty();
  await library({ fail: null, ads: [], stopped: [] });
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
  const key = value("select value from app_setting where name = 'zernio';");
  test.skip(key !== "", "another spec has saved the key");
  await page.goto("/inspirations");
  await expect(page.getByText(t.problems.library_no_key.title)).toBeVisible();
  await expect(page.getByRole("link", { name: t.problems.library_no_key.action })).toHaveAttribute("href", "/integrations#zernio");
  await expect(words()).toHaveCount(0);
});

test("words find ads; the address keeps the search, and the next page joins the order", async () => {
  await saveKey("Zernio", "Zernio API key", "zernio-good-key-0001", "Check and save");
  await page.goto("/inspirations");
  await expect(page.getByText(t.search.start.title)).toBeVisible();
  await audit();
  await search("ogród");
  await expect(page).toHaveURL(/\?q=ogr%C3%B3d$/);
  await found(25);
  await expect(page.getByText(t.truth)).toBeVisible();
  const spent = value("select count(*) from library_call;");
  await button(t.search.more).click();
  await found(31);
  await expect(button(t.search.more)).toHaveCount(0);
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

test("an ad is saved with a note for the team, filtered, taken away and back", async ({ browser }) => {
  await page.goto("/inspirations?q=robot");
  const card = cards("Trawnik Pro").filter({ hasText: "Nie masz czasu na ogród?" });
  await card.getByRole("button", { name: t.card.save }).click();
  await card.getByRole("button", { name: t.card.addNote }).click();
  await page.getByLabel(t.note.label).fill("Strong first question");
  await page.getByRole("alertdialog").getByRole("button", { name: en.common.save, exact: true }).click();
  await expect(card).toContainText("Strong first question");
  await expect(card.getByRole("button", { name: t.card.changeNote })).toBeFocused();

  const other = await newUserPage(browser);
  await signIn(other, createMember("inspirations-two"));
  await other.goto("/inspirations/saved");
  await expect(other.getByRole("article")).toContainText(["Strong first question"]);
  await expect(other.getByRole("article")).toContainText([member.name]);
  await other.context().close();

  await page.goto("/inspirations/saved?page=70001");
  await expect(page.getByText(t.saved.noMatch.title)).toBeVisible();
  await page.goto("/inspirations/saved");
  await audit();
  await cards().getByRole("button", { name: t.card.remove }).click();
  await expect(cards()).toHaveCount(0);
  await toasts(page).getByRole("button", { name: en.toast.undo }).click();
  await expect(cards()).toContainText("Strong first question");
});

test("a company is followed, its first ads are no news, and the daily message has its switches", async () => {
  await page.goto("/inspirations/competitors");
  await expect(page.getByText(t.competitors.empty.title)).toBeVisible();
  await page.getByLabel(t.competitors.link, { exact: true }).fill("https://example.com");
  await button(t.competitors.add).click();
  await expect(page.getByText(en.errors.library_page_link)).toBeVisible();
  await page.getByLabel(t.competitors.link, { exact: true }).fill("https://www.facebook.com/ads/library/?view_all_page_id=70002");
  await button(t.competitors.add).click();
  await expect(page).toHaveURL(/\/inspirations\/competitors\/70002$/);
  await expect.poll(() => value("select read_at is not null from library_page where id = '70002';"), { timeout: 30_000 }).toBe("t");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Trawnik Pro" })).toBeVisible();
  await expect(cards()).toHaveCount(3);
  await audit();
  await page.getByRole("link", { name: new RegExp(`^${t.page.views.new}`) }).click();
  await expect(page.getByText(t.page.none.new.title)).toBeVisible();

  await page.goto("/inspirations/competitors");
  await audit();
  const mail = page.getByRole("switch", { name: t.news.mail });
  await expect(mail).toBeChecked();
  await mail.click();
  await expect.poll(() => value(`select library_news from member_preference where user_id = (select id from "user" where email = '${member.email}');`)).toBe("f");
  await page.reload();
  await expect(mail).not.toBeChecked();

  await page.getByRole("link", { name: "Trawnik Pro", exact: true }).click();
  await button(t.page.stop).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.page.stop, exact: true }).click();
  await expect(page).toHaveURL(/\/inspirations\/competitors$/);
  await expect(page.getByText(t.competitors.empty.title)).toBeVisible();
});

test("an idea becomes an own ad, and words of the other ad are marked until they change", async () => {
  test.setTimeout(120_000);
  await saveKey(en.integrations.runware.title, en.integrations.runware.fields.key, "runware-good-key-0001", en.integrations.runware.save);
  await page.goto("/inspirations/saved");
  await cards().getByRole("button", { name: t.card.takeApart }).click();
  await expect(page.getByRole("dialog", { name: t.idea.title })).toContainText(t.idea.takeOver, { timeout: 30_000 });
  await audit();
  await page.getByRole("link", { name: t.idea.own }).click();
  await expect(step(page, "offer")).toBeVisible();
  await expect(page.getByText(en.newAd.offer.idea.from.replace("{name}", "Trawnik Pro"))).toBeVisible();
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
});

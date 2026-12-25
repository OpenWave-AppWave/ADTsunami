import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { createMember, expect, type Member, newUserPage, nextStep, signIn, step, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// Details and texts written live and in the background (feature 029), against the fake Runware: it streams COPY_PACKAGE
// and OFFER_DETAILS (e2e/fake-ads/server.mjs) at the pace set with POST /fake/ai, or ends badly once. Two members watch
// the same ad. Runs after the publish spec, whose Runware key it uses, and takes its own ads away again.
test.describe.configure({ mode: "serial" });

const FAKE = "http://localhost:3002";
const t = en.newAd;
const OFFER = "Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.";
const HEADLINE = "Ogród bez pracy w 1 dzień";
/** Slow enough to act while the first text is there and the others are not. */
const SLOW = 200;

let member: Member;
let page: Page;
let other: Page;
let adId: string;

const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const ai = (settings: { pace?: number; fail?: "refuse" | "half" | "silent" | "invalid" } = {}) => fetch(`${FAKE}/fake/ai`, { method: "POST", body: JSON.stringify(settings) }).then((r) => r.json() as Promise<{ started: number; dropped: number }>);
const states = (kind = "texts") => value(`select coalesce(string_agg(state, ',' order by created_at), '') from ad_writing where brief_id = '${adId}' and kind = '${kind}';`);
const version = (on: Page, n: number, headline: string) => on.getByRole("radio", { name: t.text.option.replace("{n}", String(n)).replace("{headline}", headline), exact: true });
const headline = (on: Page) => on.getByLabel(t.text.headline, { exact: true });
const offer = (on: Page) => on.getByLabel(t.offer.label, { exact: true });
const button = (on: Page, name: string) => on.getByRole("button", { name, exact: true });

/** A new ad on its second step, its texts just asked for with an impatient double click. */
async function asked() {
  await page.goto("/generator/new");
  await offer(page).fill(OFFER);
  await button(page, t.offer.write).dblclick();
  await expect(step(page, "text")).toBeVisible({ timeout: 15_000 });
  adId = new URL(page.url()).pathname.split("/").at(-1) as string;
}

test.beforeAll(async ({ browser }) => {
  member = createMember("live-writing");
  page = await newUserPage(browser);
  await signIn(page, member);
  other = await newUserPage(browser);
  await signIn(other, createMember("live-writing-two"));
  await page.goto("/integrations");
  const runware = page.getByRole("region", { name: en.integrations.runware.title });
  if (!(await runware.getByText(/••••0001/).isVisible())) {
    await runware.getByLabel(en.integrations.runware.fields.key, { exact: true }).fill("runware-good-key-0001");
    await runware.getByLabel("Your ADTsunami password").fill(member.password);
    await runware.getByRole("button", { name: en.integrations.runware.save, exact: true }).click();
    await expect(toasts(page).getByText(en.integrations.runware.saved)).toBeVisible();
  }
});
test.afterAll(async () => {
  await ai();
  sql(`delete from ad_brief where created_by_id = (select id from "user" where email = '${member.email}');`);
});

test("details fill in one after another on request, and never over what the member types", async () => {
  await ai({ pace: 500 });
  await page.goto("/generator/new");
  await offer(page).fill(OFFER);
  await button(page, t.offer.details.fill).click();
  await expect(page).toHaveURL(/\/generator\/[0-9a-f-]{36}\?step=offer$/);
  adId = new URL(page.url()).pathname.split("/").at(-1) as string;
  const field = (key: keyof typeof en.generator.fields) => page.getByLabel(en.generator.fields[key], { exact: true });
  await expect(field("offerName")).toHaveValue("Ogród bez pracy", { timeout: 15_000 });
  await expect(field("ctaGoal")).toHaveValue("");
  await field("effortRemoved").focus();
  await page.keyboard.type("No mowing", { delay: 50 });
  await expect(field("ctaGoal")).toHaveValue("Umówić bezpłatną wycenę.", { timeout: 20_000 });
  await expect(field("effortRemoved")).toBeFocused();
  await expect(field("effortRemoved")).toHaveValue("No mowing");
  await expect(page.getByText(t.offer.details.byAi.replace("{help}", en.generator.help.avatar))).toBeVisible();
  await expect(page.getByText(t.saving.saved, { exact: true })).toBeVisible();
  // Texts are not written with them any more.
  expect(states()).toBe("");
  await page.reload();
  await expect(offer(page)).toHaveValue(OFFER);
  expect(value(`select brief->>'effortRemoved' from ad_brief where id = '${adId}';`)).toBe("No mowing");
});

test("the first text can be corrected while the others are written, and the correction goes into the set", async () => {
  test.setTimeout(90_000);
  await ai({ pace: SLOW });
  await asked();
  await expect(page.getByRole("progressbar", { name: t.text.writing })).toBeVisible();
  await expect(version(page, 1, HEADLINE)).toBeEnabled({ timeout: 30_000 });
  await expect(button(page, t.text.next)).toBeDisabled();
  await button(page, t.text.edit).click();
  await headline(page).fill("Mine");
  await expect(page.getByText(t.saving.saved, { exact: true })).toBeVisible();
  expect(states()).toBe("writing");
  await expect(button(page, t.text.next)).toBeEnabled({ timeout: 40_000 });
  // Nothing closed under the member's hands.
  await expect(headline(page)).toHaveValue("Mine");
  expect(states()).toBe("done");
  expect(value(`select string_agg(content->'ads'->0->>'headline', ',' order by n) from ad_copy_version where brief_id = '${adId}';`)).toBe(`${HEADLINE},Mine`);
  expect(value(`select count(*) from generation_cost where task_uuid in (select id::text from ad_writing where brief_id = '${adId}');`)).toBe("1");
  await nextStep(page, "image");
});

test("leaving, a reload and a second member change nothing: one run, seen by both, and the list says how it stands", async () => {
  test.setTimeout(90_000);
  await ai({ pace: SLOW });
  await asked();
  await page.goto("/generator");
  const row = page.getByRole("listitem").filter({ has: page.locator(`a[href="/generator/${adId}"]`) });
  await expect(row).toContainText(t.list.writing);
  await other.goto(`/generator/${adId}?step=text`);
  await expect(version(other, 1, HEADLINE)).toBeEnabled({ timeout: 30_000 });
  await other.reload();
  await expect(version(other, 1, HEADLINE)).toBeEnabled();
  await expect(row).toContainText(t.list.ready, { timeout: 40_000 });
  expect(states()).toBe("done");
  await expect(button(other, t.text.next)).toBeEnabled();
});

test("two members correcting the same text are asked whose words stay", async () => {
  await page.goto(`/generator/${adId}?step=text`);
  for (const on of [page, other]) await button(on, t.text.edit).click();
  await headline(page).fill("First");
  await expect.poll(() => value(`select count(*) from ad_copy_version where brief_id = '${adId}' and content->'ads'->0->>'headline' = 'First';`)).toBe("1");
  await headline(other).fill("Second");
  await expect(button(other, t.saving.mine)).toBeVisible();
  await button(other, t.saving.theirs).click();
  await expect(version(other, 1, "First")).toBeChecked();
});

test("a member's correction shows up for the other one while the rest is written", async () => {
  test.setTimeout(90_000);
  await ai({ pace: SLOW });
  await asked();
  await expect(version(page, 1, HEADLINE)).toBeEnabled({ timeout: 30_000 });
  await button(page, t.text.edit).click();
  await other.goto(`/generator/${adId}?step=text`);
  await button(other, t.text.edit).click();
  await headline(other).fill("From the other one");
  await expect(headline(page)).toHaveValue("From the other one", { timeout: 10_000 });
  await button(page, t.text.stop).click();
});

test("a text left without a headline does not hold up the pick of another one", async () => {
  await ai();
  await asked();
  await expect(button(page, t.text.next)).toBeEnabled({ timeout: 40_000 });
  await button(page, t.text.edit).click();
  await headline(page).fill("");
  await page.getByRole("radio").nth(1).click();
  await expect.poll(() => value(`select flow->'pick'->>'adIndex' from ad_brief where id = '${adId}';`)).toBe("1");
});

test("a member's own text is enough to go on; the AI is asked beside it only on request, and both stay choices", async () => {
  test.setTimeout(90_000);
  await ai({ fail: "refuse" });
  await asked();
  await button(page, t.text.alone).click();
  await page.getByLabel(t.text.primaryText, { exact: true }).fill("My own words about the garden.");
  await headline(page).fill("My own");
  await expect(page.getByText(t.saving.saved, { exact: true })).toBeVisible();
  await ai();
  await page.goto(`/generator/${adId}?step=offer`);
  await expect(button(page, t.offer.write)).toHaveCount(0);
  await button(page, t.offer.next).click();
  await expect(headline(page)).toHaveValue("My own");
  expect(states()).toBe("failed");
  await button(page, t.text.beside).click();
  await expect(version(page, 1, HEADLINE)).toBeEnabled({ timeout: 30_000 });
  await expect(button(page, t.text.next)).toBeEnabled({ timeout: 40_000 });
  // It was marked before the AI's came, and still is.
  await expect(page.getByRole("radio", { name: t.text.optionOwn.replace("{headline}", "My own"), exact: true })).toBeChecked();
  await nextStep(page, "image");
  await page.goto(`/generator/${adId}?step=text`);
  await expect(page.getByRole("radio")).toHaveCount(4);
  // Cleared for a moment and typed anew: nobody else's words are in question.
  await button(page, t.text.edit).click();
  await headline(page).fill("");
  await expect.poll(() => value(`select flow->'own'->>'headline' from ad_brief where id = '${adId}' and flow->'own' <> 'null';`)).toBe("");
  await headline(page).fill("My newer one");
  await expect(page.getByText(t.saving.saved, { exact: true })).toBeVisible();
  await expect(button(page, t.saving.mine)).toHaveCount(0);
});

test("without an answer from the app the page stops saying that the AI writes", async () => {
  await ai({ pace: 1_000 });
  await asked();
  await expect(page.getByRole("progressbar", { name: t.text.writing })).toBeVisible();
  await page.route("**/writing", (route) => route.fulfill({ status: 503, body: "" }));
  await expect(page.getByText(t.ai.unknown)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await page.unroute("**/writing");
  await expect(page.getByRole("progressbar", { name: t.text.writing })).toBeVisible();
  await button(page, t.text.stop).click();
});

test("words typed on a new ad while it is being kept go along to its own address", async () => {
  await ai();
  await page.goto("/generator/new");
  await offer(page).fill(OFFER);
  await page.route("**/generator/new", async (route) => {
    if (route.request().method() === "POST") await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });
  await button(page, t.offer.details.fill).click();
  await offer(page).focus();
  await page.keyboard.press("End");
  await page.keyboard.type(" Typed late.");
  await expect(page).toHaveURL(/\/generator\/[0-9a-f-]{36}\?step=offer$/);
  await page.unroute("**/generator/new");
  adId = new URL(page.url()).pathname.split("/").at(-1) as string;
  await expect(offer(page)).toHaveValue(`${OFFER} Typed late.`);
  // Asked for again, the details come without taking the field away the member types in.
  await page.locator("#ad-bonuses").fill("Coffee");
  await expect(page.getByText(t.saving.saved, { exact: true })).toBeVisible();
  await button(page, t.offer.details.fillAgain).click();
  await page.locator("#ad-bonuses").focus();
  await expect.poll(() => states("details"), { timeout: 30_000 }).toBe("done,done");
  await expect(page.locator("#ad-bonuses")).toBeFocused();
});

test("another offer meanwhile: the texts say so, and are written anew only on request", async () => {
  test.setTimeout(90_000);
  await ai({ pace: SLOW });
  await asked();
  await expect.poll(() => states()).toBe("writing");
  await other.goto(`/generator/${adId}?step=offer`);
  await offer(other).fill("Garden pools in a month.");
  await expect(page.getByText(t.text.earlier)).toBeVisible({ timeout: 15_000 });
  expect(states()).toBe("writing");
  await ai();
  await button(page, t.text.anew).click();
  await expect.poll(() => states(), { timeout: 30_000 }).toBe("cancelled,done");
  await expect(page.getByText(t.text.earlier)).toHaveCount(0);
});

test("stopped: what is finished stays, the cost is said, and a reload starts nothing", async () => {
  test.setTimeout(90_000);
  await ai({ pace: SLOW });
  await asked();
  await expect(version(page, 1, HEADLINE)).toBeEnabled({ timeout: 30_000 });
  const { dropped } = await ai({ pace: SLOW });
  await button(page, t.text.stop).click();
  await expect(page.getByText(t.text.stopped)).toBeVisible();
  await expect(page.getByText(t.saving.charged.replace("{cost}", "$0.10"))).toBeVisible();
  expect((await ai()).dropped).toBe(dropped + 1);
  await page.reload();
  await expect(page.getByText(t.text.stopped)).toBeVisible();
  expect(states()).toBe("cancelled");
  await nextStep(page, "image");
  expect(value(`select jsonb_array_length(content->'ads') from ad_copy_version where brief_id = '${adId}';`)).toMatch(/^[12]$/);
});

for (const [fail, reason] of [["refuse", en.errors.runware_balance], ["half", en.errors.runware_unavailable], ["invalid", en.errors.generation_invalid]] as const) {
  test(`a provider that fails (${fail}) is said in plain words, and tried again only on request`, async () => {
    test.setTimeout(90_000);
    await ai({ fail });
    await asked();
    await expect(page.getByRole("form", { name: t.text.form }).getByRole("alert").getByText(reason)).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText(fail === "refuse" ? t.saving.free : /We counted/)).toBeVisible();
    await ai();
    await button(page, t.text.retry).first().click();
    await expect(version(page, 1, HEADLINE)).toBeEnabled({ timeout: 30_000 });
    await expect.poll(() => states()).toBe("failed,done");
  });
}

test("a worker that is stopped in the middle leaves a run that ends by itself", async () => {
  test.setTimeout(150_000);
  await ai({ pace: 2_000 });
  await asked();
  await expect.poll(() => states()).toBe("writing");
  try {
    compose("kill", "worker");
    await expect(page.getByText(en.newAd.errors.writing_interrupted)).toBeVisible({ timeout: 60_000 });
  } finally {
    await ai();
    compose("up", "-d", "--wait", "worker");
  }
  // The job of the dead worker does not come back to life, and pays nothing again.
  expect(states()).toBe("failed");
  await button(page, t.text.retry).first().click();
  await expect.poll(() => states(), { timeout: 60_000 }).toBe("failed,done");
});

test("an ad deleted while its texts are written is gone for everybody", async () => {
  await ai({ pace: SLOW });
  await asked();
  await expect.poll(() => states()).toBe("writing");
  sql(`delete from ad_brief where id = '${adId}';`);
  await expect(page.getByRole("form", { name: t.text.form })).toHaveCount(0, { timeout: 15_000 });
  await ai();
});

test("the steps pass axe while they are written, at 390 and 1440 px", async () => {
  test.setTimeout(120_000);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await ai({ pace: 1_000 });
    await asked();
    await expect(page.getByText(t.text.beingWritten).first()).toBeVisible({ timeout: 30_000 });
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" ")}`)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await button(page, t.text.stop).click();
  }
});

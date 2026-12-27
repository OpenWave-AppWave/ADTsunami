import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, nextStep, signIn, step, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// A new ad (feature 024) up to its picture, against the fake Runware (compose.dev.yaml, service fake-ads: POST /runware).
// The texts are the same Polish package every time (e2e/fake-ads/server.mjs, COPY_PACKAGE): 8 hooks, 3 ads, a form with 2
// questions; how they are written live is `live-writing.spec.ts`; every image is processing on the first getResponse and an 8×8 JPEG
// after. The Runware setting is global, so the tests run in order.
test.describe.configure({ mode: "serial" });

const GOOD_KEY = "runware-good-key-0001";
const t = en.newAd;
const tr = en.integrations.runware;
const OFFER = "Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.";
const HEADLINES = ["Ogród bez pracy w 1 dzień", "400 ogrodów bez kosiarki", "Nawadnianie, które myśli samo"];
const EDITED = "Ogród bez pracy w weekend";

let page: Page;
let adId: string;

let member: ReturnType<typeof createMember>;
test.beforeAll(async ({ browser }) => {
  sql("delete from app_setting where name = 'runware';");
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.206.0.1" } });
  page = await context.newPage();
  member = createMember("generator");
  await signIn(page, member);
});

const runware = () => page.getByRole("region", { name: tr.title });
const version = (n: number, headline = HEADLINES[n - 1]) => page.getByRole("radio", { name: t.text.option.replace("{n}", String(n)).replace("{headline}", headline), exact: true });
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();

async function setBudget(usd: string) {
  await page.goto("/integrations");
  await runware().getByLabel(tr.fields.budget).fill(usd);
  await runware().getByRole("button", { name: tr.saveBudget }).click();
  await expect(runware().getByText(tr.budgetSaved)).toBeVisible();
}

test("Runware key: a wrong key is refused, the good one is saved with a budget and never shown again", async () => {
  await page.goto("/integrations");
  await runware().getByLabel(tr.fields.key, { exact: true }).fill("runware-wrong-key-0002");
  await runware().getByLabel("Your ADTsunami password").fill(member.password);
  await runware().getByRole("button", { name: tr.save }).click();
  await expect(runware().getByText(en.errors.runware_key_refused)).toBeVisible();
  await runware().getByLabel(tr.fields.key, { exact: true }).fill(GOOD_KEY);
  await runware().getByLabel("Your ADTsunami password").fill(member.password);
  await runware().getByRole("button", { name: tr.save }).click();
  await expect(toasts(page).getByText(tr.saved)).toBeVisible();
  await setBudget("20");
  await page.reload();
  await expect(runware().getByText(/••••0001/)).toBeVisible();
  await expect(runware().getByLabel(tr.fields.key, { exact: true })).toHaveCount(0);
  expect(await page.content()).not.toContain(GOOD_KEY);
});

test("one description is enough: three texts to choose from, and nobody fills the details in unasked", async () => {
  test.setTimeout(90_000);
  await page.goto("/generator");
  await page.getByRole("main").getByRole("link", { name: t.title, exact: true }).click();
  await expect(step(page, "offer")).toBeVisible();
  await page.getByLabel(t.offer.label, { exact: true }).fill(OFFER);
  await nextStep(page, "text", t.offer.write);
  adId = new URL(page.url()).pathname.split("/").at(-1) as string;

  await expect(version(1)).toBeChecked({ timeout: 60_000 });
  for (const n of [2, 3]) await expect(version(n)).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByRole("radio")).toHaveCount(3);
  // The rest of the package waits behind one fold.
  const opening = page.getByText("Pani Ewa przestała kosić trawę w maju.");
  await expect(opening).toBeHidden();
  await page.getByText(t.more.title, { exact: true }).click();
  await expect(opening).toBeVisible();
  await expect(page.getByText("Jak duży jest twój ogród?")).toBeVisible();
  expect(value(`select brief->>'offerName' = '' from ad_brief where id = '${adId}';`)).toBe("t");
});

test("a text is corrected in place; the step list leads back to it", async () => {
  await version(1).check();
  await page.getByRole("button", { name: t.text.edit }).click();
  await page.getByLabel(t.text.headline, { exact: true }).fill(EDITED);
  await nextStep(page, "image");
  await expect(step(page, "image")).toBeFocused();
  // The written version stays; the corrected one is a new one.
  expect(value(`select count(*) from ad_copy_version where brief_id = '${adId}';`)).toBe("2");
  await page.getByRole("navigation", { name: t.stepsLabel }).getByRole("link", { name: t.steps.text.short }).click();
  await expect(version(1, EDITED)).toBeChecked();
  await nextStep(page, "image");
});

test("two 4:5 pictures appear and one is chosen; the export has the corrected headline", async () => {
  test.setTimeout(120_000);
  await page.getByText(t.image.options, { exact: true }).click();
  await choose(page, t.image.shape, "portrait");
  await choose(page, t.image.count, "2");
  // Pressed twice, the second time right after the first one's answer: one order.
  for (const time of [1, 2]) {
    const answer = page.waitForResponse("**/api/run/orderPictures");
    await page.getByRole("button", { name: "Generate 2 pictures" }).click();
    expect(await (await answer).json(), `press ${time}`).toMatchObject({ ok: true });
  }
  expect(value(`select count(*) from ad_image where brief_id = '${adId}';`)).toBe("2");
  await expect(page.getByRole("radio")).toHaveCount(2, { timeout: 90_000 });
  await page.getByRole("radio", { name: t.image.generated.replace("{n}", "1"), exact: true }).check();
  const images = value(`select id from ad_image where brief_id = '${adId}' and width < height;`).split("\n");
  expect(images).toHaveLength(2);
  for (const id of images) {
    const response = await page.request.get(`/api/generator/images/${id}`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("image/jpeg");
    expect((await response.body()).subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    await expect(page.locator(`a[download][href="/api/generator/images/${id}"]`)).toBeVisible();
  }
  await page.getByRole("button", { name: t.image.next, exact: true }).click();
  await expect(step(page, "place")).toBeVisible();

  await page.goto(`/generator/${adId}?step=text`);
  await page.getByText(t.more.title, { exact: true }).click();
  const exported = await page.request.get((await page.getByRole("link", { name: t.more.export }).getAttribute("href")) ?? "");
  expect(exported.status()).toBe(200);
  expect(exported.headers()["content-type"]).toContain("text/markdown");
  const markdown = await exported.text();
  expect(markdown).toContain(EDITED);
  expect(markdown).toContain("Jak duży jest twój ogród?");
});

test("the start page keeps the ad with its step and opens it there", async () => {
  await page.goto("/generator");
  const row = page.getByRole("listitem").filter({ has: page.locator(`a[href="/generator/${adId}"]`) });
  await expect(row).toContainText("Step 4 of 5: Budget");
  await row.getByRole("link").click();
  await expect(step(page, "place")).toBeVisible();
});

test("an ad is duplicated as the same offer, and the copy deleted", async () => {
  const name = value(`select name from ad_brief where id = '${adId}';`);
  await page.goto("/generator");
  await page.getByRole("button", { name: t.menu.label.replace("{name}", name), exact: true }).first().click();
  await page.getByRole("menuitem", { name: t.menu.duplicate }).click();
  await expect(step(page, "offer")).toBeVisible();
  await expect(page.getByLabel(t.offer.label, { exact: true })).toHaveValue(OFFER);
  const copy = t.menu.copyOf.replace("{name}", name);
  await page.goto("/generator");
  await page.getByRole("button", { name: t.menu.label.replace("{name}", copy), exact: true }).click();
  await page.getByRole("menuitem", { name: t.menu.delete }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.menu.delete }).click();
  await expect(page.getByRole("link", { name: copy })).toHaveCount(0);
});

test("with the budget at 0 nothing can be generated, and the page says why", async () => {
  await setBudget("0");
  const reason = page.getByText(t.ai.budget.split("{")[0]);
  await page.goto(`/generator/${adId}?step=text`);
  await expect(reason).toBeVisible();
  await expect(page.getByRole("button", { name: t.text.again })).toHaveCount(0);
  await page.goto(`/generator/${adId}?step=image`);
  await expect(reason).toBeVisible();
  await expect(page.getByRole("button", { name: /^Generate/ })).toHaveCount(0);
  await setBudget("20");
});

test("without an AI key the member writes the text", async () => {
  sql("delete from app_setting where name in ('runware', 'ai_text');");
  await page.goto("/generator/new");
  await expect(page.getByText(t.ai.noTexts)).toBeVisible();
  await page.getByLabel(t.offer.label, { exact: true }).fill(OFFER);
  await nextStep(page, "own");
  await page.getByLabel(t.text.primaryText, { exact: true }).fill("Zielony trawnik bez weekendów z kosiarką.");
  await page.getByLabel(t.text.headline, { exact: true }).fill(EDITED);
  await nextStep(page, "image");
  await expect(page.getByText(t.ai.noPictures)).toBeVisible();
});

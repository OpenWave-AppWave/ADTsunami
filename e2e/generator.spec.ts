import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// The ad generator (feature 006) against the fake Runware (compose.dev.yaml, service fake-ads: POST /runware). Every
// textInference answers the same Polish package (e2e/fake-ads/server.mjs, COPY_PACKAGE): 8 hooks, 3 ads, a form with 2
// questions; every image is processing on the first getResponse and an 8×8 JPEG after. The Runware setting is global,
// so the tests run in order, in the shared ads chain before the publish spec that uses the same key.
test.describe.configure({ mode: "serial" });

const GOOD_KEY = "runware-good-key-0001";
const t = en.generator;
const tr = en.integrations.runware;
const HEADLINE = "Ogród bez pracy w 1 dzień";
const EDITED = "Ogród bez pracy w weekend";

let page: Page;
let briefPath: string;

let member: ReturnType<typeof createMember>;
test.beforeAll(async ({ browser }) => {
  sql("delete from app_setting where name = 'runware';");
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.206.0.1" } });
  page = await context.newPage();
  member = createMember("generator");
  await signIn(page, member);
});

const runware = () => page.getByRole("region", { name: tr.title });
const ad = (n: number) => page.getByRole("region", { name: t.ad.title.replace("{n}", String(n)) });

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

test("a brief generates copy: hooks, 3 ads and the form proposal", async () => {
  test.setTimeout(90_000);
  await page.goto("/generator");
  await page.getByRole("main").getByRole("link", { name: t.newBrief }).click();
  await page.getByLabel(t.fields.name, { exact: true }).fill(`Ogrody ${Date.now()}`);
  await page.getByLabel(t.fields.offer, { exact: true }).fill("Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.");
  await page.getByRole("button", { name: t.createBrief }).click();
  await expect(page).toHaveURL(/\/generator\/[0-9a-f-]{36}$/);
  briefPath = new URL(page.url()).pathname;

  await page.getByRole("button", { name: t.generateCopy }).click();
  await expect(page.getByText("Pani Ewa przestała kosić trawę w maju.")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("3 kroki do ogrodu, który dba o siebie sam.")).toBeVisible();
  for (const n of [1, 2, 3]) await expect(ad(n)).toBeVisible();
  await expect(ad(4)).toHaveCount(0);
  await expect(ad(1).getByLabel(t.ad.headline, { exact: true })).toHaveValue(HEADLINE);
  await expect(ad(2).getByLabel(t.ad.headline, { exact: true })).toHaveValue("400 ogrodów bez kosiarki");
  await expect(page.getByText("Jak duży jest twój ogród?")).toBeVisible();
  await expect(page.getByText("Kiedy chcesz zacząć?")).toBeVisible();
});

test("editing a headline saves a new version", async () => {
  await ad(1).getByLabel(t.ad.headline, { exact: true }).fill(EDITED);
  const before = page.url();
  await page.getByRole("button", { name: t.saveVersion }).click();
  // The page switches to the new version once it is stored.
  await expect(page).not.toHaveURL(before);
  await expect(ad(1).getByLabel(t.ad.headline, { exact: true })).toHaveValue(EDITED);
  await page.goto(briefPath);
  await expect(ad(1).getByLabel(t.ad.headline, { exact: true })).toHaveValue(EDITED);
  // Both versions are kept.
  const versions = compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", `select count(*) from ad_copy_version where brief_id = '${briefPath.split("/").at(-1)}';`);
  expect(versions.trim()).toBe("2");
});

test("two 4:5 images appear and download as JPEG; the Markdown export has the edited headline", async () => {
  test.setTimeout(120_000);
  await choose(ad(1), t.images.format, "portrait");
  await expect(ad(1).getByLabel(t.images.format, { exact: true })).toHaveText("4:5");
  await choose(ad(1), t.images.count, "2");
  await expect(ad(1).getByLabel(t.images.count, { exact: true })).toHaveText("2");
  await ad(1).getByRole("button", { name: t.generateImages }).click();
  const downloads = ad(1).getByRole("link", { name: t.images.download });
  await expect(downloads).toHaveCount(2, { timeout: 90_000 });
  for (const link of await downloads.all()) {
    const response = await page.request.get((await link.getAttribute("href")) ?? "");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("image/jpeg");
    expect((await response.body()).subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  }

  const exported = await page.request.get((await page.getByRole("link", { name: t.export }).getAttribute("href")) ?? "");
  expect(exported.status()).toBe(200);
  expect(exported.headers()["content-type"]).toContain("text/markdown");
  const markdown = await exported.text();
  expect(markdown).toContain(EDITED);
  expect(markdown).toContain("Jak duży jest twój ogród?");
});

test("with the budget at 0 the generate buttons are disabled with the reason", async () => {
  await setBudget("0");
  await page.goto(briefPath);
  // The reason up to its reset date.
  await expect(page.getByText(t.budgetReached.split("{")[0]).first()).toBeVisible();
  await expect(page.getByRole("button", { name: t.generateCopy })).toBeDisabled();
  await expect(ad(1).getByRole("button", { name: t.generateImages })).toBeDisabled();
  await setBudget("20");
});

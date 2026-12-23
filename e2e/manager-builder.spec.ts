import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, createMember, expect, posted, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// The AI manager's phase B (feature 019) against the fake AI (OpenRouter), the fake Runware and the fake Meta
// (e2e/fake-ads/server.mjs): the offer is saved and audited (the fake's scorecard), handed to the generator; the
// builder works the budget back from the goal, shows three distinct concepts, gets an image for each from the
// generator and publishes them through 015 as one paused campaign with one ad set and one ad per concept.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SHOTS = "e2e/results/screenshots";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";
const OPENROUTER_KEY = "sk-or-v1-fake-good-key-0001";
const WEBSITE = "https://ogrody.example/oferta";
const PRIVACY = "https://ogrody.example/prywatnosc";
const t = en.manager;
const tp = en.publish;
const tg = en.generator;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
const HEADLINES = ["Ogród bez pracy w 1 dzień", "400 ogrodów bez kosiarki", "Nawadnianie, które myśli samo"];

let page: Page;

let member: ReturnType<typeof createMember>;
test.beforeAll(async ({ browser }) => {
  sql(
    "delete from manager_build; delete from manager_offer_audit; delete from manager_offer; delete from ad_publish; delete from manager_recommendation; delete from manager_run; delete from manager_test; delete from manager_autopilot; delete from ad_account_goal; " +
      "delete from ad_score; delete from ad_window; delete from ad_day; delete from campaign_day; delete from ad; delete from adset; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; " +
      "delete from app_setting where name in ('zernio', 'zernio_webhook', 'ai_text', 'publish_pages');",
  );
  await fake("/__reset", {});
  await fake("/__scenario", { scenario: "ok" });
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.220.0.1" } });
  page = await context.newPage();
  member = createMember("builder");
  await signIn(page, member);
});

async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

async function shots(name: string) {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}`).toBe(true);
    await page.screenshot({ path: `${SHOTS}/019-manager-${name}-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

const dialog = () => page.getByRole("alertdialog");

test("set up: the native connection, Sklep Online tracked with goals, OpenRouter as the AI, Runware for images", async () => {
  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill(APP_SECRET);
  await meta.getByLabel("Access token", { exact: true }).fill(GOOD_TOKEN);
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(meta.getByText(en.integrations.meta.changes.ok)).toBeVisible();
  const openRouter = page.getByRole("region", { name: en.integrations.openrouter.title });
  if (!(await openRouter.getByText(/••••0001/).isVisible())) {
    await openRouter.getByLabel(en.integrations.openrouter.fields.key, { exact: true }).fill(OPENROUTER_KEY);
    await openRouter.getByLabel("Your ADTsunami password").fill(member.password);
    await openRouter.getByRole("button", { name: en.integrations.openrouter.save }).click();
    await expect(toasts(page).getByText(en.integrations.openrouter.saved)).toBeVisible();
  }
  const runware = page.getByRole("region", { name: en.integrations.runware.title });
  if (!(await runware.getByText(/••••0001/).isVisible())) {
    await runware.getByLabel(en.integrations.runware.fields.key, { exact: true }).fill("runware-good-key-0001");
    await runware.getByLabel("Your ADTsunami password").fill(member.password);
    await runware.getByRole("button", { name: en.integrations.runware.save }).click();
    await expect(toasts(page).getByText(en.integrations.runware.saved)).toBeVisible();
  }
  await runware.getByLabel(en.integrations.runware.fields.budget).fill("20");
  await runware.getByRole("button", { name: en.integrations.runware.saveBudget }).click();
  await expect(runware.getByText(en.integrations.runware.budgetSaved)).toBeVisible();

  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  sql(
    "insert into ad_account_goal (ad_account_id, target_cpl, monthly_lead_goal, daily_spend_cap) values ('1001', 20, 150, 90); " +
      `insert into app_setting (name, value) values ('ai_text', '{"provider":"openrouter","model":"google/gemini-3.8-flash"}') on conflict (name) do update set value = excluded.value;`,
  );
});

test("Offer: saved per account, evaluated by the AI into a scorecard, handed to the generator", async () => {
  await page.goto("/manager?tab=offer&account=1001");
  await expect(page.getByRole("heading", { name: "Offer: Sklep Online" })).toBeVisible();
  await expect(page.getByRole("region", { name: t.offer.audit.title }).getByText(t.offer.audit.needsSave)).toBeVisible();
  const form = page.getByRole("form", { name: t.offer.formLabel });
  await form.getByLabel(tg.fields.offer, { exact: true }).fill("Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.");
  await form.getByLabel(tg.fields.offerName, { exact: true }).fill("Ogród bez pracy");
  await form.getByLabel(tg.fields.guarantee, { exact: true }).fill("Zielony trawnik w 30 dni albo zwrot pieniędzy.");
  await form.getByLabel(t.offer.fields.price, { exact: true }).fill("1900 zł");
  await form.getByRole("button", { name: t.offer.save }).click();
  await expect(form.getByText(t.offer.saved)).toBeVisible();
  expect(value("select offer->>'price' || ' ' || coalesce(ad_account_id, '-') from manager_offer order by created_at desc limit 1;")).toBe("1900 zł 1001");

  await page.getByRole("button", { name: t.offer.audit.run }).click();
  const card = page.getByRole("list", { name: t.offer.audit.scorecard });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByRole("listitem").filter({ hasText: t.offer.audit.keys.guarantee })).toContainText("4/10");
  await expect(card.getByRole("listitem").filter({ hasText: t.offer.audit.keys.effort })).toContainText("9/10");
  await expect(card).toContainText("Daj gwarancję zwrotu pieniędzy, jeśli trawnik nie będzie zielony po 30 dniach.");
  await expect(page.getByText("Ogród bez pracy w 1 dzień dla zapracowanych właścicieli domów")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Koniec z podlewaniem o 6 rano!" })).toBeVisible();
  // The AI read the offer through OpenRouter (zero data retention) and the call is metered as an audit.
  const chat = (await fake("/__log")).filter((r: { path: string }) => r.path === "/openrouter/api/v1/chat/completions").at(-1);
  expect(chat.body).toMatchObject({ model: "google/gemini-3.8-flash", response_format: { type: "json_object" }, provider: { zdr: true } });
  expect(value("select provider || ' ' || kind from generation_cost order by created_at desc limit 1;")).toBe("openrouter audit");
  expect(value("select type || ' ' || detail from account_event where type in ('offer_saved', 'offer_audited') order by created_at desc limit 2;").split("\n")).toEqual([
    "offer_audited 1001 · openrouter google/gemini-3.8-flash",
    "offer_saved Sklep Online · Ogród bez pracy",
  ]);
  await audit();
  await shots("offer");

  await page.getByRole("link", { name: t.offer.useInGenerator }).click();
  await expect(page).toHaveURL(/\/generator\/new\?offer=[0-9a-f-]{36}$/);
  await expect(page.getByLabel(tg.fields.name, { exact: true })).toHaveValue("Ogród bez pracy");
  await expect(page.getByLabel(tg.fields.guarantee, { exact: true })).toHaveValue("Zielony trawnik w 30 dni albo zwrot pieniędzy.");
  await expect(page.getByLabel(tg.fields.offer, { exact: true })).toHaveValue("Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.\n\nCena: 1900 zł");
});

test("Builder: the budget from the goal, three distinct concepts, an image each, one paused campaign through 015", async () => {
  test.setTimeout(300_000);
  await page.goto("/manager?tab=builder&account=1001");
  const form = page.getByRole("form", { name: t.builder.new.title });
  await expect(form.getByLabel(t.builder.new.leads)).toHaveValue("150");
  await expect(form.getByLabel("Target CPL (PLN)")).toHaveValue("20");
  await expect(form.getByLabel(t.builder.new.offer)).toContainText("Account offer: Ogród bez pracy");
  // 150 × 20 × 1.2 / days in the month, capped by the daily cap of PLN 90.
  await expect
    .poll(async () => plain(await form.getByRole("status").first().innerText()).replace(/\s+/g, " "))
    .toMatch(/^Daily budget: PLN 90\.00 150 leads × PLN 20\.00 × 1\.2 ÷ (28|29|30|31) days = PLN (117|120|125|129)\.00 a day \(rounded up\) Capped by the account.s daily spend cap: PLN 90\.00\.$/);
  await expect(page.getByRole("heading", { name: t.builder.drafts.empty.title })).toBeVisible();
  await audit();
  await form.getByRole("button", { name: t.builder.new.submit }).click();
  await expect(page).toHaveURL(/tab=builder&build=[0-9a-f-]{36}$/, { timeout: 30_000 });
  expect(value("select provider || ' ' || kind from generation_cost order by created_at desc limit 1;")).toBe("openrouter builder");

  const concepts = page.getByRole("article");
  await expect(concepts).toHaveCount(3);
  for (const [i, headline] of HEADLINES.entries()) await expect(concepts.nth(i).getByRole("heading", { name: `Concept ${i + 1}: ${headline}` })).toBeVisible();
  await expect(concepts.nth(0)).toContainText("Callout: Question");
  await expect(concepts.nth(1)).toContainText("Angle: Kto: sąsiedzi z zadbanymi ogrodami");
  await expect(concepts.nth(2)).toContainText("Callout: Exclamation");
  await expect.poll(async () => plain(await page.getByRole("region", { name: "Campaign draft: Sklep Online" }).innerText())).toContain("For each of the 3 ad sets (one per concept): PLN 30.00 a day.");

  // An edit is saved as a new generator version before the images.
  await concepts.nth(2).getByLabel(tp.fields.description).fill("Montaż w jeden dzień");
  await expect(concepts.nth(0).getByRole("button", { name: tg.generateImages })).toBeDisabled();
  await page.getByRole("button", { name: t.builder.concepts.save }).click();
  await expect(page.getByText(t.builder.concepts.saved).first()).toBeVisible();
  // All at once: the worker finishes images once a minute.
  for (let i = 0; i < 3; i++) await concepts.nth(i).getByRole("button", { name: tg.generateImages }).click();
  for (let i = 0; i < 3; i++) {
    await expect(concepts.nth(i).getByRole("link", { name: tg.images.download })).toHaveCount(1, { timeout: 90_000 });
  }
  for (let i = 0; i < 3; i++) {
    await expect(concepts.nth(i).getByRole("radio", { name: tp.fields.imageOption.replace("{n}", "1") })).toBeChecked();
  }

  const publish = page.getByRole("region", { name: t.builder.publish.title });
  await expect(posted(publish, "build-page")).toHaveValue("5001");
  await publish.getByLabel(tp.fields.website).fill(WEBSITE);
  await publish.getByLabel(tp.fields.privacy).fill(PRIVACY);
  await expect(concepts.nth(2).getByLabel(tp.fields.description)).toHaveValue("Montaż w jeden dzień");
  // Every concept's compliance note must be ticked first.
  await publish.getByRole("button", { name: t.builder.publish.create }).click();
  await expect(publish.getByRole("alert")).toHaveText(tp.ticks);
  for (let i = 0; i < 3; i++) await concepts.nth(i).getByRole("checkbox", { name: /Gwarancja wymaga jasnych warunków/ }).check();
  await audit();
  await shots("builder");
  expect(adWrites(await fake("/__log"))).toEqual([]);
  await publish.getByRole("button", { name: t.builder.publish.create }).click();
  await expect(dialog().getByRole("heading", { name: "Create a campaign with 3 ads in Sklep Online?" })).toBeVisible();
  await expect.poll(async () => plain(await dialog().innerText())).toMatch(/3 × PLN 30\.00 a day from [A-Z][a-z]{2} \d{1,2}, \d{4}, PL, age 18–65/);
  await dialog().evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await audit();
  await dialog().getByRole("button", { name: tp.confirm.submit }).click();
  // The toast and its screen reader announcement both carry the text.
  await expect(page.getByText("Created 3 ads, all paused.").first()).toBeVisible({ timeout: 60_000 });

  // One campaign, then per concept an ad set, a creative and an ad; one new form, reused by concepts 2 and 3.
  const writes = adWrites(await fake("/__log"));
  expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
    "POST /meta/act_1001/adimages",
    "POST /meta/5001/leadgen_forms",
    "POST /meta/act_1001/campaigns",
    "POST /meta/act_1001/adsets",
    "POST /meta/act_1001/adcreatives",
    "POST /meta/act_1001/ads",
    ...Array.from({ length: 2 }, () => ["POST /meta/act_1001/adimages", "POST /meta/act_1001/adsets", "POST /meta/act_1001/adcreatives", "POST /meta/act_1001/ads"]).flat(),
  ]);
  const bodies = writes.map((w) => w.body as Record<string, string>);
  const campaignId = value("select progress->'campaign'->>'id' from ad_publish order by created_at limit 1;");
  expect(bodies[2]).toMatchObject({ status: "PAUSED", objective: "OUTCOME_LEADS" });
  for (const n of [3, 7, 11]) expect(bodies[n]).toMatchObject({ campaign_id: campaignId, daily_budget: "3000", status: "PAUSED" });
  for (const n of [5, 9, 13]) expect(bodies[n]).toMatchObject({ status: "PAUSED" });
  expect(value("select string_agg(state, ' ' order by created_at) from ad_publish;")).toBe("created created created");
  expect(value("select jsonb_array_length(publish_ids) from manager_build;")).toBe("3");
  expect(value("select count(*) from account_event where type = 'build_published' and created_at > now() - interval '5 minutes';")).toBe("1");

  const published = page.getByRole("region", { name: t.builder.published.title });
  await expect(published.getByRole("link")).toHaveText(["Ogród bez pracy w 1 dzień", "400 ogrodów bez kosiarki", "Nawadnianie, które myśli samo"]);
  await expect(published.getByText(t.builder.published.states.created)).toHaveCount(3);
  await page.goto("/manager?tab=builder&account=1001");
  await expect(page.getByRole("link", { name: "Sklep Online: 3 concepts" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Sklep Online: 3 concepts" }) })).toContainText(t.builder.drafts.published);
});

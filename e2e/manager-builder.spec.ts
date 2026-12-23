import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, createMember, expect, nextStep, signIn, step, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// The AI manager's phase B (feature 019) against the fake AI (OpenRouter), the fake Runware and the fake Meta
// (e2e/fake-ads/server.mjs): the offer is saved and audited (the fake's scorecard), then becomes a new ad (feature 024),
// whose budget is worked back from the goal; a second ad from the same texts joins its campaign and its form.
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
const n = en.newAd;
const tg = en.generator;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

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
  // The suggested budget leaves room for running lead campaigns: once synced, the account's own one is off, so that the
  // numbers below do not depend on when the worker got to it.
  await expect
    .poll(() => {
      compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync");
      return value("select last_synced_at is not null and sync_requested_at is null from ad_account where id = '1001';").split("\n")[0];
    })
    .toBe("t");
  sql("update campaign set status = 'paused', status_at = now() at time zone 'UTC' + interval '1 day' where id = '9001';");
});

test("Offer: saved per account, evaluated by the AI into a scorecard, made into a new ad", async () => {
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

  await page.getByRole("link", { name: t.offer.makeAd }).click();
  await expect(page).toHaveURL(/\/generator\/new\?offer=[0-9a-f-]{36}$/);
  await expect(page.getByLabel(n.offer.label, { exact: true })).toHaveValue("Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.\n\nCena: 1900 zł");
  await page.getByText(n.offer.details.title, { exact: true }).click();
  await expect(page.getByLabel(tg.fields.guarantee, { exact: true })).toHaveValue("Zielony trawnik w 30 dni albo zwrot pieniędzy.");
});

test("the former builder's address leads to a new ad with the account's offer, and a draft's to its ad", async () => {
  await page.goto("/manager?tab=builder&account=1001");
  await expect(page).toHaveURL(/\/generator\/new\?account=1001&offer=[0-9a-f-]{36}$/);
  const briefId = value(`insert into ad_brief (name, brief) values ('Szkic kreatora', '{"offer":"Nawadnianie","language":"pl"}') returning id;`).split("\n")[0];
  const buildId = value(`insert into manager_build (ad_account_id, inputs) values ('1001', '{"briefId":"${briefId}"}') returning id;`).split("\n")[0];
  await page.goto(`/manager?tab=builder&build=${buildId}`);
  await expect(page).toHaveURL(new RegExp(`/generator/${briefId}$`));
  await expect(step(page, "text")).toBeVisible();
  sql(`delete from manager_build where id = '${buildId}'; delete from ad_brief where id = '${briefId}';`);
});

test("a new ad from the offer: the budget from the goal, then a second ad in the same campaign, all paused", async () => {
  test.setTimeout(300_000);
  /** A picture for the picked text, then on to the fourth step. */
  const drawn = async (name: string) => {
    await page.getByRole("button", { name: "Generate a picture" }).click();
    await expect(page.getByRole("radio", { name })).toBeChecked({ timeout: 90_000 });
    await nextStep(page, "place");
  };
  const create = async () => {
    await page.getByRole("form", { name: n.check.form }).getByRole("checkbox", { name: /Gwarancja wymaga jasnych warunków/ }).check();
    await page.getByRole("button", { name: n.check.create }).click();
    await expect(page).toHaveURL(/\/generator\/publish\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    await expect(page.getByText(en.publish.result.states.created, { exact: true })).toBeVisible();
  };

  await page.goto("/manager?tab=builder&account=1001");
  await nextStep(page, "text", n.offer.write);
  await expect(page.getByRole("radio").first()).toBeChecked({ timeout: 60_000 });
  await nextStep(page, "image");
  await drawn(n.image.generated.replace("{n}", "1"));

  // 150 leads × PLN 20 × 1.2 a month is over the account's daily cap of PLN 90.
  await expect(page.getByLabel(n.place.budget.replace("{currency}", "PLN"))).toHaveValue("90");
  await expect
    .poll(async () => plain(await page.getByRole("form", { name: n.place.label }).innerText()))
    .toContain("Suggested: PLN 90. That is what 150 leads a month take at about PLN 20 each. Not more than the account's daily cap.");
  await page.getByRole("button", { name: new RegExp(`^${n.change}\\W+${n.place.form.title}$`) }).click();
  await page.getByLabel(n.place.form.privacy).fill(PRIVACY);
  await page.getByText(n.place.more.title, { exact: true }).click();
  await page.getByLabel(n.place.more.website).fill(WEBSITE);
  await audit();
  await shots("place");
  await nextStep(page, "check");
  expect(adWrites(await fake("/__log"))).toEqual([]);
  await create();

  // The second version of the texts, in the campaign and with the form that exist now.
  await page.getByRole("link", { name: en.publish.result.again }).click();
  await expect(step(page, "text")).toBeVisible();
  await page.getByRole("radio", { name: /400 ogrodów bez kosiarki$/ }).check();
  await nextStep(page, "image");
  await drawn(n.image.generated.replace("{n}", "2"));
  // It adds to the campaign, so the member says how much; what the campaign has stands beside the field.
  const budget = page.getByLabel(n.place.budget.replace("{currency}", "PLN"));
  await expect(budget).toHaveValue("");
  await expect.poll(async () => plain(await page.getByRole("form", { name: n.place.label }).innerText())).toContain(`${n.place.why.joins} The campaign already has PLN 90 a day.`);
  await budget.fill("30");
  await nextStep(page, "check");
  await create();

  const writes = adWrites(await fake("/__log"));
  expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
    "POST /meta/act_1001/adimages",
    "POST /meta/5001/leadgen_forms",
    "POST /meta/act_1001/campaigns",
    "POST /meta/act_1001/adsets",
    "POST /meta/act_1001/adcreatives",
    "POST /meta/act_1001/ads",
    "POST /meta/act_1001/adimages",
    "POST /meta/act_1001/adsets",
    "POST /meta/act_1001/adcreatives",
    "POST /meta/act_1001/ads",
  ]);
  const bodies = writes.map((w) => w.body as Record<string, string>);
  const campaignId = value("select progress->'campaign'->>'id' from ad_publish order by created_at limit 1;");
  expect(bodies[2]).toMatchObject({ status: "PAUSED", objective: "OUTCOME_LEADS" });
  for (const [i, daily] of [[3, "9000"], [7, "3000"]] as const) expect(bodies[i]).toMatchObject({ campaign_id: campaignId, daily_budget: daily, status: "PAUSED" });
  for (const i of [5, 9]) expect(bodies[i]).toMatchObject({ status: "PAUSED" });
  expect(value("select string_agg(state, ' ' order by created_at) from ad_publish;")).toBe("created created");
});

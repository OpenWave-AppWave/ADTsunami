import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, choose, createMember, expect, newUserPage, openFields, signIn, test, toasts } from "./fixtures";
import { compose, knowLeads, sql } from "./mail";
import { FAKE } from "./stack";

// The AI campaign manager (feature 019) against the fake Meta and the fake AI (e2e/fake-ads/server.mjs, scenario
// `manager`: one more lead campaign of Sklep Online with two ads that spent without leads, new ids every run). Target
// CPL, the plan with its numbers and the AI's texts, a pause applied through the 014 dialog, a dismissal, autopilot
// held by the team's switch and then cutting the budget as "Autopilot" in Change history, a test with a winner.
test.describe.configure({ mode: "serial" });

const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SHOTS = "e2e/results/screenshots";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";
const OPENROUTER_KEY = "sk-or-v1-fake-good-key-0001";
const t = en.manager;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
// A control names its object for screen readers ("Apply", then the name).
const control = (action: string, name: string) => new RegExp(`^${action}\\W+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

let page: Page;
let campaignId: string;
let adA: string;
let adB: string;

let member: ReturnType<typeof createMember>;
test.beforeAll(async ({ browser }) => {
  sql(
    "delete from manager_recommendation; delete from manager_run; delete from manager_test; delete from manager_autopilot; delete from ad_account_goal; " +
      "delete from ad_score; delete from ad_window; delete from ad_day; delete from campaign_day; delete from adset; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; " +
      "delete from app_setting where name in ('zernio', 'zernio_webhook', 'ai_text', 'manager_rules', 'manager_autopilot_global', 'change_notifications');",
  );
  await fake("/__reset", {});
  const scenario = await fake("/__scenario", { scenario: "manager" });
  campaignId = scenario.campaignId;
  [adA, adB] = scenario.adIds;
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.219.0.1" } });
  page = await context.newPage();
  member = createMember("manager");
  await signIn(page, member);
});

test.afterAll(async () => {
  await fake("/__scenario", { scenario: "ok" });
});

async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

async function shots(name: string) {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    await page.screenshot({ path: `${SHOTS}/019-manager-${name}-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

const plan = () => page.getByRole("region", { name: /proposals? for \d+ account/ });
const card = (title: string) => plan().getByRole("article", { name: title });
const pauseCard = (name: string) => card(t.kinds.pause_ad.card.replace("{name}", name));
// The one goal form of the accounts without a target.
const goals = () => page.getByRole("region", { name: t.setTarget.title });
const targetForm = () => goals().getByRole("form", { name: t.setTarget.label.replace("{name}", "Sklep Online") });
const dialog = () => page.getByRole("alertdialog");

test("set up: the native connection, Sklep Online tracked and synced, OpenRouter as the AI", async () => {
  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill(APP_SECRET);
  await meta.getByLabel("Access token", { exact: true }).fill(GOOD_TOKEN);
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(meta.getByText(en.integrations.meta.changes.ok)).toBeVisible();
  const openRouter = page.getByRole("region", { name: en.integrations.openrouter.title });
  await openFields(openRouter);
  await openRouter.getByLabel(en.integrations.openrouter.fields.key, { exact: true }).fill(OPENROUTER_KEY);
  await openRouter.getByLabel("Your ADTsunami password").fill(member.password);
  await openRouter.getByRole("button", { name: en.integrations.openrouter.save }).click();
  await expect(toasts(page).getByText(en.integrations.openrouter.saved)).toBeVisible();
  await expect(openRouter.getByLabel(en.integrations.openrouter.fields.budget)).toHaveValue("10");

  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await expect
    .poll(() => {
      compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync");
      return value(`select count(*) from ad_day where ad_id in ('${adA}', '${adB}');`);
    })
    .toBe("6");
  // The creatives worker reads ad statuses in its own time; the fake's are active.
  sql(`update ad set status = 'active' where id in ('${adA}', '${adB}');`);
  knowLeads();
});

test("the plan asks for a target CPL first; goals take Hormozi's formula; the AI model is chosen @screen:manager", async () => {
  await page.goto("/");
  await page.getByRole("navigation", { name: en.nav.label }).getByRole("link", { name: en.nav.manager }).click();
  await expect(page.getByRole("heading", { name: t.title, level: 1 })).toBeVisible();
  await expect(goals()).toBeVisible();
  await audit();
  // The target is set right in the plan; the account's other goal settings stay as they were.
  const target = targetForm();
  await target.getByLabel("Target CPL (PLN)").fill("25");
  await target.getByRole("button", { name: t.setTarget.save }).click();
  await expect(targetForm()).toHaveCount(0);
  await page.goto("/manager?tab=settings");

  const goal = page.getByRole("form", { name: t.settings.goal.title }).first();
  await expect(goal.getByLabel("Target CPL (PLN)")).toHaveValue("25");
  await goal.getByLabel("Gross profit per customer in 30 days (PLN)").fill("400");
  await goal.getByLabel("Lead → customer rate (%)").fill("10");
  await expect.poll(async () => plain(await goal.innerText())).toContain("Max cost per customer PLN 200.00 (30-day profit ≥ 2 × CAC), so max CPL PLN 20.00.");
  await goal.getByRole("button", { name: t.settings.goal.hormozi.use }).click();
  await expect(goal.getByLabel("Target CPL (PLN)")).toHaveValue("20");
  await goal.getByLabel("Daily spend cap (PLN)").fill("500");
  await goal.getByLabel("Weekly spend cap (PLN)").fill("5000");
  await goal.getByRole("button", { name: t.settings.goal.save }).click();
  await expect(goal.getByText(t.settings.goal.saved)).toBeVisible();

  const ai = page.getByRole("region", { name: t.settings.ai.title });
  await ai.getByLabel("OpenRouter").check();
  await expect(ai.getByLabel(t.settings.ai.model)).toHaveValue("google/gemini-3.8-flash");
  await ai.getByRole("button", { name: t.settings.ai.save }).click();
  await expect(ai.getByText(t.settings.ai.saved)).toBeVisible();
  expect(value("select value from app_setting where name = 'ai_text';")).toBe('{"provider":"openrouter","model":"google/gemini-3.8-flash"}');
  expect(Number(value("select count(*) from account_event where type in ('goal_set', 'ai_text_set') and created_at > now() - interval '5 minutes';"))).toBeGreaterThanOrEqual(2);
  await audit();
  await shots("settings");
});

test("recomputing shows the recommendations with their numbers and the AI's texts", async () => {
  await page.goto("/manager?account=1001");
  await page.getByRole("button", { name: t.recompute, exact: true }).click();
  await expect(page.getByText(/^Plan recomputed: \d+ proposals?\. The AI wrote the explanations\.$/)).toBeVisible();

  const pauseA = pauseCard("Test - haczyk A");
  await expect.poll(async () => plain(await pauseA.innerText())).toContain("PLN 120.00");
  await expect(pauseA).toContainText("Wyjaśnienie AI (pause_ad).");
  await expect(pauseCard("Test - haczyk B")).toContainText("PLN 60.00");
  // The two pauses leave nothing of the campaign's spend to cut: one saving stands in the plan once.
  await expect(card("Cut the budget of campaign “Leady testowe” to PLN 80 a day")).toHaveCount(0);
  await expect(plan()).toContainText("Fokus od AI: najpierw zatrzymaj to, co traci pieniądze.");
  // The AI read numbers and object names only, through OpenRouter with zero data retention.
  const chat = (await fake("/__log")).filter((r: { path: string }) => r.path === "/openrouter/api/v1/chat/completions").at(-1);
  expect(chat.body).toMatchObject({ model: "google/gemini-3.8-flash", response_format: { type: "json_object" }, provider: { zdr: true } });
  expect(value("select provider || ' ' || kind from generation_cost order by created_at desc limit 1;")).toBe("openrouter manager");
  await audit();
  await shots("plan");
});

test("Apply pauses through the live preview dialog; Dismiss takes a reason; both move to Done today", async () => {
  const pauseA = pauseCard("Test - haczyk A");
  await pauseA.getByRole("button", { name: control(t.apply, "Test - haczyk A") }).click();
  await expect(dialog().getByRole("heading", { name: "Pause “Test - haczyk A”?" })).toBeVisible();
  await expect(dialog()).toContainText(`${en.changes.dialog.now}${en.changes.values.active}`);
  expect(adWrites(await fake("/__log"))).toEqual([]);
  await dialog().getByRole("button", { name: "Pause ad" }).click();
  await expect(page.getByText("Paused: Test - haczyk A.", { exact: true })).toBeVisible();
  expect(adWrites(await fake("/__log")).map((w) => [w.path, w.body?.status])).toEqual([[`/meta/${adA}`, "PAUSED"]]);
  expect(value(`select r.status || ' ' || c.actor from manager_recommendation r join ad_change c on c.id = r.ad_change_id where r.object_id = '${adA}';`)).toBe("applied member");

  const pauseB = pauseCard("Test - haczyk B");
  await pauseB.getByRole("button", { name: control(t.dismiss, t.kinds.pause_ad.card.replace("{name}", "Test - haczyk B")) }).click();
  await expect(dialog()).toContainText(t.dismissHolds.replace("{days}", "7"));
  await dialog().getByLabel(t.dismissReason).fill("Czekamy na formularz");
  await dialog().getByRole("button", { name: t.dismiss }).click();
  await expect(pauseB).toBeHidden();
  await expect(plan().getByText("Done today (2)")).toBeVisible();
  await plan().getByText("Done today (2)").click();
  await expect(plan()).toContainText("Czekamy na formularz");
});

test("autopilot: turned on with its caps, held by the team's switch, then cuts the budget as Autopilot", async () => {
  // A cut waits 3 quiet days after a change of the campaign's ads: the pause of the test before is made older (the history is append-only, so past its trigger).
  sql(`set session_replication_role = replica; update ad_change set applied_at = applied_at - interval '4 days' where object_id = '${adA}'; set session_replication_role = origin;`);
  knowLeads();
  await page.goto("/manager?tab=settings&account=1001");
  const pilot = page.getByRole("form", { name: t.settings.autopilot.title });
  await pilot.getByLabel(t.kinds.pause_ad.title).uncheck();
  await pilot.getByLabel(t.kinds.cut_budget.title).check();
  await pilot.getByRole("switch", { name: t.settings.autopilot.title }).check();
  await expect(dialog()).toContainText("Budget step at most 20%");
  await expect.poll(async () => plain(await dialog().innerText())).toContain("Target CPL PLN 20.00, daily cap PLN 500.00, weekly cap PLN 5,000.00");
  await dialog().getByRole("button", { name: t.settings.autopilot.confirm }).click();
  await expect(pilot.getByText(t.settings.autopilot.stateOn)).toBeVisible();

  const team = page.getByRole("region", { name: t.settings.team.title });
  const allowed = () => value("select value::json->>'enabled' from app_setting where name = 'manager_autopilot_global';");
  const stop = team.getByRole("button", { name: t.settings.team.stopAll });
  // Pressed twice at the same place, the second time once the page shows it: it stays stopped, and nothing is asked.
  const other = await page.context().newPage();
  await other.goto("/manager?tab=settings");
  await stop.scrollIntoViewIfNeeded();
  const at = (await stop.boundingBox())!;
  const press = () => page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await press();
  await expect(team.getByText(t.settings.team.off)).toBeVisible();
  await expect(team).toContainText(`Stopped by ${value("select name from \"user\" where id = (select updated_by_id from app_setting where name = 'manager_autopilot_global');")}`);
  await press();
  await expect(dialog()).toHaveCount(0);
  expect(allowed()).toBe("false");
  await expect(pilot.getByText(t.settings.autopilot.stateHeld)).toBeVisible();
  compose("exec", "-T", "web", "node", "cli.mjs", "manager-run", "--account", "1001");
  expect(adWrites(await fake("/__log"))).toHaveLength(1);
  await page.goto("/manager?account=1001");
  await expect(plan()).toContainText(t.autopilot.teamOff);

  await page.goto("/manager?tab=settings&account=1001");
  const allow = team.getByRole("button", { name: t.settings.team.allow });
  const confirm = dialog().getByRole("button", { name: t.settings.team.allow });
  // Two tabs: while one asks about allowing, the other stops it once more.
  await allow.click();
  await expect(dialog()).toContainText(t.settings.team.allowBody);
  await expect
    .poll(async () => plain(await dialog().innerText()))
    .toContain(`Sklep Online: ${t.kinds.cut_budget.title}. Budget step at most 20%, at most 5 changes a day, the same object at most once every 3 days. Target CPL: PLN 20.00, daily cap: PLN 500.00, weekly cap: PLN 5,000.00.`);
  await expect(dialog().getByRole("button", { name: en.common.cancel, exact: true })).toBeFocused();
  const before = value("select updated_at from app_setting where name = 'manager_autopilot_global';");
  await other.getByRole("button", { name: t.settings.team.stopAll }).click();
  await expect.poll(() => value("select updated_at from app_setting where name = 'manager_autopilot_global';")).not.toBe(before);
  await other.close();
  await confirm.click();
  await expect(team.getByRole("alert")).toHaveText(t.errors.autopilot_changed);
  expect(allowed()).toBe("false");
  await allow.click();
  await confirm.click();
  await expect(team.getByText(t.settings.team.on)).toBeVisible();
  // By keyboard: Enter twice stops once more, and the focus is where the state is said.
  await stop.focus();
  await page.keyboard.press("Enter");
  await expect(team.getByText(t.settings.team.off)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog()).toHaveCount(0);
  expect(allowed()).toBe("false");
  await allow.click();
  await confirm.click();
  await expect(team.getByText(t.settings.team.on)).toBeVisible();
  compose("exec", "-T", "web", "node", "cli.mjs", "manager-run", "--account", "1001");
  expect(adWrites(await fake("/__log")).map((w) => [w.path, w.body?.daily_budget])).toEqual([
    [`/meta/${adA}`, undefined],
    [`/meta/${campaignId}`, "8000"],
  ]);
  expect(value(`select actor || ' ' || coalesce(requested_by, '-') || ' ' || state from ad_change where object_id = '${campaignId}';`)).toBe("autopilot - applied");

  await page.goto("/changes");
  // Newest first: earlier runs left their own rows (the history is append-only).
  const row = page.getByRole("table").getByRole("row", { name: /Leady testowe/ }).first();
  await expect(row).toContainText("Autopilot");
  await expect.poll(async () => plain(await row.innerText())).toContain("Daily budget: PLN 100.00 → PLN 80.00");
  expect(Number(value(`select count(*) from notification n join ad_change c on c.id::text = n.subject_id where c.object_id = '${campaignId}' and n.kind = 'ad_change';`))).toBeGreaterThanOrEqual(1);
});

test("a member whose access was taken stops and allows nothing any more", async ({ browser }) => {
  const gone = createMember("managergone");
  const theirs = await newUserPage(browser);
  await signIn(theirs, gone);
  await theirs.goto("/manager?tab=settings");
  sql(`update "user" set deactivated_at = now() where email = '${gone.email}';`);
  const since = value("select updated_at from app_setting where name = 'manager_autopilot_global';");
  await theirs.getByRole("button", { name: t.settings.team.stopAll }).click();
  await expect(theirs).toHaveURL(/\/sign-in/);
  expect(value("select updated_at from app_setting where name = 'manager_autopilot_global';")).toBe(since);
  await theirs.context().close();
});

test("a test of two ads: started, compared live, and decided", async () => {
  await page.goto("/manager?tab=tests&account=1001");
  const tests = page.getByRole("region", { name: "Tests: Sklep Online" });
  await tests.getByText(t.tests.new, { exact: true }).click();
  await choose(tests, t.tests.fields.variable, "hook");
  await expect(tests.getByLabel(t.tests.fields.variable, { exact: true })).toHaveText(t.tests.variables.hook);
  // The ad pickers are searchable lists (Combobox): open, pick the ad by its name, the trigger shows it.
  for (const [label, name] of [
    [t.tests.fields.adA, "Test - haczyk A"],
    [t.tests.fields.adB, "Test - haczyk B"],
  ] as const) {
    await tests.getByLabel(label, { exact: true }).click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(tests.getByLabel(label, { exact: true })).toHaveText(name);
  }
  await tests.getByLabel(t.tests.fields.hypothesis).fill("Pytanie w haczyku obniży CPL o 20%.");
  await tests.getByRole("button", { name: t.tests.start }).click();
  await expect(tests.getByText(t.tests.created)).toBeVisible();
  const running = tests.getByRole("listitem").filter({ hasText: "Pytanie w haczyku" });
  await expect(running).toContainText(t.tests.statuses.running);
  await expect(running.getByRole("table")).toContainText("A: Test - haczyk A");
  await audit();
  await shots("tests");
  await running.getByRole("button", { name: control(t.tests.winA, "Test - haczyk A") }).click();
  await expect(page.getByText(t.tests.decided.won_a, { exact: true })).toBeVisible();
  await expect(running).toContainText(t.tests.statuses.won_a);
});

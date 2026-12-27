import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { accountSynced, adWrites, createMember, expect, type FakeRequest, type Member, newUserPage, openFields, saveKey, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";
import { FAKE } from "./stack";

// The chat about a campaign (feature 033) against the fake Runware, which streams Claude's answer at the pace set with POST
// /fake/ai (`claude` in e2e/fake-ads/server.mjs): it suggests to pause a running ad and to change the campaign's budget, and
// holds an address and a tag. Zimowa wyprzedaż (9001) of Sklep Online is tracked natively. It resets the fake and the ads tables.
test.describe.configure({ mode: "serial" });

const t = en.campaignChat;
const SLOW = 400;
const FIRST = "Which ad is the weakest?";
const HOSTILE = "Zobacz <b>więcej</b> na https://example.com/oferta.";

let member: Member;
let page: Page;
let other: Page;

const fake = (path: string, body?: object) => fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const states = (question: string) => value(`select coalesce(string_agg(state, ',' order by created_at), '') from campaign_chat_turn where question = '${question}';`);
const paid = (question: string) => value(`select count(*) from generation_cost where kind = 'chat' and task_uuid in (select id::text from campaign_chat_turn where question = '${question}');`);
const asked = async () => ((await fake("/__log")) as FakeRequest[]).filter((r) => r.path === "/runware/messages");

const panel = (on = page) => on.getByRole("dialog");
const button = (name: string | RegExp, on = page) => panel(on).getByRole("button", { name, exact: typeof name === "string" });
const field = (on = page) => panel(on).getByLabel(t.question, { exact: true });
const thread = (on = page) => panel(on).getByRole("region", { name: t.thread });
const turn = (question: string, on = page) => thread(on).getByRole("listitem").filter({ has: on.getByText(question, { exact: true }) });
const pause = /^Pause the ad: Zima - /;

async function open(on = page, path = "/campaigns/9001") {
  await on.goto(path);
  await on.getByRole("button", { name: t.open, exact: true }).click();
  await expect(field(on)).toBeVisible();
}
/** Sends with an impatient second press. */
async function ask(question: string, on = page) {
  await expect(button(t.ask, on)).toBeVisible();
  await field(on).fill(question);
  await expect(button(t.ask, on)).toBeEnabled();
  await field(on).press("Enter");
  await field(on).press("Enter");
  await expect(turn(question, on)).toBeVisible();
}
async function pick(label: string, option: string | RegExp) {
  await panel().getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option }).click();
}
const ready = (question: string, on = page) => expect(turn(question, on)).toContainText("Cost:", { timeout: 40_000 });

/** From now on every frame's text of the newest answer, as it is on the screen. */
const watch = () =>
  page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    const look = () => {
      const text = document.querySelector<HTMLElement>("[role=dialog] ol > li:last-child h4 + div")?.innerText ?? "";
      if (text !== (seen.at(-1) ?? "")) seen.push(text);
      requestAnimationFrame(look);
    };
    look();
  });
const watched = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
const words = (text: string) => text.split(/\s+/).filter(Boolean);

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  sql(
    "delete from ad_score; delete from ad_window; delete from ad_day; delete from campaign_day; delete from adset; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from app_setting where name in ('zernio', 'zernio_webhook');",
  );
  await fake("/__reset", {});
  await fake("/fake/ai", {});
  member = createMember("campaign-chat");
  page = await newUserPage(browser);
  await signIn(page, member);
  other = await newUserPage(browser);
  await signIn(other, createMember("campaign-chat-two"));
  await page.goto("/integrations");
  await saveKey(page, "runware", member);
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
  // Only an ad known to run is one to pause.
  await expect.poll(() => value("select count(*) from ad where campaign_id = '9001' and own_status = 'active';"), { timeout: 60_000 }).not.toBe("0");
});
test.afterAll(async () => {
  await fake("/fake/ai", {});
});

test("a question is asked once, its answer is plain text with its cost, period and hour", async () => {
  await fake("/fake/ai", { pace: 150 });
  await open();
  await expect(panel().getByText(t.sees)).toBeVisible();
  await expect(panel().getByText(t.privacy)).toBeVisible();
  await button(t.starters.works).click();
  await expect(field()).toHaveValue(t.starters.works);
  expect(await asked()).toHaveLength(0);
  await ask(FIRST);
  await expect(field()).toHaveValue("");
  await expect(panel().getByRole("status").filter({ hasText: t.writing })).toHaveCount(1);
  await ready(FIRST);
  await expect(panel().getByRole("status").filter({ hasText: t.finished })).toHaveCount(1);
  await expect(turn(FIRST)).toContainText(HOSTILE);
  await expect(turn(FIRST).locator("a, img, b")).toHaveCount(0);
  await expect(turn(FIRST)).not.toContainText("ACTIONS");
  await expect(turn(FIRST)).toContainText("Period:");
  await expect(turn(FIRST)).toContainText("Data from:");
  expect(states(FIRST)).toBe("done");
  expect(paid(FIRST)).toBe("1");
  const [sent, ...more] = await asked();
  expect(more).toEqual([]);
  expect(sent.body).toMatchObject({ model: "anthropic:claude@opus-5.6", tools: false });
});

test("a suggestion opens the usual dialog, and Meta hears of it only once it is confirmed", async () => {
  await button(pause).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("button", { name: "Pause ad", exact: true })).toBeEnabled();
  await expect(dialog).toContainText("The ad stops showing ads.");
  await dialog.getByRole("button", { name: en.common.cancel }).click();
  await expect(button(pause)).toBeFocused();
  await button("Change the budget of the campaign: Zimowa wyprzedaż").click();
  // The budget it has now: the AI proposes no amount.
  await expect(dialog.getByLabel("New daily budget (PLN)")).toHaveValue("150.00");
  await page.keyboard.press("Escape");
  await expect(panel()).toBeVisible();
  expect(adWrites(await fake("/__log"))).toEqual([]);

  await button(pause).click();
  await dialog.getByRole("button", { name: "Pause ad", exact: true }).click();
  await expect(toasts(page).getByText(/^Paused: Zima - /)).toBeVisible();
  // It no longer runs, so there is nothing to pause.
  await expect(button(pause)).toHaveCount(0);
  const writes = adWrites(await fake("/__log"));
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({ status: "PAUSED" });
});

test("closing the panel and a reload stop nothing, and typed words outlive the panel", async () => {
  await fake("/fake/ai", { pace: SLOW });
  const question = "What should I change first?";
  await open();
  await ask(question);
  await field().fill("For later");
  await page.keyboard.press("Escape");
  await expect(panel()).toHaveCount(0);
  await page.getByRole("button", { name: t.open, exact: true }).click();
  await expect(field()).toHaveValue("For later");
  await expect(button(t.stop)).toBeVisible();
  await open();
  await expect(turn(question)).toBeVisible();
  await expect(turn(FIRST)).toBeVisible();
  await expect(button(t.stop)).toBeVisible();
  await ready(question);
  expect(states(question)).toBe("done");
  expect(paid(question)).toBe("1");
});

test("an answer flows in word by word between two readings, and cost and suggestions wait for its last word", async () => {
  await fake("/fake/ai", { pace: 1_000 });
  await open();
  await button(t.new).click();
  const question = "Does it flow?";
  await ask(question);
  await expect(panel().getByText(t.thinking, { exact: true })).toBeVisible();
  let reads = 0;
  page.on("request", (request) => request.url().includes("/api/campaigns/9001/chat") && (reads += 1));
  await watch();
  await fake("/fake/ai", { pace: 150 });
  await expect(turn(question)).toContainText("Cost:", { timeout: 40_000 });
  await expect(turn(question).getByRole("button")).not.toHaveCount(0);
  page.removeAllListeners("request");
  const seen = (await watched()).map(words);
  const all = seen.at(-1)!;
  expect(all.join(" ")).toContain(HOSTILE);
  for (const now of seen) expect(now).toEqual(all.slice(0, now.length));
  // More steps than answers from the server, and none of them a jump.
  expect(seen.length).toBeGreaterThan(reads * 2);
  expect(Math.max(...seen.slice(1).map((now, i) => now.length - seen[i].length))).toBeLessThan(8);
});

test("after a reload in the middle, what is written stands at once and flows on", async () => {
  await fake("/fake/ai", { pace: SLOW });
  const question = "And after a reload?";
  await ask(question);
  await expect(turn(question)).toContainText("Najwięcej", { timeout: 20_000 });
  await page.reload();
  const before = words(value(`select answer from campaign_chat_turn where question = '${question}';`).replaceAll("- ", ""));
  await watch();
  await page.getByRole("button", { name: t.open, exact: true }).click();
  await ready(question);
  const seen = (await watched()).map(words);
  // The last word may have been a half one.
  expect(seen[0].length).toBeGreaterThanOrEqual(before.length - 1);
  expect(seen.length).toBeGreaterThan(3);
  expect(states(question)).toBe("done");
  await panel().getByRole("button", { name: /^Conversations/ }).click();
  await panel().getByRole("button", { name: t.removeNamed.replace("{title}", "Does it flow?") }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.removeConfirm }).click();
  await panel().getByRole("button", { name: new RegExp(`^${FIRST.replace("?", "\\?")}`) }).click();
  await expect(turn(FIRST)).toBeVisible();
});

test("the panel opens over the campaigns too: from a row's menu, as table and as cards, and above its ad sets and ads", async () => {
  const menu = page.getByRole("button", { name: en.campaigns.actions.menu.replace("{name}", "Zimowa wyprzedaż") });
  for (const view of ["table", "cards"]) {
    await page.goto(`/campaigns?account=1001&view=${view}&period=7d`);
    const address = page.url();
    await menu.click();
    await page.getByRole("menuitem", { name: t.open, exact: true }).click();
    await expect(panel().getByRole("heading", { name: "Ask AI: Zimowa wyprzedaż" })).toBeVisible();
    await expect(turn(FIRST)).toBeVisible();
    await expect(panel().getByRole("combobox", { name: t.period })).not.toHaveText(/^Last/);
    await field().fill("For later");
    await page.keyboard.press("Escape");
    await expect(panel()).toHaveCount(0);
    await expect(menu).toBeFocused();
    expect(page.url()).toBe(address);
    await menu.click();
    await page.getByRole("menuitem", { name: t.open, exact: true }).click();
    await expect(field()).toHaveValue("For later");
    await page.keyboard.press("Escape");
  }
  const above = page.getByRole("button", { name: t.open, exact: true });
  await expect(above).toHaveCount(0);
  for (const path of ["level=adset&campaign=9001", "level=ad&adset=8101"]) {
    await page.goto(`/campaigns?account=1001&view=table&${path}`);
    await above.click();
    await expect(panel().getByRole("heading", { name: "Ask AI: Zimowa wyprzedaż" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(above).toBeFocused();
  }
  await page.getByRole("button", { name: en.campaigns.actions.menu.replace("{name}", "Zima - wideo") }).click();
  await expect(page.getByRole("menuitem", { name: en.campaigns.actions.details })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: t.open, exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("a question whose answer got lost keeps its words, and sent again it is the same one", async () => {
  await fake("/fake/ai", {});
  const question = "Did this one arrive?";
  await open();
  await expect(turn(FIRST)).toBeVisible();
  await page.route("**/campaigns/9001", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await page.route("**/api/campaigns/9001/chat*", (route) => route.abort());
  await field().fill(question);
  await field().press("Enter");
  await expect(panel().getByRole("alert")).toHaveText(t.errors.network);
  await expect(field()).toHaveValue(question);
  await page.unroute("**/campaigns/9001");
  await button(t.ask).click();
  await expect(field()).toHaveValue("");
  await page.unroute("**/api/campaigns/9001/chat*");
  await ready(question);
  expect(states(question)).toBe("done");
  expect(paid(question)).toBe("1");
});

test("an answer that is stopped keeps what was written, and nothing takes the button's place", async () => {
  await fake("/fake/ai", { pace: SLOW });
  const question = "Tell me everything.";
  await ask(question);
  await expect(turn(question)).toContainText("Kampania", { timeout: 20_000 });
  const { dropped } = await fake("/fake/ai", { pace: SLOW });
  const place = await button(t.stop).boundingBox();
  await button(t.stop).click();
  await expect(turn(question)).toContainText(t.stopped);
  await expect(turn(question)).toContainText("Cost: about", { timeout: 20_000 });
  expect(states(question)).toBe("cancelled");
  expect((await fake("/fake/ai")).dropped).toBe(dropped + 1);
  const there = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.textContent ?? null, { x: place!.x + place!.width / 2, y: place!.y + place!.height / 2 });
  expect(there).toBeNull();
});

test("a failure is said in plain words, and tried again only on request, for the same period and model", async () => {
  await fake("/fake/ai", { fail: "refuse" });
  const question = "Why did it cost more?";
  await pick(t.period, "Last 90 days");
  await pick(t.model, /^Claude Sonnet 5\.5/);
  await ask(question);
  await expect(turn(question)).toContainText(en.errors.runware_balance, { timeout: 20_000 });
  // After a reload the panel offers the usual period again; the question keeps its own.
  await open();
  await expect(panel().getByRole("combobox", { name: t.period })).toHaveText("Last 30 days");
  await field().fill("Typed meanwhile");
  await button(t.retry).dblclick();
  await expect.poll(() => states(question), { timeout: 20_000 }).toBe("failed,done");
  await expect(button(t.retry)).toHaveCount(0);
  expect(value(`select string_agg(distinct model || ' ' || until - since, ',') from campaign_chat_turn where question = '${question}';`)).toBe("anthropic:claude@sonnet-5.5 89");
  await expect(field()).toHaveValue("Typed meanwhile");
});

test("an answer that broke off says so and suggests nothing; each answer keeps its own period", async () => {
  const question = "KROTKO please";
  await pick(t.period, "Last 7 days");
  await ask(question);
  await expect(turn(question)).toContainText(t.errors.answer_cut, { timeout: 20_000 });
  await expect(turn(question).getByRole("button")).toHaveCount(0);
  const period = async (of: string) => (await turn(of).innerText()).match(/Period: .*/)?.[0];
  expect(await period(question)).toBeTruthy();
  expect(await period(question)).not.toBe(await period(FIRST));
});

test("a client's data is taken out before it is stored, and the member is told", async () => {
  await button(t.new).click();
  await expect(panel().getByRole("combobox", { name: t.period })).toHaveText("Last 30 days");
  await field().fill("What about jan.kowalski@example.com?");
  await expect(button(t.ask)).toBeEnabled();
  await field().press("Enter");
  await expect(panel().getByText(t.hidden)).toBeVisible();
  await expect(thread()).not.toContainText("jan.kowalski@example.com");
  expect(value("select count(*) from campaign_chat_turn where question like '%jan.kowalski%';")).toBe("0");
});

test("nothing is sent before the conversation is read, and then with its own model", async () => {
  const question = "Sent too early?";
  await pick(t.model, /^Claude Sonnet 5\.5/);
  await ask("With the cheaper one");
  await ready("With the cheaper one");
  let read = () => {};
  const held = new Promise<void>((resolve) => (read = resolve));
  await page.route("**/api/campaigns/9001/chat*", async (route) => {
    await held;
    await route.continue();
  });
  await open();
  await field().fill(question);
  await field().press("Enter");
  await expect(button(t.ask)).toBeDisabled();
  read();
  await expect(button(t.ask)).toBeEnabled();
  await page.unroute("**/api/campaigns/9001/chat*");
  expect(states(question)).toBe("");
  await ask(question);
  await ready(question);
  expect(value(`select model from campaign_chat_turn where question = '${question}';`)).toBe("anthropic:claude@sonnet-5.5");
});

test("a late read of the conversation just left does not hold up the one that is opened", async () => {
  await fake("/fake/ai", { pace: SLOW });
  await ask("Stopped and left");
  const first = value(`select chat_id from campaign_chat_turn where question = '${FIRST}';`);
  const late = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  // The answer to "Stop", and so the read after it, comes while the other conversation is being read.
  await page.route("**/campaigns/9001", async (route) => {
    if (route.request().method() === "POST") await late(1_500);
    await route.continue();
  });
  let reads = 0;
  await page.route(`**/api/campaigns/9001/chat?chat=${first}`, async (route) => {
    if (reads++ === 0) await late(3_500);
    await route.continue();
  });
  await button(t.stop).click();
  await button(/^Conversations/).click();
  await panel().getByRole("button", { name: new RegExp(`^${FIRST.replace("?", "\\?")}`) }).click();
  // Held up, it would come with the next read 10 seconds later.
  await expect(turn(FIRST)).toBeVisible({ timeout: 7_000 });
  await page.unroute("**/campaigns/9001");
  await page.unroute(`**/api/campaigns/9001/chat?chat=${first}`);
  await fake("/fake/ai", {});
});

test("the team sees the conversations, goes on with one and removes it after a question", async () => {
  await open(other);
  await button("Conversations (2)", other).click();
  const row = panel(other).getByRole("listitem").filter({ hasText: FIRST });
  await expect(row).toContainText(member.name);
  await expect(row).toContainText("$");
  await row.getByRole("button", { name: new RegExp(`^${FIRST.replace("?", "\\?")}`) }).click();
  await expect(turn(FIRST, other)).toBeVisible();
  await ask("And what next?", other);
  await ready("And what next?", other);
  await button("Conversations (2)", other).click();
  await row.getByRole("button", { name: t.removeNamed.replace("{title}", FIRST) }).click();
  const dialog = other.getByRole("alertdialog");
  await expect(dialog).toContainText("for the whole team");
  await dialog.getByRole("button", { name: en.common.cancel }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: t.removeNamed.replace("{title}", FIRST) }).click();
  await dialog.getByRole("button", { name: t.removeConfirm }).click();
  await expect(row).toHaveCount(0);
  expect(states(FIRST)).toBe("");
  await open();
  await expect(button("Conversations (1)")).toBeVisible();
});

test("the analysis of one campaign asks about it, for the period of the page", async () => {
  await page.goto("/analysis/details?account=1001");
  await expect(page.getByRole("heading", { name: en.adAccount.analysis.title, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: t.open, exact: true })).toHaveCount(0);
  await open(page, "/analysis/details?account=1001&campaign=9001&period=7d");
  await expect(panel().getByRole("heading", { name: "Ask AI: Zimowa wyprzedaż" })).toBeVisible();
  await expect(panel().getByRole("combobox", { name: t.period })).toHaveText(/\d/);
  // The conversation this browser had open is the one just removed: a new one is there.
  await expect(panel().getByText(t.startersTitle)).toBeVisible();
  await ask("From the analysis");
  await ready("From the analysis");
  expect(value("select until - since from campaign_chat_turn where question = 'From the analysis';")).toBe("6");
});

test("the panel passes axe and fits, empty, written and listed, at 390 and 1440 px in both themes", async () => {
  test.setTimeout(150_000);
  const audit = async () => {
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" ")}`)).toEqual([]);
    expect(await page.evaluate(() => [document.documentElement, document.querySelector("[role=dialog]")!].every((el) => el.scrollWidth <= el.clientWidth))).toBe(true);
  };
  for (const [width, colorScheme] of [[390, "light"], [390, "dark"], [1440, "light"], [1440, "dark"]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await fake("/fake/ai", { pace: SLOW });
    const question = `At ${width} in ${colorScheme}`;
    await open();
    await button(t.new).click();
    await expect(panel().getByText(t.startersTitle)).toBeVisible();
    await audit();
    await ask(question);
    await expect(turn(question)).toContainText("Kampania", { timeout: 20_000 });
    await audit();
    await fake("/fake/ai", {});
    await ready(question);
    await audit();
    await button(/^Conversations/).click();
    await audit();
    await open(page, "/campaigns?account=1001&level=adset&campaign=9001");
    await audit();
    await page.keyboard.press("Escape");
    await expect(panel()).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});

test("without a Runware key the panel says so and leads to Integrations", async () => {
  sql("delete from app_setting where name = 'runware';");
  await page.goto("/campaigns/9001");
  await page.getByRole("button", { name: t.open, exact: true }).click();
  await expect(panel().getByText(t.errors.ai_not_configured)).toBeVisible();
  await expect(field()).toHaveCount(0);
  await panel().getByRole("link", { name: t.integrations }).click();
  await expect(page).toHaveURL(/\/integrations#runware$/);
  await saveKey(page, "runware", member);
});

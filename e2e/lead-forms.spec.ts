import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, choose, createMember, expect, openFields, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";
import { FAKE } from "./stack";

// Lead forms (feature 022) against the fake Meta: one is built with the AI's help, corrected as a copy, picked in a new
// ad and archived; each write only after its dialog, with the Page's own token.
test.describe.configure({ mode: "serial" });

const SHOTS = "e2e/results/screenshots";
const t = en.forms;
const b = t.builder;
const run = Date.now();
const NEW = `Wycena ogrodu ${run}`;
const COPY = `Formularz zimowy, poprawiony ${run}`;
const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-qtAc", statement).trim();

let page: Page;
let formId: string;

test.beforeAll(async ({ browser }) => {
  sql(
    "delete from ad_score; delete from ad_window; delete from lead; delete from ad; delete from adset; delete from ad_day; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name in ('zernio', 'zernio_webhook', 'change_notifications', 'ai_text');",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.224.0.1" } });
  page = await context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  const member = createMember("leadforms");
  await signIn(page, member);
  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await openFields(meta);
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill("0123456789abcdef0123456789abcdef");
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText(/Connected to Meta/).first()).toBeVisible();
  const openRouter = page.getByRole("region", { name: en.integrations.openrouter.title });
  await openFields(openRouter);
  await openRouter.getByLabel(en.integrations.openrouter.fields.key, { exact: true }).fill("sk-or-v1-fake-good-key-0001");
  await openRouter.getByLabel("Your ADTsunami password").fill(member.password);
  await openRouter.getByRole("button", { name: en.integrations.openrouter.save }).click();
  await expect(toasts(page).getByText(en.integrations.openrouter.saved)).toBeVisible();
  sql(`insert into app_setting (name, value) values ('ai_text', '{"provider":"openrouter","model":"google/gemini-3.8-flash"}');`);
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
});

// The specs after this one choose the AI themselves and count what it cost.
test.afterAll(() => sql(`delete from app_setting where name = 'ai_text'; delete from generation_cost where kind = 'form'; delete from lead where meta_lead_id = 'e2e-form-${run}';`));

const dialog = () => page.getByRole("alertdialog");
const region = (name: string) => page.getByRole("region", { name, exact: true });
const row = (name: string) => page.getByRole("table").getByRole("row").filter({ hasText: name });
const menu = async (name: string, item: string) => {
  await page.getByRole("button", { name: t.actions.menu.replace("{name}", name), exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};
const check = () => page.getByRole("button", { name: b.check, exact: true }).click();
const create = () => dialog().getByRole("button", { name: b.review.create, exact: true }).click();
const settled = () => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === 1).map((a) => a.finished.catch(() => null))));
const writes = async () => adWrites(await fake("/__log")).map((w) => ({ path: w.path, body: w.body as Record<string, string> }));

test("a form is built with the AI, which leaves the member's own text, and created with one write", async () => {
  test.setTimeout(90_000);
  await page.goto("/campaigns/forms");
  await expect(row("Formularz zimowy")).toBeVisible();
  await page.getByRole("link", { name: t.new, exact: true }).first().click();
  await expect(page).toHaveURL(/\/campaigns\/forms\/new$/);
  await expect(page.locator("#form-privacy-url")).toHaveValue("https://sklep.example/prywatnosc");

  // Nothing is asked of Meta while something is missing; the focus goes to the first such field.
  await check();
  await expect(page.locator("#form-name")).toBeFocused();
  await expect(dialog()).toBeHidden();
  await page.locator("#form-name").fill(NEW);

  await page.locator("#form-intro-headline").fill("Mój nagłówek");
  await page.locator("#form-intro-text").fill("Mój tekst.");
  await page.getByLabel(b.ai.offer).fill("Zakładanie ogrodów pod klucz.");
  await page.getByRole("button", { name: b.ai.propose, exact: true }).click();
  await expect(page.getByRole("button", { name: b.ai.replace.replace("{part}", b.ai.parts.intro), exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#form-intro-headline")).toHaveValue("Mój nagłówek");
  await expect(region(b.questions.title).getByRole("textbox", { name: b.questions.text, exact: true }).first()).toHaveValue("Jak duży jest ogród?");
  await expect(page.locator("#form-end-headline")).toHaveValue("Mamy Twoje zgłoszenie");

  // Two consents that a lead could not tell apart.
  const start = "Wyrażam zgodę na przetwarzanie moich danych osobowych w celu ";
  const consents = region(b.consents.title);
  for (const purpose of ["kontaktu.", "marketingu."]) {
    await consents.getByRole("button", { name: b.consents.add, exact: true }).click();
    await consents.getByRole("textbox", { name: b.consents.box, exact: true }).last().fill(`${start}${purpose}`);
  }
  await check();
  await expect(consents.getByText(t.problems.alike)).toBeVisible();
  await consents.getByRole("textbox", { name: b.consents.box, exact: true }).last().fill(`Marketing: ${start}marketingu.`);
  await page.screenshot({ path: `${SHOTS}/lead-forms-builder-1440.png`, fullPage: true });

  await check();
  const list = dialog().getByRole("group", { name: b.review.list });
  for (const text of ["Mój nagłówek", "Jak duży jest ogród?", `Marketing: ${start}marketingu.`]) await expect(list).toContainText(text);
  await settled();
  await page.screenshot({ path: `${SHOTS}/lead-forms-review-1440.png` });
  expect(await writes()).toEqual([]);

  await create();
  await expect(page).toHaveURL(/\/campaigns\/forms$/, { timeout: 20_000 });
  await expect(row(NEW)).toBeVisible();
  const [write, ...more] = await writes();
  expect(more).toEqual([]);
  expect(write.path).toBe("/meta/5001/leadgen_forms");
  expect(Object.keys(write.body).sort()).toEqual(["appsecret_proof", "context_card", "custom_disclaimer", "follow_up_action_url", "is_optimized_for_quality", "locale", "name", "privacy_policy", "questions", "thank_you_page"]);
  expect(JSON.parse(write.body.context_card)).toEqual({ title: "Mój nagłówek", style: "PARAGRAPH_STYLE", content: ["Mój tekst."] });
  expect(JSON.parse(write.body.questions)).toEqual([
    { type: "FULL_NAME" },
    { type: "EMAIL" },
    { type: "PHONE" },
    { type: "CUSTOM", key: "jak_duzy_jest_ogrod", label: "Jak duży jest ogród?", options: [{ key: "do_300_m", value: "Do 300 m²" }, { key: "ponad_300_m", value: "Ponad 300 m²" }] },
    { type: "CUSTOM", key: "na_czym_najbardziej_ci_zalezy", label: "Na czym najbardziej Ci zależy?" },
  ]);
  const { checkboxes } = JSON.parse(write.body.custom_disclaimer) as { checkboxes: { key: string; is_checked_by_default: boolean }[] };
  expect(new Set(checkboxes.map((c) => c.key)).size).toBe(2);
  expect(checkboxes.every((c) => c.is_checked_by_default === false)).toBe(true);
  formId = value(`select read_back from ad_change where object_name = '${NEW}' and state = 'applied';`);
  expect(formId).toMatch(/^\d+$/);

  // A lead brings only keys; its page shows what the person read.
  const leadId = value(
    `insert into lead (meta_lead_id, source, organic, created_time, full_name, intake_at, form_id, answers, consents) values ('e2e-form-${run}', 'native', true, now(), 'Ewa Ogrodowa', now(), '${formId}', '[{"key":"jak_duzy_jest_ogrod","question":"jak duzy jest ogrod","answer":"ponad_300_m"}]', '[{"key":"${checkboxes[1].key}","checked":true}]') returning id;`,
  );
  await page.goto(`/leads/${leadId}`);
  for (const text of ["Jak duży jest ogród?", "Ponad 300 m²", `Marketing: ${start}marketingu.`]) await expect(page.getByRole("main")).toContainText(text);
});

test("Back and Forward ask before they drop a form nobody saved, and lead where they were going", async () => {
  const name = page.locator("#form-name");
  const question = page.getByRole("alertdialog", { name: en.leave.title });
  const answer = (words: string) => question.getByRole("button", { name: words, exact: true }).click();
  const go = (steps: number) => page.evaluate((n) => history.go(n), steps);
  const newForm = async () => {
    await page.getByRole("link", { name: t.new, exact: true }).first().click();
    await expect(name).toBeVisible();
  };
  await page.goto("/campaigns/forms");
  await newForm();
  // Nothing typed: nothing to ask.
  await go(-1);
  await expect(page).toHaveURL(/\/campaigns\/forms$/);
  await newForm();

  await name.fill("Unsaved");
  await go(-1);
  await expect(question).toBeVisible();
  await answer(en.leave.stay);
  // Again at once, while the question still fades out.
  await go(-1);
  await settled();
  await expect(question).toBeVisible();
  await answer(en.leave.stay);
  await expect(question).toBeHidden();
  await expect(page).toHaveURL(/\/campaigns\/forms\/new$/);
  await expect(name).toHaveValue("Unsaved");

  // Leaving takes the step itself: Forward finds the form's page again.
  await go(-1);
  await answer(en.leave.leave);
  await expect(page).toHaveURL(/\/campaigns\/forms$/);
  await go(1);
  await expect(page).toHaveURL(/\/campaigns\/forms\/new$/);

  // From between two pages: Forward asks as well, and Back pressed over the question is where "leave" goes.
  await page.getByRole("link", { name: en.nav.alerts, exact: true }).click();
  await expect(page).toHaveURL(/\/alerts$/);
  await go(-1);
  await expect(page).toHaveURL(/\/campaigns\/forms\/new$/);
  await name.fill("Unsaved again");
  await go(1);
  await expect(question).toBeVisible();
  await go(-1);
  await expect(question).toBeVisible();
  await answer(en.leave.leave);
  await expect(page).toHaveURL(/\/campaigns\/forms$/);
  await go(2);
  await expect(page).toHaveURL(/\/alerts$/);

  // "Skip to content" moves the focus and leaves no step behind: one Back leaves the page.
  await page.getByRole("link", { name: en.shell.skipToContent, exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main")).toBeFocused();
  await expect(page).toHaveURL(/\/alerts$/);
  await go(-1);
  await expect(page).toHaveURL(/\/campaigns\/forms\/new$/);
  await expect(name).toBeVisible();
});

test("the question closes once what it asked about is saved", async () => {
  const lead = `/leads/${value(`select id from lead where meta_lead_id = 'e2e-form-${run}';`)}`;
  await page.goto(lead);
  await page.getByRole("link", { name: en.nav.alerts, exact: true }).click();
  await expect(page).toHaveURL(/\/alerts$/);
  await page.goBack();
  const note = page.getByLabel(en.leads.detail.note.label, { exact: true });
  await note.fill("Zadzwonić w piątek");
  let answered = () => {};
  const slow = new Promise<void>((done) => (answered = done));
  await page.route(`**${lead}`, async (route) => {
    if (route.request().method() === "POST") await slow;
    await route.continue();
  });
  const sent = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith(lead));
  await page.locator("form").filter({ has: note }).getByRole("button", { name: en.leads.detail.note.save, exact: true }).click();
  await sent;
  await page.evaluate(() => history.go(1));
  await expect(dialog()).toBeVisible();
  answered();
  await expect(toasts(page).getByText(en.leads.detail.note.saved)).toBeVisible();
  await expect(dialog()).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`${lead}$`));
  await expect(note).toHaveValue("");
  await page.unrouteAll({ behavior: "wait" });
});

test("a corrected copy names what it loses; Meta's refusal leaves everything typed", async () => {
  test.setTimeout(60_000);
  const before = (await writes()).length;
  await page.goto("/campaigns/forms");
  await menu("Formularz zimowy", t.actions.copy);
  await expect(page).toHaveURL(/\/campaigns\/forms\/new\?copy=6001/);
  const lost = region(b.lost);
  for (const text of [`${t.lost.questions}: Data urodzenia`, `${t.lost.question_headline}: Powiedz nam coś więcej`, `${t.lost.keys}: rozmiar, kontakt`]) await expect(lost).toContainText(text);
  await expect(page.locator("#form-name")).toHaveValue(b.copyName.replace("{name}", "Formularz zimowy"));
  await expect(page.locator("#form-intro-headline")).toHaveValue("Zima -30%");
  await page.screenshot({ path: `${SHOTS}/lead-forms-copy-1440.png`, fullPage: true });

  await page.locator("#form-name").fill("please refuse this");
  await check();
  await create();
  await expect(dialog()).toBeHidden();
  await expect(page.getByText(/Meta refuses this name/)).toBeVisible();
  await expect(page.locator("#form-name")).toHaveValue("please refuse this");
  await page.locator("#form-name").fill(COPY);
  await check();
  await create();
  await expect(page).toHaveURL(/\/campaigns\/forms$/, { timeout: 20_000 });
  await expect(row(COPY)).toBeVisible();

  const [refused, made, ...more] = (await writes()).slice(before);
  expect(more).toEqual([]);
  expect([refused.body.name, made.body.name]).toEqual(["please refuse this", COPY]);
  expect((JSON.parse(made.body.questions) as { type: string }[]).map((q) => q.type)).toEqual(["FULL_NAME", "EMAIL", "CUSTOM"]);
  expect(value("select state || ' ' || error_code from ad_change where object_name = 'please refuse this' order by requested_at desc limit 1;")).toBe("failed form_refused");
});

test("the new form can be picked in a new ad, until it is archived", async () => {
  test.setTimeout(60_000);
  const ad = { angle: "fast", hook: "h", primaryText: "Ogród w tydzień.", headline: "Ogród bez pracy", description: "Montaż gratis", cta: "get_offer", image: { concept: "A garden.", onImageText: "", style: "natural" }, compliance: [] };
  const form = { type: "more_volume", reason: "r", intro: { headline: "h", text: "t" }, prefill: ["email"], questions: [], privacyNote: "", thankYou: { headline: "h", text: "t", cta: "c" } };
  const briefId = value(`insert into ad_brief (name, brief) values ('Ogrody z formularzem', '{"offer":"Ogrody","language":"pl"}') returning id;`);
  const versionId = value(`insert into ad_copy_version (brief_id, n, content, model) values ('${briefId}', 1, '${JSON.stringify({ analysis: null, hooks: [], ads: [ad, ad, ad], form })}', 'e2e') returning id;`);
  // A ready picture, so that the ad stands at its fourth step.
  const imageId = value(
    `insert into ad_image (brief_id, copy_version_id, ad_index, model, format, width, height, prompt, task_uuid, status, image, image_type) values ('${briefId}', '${versionId}', 0, 'upload', 'upload', 1080, 1080, '', gen_random_uuid(), 'done', decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), 'image/png') returning id;`,
  );
  value(`update ad_brief set flow = '${JSON.stringify({ accountId: "1001", pick: { versionId, adIndex: 0 }, imageId })}' where id = '${briefId}';`);
  const ad4 = `/generator/${briefId}?step=place`;
  const which = en.newAd.place.form.which;
  const picker = page.getByLabel(which, { exact: true });
  const openForms = async () => {
    await page.goto(ad4);
    await page.getByRole("button", { name: new RegExp(`^${en.newAd.change}\\W+${en.newAd.place.form.title}$`) }).click();
  };
  await openForms();
  await choose(page, which, formId);
  await expect(picker).toContainText(NEW);

  const before = (await writes()).length;
  await page.goto("/campaigns/forms");
  await menu(NEW, t.actions.archive);
  const confirm = dialog().getByRole("button", { name: t.archive.confirm, exact: true });
  const typed = dialog().getByLabel(t.archive.confirmName.replace("{name}", NEW), { exact: true });
  await typed.fill("something else");
  await expect(confirm).toBeDisabled();
  await typed.fill(NEW);
  await settled();
  await page.screenshot({ path: `${SHOTS}/lead-forms-archive-1440.png` });
  expect((await writes()).length).toBe(before);
  await confirm.click();
  await expect(dialog()).toBeHidden({ timeout: 15_000 });
  await expect(row(NEW)).toHaveCount(0);
  await choose(page, t.columns.state, "archived");
  await expect(row(NEW)).toContainText(t.states.archived);
  const [write, ...more] = (await writes()).slice(before);
  expect(more).toEqual([]);
  expect(write).toEqual({ path: `/meta/${formId}`, body: { status: "ARCHIVED", appsecret_proof: expect.any(String) } });

  await openForms();
  await picker.click();
  await expect(page.getByRole("option", { name: COPY })).toBeVisible();
  await expect(page.getByRole("option", { name: NEW })).toHaveCount(0);
  await page.keyboard.press("Escape");
  sql(`delete from ad_brief where id = '${briefId}';`);

  await page.goto("/changes");
  const history = page.getByRole("table").getByRole("row").filter({ hasText: NEW });
  await expect(history).toHaveCount(2);
  await expect(history.first()).toContainText(en.changes.fields.archiveForm);
  await expect(history.last()).toContainText(en.changes.fields.createForm);
});

test("the pages and their dialogs have no accessibility violations and fit a phone", async () => {
  test.setTimeout(180_000);
  const look = async (name: string, fullPage = false) => {
    await settled();
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(violations.map((v) => `${name}: ${v.id} ${v.nodes[0].html}`)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOTS}/lead-forms-${name}.png`, fullPage });
  };
  for (const [scheme, width] of [["light", 1440], ["dark", 1440], ["light", 390], ["dark", 390]] as const) {
    const at = `${scheme}-${width}`;
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/campaigns/forms?state=any");
    await page.waitForLoadState("networkidle");
    await expect(row("Formularz zimowy").first()).toBeVisible();
    await look(`list-${at}`, true);

    await menu("Formularz zimowy", t.actions.view);
    await expect(page.getByRole("dialog").getByText("Zima -30%")).toBeVisible();
    await look(`view-${at}`);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();

    await menu("Formularz zimowy", t.actions.archive);
    await expect(dialog().getByLabel(t.archive.confirmName.replace("{name}", "Formularz zimowy"), { exact: true })).toBeVisible();
    await look(`archive-${at}`);
    await dialog().getByRole("button", { name: en.common.cancel, exact: true }).click();
    await expect(dialog()).toBeHidden();

    await page.goto("/campaigns/forms/new?copy=6001&page=5001");
    await page.waitForLoadState("networkidle");
    await look(`builder-${at}`, true);
    await check();
    await expect(dialog()).toBeVisible();
    await look(`review-${at}`);
    await dialog().getByRole("button", { name: b.review.keepEditing, exact: true }).click();
    await expect(dialog()).toBeHidden();
  }
});

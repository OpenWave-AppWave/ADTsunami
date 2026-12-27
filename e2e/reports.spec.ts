import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { flat, pdfPages } from "../src/test/pdf-text";
import { createMember, expect, type Member, newUserPage, openFields, saveKey, signIn, test, toasts } from "./fixtures";
import { compose, knowLeads, needsRoom, sql } from "./mail";
import { FAKE } from "./stack";

// PDF reports (feature 028) against the fake Meta: the figures of the last 7 days, the worker's real PDF.
test.describe.configure({ mode: "serial" });

const t = en.reports;
const fake = (path: string, body: object) => fetch(`${FAKE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();

let page: Page;
let member: Member;
let address: string;
const file = () => page.getByRole("region", { name: t.status.title, exact: true });
async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => v.id).join(", ")}`).toEqual([]);
}
async function download() {
  const [got] = await Promise.all([page.waitForEvent("download"), file().getByRole("link", { name: t.download }).click()]);
  return { name: got.suggestedFilename(), text: flat(pdfPages(readFileSync(await got.path())).join("\n")) };
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  needsRoom();
  sql(
    "delete from report; delete from ad_score; delete from ad_window; delete from lead; delete from ad_day; delete from campaign_day; delete from adset; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from app_setting where name in ('zernio', 'zernio_webhook');",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.228.0.1" } });
  page = await context.newPage();
  member = createMember("reports", "Rita Report");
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
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect
    .poll(() => {
      compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync");
      return value("select last_synced_at is not null and sync_requested_at is null from ad_account where id = '1001';");
    })
    .toBe("t");
  sql(`insert into lead (meta_lead_id, source, ad_id, adset_id, campaign_id, ad_account_id, created_time, full_name, email)
    select 'e2e-report-' || g, 'native', '7101', '8101', '9001', '1001', now() at time zone 'utc', 'Zenobia Sekretna', 'zenobia@example.com' from generate_series(1, 5) g;`);
  knowLeads();
});
test.afterAll(() => {
  sql("delete from report; delete from lead where meta_lead_id like 'e2e-report-%';");
});

test("what Meta does not say is named before a draft is made", async () => {
  await fake("/__scenario", { scenario: "period_fails" });
  sql("delete from period_cache");
  await page.goto("/analysis?account=1001&period=7d");
  await page.getByRole("link", { name: t.new, exact: true }).click();
  await expect(page).toHaveURL(/\/analysis\/reports\/new\?account=1001&period=7d/);
  await page.getByRole("button", { name: t.create }).click();
  await expect(page.getByRole("alert").getByText(t.missing.reach)).toBeVisible();
  expect(value("select count(*) from report")).toBe("0");
  await audit();
  await page.getByRole("button", { name: t.missing.without }).click();
  await expect(page).toHaveURL(/\/analysis\/reports\/[0-9a-f-]{36}$/);
  await fake("/__scenario", { scenario: "ok" });
  address = page.url();
});

test("the AI's comment asked for twice in a row is written, and paid, once", async () => {
  await page.goto("/integrations");
  await saveKey(page, "openrouter", member);
  sql(`insert into app_setting (name, value) values ('ai_text', '{"provider":"openrouter","model":"google/gemini-3.8-flash"}') on conflict (name) do update set value = excluded.value;`);
  const paid = () => Number(value("select count(*) from generation_cost where kind = 'report';"));
  const before = paid();
  await page.goto(address);
  const ask = page.getByRole("button", { name: t.comment.ai, exact: true });
  await ask.click();
  await expect(toasts(page).getByText(t.comment.written)).toBeVisible();
  const written = await page.getByLabel(t.comment.label).inputValue();
  expect(written).toContain("Zimowa kampania");
  await ask.click();
  await expect(page.getByRole("alert").getByText(en.errors.report_draft_twice)).toBeVisible();
  await expect(page.getByLabel(t.comment.label)).toHaveValue(written);
  expect(paid()).toBe(before + 1);
  await page.getByLabel(t.comment.label).fill("");
  sql("delete from app_setting where name in ('openrouter', 'ai_text');");
  await page.goto(address);
});

test("a client's report: comment, approval, the PDF, and nothing of the team's or of a person in it", async () => {
  await expect(page.getByText(t.comment.client)).toBeVisible();
  // Every campaign is there to be read before the approval.
  await expect(page.getByRole("table", { name: en.report.sections.campaigns }).getByRole("row")).not.toHaveCount(1);
  await page.getByLabel(t.comment.label).fill("A good week.\n\nMore next time.");
  await page.getByRole("button", { name: t.comment.approve }).click();
  await expect(file().getByText(t.status.ready).last()).toBeVisible({ timeout: 30_000 });
  await audit();
  const { name, text } = await download();
  expect(name).toMatch(/^report-sklep-online-\d{4}-\d\d-\d\d-\d{4}-\d\d-\d\d\.pdf$/);
  for (const words of ["Sklep Online", "A good week.", "More next time.", en.report.sections.campaigns]) expect(text).toContain(words);
  for (const words of [en.report.teamOnly, en.report.sections.attention, en.report.columns.verdict, "Zenobia", "zenobia@", "Rita"]) expect(text).not.toContain(words);
});

test("a change takes the approval and the file back, the team's version says more, and its comment does not reach the client", async () => {
  await page.getByText(t.change.title).click();
  await page.getByRole("radio", { name: t.templates.team }).click();
  await page.getByRole("button", { name: t.change.submit, exact: true }).click();
  await expect(toasts(page).getByText(t.change.changed)).toBeVisible();
  await expect(file().getByText(t.status.draft)).toBeVisible();
  const id = address.split("/").at(-1);
  expect((await page.request.get(`/api/reports/${id}/file`)).status()).toBe(404);
  await expect(page.getByLabel(t.comment.label)).toHaveValue("A good week.\n\nMore next time.");
  await page.getByRole("button", { name: t.comment.approve }).click();
  await expect(file().getByText(t.status.ready).last()).toBeVisible({ timeout: 30_000 });
  const team = await download();
  expect(team.name).toMatch(/^report-team-sklep-online-/);
  expect(team.text).toContain(en.report.teamOnly);

  // Said before the click; also what is not saved yet goes.
  // The form is still open from the last change.
  await page.getByLabel(t.comment.label).fill("Limit CPL to 45 PLN.");
  await page.getByRole("radio", { name: t.templates.client }).click();
  await expect(page.getByText(t.change.clearsTeam)).toBeVisible();
  await page.getByRole("button", { name: t.change.submit, exact: true }).click();
  await expect(file().getByText(t.status.draft)).toBeVisible();
  await expect(page.getByLabel(t.comment.label)).toHaveValue("");
  await page.getByRole("button", { name: t.comment.approve }).click();
  await expect(file().getByText(t.status.ready, { exact: true }).last()).toBeVisible({ timeout: 30_000 });
});

test("strangers get no file; after the file went it is made again; the list deletes it", async ({ browser }) => {
  const id = address.split("/").at(-1);
  const answer = await page.request.get(`/api/reports/${id}/file`);
  expect(answer.headers()).toMatchObject({ "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-disposition": expect.stringContaining("attachment") });
  expect((await (await newUserPage(browser)).request.get(`/api/reports/${id}/file`)).status()).toBe(401);

  sql(`update report set state = 'expired' where id = '${id}'`);
  await page.reload();
  await file().getByRole("button", { name: t.again }).click();
  await expect(file().getByText(t.status.ready).last()).toBeVisible({ timeout: 30_000 });

  await page.goto("/analysis");
  await page.getByRole("navigation", { name: en.analysis.tabs.label }).getByRole("link", { name: t.list }).click();
  const row = page.getByRole("row", { name: /Sklep Online/ });
  await expect(row).toContainText("Rita Report");
  await expect(row).toContainText(t.states.ready);
  await audit();
  await row.getByRole("button", { name: /^Delete report/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.remove }).click();
  await expect(page.getByText(t.empty.title)).toBeVisible();
  expect((await page.request.get(`/api/reports/${id}/file`)).status()).toBe(404);
});

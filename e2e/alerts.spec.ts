import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { accountSynced, choose, createMember, expect, type Member, openFields, posted, signIn, test, toasts } from "./fixtures";
import { compose, decodedBody, inbox, knowLeads, sql } from "./mail";
import { FAKE } from "./stack";

// Alerts and reports (feature 010) against the fake Meta (compose.dev.yaml, service fake-ads). Sklep Online (act_1001,
// native) is tracked and synced: the fake reports PLN 120.50 on the day before the sync window's end and PLN 109.50 on
// its last day (e2e/fake-ads/server.mjs, AD_DAYS), PLN 230.00 in total. Two leads of ad 7101 are stored here, one each
// day: cost per lead over the last 3 days PLN 100.00 (Brand awareness spent PLN 30.00 of it, not for leads), in the
// digest of yesterday PLN 120.50. A "cost per lead above PLN 50" rule opens an alert, emailed by the worker; the daily
// digest is sent through the CLI helper.
test.describe.configure({ mode: "serial" });

const APP_ID = "1234567890";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SETTINGS = "'slack', 'slack_summary', 'team_time_zone'";
const t = en.alerts;
const run = `${Date.now()}`;
const LEADS = [
  { name: "Iza Alertowa", email: `iza.${run}@example.com` },
  { name: "Olek Alertowy", email: `olek.${run}@example.com` },
];
// The worker sends the outbox every minute.
const WORKER_TICK = { timeout: 150_000, intervals: [5_000] };

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const cli = (...args: string[]) => compose("exec", "-T", "web", "node", "cli.mjs", ...args).trim().split("\n").at(-1) ?? "";
const mails = async (address: string, subject: RegExp) => (await inbox(address).catch(() => [])).filter((m) => subject.test(m.subject));
// Intl puts a non-breaking space between the currency code and the amount.
const plain = (s: string) => s.replace(/[\u00a0\u202f\u2009]/g, " ");

let page: Page;
let member: Member;

async function audit(path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${path}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  sql(
    `delete from alert_rule; delete from lead; delete from ad; delete from adset; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from zernio_delivery; delete from app_setting where name in ('zernio', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', ${SETTINGS}); update notification set sent_at = now() where sent_at is null;`,
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.206.0.1" } });
  page = await context.newPage();
  member = createMember("alerts");
  await signIn(page, member);

  await page.goto("/integrations");
  const smtp = page.getByRole("region", { name: "System mail (SMTP)" });
  await openFields(smtp);
  await smtp.getByLabel("SMTP server").fill("greenmail");
  await smtp.getByLabel("Port").fill("3465");
  await smtp.getByLabel("Login").fill("jan");
  await smtp.getByLabel("Password", { exact: true }).fill("greenmail-pass-123");
  await smtp.getByLabel("Your ADTsunami password").fill(member.password);
  await smtp.getByLabel("Sender address").fill("no-reply@adtsunami.test");
  await smtp.getByRole("button", { name: "Test and save" }).click();
  await expect(toasts(page).getByText("Signed in to the server and saved.").first()).toBeVisible();
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill(APP_ID);
  await meta.getByLabel("App secret", { exact: true }).fill(APP_SECRET);
  await meta.getByLabel("Access token", { exact: true }).fill(GOOD_TOKEN);
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await accountSynced(value, "1001");
  const since = value("select min(day) from ad_day where ad_account_id = '1001';");
  const until = value("select max(day) from ad_day where ad_account_id = '1001';");
  // One lead of ad 7101 per synced day, already handled by intake (no new-lead email); noon in Warsaw.
  const days = [since, until];
  sql(
    `insert into lead (meta_lead_id, source, ad_id, adset_id, campaign_id, ad_account_id, created_time, intake_at, full_name, email) values ${LEADS.map(
      (l, i) => `('${run}${i}', 'native', '7101', '8101', '9001', '1001', '${days[i]} 11:00:00', now(), '${l.name}', '${l.email}')`,
    ).join(", ")};`,
  );
  knowLeads();
});

test.afterAll(() => {
  sql(`delete from alert_rule; delete from app_setting where name in (${SETTINGS});`);
});

test("a cost-per-lead rule opens an alert shown on the Alerts page and emailed to the team @screen:alerts", async () => {
  test.setTimeout(180_000);
  await page.goto("/");
  await page.getByRole("navigation", { name: en.nav.label }).getByRole("link", { name: en.nav.alerts }).click();
  await expect(page.getByRole("heading", { name: t.title, level: 1 })).toBeVisible();
  // No rules yet: one teaching list of the rule kinds instead of empty sections; an unknown kind in the URL is ignored.
  await expect(page.getByRole("heading", { name: t.teach.title })).toBeVisible();
  await expect(page.getByRole("form", { name: t.form.newTitle })).toHaveCount(0);
  await page.goto("/alerts?new=bogus");
  await expect(page.getByRole("heading", { name: t.teach.title })).toBeVisible();
  await expect(page.getByRole("form", { name: t.form.newTitle })).toHaveCount(0);
  await page.getByRole("link", { name: t.kinds.cpl_above.name }).click();
  await expect(page).toHaveURL(/\/alerts\?new=cpl_above#rule-form$/);

  const form = page.getByRole("form", { name: t.form.newTitle });
  // The picked kind is preselected with its explanation.
  await expect(form.getByLabel(t.form.kind, { exact: true })).toHaveText(t.kinds.cpl_above.name);
  await expect(form.getByText(t.kinds.cpl_above.help)).toBeVisible();
  await form.getByLabel(t.form.scope, { exact: true }).click();
  await page.getByRole("option", { name: t.scope.account.replace("{name}", "Sklep Online"), exact: true }).click();
  await expect(form.getByLabel(t.form.scope, { exact: true })).toHaveText(t.scope.account.replace("{name}", "Sklep Online"));
  const threshold = form.getByLabel(t.form.unitCurrency.replace("{currency}", "PLN"));
  await threshold.fill("0");
  await form.getByRole("button", { name: t.form.create }).click();
  await expect(form.getByRole("alert")).toHaveText(en.errors.alert_threshold_invalid);
  await threshold.fill("50");
  await choose(form, t.form.window, "3");
  await expect(form.getByLabel(t.form.window, { exact: true })).toHaveText("Last 3 days");
  await expect(form.getByLabel(t.channels.email)).toBeChecked();
  await form.getByRole("button", { name: t.form.create }).click();
  await expect(page.getByText(t.form.created).first()).toBeVisible();
  const rules = page.getByRole("region", { name: t.rules.title });
  const ruleRow = rules.getByRole("row").filter({ hasText: t.kinds.cpl_above.name });
  await expect(ruleRow).toContainText(t.scope.account.replace("{name}", "Sklep Online"));
  await expect(ruleRow).toContainText("PLN 50.00");
  await expect(ruleRow).toContainText(t.rules.on);
  // Pressed once more: the form is empty, and the same rule filled in again is refused.
  const empty = form.locator("#rule-threshold");
  await expect(empty).toHaveValue("");
  await form.getByRole("button", { name: t.form.create }).click();
  await expect(empty).toBeFocused();
  await form.getByLabel(t.form.scope, { exact: true }).click();
  await page.getByRole("option", { name: t.scope.account.replace("{name}", "Sklep Online"), exact: true }).click();
  await threshold.fill("50");
  await choose(form, t.form.window, "3");
  await form.getByRole("button", { name: t.form.create }).click();
  await expect(form.getByRole("alert")).toHaveText(en.errors.alert_rule_exists);
  expect(value("select count(*) from alert_rule;")).toBe("1");

  cli("evaluate-alerts");
  await page.reload();
  const open = page.getByRole("region", { name: t.open.title });
  const alertRow = open.getByRole("row").filter({ hasText: t.kinds.cpl_above.name });
  await expect(alertRow).toContainText("Sklep Online");
  await expect(alertRow).toContainText("PLN 100.00");
  await expect(alertRow).toContainText("PLN 50.00");
  await expect(alertRow.getByRole("link", { name: t.scope.account.replace("{name}", "Sklep Online") })).toHaveAttribute("href", "/accounts/1001");
  // Evaluating again changes nothing: one alert per rule and subject.
  cli("evaluate-alerts");
  await page.reload();
  await expect(open.getByRole("row").filter({ hasText: t.kinds.cpl_above.name })).toHaveCount(1);

  // The change history is folded under its title.
  await page.locator("#history summary").click();
  const history = page.getByRole("region", { name: t.history.title });
  // The audit log is shared with other runs: this member's change only.
  await expect(history.getByRole("row").filter({ hasText: member.name }).first()).toContainText(en.team.events.types.alert_rule_created);

  const subject = /^Alert: Cost per lead above – Sklep Online$/;
  await expect.poll(async () => (await mails(member.email, subject)).length, WORKER_TICK).toBe(1);
  const [mail] = await mails(member.email, subject);
  const body = plain(decodedBody(mail.source));
  expect(body).toContain("PLN 100.00");
  expect(body).toContain("/alerts");
  expect(body).not.toContain(LEADS[0].email);
  await audit("/alerts");
});

test("an open alert is snoozed for 24 hours", async () => {
  await page.goto("/alerts");
  const open = page.getByRole("region", { name: t.open.title });
  await open.getByRole("button", { name: t.open.snoozeLabel.replace("{rule}", t.kinds.cpl_above.name).replace("{subject}", "Sklep Online") }).click();
  await expect(page.getByText(t.open.snoozedToast).first()).toBeVisible();
  await expect(open.getByText(t.open.snoozed.split("{")[0].trim())).toBeVisible();
  expect(value("select count(*) from alert where resolved_at is null and snoozed_until > now() + interval '23 hours';")).toBe("1");
});

test("a rule is edited and turned off, which resolves its alert", async () => {
  await page.goto("/alerts");
  const rules = page.getByRole("region", { name: t.rules.title });
  await rules.getByRole("link", { name: t.rules.editLabel.replace("{rule}", t.kinds.cpl_above.name) }).click();
  await expect(page).toHaveURL(/edit=/);
  const form = page.getByRole("form", { name: t.form.editTitle });
  await expect(form.getByLabel(t.form.unitCurrency.replace("{currency}", "PLN"))).toHaveValue("50");
  await form.getByLabel(t.form.active).uncheck();
  await form.getByRole("button", { name: t.form.save }).click();
  await expect(page).toHaveURL(/\/alerts$/);
  await expect(rules.getByRole("row").filter({ hasText: t.kinds.cpl_above.name })).toContainText(t.rules.off);
  cli("evaluate-alerts");
  await page.reload();
  await expect(page.getByText(t.open.emptyTitle).first()).toBeVisible();
  await page.locator("#resolved summary").click();
  await expect(page.getByRole("region", { name: t.resolved.title }).getByRole("row").filter({ hasText: t.kinds.cpl_above.name })).toContainText("PLN 100.00");
});

test("two rules are told apart on a phone, and deleting one says what goes with it or only turns it off", async () => {
  sql(`insert into alert_rule (kind, scope_account_id, threshold, window_days, channels) values ('cpl_above', '1001', 70, 7, '{email}');`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/alerts");
  const rules = page.getByRole("region", { name: t.rules.title });
  const row = (amount: string) => rules.getByRole("row").filter({ hasText: amount });
  // The rule of the tests before is off and has one alert; the new one is on and has none.
  const [old, fresh] = [row("PLN 50.00"), row("PLN 70.00")];
  for (const r of [old, fresh]) await expect(r.getByText(t.scope.account.replace("{name}", "Sklep Online")).first()).toBeVisible();
  await expect(old.getByText(t.rules.off, { exact: true }).first()).toBeVisible();
  const question = page.getByRole("alertdialog");
  const ask = (amount: string) => rules.getByRole("button", { name: new RegExp(`^${t.rules.deleteLabel.replace("{rule}", t.kinds.cpl_above.name)}, ${amount.replace(" ", "\\s")}`) }).click();
  const press = (name: string) => question.getByRole("button", { name, exact: true });

  await ask("PLN 70.00");
  await expect(press(en.common.cancel)).toBeFocused();
  await expect(question).not.toContainText("history");
  await press(t.rules.switchOff).click();
  await expect(toasts(page).getByText(t.rules.switchedOff).first()).toBeVisible();
  await expect(fresh.getByText(t.rules.off, { exact: true }).first()).toBeVisible();
  await ask("PLN 70.00");
  await expect(question).toBeVisible();
  await expect(press(t.rules.switchOff)).toHaveCount(0);
  await press(en.common.cancel).click();

  // One more alert than the question says: nothing is deleted, and the next question says it.
  await ask("PLN 50.00");
  await expect(question).toContainText("1 alert.");
  await expect(press(t.rules.switchOff)).toHaveCount(0);
  sql(`insert into alert (rule_id, subject_type, subject_id, value, threshold, resolved_at) select id, 'account', '1001', 90, 50, now() from alert_rule where threshold = 50;`);
  await press(t.rules.delete).click();
  await expect(toasts(page).getByText(en.errors.alert_rule_changed).first()).toBeVisible();
  await expect(question).toBeHidden();
  await ask("PLN 50.00");
  await expect(question).toContainText("2 alerts.");
  await press(t.rules.delete).click();
  await expect(old).toHaveCount(0);
  await expect(fresh).toBeVisible();
  expect(value("select count(*) from alert;")).toBe("0");
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("team report settings and a member's digest choice are saved", async () => {
  await page.goto("/settings/leads");
  const reports = page.getByRole("region", { name: en.leadSettings.reports.title });
  await expect(posted(reports, "timeZone")).toHaveValue("Europe/Warsaw");
  await reports.getByLabel(en.leadSettings.reports.slackWeekly).check();
  await reports.getByRole("button", { name: en.leadSettings.reports.save }).click();
  await expect(reports.getByRole("status")).toHaveText(en.leadSettings.reports.saved);

  await page.goto("/account");
  const card = page.getByRole("region", { name: en.account.notifications.title });
  await expect(posted(card, "digest")).toHaveValue("weekly");
  await expect(card.getByLabel(en.account.notifications.alerts)).toBeChecked();
  await choose(card, en.account.notifications.digest, "daily");
  await card.getByRole("button", { name: en.common.save }).click();
  await expect(card.getByRole("status")).toHaveText(en.account.notifications.saved);
  await page.reload();
  await expect(posted(page.getByRole("region", { name: en.account.notifications.title }), "digest")).toHaveValue("daily");
});

test("the daily digest sent by the worker command arrives with the numbers and the best ad's thumbnail, without lead details", async () => {
  test.setTimeout(180_000);
  // The worker reads the synced ads' thumbnails on its next tick.
  await expect.poll(() => value("select count(*) from ad where id = '7101' and thumbnail is not null;"), WORKER_TICK).toBe("1");
  expect(cli("send-digest", "--email", member.email, "--period", "daily")).toBe("sent");
  expect(cli("send-digest", "--email", member.email, "--period", "daily")).toBe("already_sent");
  const subject = /^Daily report: /;
  await expect.poll(async () => (await mails(member.email, subject)).length, { timeout: 30_000 }).toBe(1);
  const [mail] = await mails(member.email, subject);
  const body = plain(decodedBody(mail.source));
  // Yesterday: PLN 120.50 spent, one lead (ad 7101, which spent PLN 70.00 for it).
  expect(body).toContain("Spend: PLN 120.50");
  expect(body).toContain("Leads: 1");
  expect(body).toContain("Cost per lead: PLN 120.50");
  expect(body).toContain("Zima - karuzela: Cost per lead PLN 70.00");
  expect(mail.source).toMatch(/Content-ID: <ad-7101@adtsunami>/i);
  expect(body).toMatch(/cid:ad-7101@adtsunami/);
  for (const l of LEADS) {
    expect(body).not.toContain(l.email);
    expect(body).not.toContain(l.name);
  }
});

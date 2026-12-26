import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, type Member, openFields, posted, signIn, test, toasts } from "./fixtures";
import { compose, decodedBody, inbox, sql } from "./mail";

// Speed to lead (feature 009) against the fake Zernio and Slack (compose.dev.yaml, service fake-ads; SLACK_TEST_URL
// sends hooks.slack.com messages there): rotation and Slack settings, a webhook lead assigned and alerted by email and
// Slack, a follow-up reminder, quick views. Runs in the shared ads chain: it resets the fake and the lead tables.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const GOOD_KEY = "zernio-good-key-0001";
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SETTINGS = "'lead_routing', 'lead_alerts', 'slack'";
const s = en.leadSettings;
const l = en.leads;
const run = `${Date.now()}`;
const SLACK_URL = `https://hooks.slack.com/services/T0E2E/B0E2E/${run}`;
const LEAD = { name: "Ola Szybka", email: `ola.${run}@example.com` };
// The worker sends the outbox every minute.
const WORKER_TICK = { timeout: 120_000, intervals: [5_000] };

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const slackMessages = (): Promise<{ text: string; contentType: string }[]> => fake("/fake/slack");
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const mails = async (address: string, subject: string) => (await inbox(address).catch(() => [])).filter((m) => m.subject === subject);

let page: Page;
let member: Member;
let leadPath: string;

async function audit(path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${path}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  sql(
    `delete from lead; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from zernio_delivery; delete from app_setting where name in ('zernio', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native', ${SETTINGS}); update notification set sent_at = now() where sent_at is null;`,
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.205.0.1" } });
  page = await context.newPage();
  member = createMember("speed");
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
  const zernio = page.getByRole("region", { name: "Zernio" });
  await zernio.getByLabel("Zernio API key").fill(GOOD_KEY);
  await zernio.getByLabel("Your ADTsunami password").fill(member.password);
  await zernio.getByRole("button", { name: "Check and save" }).click();
  await expect(zernio.getByText(en.integrations.webhooks.state.active, { exact: true })).toBeVisible();
  await zernio.getByRole("button", { name: "Connect a business account" }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(zernio.getByText(/Connected through Zernio/)).toBeVisible();
});

test.afterAll(() => {
  // Later runs of the other lead specs expect no rotation and no Slack.
  sql(`delete from app_setting where name in (${SETTINGS});`);
});

test("the lead handling page sets the rotation and a Slack webhook that gets a test message", async () => {
  test.setTimeout(90_000);
  // An empty saved rotation: with none saved the page ticks every active member, and the local database can hold
  // hundreds left by other specs.
  sql(`insert into app_setting (name, value) values ('lead_routing', '{"enabled":false,"memberIds":[],"next":0}') on conflict (name) do update set value = excluded.value;`);
  await page.goto("/");
  await page.getByRole("navigation", { name: en.nav.label }).getByRole("link", { name: en.nav.leadSettings }).click();
  await expect(page.getByRole("heading", { name: s.title, level: 1 })).toBeVisible();

  // Only this member in the rotation (the local database holds members of other specs).
  const routing = page.getByRole("region", { name: s.routing.title });
  await routing.getByLabel(s.routing.enabled).check();
  await expect(routing.getByRole("group", { name: s.routing.members }).getByRole("checkbox", { checked: true })).toHaveCount(0);
  await routing.getByLabel(member.name, { exact: true }).check();
  await routing.getByRole("button", { name: s.routing.save }).click();
  await expect(routing.getByRole("status")).toHaveText(s.routing.saved);

  const alerts = page.getByRole("region", { name: s.alerts.title });
  await expect(alerts.getByLabel(s.alerts.sla)).toHaveValue("15");
  await expect(alerts.getByLabel(s.alerts.includeContact)).not.toBeChecked();

  const slack = page.getByRole("region", { name: s.slack.title });
  await slack.getByLabel(s.slack.url).fill("https://hooks.slack.com.evil.test/services/T/B/x");
  await slack.getByLabel("Your ADTsunami password").fill(member.password);
  await slack.getByRole("button", { name: s.slack.save }).click();
  await expect(slack.getByRole("alert")).toHaveText(en.errors.slack_url_invalid);
  // A webhook taken back at Slack: said here and on the dashboard, until a new one is saved.
  await slack.getByLabel(s.slack.url).fill("https://hooks.slack.com/services/T0E2E/B0E2E/gone");
  await slack.getByLabel("Your ADTsunami password").fill(member.password);
  await slack.getByRole("button", { name: s.slack.save }).click();
  await slack.getByRole("button", { name: s.slack.test }).click();
  const refused = slack.getByText(/^Slack refused our message on/);
  await expect(refused).toBeVisible();
  await page.goto("/");
  await page.getByRole("link", { name: /^Slack refused our last message/ }).click();
  await expect(refused).toBeVisible();
  await slack.getByLabel(s.slack.url).fill(SLACK_URL);
  await slack.getByLabel("Your ADTsunami password").fill(member.password);
  await slack.getByRole("button", { name: s.slack.save }).click();
  await expect(slack.getByText(s.slack.saved.replace("{last4}", run.slice(-4)))).toBeVisible();
  await expect(refused).toHaveCount(0);
  await slack.getByRole("button", { name: s.slack.test }).click();
  await expect(slack.getByRole("status")).toHaveText(s.slack.testSent);
  const messages = await slackMessages();
  expect(messages).toHaveLength(1);
  expect(messages[0].text).toBe(en.notifications.lead.slackTest);
  expect(messages[0].contentType).toBe("application/json");

  await page.goto("/team");
  await expect(page.getByRole("cell", { name: en.team.events.types.lead_routing_saved }).first()).toBeVisible();
  await expect(page.getByRole("cell", { name: en.team.events.types.slack_saved }).first()).toBeVisible();
  await audit("/settings/leads");
});

test("a webhook lead is assigned in turn, emailed to its owner and posted to Slack once, without contact details", async () => {
  test.setTimeout(150_000);
  const received = await fake("/fake/leads", {
    source: "zernio",
    accountId: value("select zernio_account_id from meta_connection where kind = 'zernio';"),
    isOrganic: true,
    fieldData: [
      { name: "full_name", values: [LEAD.name] },
      { name: "email", values: [LEAD.email] },
    ],
  });
  expect(received.status).toBe(200);

  await page.goto("/leads");
  const row = page.getByRole("main").getByRole("row").filter({ hasText: LEAD.email });
  await expect(row).toContainText(member.name);
  await expect(row).toContainText(/waiting \d+ min/);
  await row.getByRole("link", { name: LEAD.name }).click();
  await expect(page).toHaveURL(/\/leads\/[0-9a-f-]{36}$/);
  leadPath = new URL(page.url()).pathname;
  await expect(page.getByText(l.detail.history.ownerAuto.replace("{to}", member.name))).toBeVisible();

  const subject = en.notifications.lead.new.subject.replace("{form}", "Formularz zimowy");
  await expect.poll(async () => (await mails(member.email, subject)).length, WORKER_TICK).toBe(1);
  const [mail] = await mails(member.email, subject);
  const body = decodedBody(mail.source);
  expect(body).toContain(`${leadPath}`);
  expect(body).not.toContain(LEAD.email);
  await expect.poll(async () => (await slackMessages()).length, WORKER_TICK).toBe(2);
  const alert = (await slackMessages())[1].text;
  expect(alert).toContain(en.notifications.lead.new.heading);
  expect(alert).toContain(member.name);
  expect(alert).toContain(leadPath);
  expect(alert).not.toContain(LEAD.email);
  expect(alert).not.toContain(LEAD.name);
});

test("a follow-up is planned on the lead page and its reminder arrives by email", async () => {
  test.setTimeout(150_000);
  await page.goto(leadPath);
  const followUp = page.getByRole("region", { name: l.detail.followUp.title });
  await expect(followUp).toContainText(l.detail.followUp.none);
  await followUp.getByRole("button", { name: l.detail.followUp.in1h }).click();
  await expect(followUp).toContainText(l.detail.followUp.current.split("{")[0].trim());
  const history = page.locator("main section").filter({ has: page.getByRole("heading", { name: l.detail.history.title }) });
  await expect(history).toContainText(l.detail.history.followUpSet.replace("{actor}", member.name).split("{")[0].trim());

  // Now, in the browser's time zone: due at the worker's next tick.
  const now = await page.evaluate(() => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  });
  await followUp.getByLabel(l.detail.followUp.label).fill(now);
  await followUp.getByRole("button", { name: l.detail.followUp.save }).click();
  await expect(followUp.getByText(l.detail.followUp.overdue)).toBeVisible();

  const subject = en.notifications.lead.followUp.subject.replace("{form}", "Formularz zimowy");
  await expect.poll(async () => (await mails(member.email, subject)).length, WORKER_TICK).toBe(1);
});

test("quick views count the member's, uncontacted and due leads, and filter by waiting time", async () => {
  test.setTimeout(90_000);
  await page.goto("/leads");
  const views = page.getByRole("navigation", { name: l.viewsLabel });
  for (const view of ["all", "mine", "uncontacted", "today"] as const) {
    await expect(views.getByRole("link", { name: new RegExp(`^${l.views[view]}\\s*1 lead$`) })).toBeVisible();
  }
  const row = page.getByRole("main").getByRole("row").filter({ hasText: LEAD.email });
  await expect(row.getByText(l.followUpOverdue)).toBeVisible();

  await views.getByRole("link", { name: new RegExp(`^${l.views.uncontacted}`) }).click();
  await expect(page).toHaveURL(/view=uncontacted/);
  await expect(row).toBeVisible();
  await page.getByRole("navigation", { name: l.agesLabel }).getByRole("link", { name: l.ages["24h"] }).click();
  await expect(page).toHaveURL(/age=24h/);
  await expect(page.getByText(l.empty.noMatchTitle)).toBeVisible();
  await audit("/leads?view=uncontacted");

  // A logged contact takes the lead out of "Not contacted".
  await page.goto(leadPath);
  await page.getByRole("button", { name: l.detail.contact.save }).click();
  await expect(page.getByLabel(l.detail.stage, { exact: true })).toHaveText(l.stages.contacted);
  await page.goto("/leads?view=uncontacted");
  await expect(page.getByRole("navigation", { name: l.viewsLabel }).getByRole("link", { name: new RegExp(`^${l.views.uncontacted}\\s*0 leads$`) })).toBeVisible();
  await audit(leadPath);
});

test("a member chooses which lead emails they get on the Account page", async () => {
  await page.goto("/account");
  const card = page.getByRole("region", { name: en.account.notifications.title });
  await expect(posted(card, "leadAlerts")).toHaveValue("mine");
  await choose(card, en.account.notifications.leadAlerts, "all");
  await card.getByRole("button", { name: en.common.save }).click();
  await expect(card.getByRole("status")).toHaveText(en.account.notifications.saved);
  await page.reload();
  await expect(posted(page.getByRole("region", { name: en.account.notifications.title }), "leadAlerts")).toHaveValue("all");
});

import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, type Member, openFields, signIn, test, toasts } from "./fixtures";
import { compose, inbox, sql, knowLeads } from "./mail";

// Meeting booked and No-show (feature 017) against the fake Meta (e2e/fake-ads/server.mjs): Sklep Online (act_1001,
// PLN) is tracked and synced, so its last 7 days spent PLN 230.00 (campaign 9001 Zimowa wyprzedaż PLN 200.00, 9002
// Brand awareness PLN 30.00). Four leads of 9001 are stored directly, created now:
//
//   Mia Spotkanie   booked on the lead page, reminded, then a no-show
//   Ola Jutro       a meeting booked for tomorrow (stored)
//   Ewa Minione     a meeting 3 days ago, then qualified (stored)
//   Jan Bez         no meeting
//
// so 3 of 4 leads had a meeting (75 %), PLN 200.00 / 3 = PLN 66.67 per meeting (9002 is not for leads), and 2 of 3 came. Runs after the
// comparison spec in the shared ads chain and sets up all it needs, so it also runs alone (`--no-deps`).
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const SHOTS = "e2e/results/screenshots";
const l = en.leads;
const m = en.leads.detail.meeting;
const ts = en.stats;
const run = `${Date.now()}`;
const LEADS = { mia: "Mia Spotkanie", ola: "Ola Jutro", ewa: "Ewa Minione", jan: "Jan Bez" };
// The worker queues reminders and sends the outbox every minute.
const WORKER_TICK = { timeout: 150_000, intervals: [5_000] };
const UTC = "(now() at time zone 'utc')";

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
// Intl's no-break spaces and the line breaks between flex items as single spaces.
const plain = (s: string) => s.replace(/[\s\u00a0\u202f]+/g, " ").trim();

let page: Page;
let member: Member;
let miaPath: string;

/** Syncs a just-tracked account now; the running worker may take the claim first, so this waits for either. */
async function synced(accountId: string) {
  await expect
    .poll(() => {
      compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync");
      return value(`select last_synced_at is not null and sync_requested_at is null from ad_account where id = '${accountId}';`);
    })
    .toBe("t");
}

async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

const section = (title: string) => page.locator("main section").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
const tile = (scope: Locator, label: string) => scope.getByRole("group", { name: label, exact: true });
const leadRow = (name: string) => page.getByRole("main").getByRole("row").filter({ hasText: name });

/** `hours` from now as a datetime-local value in the browser's time zone. */
const localTime = (hours: number) =>
  page.evaluate((h) => {
    const d = new Date(Date.now() + h * 3_600_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }, hours);

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  sql(
    "delete from ad_score; delete from ad_window; delete from reach_cache; delete from lead; delete from ad; delete from adset; delete from ad_day; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name in ('zernio', 'zernio_webhook', 'lead_routing', 'lead_alerts', 'slack'); update notification set sent_at = now() where sent_at is null;",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.217.0.1" } });
  page = await context.newPage();
  member = createMember("meetings");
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
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill("0123456789abcdef0123456789abcdef");
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await synced("1001");

  const memberId = value(`select id from "user" where email = '${member.email}';`);
  const row = (key: string, name: string, ad: string, adset: string, extra: string) =>
    `('e2e-meetings-${run}-${key}', 'native', '${ad}', '${adset}', '9001', '1001', ${UTC}, now(), 'Formularz spotkań', '${name}', '${key}.${run}@example.com', '${memberId}', ${extra})`;
  sql(
    `insert into lead (meta_lead_id, source, ad_id, adset_id, campaign_id, ad_account_id, created_time, intake_at, form_name, full_name, email, owner_id, stage, first_contact_at, meeting_at, meeting_booked_at, qualified_at) values
      ${row("mia", LEADS.mia, "7101", "8101", `'contacted', ${UTC}, null, null, null`)},
      ${row("ola", LEADS.ola, "7102", "8101", `'meeting_booked', ${UTC}, ${UTC} + interval '1 day', ${UTC}, null`)},
      ${row("ewa", LEADS.ewa, "7103", "8102", `'qualified', ${UTC}, ${UTC} - interval '3 days', ${UTC}, ${UTC}`)},
      ${row("jan", LEADS.jan, "7101", "8101", `'contacted', ${UTC}, null, null, null`)};`,
  );
});

test("a meeting is booked from the lead page: the time is required, then shown, in the history and the badge", async () => {
  await page.goto("/leads");
  await leadRow(LEADS.mia).getByRole("link", { name: LEADS.mia }).click();
  await expect(page).toHaveURL(/\/leads\/[0-9a-f-]{36}$/);
  miaPath = new URL(page.url()).pathname;
  const stage = page.getByLabel(l.detail.stage, { exact: true });
  await expect(section(m.title)).toHaveCount(0);

  await choose(page, l.detail.stage, "meeting_booked");
  const dialog = page.getByRole("alertdialog", { name: m.dialogTitle });
  const time = dialog.getByLabel(m.dialogLabel);
  await expect(time).toHaveAttribute("required", "");
  await dialog.getByRole("button", { name: m.save }).click();
  // Without a time nothing is sent: the dialog stays and the stage does not move.
  await expect(dialog).toBeVisible();
  expect(await time.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  await expect(stage).toHaveText(l.stages.contacted);

  // The picker opens above the dialog: Playwright refuses a click on a day or a time that the dialog covers.
  await dialog.getByRole("button", { name: en.date.pick }).click();
  await page.getByRole("grid").getByRole("button", { disabled: false }).last().click();
  await page.getByRole("list", { name: en.date.time }).getByRole("button", { name: "10:00" }).click();
  await expect(time).not.toHaveValue("");
  await time.fill(await localTime(2));
  await dialog.getByRole("button", { name: m.save }).click();
  await expect(dialog).toBeHidden();
  await expect(stage).toHaveText(l.stages.meeting_booked);
  const meeting = section(m.title);
  await expect(meeting).toContainText(m.current.split("{")[0].trim());
  const history = section(l.detail.history.title);
  await expect(history).toContainText(l.detail.history.meetingSet.replace("{actor}", member.name).split("{")[0].trim());
  await expect(history).toContainText(l.detail.history.stage.replace("{actor}", member.name).replace("{from}", l.stages.contacted).replace("{to}", l.stages.meeting_booked));
  await expect(page.getByRole("main").locator("header").getByText(l.stages.meeting_booked)).toBeVisible();
  expect(value(`select meeting_booked_at is not null and meeting_at > now() at time zone 'utc' from lead where full_name = '${LEADS.mia}';`)).toBe("t");

  // Rescheduled to a new time: one more history entry.
  await meeting.getByLabel(m.label).fill(await localTime(3));
  await meeting.getByRole("button", { name: m.reschedule }).click();
  await expect(history.getByText(l.detail.history.meetingSet.replace("{actor}", member.name).split("{")[0].trim())).toHaveCount(2);
  await audit();
});

test("the meeting reminder arrives by email to the lead's owner before the meeting", async () => {
  test.setTimeout(180_000);
  await page.goto("/settings/leads");
  await expect(page.getByRole("region", { name: en.leadSettings.alerts.title }).getByLabel(en.leadSettings.alerts.meetingReminder)).toHaveValue("60");
  // 30 minutes ahead: inside the default 60-minute lead time, due at the worker's next tick.
  sql(`update lead set meeting_at = ${UTC} + interval '30 minutes', meeting_reminded_at = null where full_name = '${LEADS.mia}';`);
  const reminder = (subject: string) => subject.startsWith("Meeting ") && subject.endsWith(": Formularz spotkań");
  await expect.poll(async () => (await inbox(member.email).catch(() => [])).filter((mail) => reminder(mail.subject)).length, WORKER_TICK).toBe(1);
  const [mail] = (await inbox(member.email)).filter((mail) => reminder(mail.subject));
  expect(mail.source).toContain(miaPath);
  expect(mail.source).not.toContain(`mia.${run}@example.com`);
});

test("after the meeting time the lead asks whether it took place; No-show moves it on", async () => {
  sql(`update lead set meeting_at = ${UTC} - interval '3 hours' where full_name = '${LEADS.mia}';`);
  await page.goto("/leads");
  await expect(leadRow(LEADS.mia).getByText(l.meetingOutcome)).toBeVisible();
  await expect(leadRow(LEADS.ola).getByText(l.meetingOutcome)).toHaveCount(0);

  await page.goto(miaPath);
  const prompt = page.getByRole("region", { name: m.outcomeTitle });
  await expect(prompt).toBeVisible();
  await audit();
  await prompt.getByRole("button", { name: m.noShow }).click();
  const stage = page.getByLabel(l.detail.stage, { exact: true });
  await expect(stage).toHaveText(l.stages.no_show);
  await expect(prompt).toHaveCount(0);
  await expect(section(l.detail.history.title)).toContainText(l.stages.no_show);
  expect(value(`select stage || ' ' || (no_show_at is not null) from lead where full_name = '${LEADS.mia}';`)).toBe("no_show true");
});

test("the Meetings view lists upcoming meetings first, then past ones, and filters them", async () => {
  await page.goto("/leads");
  const views = page.getByRole("navigation", { name: l.viewsLabel });
  await views.getByRole("link", { name: new RegExp(`^${l.views.meetings}\\s*3 leads$`) }).click();
  await expect(page).toHaveURL(/view=meetings/);
  const names = () => page.getByRole("main").locator("tbody tr").getByRole("link");
  await expect(names()).toHaveText([LEADS.ola, LEADS.mia, LEADS.ewa]);
  await expect(leadRow(LEADS.ola)).toContainText(l.meetingAt.split("{")[0].trim());
  await expect(leadRow(LEADS.mia).getByText(l.stages.no_show)).toBeVisible();

  const times = page.getByRole("navigation", { name: l.meetingTimes.label });
  await times.getByRole("link", { name: l.meetingTimes.upcoming }).click();
  await expect(page).toHaveURL(/when=upcoming/);
  await expect(names()).toHaveText([LEADS.ola]);
  await times.getByRole("link", { name: l.meetingTimes.past }).click();
  await expect(names()).toHaveText([LEADS.mia, LEADS.ewa]);
  await audit();
  await choose(page, l.filters.owner, "mine");
  await expect(page).toHaveURL(/owner=mine/);
  await expect(page).toHaveURL(/when=past/);
  await expect(names()).toHaveText([LEADS.mia, LEADS.ewa]);
});

test("statistics and the dashboard count meetings and their cost", async () => {
  // The fake's ads lead to a website: once the worker has read that, their spend buys no leads of forms.
  knowLeads();
  // The breakdown shows its cost columns once the table has 64rem (DESIGN.md §5): a 1440 px screen.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/stats?scope=account%3A1001&period=7d");
  const tiles = page.getByRole("region", { name: ts.tiles.title });
  await expect(tile(tiles, ts.tiles.spend)).toContainText("PLN 230.00");
  await expect(tile(tiles, ts.tiles.meetings)).toContainText("3");
  await expect(tile(tiles, ts.tiles.meetingRate)).toContainText("75%");
  await expect(tile(tiles, ts.tiles.costPerMeeting)).toContainText("PLN 66.67");
  await expect(tile(tiles, ts.tiles.showRate)).toContainText("66.67%");
  const funnel = page.getByRole("list", { name: ts.funnel.listLabel });
  await expect(funnel.getByRole("listitem").filter({ hasText: ts.funnel.steps.meetings })).toContainText("3");
  const breakdown = page.getByRole("region", { name: ts.breakdown.title });
  await expect(breakdown.getByRole("columnheader", { name: ts.breakdown.columns.costPerMeeting })).toBeVisible();
  await expect(breakdown.getByRole("row").filter({ hasText: "Zimowa wyprzedaż" })).toContainText("PLN 66.67");

  await page.goto("/?scope=account%3A1001");
  const home = page.getByRole("region", { name: en.dashboard.tiles.title });
  await expect(home.getByRole("list", { name: en.dashboard.funnel.title }).getByRole("listitem").filter({ hasText: ts.funnel.steps.meetings })).toContainText("3");
  await expect(tile(home, ts.tiles.costPerMeeting)).toContainText("PLN 66.67");
  const waiting = page.getByRole("region", { name: en.dashboard.waiting.title });
  await expect(waiting.getByRole("link", { name: new RegExp(`^${en.dashboard.waiting.meetingsToday} \\d+$`) })).toHaveAttribute("href", "/leads?view=meetings&when=upcoming");
  await expect(waiting).not.toContainText(LEADS.ola);
});

test("the comparison panel shows meetings, their rate and cost, and the funnel step", async () => {
  // Costs by leads and meetings are shown only while the leads are known.
  knowLeads();
  const since = value("select min(day) from ad_day where ad_account_id = '1001';");
  const until = value("select max(day) from ad_day where ad_account_id = '1001';");
  await page.goto(`/compare?kind=campaign&a=9001&b=9002&from=${since}&to=${until}`);
  const kpi = page.getByRole("region", { name: en.compare.kpi.title, exact: true });
  const cells = async (header: string) =>
    (await kpi.getByRole("row").filter({ has: page.getByRole("rowheader", { name: header, exact: true }) }).getByRole("cell").allInnerTexts()).map(plain);
  await expect.poll(() => cells(en.compare.kpi.metrics.meetings)).toEqual(expect.arrayContaining(["3", "0"]));
  expect((await cells(en.compare.kpi.metrics.costPerMeeting))[0]).toBe("PLN 66.67");
  expect((await cells(en.compare.kpi.metrics.meetingRate))[0]).toBe("75%");
  const funnel = page.getByRole("region", { name: en.compare.funnel.title, exact: true });
  await expect(funnel.getByRole("rowheader", { name: en.compare.funnel.steps.meetings, exact: true })).toBeVisible();
  const significance = page.getByRole("region", { name: en.compare.significance.title, exact: true });
  await expect(significance.getByRole("rowheader", { name: en.compare.significance.rows.meetingRate })).toBeVisible();
});

test("screens at 390 and 1440 px", async () => {
  test.setTimeout(120_000);
  const pages = { lead: miaPath, meetings: "/leads?view=meetings", stats: "/stats?scope=account%3A1001&period=7d" };
  // The outcome prompt as a member meets it.
  sql(`update lead set stage = 'meeting_booked', meeting_at = ${UTC} - interval '3 hours' where full_name = '${LEADS.mia}';`);
  await page.emulateMedia({ colorScheme: "light" });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, path] of Object.entries(pages)) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}`).toBe(true);
      await page.screenshot({ path: `${SHOTS}/017-meetings-${name}-${width}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // Booking a meeting is a change of stage: re-picking the stage a lead already has changes nothing (a native select
  // fires no change either; only selectOption forced one), so the lead steps back to Contacted first.
  sql(`update lead set stage = 'contacted', meeting_at = null where full_name = '${LEADS.mia}';`);
  await page.goto(miaPath);
  await choose(page, l.detail.stage, "meeting_booked");
  await expect(page.getByRole("alertdialog", { name: m.dialogTitle })).toBeVisible();
  await audit();
  await page.screenshot({ path: `${SHOTS}/017-meetings-dialog-1440.png` });
});

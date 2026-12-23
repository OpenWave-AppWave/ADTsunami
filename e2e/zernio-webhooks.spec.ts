import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { createMember, expect, type Member, openFields, signIn, test, toasts } from "./fixtures";
import { compose, inbox, sql } from "./mail";

// Zernio webhooks against the fake Zernio (compose.dev.yaml, service fake-ads on 127.0.0.1:3002), which keeps the
// webhook ADTsunami creates and delivers signed events to the app. One Zernio key and one webhook exist per deployment,
// so these tests run in order and start from empty ads tables.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const GOOD_KEY = "zernio-good-key-0001";
const WEBHOOK_URL = new URL("/api/webhooks/zernio", process.env.BASE_URL ?? "http://localhost:3001").href;
const EVENTS = [
  "account.disconnected",
  "account.ads.initial_sync_completed",
  "account.ads.sync_failed",
  "account.ads.sync_recovered",
  "ad_account.status_changed",
  "campaign.status_changed",
  "lead.received",
];
const t = en.integrations.webhooks;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
/** The webhooks the fake Zernio holds, read through its API like ADTsunami does. */
const fakeWebhooks = (): Promise<{ id: string; url: string; events: string[]; isActive: boolean }[]> =>
  fetch(`${FAKE}/zernio/webhooks?limit=100`, { headers: { Authorization: `Bearer ${GOOD_KEY}` } })
    .then((r) => r.json())
    .then((r) => r.data);
const emit = (type: string, data: object, options: { id?: string; badSignature?: boolean } = {}): Promise<{ id: string; status: number | null }> =>
  fake("/fake/zernio/emit", { type, data, ...options });
/** One value from a single-column query (psql's unaligned, tuples-only output). */
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const BROKEN_SUBJECT = /A Meta connection needs reconnecting|Połączenie z Meta wymaga/;

let page: Page;
let member: Member;
let colleague: Member;

test.beforeAll(async ({ browser }) => {
  // Pending notifications of earlier specs would reach the members created here: mark them handled.
  sql(
    "delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from zernio_delivery; delete from app_setting where name in ('zernio', 'zernio_webhook'); update notification set sent_at = now() where sent_at is null;",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.201.0.1" } });
  page = await context.newPage();
  member = createMember("hooks");
  colleague = createMember("hooks-colleague");
  await signIn(page, member);

  // System mail on GreenMail, as password-reset.spec.ts sets it up: the notification emails go out through it.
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
});

const zernio = () => page.getByRole("region", { name: "Zernio" });

test("saving the Zernio key sets the webhook up without another click", async () => {
  await page.goto("/integrations");
  await zernio().getByLabel("Zernio API key").fill(GOOD_KEY);
  await zernio().getByLabel("Your ADTsunami password").fill(member.password);
  await zernio().getByRole("button", { name: "Check and save" }).click();
  await expect(zernio().getByText(/••••0001/)).toBeVisible();
  await expect(zernio().getByText(t.state.active, { exact: true })).toBeVisible();
  const hooks = await fakeWebhooks();
  expect(hooks).toHaveLength(1);
  expect(hooks[0]).toMatchObject({ url: WEBHOOK_URL, isActive: true });
  expect([...hooks[0].events].sort()).toEqual([...EVENTS].sort());
});

test("Send test: Zernio delivers it and the last event gets a time", async () => {
  await page.goto("/integrations");
  await expect(zernio().getByText(t.noEvents)).toBeVisible();
  await zernio().getByRole("button", { name: t.test }).click();
  await expect(page.getByText(t.delivered, { exact: true })).toBeVisible();
  await expect(zernio().getByText(/^Last event: .+/)).toBeVisible();
  await expect(zernio().getByText(t.noEvents)).toHaveCount(0);
});

let zernioAccountId: string;
let connectionId: string;

test("a campaign status change from Zernio shows on the account page", async () => {
  await page.goto("/integrations");
  await zernio().getByRole("button", { name: "Connect a business account" }).click();
  await expect(page.getByRole("heading", { name: "Fake Zernio login" })).toBeVisible();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(page).toHaveURL(/\/integrations\?zernio=ok/);
  await expect(zernio().getByText(/Connected through Zernio/)).toBeVisible();
  zernioAccountId = value("select zernio_account_id from meta_connection where kind = 'zernio';");
  connectionId = value("select id from meta_connection where kind = 'zernio';");
  expect(zernioAccountId).toMatch(/^zacc_/);

  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Zernio Shop" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Zernio Shop" })).toBeChecked();
  const synced = compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync").trim().split("\n").at(-1) ?? "{}";
  expect(JSON.parse(synced)).toMatchObject({ synced: 1 });
  await page.goto("/accounts/2001");
  // The account page also shows the ad analysis (feature 020); campaigns have their own section.
  const row = page.getByRole("region", { name: en.adAccount.campaignsTitle, exact: true }).getByRole("row", { name: /Zimowa wyprzedaż/ });
  await expect(row).toContainText(en.adAccount.campaignStatus.active);

  const delivered = await emit("campaign.status_changed", { object: { platformCampaignId: "9001", platformAdAccountId: "act_2001" }, status: { previous: "ACTIVE", current: "PAUSED" } });
  expect(delivered.status).toBe(200);
  await page.reload();
  await expect(row).toContainText(en.adAccount.campaignStatus.paused);
});

test("a delivery without a valid signature is refused and changes nothing; an oversize body gets 413", async ({ request }) => {
  const deliveries = value("select count(*) from zernio_delivery;");
  const unsigned = await request.post("/api/webhooks/zernio", { data: { id: "evt_x", type: "campaign.status_changed", data: {} } });
  expect(unsigned.status()).toBe(401);
  const forged = await emit("campaign.status_changed", { object: { platformCampaignId: "9001", platformAdAccountId: "act_2001" }, status: { previous: "PAUSED", current: "ACTIVE" } }, { badSignature: true });
  expect(forged.status).toBe(401);
  const oversize = await request.post("/api/webhooks/zernio", { headers: { "Content-Type": "application/json" }, data: `{"pad":"${"x".repeat(300 * 1024)}"}` });
  expect(oversize.status()).toBe(413);

  expect(value("select count(*) from zernio_delivery;")).toBe(deliveries);
  expect(value("select status from campaign where id = '9001';")).toBe("paused");
});

test("account.disconnected marks the connection at once and every active member gets one email", async () => {
  test.setTimeout(180_000);
  const first = await emit("account.disconnected", { object: { id: zernioAccountId } });
  expect(first.status).toBe(200);
  await page.goto("/integrations");
  await expect(zernio().getByText("Needs reconnect")).toBeVisible({ timeout: 10_000 });

  // A redelivery of the same event and a second disconnect: still one transition, so one email.
  expect((await emit("account.disconnected", { object: { id: zernioAccountId } }, { id: first.id })).status).toBe(200);
  expect((await emit("account.disconnected", { object: { id: zernioAccountId } })).status).toBe(200);
  expect(value(`select count(*) from notification where kind = 'connection_broken' and subject_id = '${connectionId}';`)).toBe("1");

  // The worker sends notifications every minute.
  const broken = async (address: string) => (await inbox(address).catch(() => [])).filter((m) => BROKEN_SUBJECT.test(m.subject));
  for (const address of [member.email, colleague.email]) await expect.poll(async () => (await broken(address)).length, { timeout: 120_000, intervals: [5_000] }).toBe(1);
  expect(value(`select count(*) from notification where kind = 'connection_broken' and subject_id = '${connectionId}' and sent_at is not null;`)).toBe("1");
});

test("a webhook Zernio turned off shows as such and Repair turns it back on", async () => {
  const [hook] = await fakeWebhooks();
  await fake(`/fake/zernio/webhooks/${hook.id}/state`, { isActive: false, disabledReason: "auto:consecutive_failures" });
  await page.goto("/integrations");
  await expect(zernio().getByText(t.state.turned_off_by_zernio, { exact: true })).toBeVisible();
  await zernio().getByRole("button", { name: t.repair }).click();
  await expect(zernio().getByText(t.state.active, { exact: true })).toBeVisible();
  expect(await fakeWebhooks()).toMatchObject([{ id: hook.id, isActive: true, url: WEBHOOK_URL }]);
});

test("Remove webhooks deletes it at Zernio and offers Set up again", async () => {
  await page.goto("/integrations");
  await zernio().getByRole("button", { name: t.remove }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.remove }).click();
  await expect(zernio().getByRole("button", { name: t.setUp })).toBeVisible();
  await expect.poll(async () => (await fakeWebhooks()).length).toBe(0);
});

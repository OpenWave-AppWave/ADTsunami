import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { accountSynced, choose, createMember, expect, type Member, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";
import { FAKE } from "./stack";

// Leads (feature 004) against the fake Zernio and Meta (compose.dev.yaml, service fake-ads): a
// Zernio lead arrives through `lead.received`, a native one through the worker's poll of the Page's form, and the worker
// reads each lead's ad and its thumbnail. One connection of each kind exists per deployment, so these tests run in order
// and start from empty ads and leads tables.
test.describe.configure({ mode: "serial" });

const GOOD_KEY = "zernio-good-key-0001";
const APP_ID = "1234567890";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";
const t = en.leads;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
/** Adds a lead to the fake source; a Zernio one is also delivered as `lead.received` (`status`: the app's answer). */
const addLead = (lead: { source: "zernio" | "native" } & Record<string, unknown>): Promise<{ status: number | null }> => fake("/fake/leads", lead);
/** One value from a single-column query (psql's unaligned, tuples-only output). */
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
// The worker runs the leads sync every minute: a lead's ad and thumbnail are read on the next tick.
const WORKER_TICK = { timeout: 90_000, intervals: [3_000] };

const run = `${Date.now()}`;
const ZERNIO_LEAD = { name: "Anna Kowalska", email: `anna.${run}@example.com`, phone: "+48500100200", budget: "10-20 tys. zł" };
const FOREIGN_EMAIL = `obcy.${run}@example.com`;
const NATIVE_LEAD = { name: "Piotr Nowak", email: `piotr.${run}@example.com` };
const CRM_LINK = "https://crm.example.com/deals/42";
const THUMB_ALT = t.thumbAlt.replace("{name}", "Zima -30% karuzela");

let page: Page;
let member: Member;
let leadPath: string;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  // Pending notifications of earlier specs would reach the member created here: mark them handled.
  sql(
    "delete from lead; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from zernio_delivery; delete from app_setting where name in ('zernio', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native'); update notification set sent_at = now() where sent_at is null;",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.202.0.1" }, acceptDownloads: true });
  page = await context.newPage();
  member = createMember("leads");
  await signIn(page, member);

  // Zernio: the key (which sets the webhook up with `lead.received`), the hosted login, Zernio Shop tracked and synced.
  await page.goto("/integrations");
  const zernio = page.getByRole("region", { name: "Zernio" });
  await zernio.getByLabel("Zernio API key").fill(GOOD_KEY);
  await zernio.getByLabel("Your ADTsunami password").fill(member.password);
  await zernio.getByRole("button", { name: "Check and save" }).click();
  await expect(zernio.getByText(en.integrations.webhooks.state.active, { exact: true })).toBeVisible();
  await zernio.getByRole("button", { name: "Connect a business account" }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(zernio.getByText(/Connected through Zernio/)).toBeVisible();
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Zernio Shop" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Zernio Shop" })).toBeChecked();
  await accountSynced(value, "2001");

  // Native, as meta-connection.spec.ts saves it: the good token also holds the lead permissions.
  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill(APP_ID);
  await meta.getByLabel("App secret", { exact: true }).fill(APP_SECRET);
  await meta.getByLabel("Access token", { exact: true }).fill(GOOD_TOKEN);
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();
});

const leadRow = (text: string) => page.getByRole("main").getByRole("row").filter({ hasText: text });
/** A section of the lead page by its heading. */
const section = (heading: string) => page.locator("main section").filter({ has: page.getByRole("heading", { name: heading }) });
/** A history entry by this member, as the page words it: the template up to the first value not given (e.g. a formatted amount). */
function entry(template: string, values: Record<string, string>) {
  const filled = template.replace("{actor}", member.name).replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
  return filled.split(/\{\w+\}/)[0].trim();
}

/** Downloads the export of the list as the page shows it (the Export CSV link carries the current filter). */
async function exportShown(): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: t.export }).click()]);
  return readFileSync(await download.path(), "utf8");
}

/**
 * The image loads from the app: the browser decoded it, and the source it settled on (the stored preview, else the
 * thumbnail) answers 200 with an image.
 */
async function expectImageLoads(image: Locator) {
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  const src = await image.getAttribute("src");
  expect(src).toMatch(/^\/api\/ads\/[^/]+\/(media\/0\?small|thumbnail)$/);
  const response = await page.request.get(new URL(src ?? "", page.url()).href);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/^image\//);
}

test("a Zernio lead for an ad of a tracked ad account appears with its contact data, ad and thumbnail", async () => {
  test.setTimeout(150_000);
  const received = await addLead({
    source: "zernio",
    accountId: value("select zernio_account_id from meta_connection where kind = 'zernio';"),
    adId: "7001",
    adsetId: "8001",
    campaignId: "9001",
    fieldData: [
      { name: "full_name", values: [ZERNIO_LEAD.name] },
      { name: "email", values: [ZERNIO_LEAD.email] },
      { name: "phone_number", values: [ZERNIO_LEAD.phone] },
      { name: "jaki_budzet", values: [ZERNIO_LEAD.budget] },
    ],
  });
  expect(received.status).toBe(200);

  // Stored at once; the ad's name and thumbnail follow on the worker's next tick, within a minute.
  await page.goto("/leads");
  await expect(leadRow(ZERNIO_LEAD.email)).toBeVisible();
  // Counted only once a real image has loaded: before hydration the box is a named tile, and a missing preview falls
  // through to the thumbnail.
  const loaded = () =>
    leadRow(ZERNIO_LEAD.email)
      .locator(`img[alt="${THUMB_ALT}"]`)
      .evaluateAll((els) => els.filter((e) => (e as HTMLImageElement).complete && (e as HTMLImageElement).naturalWidth > 0).length);
  await expect
    .poll(async () => {
      await page.reload();
      return expect.poll(loaded, { timeout: 3_000 }).toBe(1).then(() => 1, () => 0);
    }, WORKER_TICK)
    .toBe(1);
  const row = leadRow(ZERNIO_LEAD.email);
  await expect(row).toContainText(ZERNIO_LEAD.name);
  await expect(row).toContainText("Zimowa wyprzedaż");
  await expect(row).toContainText("Zima -30% karuzela");
  await expectImageLoads(row.getByRole("img", { name: THUMB_ALT }));
});

test("a lead for an ad of an ad account no connection reaches never appears", async () => {
  test.setTimeout(150_000);
  const received = await addLead({
    source: "zernio",
    accountId: value("select zernio_account_id from meta_connection where kind = 'zernio';"),
    adId: "7002",
    adsetId: "8002",
    campaignId: "9901",
    fieldData: [
      { name: "full_name", values: ["Obcy Lead"] },
      { name: "email", values: [FOREIGN_EMAIL] },
    ],
  });
  expect(received.status).toBe(200);
  // Hidden while its ad is unknown; once the worker reads the ad (of act_3001), the lead is deleted.
  await expect.poll(() => value("select ad_account_id from ad where id = '7002' and fetched_at is not null;"), WORKER_TICK).toBe("3001");
  expect(value(`select count(*) from lead where email = '${FOREIGN_EMAIL}';`)).toBe("0");
  await page.goto(`/leads?q=${encodeURIComponent(FOREIGN_EMAIL)}`);
  await expect(page.getByRole("main")).not.toContainText(FOREIGN_EMAIL);
  await page.goto("/leads");
  await expect(leadRow(ZERNIO_LEAD.email)).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(FOREIGN_EMAIL);
});

test("a member works the lead: answers, a call, Qualified with In CRM, owner, Won; the history lists each step", async () => {
  await page.goto("/leads");
  await leadRow(ZERNIO_LEAD.email).getByRole("link", { name: ZERNIO_LEAD.name }).click();
  await expect(page).toHaveURL(/\/leads\/[0-9a-f-]{36}$/);
  leadPath = new URL(page.url()).pathname;
  await expect(page.getByRole("heading", { name: ZERNIO_LEAD.name, level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: ZERNIO_LEAD.email })).toHaveAttribute("href", `mailto:${ZERNIO_LEAD.email}`);
  const answers = section(t.detail.answersTitle);
  await expect(answers).toContainText("jaki budzet");
  await expect(answers).toContainText(ZERNIO_LEAD.budget);
  const history = section(t.detail.history.title);
  const stage = page.getByLabel(t.detail.stage, { exact: true });

  // The first logged contact sets the first contact time and moves a New lead to Contacted.
  await expect(page.getByText(t.detail.notContacted)).toBeVisible();
  await choose(page, t.detail.contact.kind, "call");
  await page.getByRole("button", { name: t.detail.contact.save }).click();
  await expect(stage).toHaveText(t.stages.contacted);
  await expect(page.getByText(t.detail.notContacted)).toHaveCount(0);
  await expect(history).toContainText(entry(t.detail.history.contact, { kind: t.detail.contact.kinds.call }));
  await expect(history).toContainText(entry(t.detail.history.stage, { from: t.stages.new, to: t.stages.contacted }));
  // Pressed once more right after it was saved: still that contact.
  const answer = () => page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(leadPath));
  const contacts = () => value(`select count(*) from lead_event where type = 'contact' and lead_id = '${leadPath.split("/").at(-1)}';`);
  const again = answer();
  await page.getByRole("button", { name: t.detail.contact.save }).click();
  await again;
  await expect(toasts(page).getByText(t.detail.contact.already)).toBeVisible();
  expect(contacts()).toBe("1");

  await choose(page, t.detail.stage, "qualified");
  await expect(history).toContainText(entry(t.detail.history.stage, { from: t.stages.contacted, to: t.stages.qualified }));

  await page.getByLabel(t.detail.crm.label, { exact: true }).check();
  await page.getByLabel(t.detail.crm.ref).fill(CRM_LINK);
  await page.getByRole("button", { name: t.detail.crm.save }).click();
  await expect(history).toContainText(entry(t.detail.history.crmOn, {}));
  await expect(page.locator(`main a[href="${CRM_LINK}"]`)).toHaveAttribute("rel", /noopener/);

  await page.getByRole("button", { name: t.detail.takeIt }).click();
  await expect(history).toContainText(entry(t.detail.history.ownerSet, { to: member.name }));

  // Won asks for the value; the currency defaults to the ad account's.
  await choose(page, t.detail.stage, "won");
  const won = page.getByRole("alertdialog", { name: t.detail.won.title });
  await won.getByLabel(t.detail.won.value).fill("15000");
  await won.getByRole("button", { name: t.detail.won.save }).click();
  await expect(stage).toHaveText(t.stages.won);
  await expect(history).toContainText(entry(t.detail.history.stage, { from: t.stages.qualified, to: t.stages.won }));
  await expect(history).toContainText(entry(t.detail.history.valueSet, {}));
  await expect(history).toContainText("15,000");

  // Mine: the owner's list holds it.
  await page.goto("/leads");
  await choose(page, t.filters.owner, "mine");
  await expect(page).toHaveURL(/owner=mine/);
  await expect(leadRow(ZERNIO_LEAD.email)).toBeVisible();
});

test("a lead is taken out of the statistics on its page, and from the list one by one or picked, with a way back @critical", async () => {
  const c = t.counting;
  await page.goto(leadPath);
  const card = section(c.title);
  await card.getByRole("button", { name: c.takeOut }).click();
  await expect(card.getByText(c.badge, { exact: true })).toBeVisible();
  await expect(section(t.detail.history.title)).toContainText(entry(t.detail.history.notCounted, {}));

  // Still on the list, marked, and in a view of its own.
  await page.goto("/leads");
  const row = leadRow(ZERNIO_LEAD.email);
  await expect(row.getByText(c.badge, { exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: t.viewsLabel }).getByRole("link", { name: new RegExp(`^${t.views.excluded}`) }).click();
  await expect(page).toHaveURL(/view=excluded/);
  await expect(row).toBeVisible();
  const named = (action: string) => c.named.replace("{action}", action).replace("{name}", ZERNIO_LEAD.name);
  await row.getByRole("button", { name: named(c.putBack) }).click();
  await expect(row).toHaveCount(0);

  // Picked on the list, then taken back from the message.
  await page.goto("/leads");
  await row.getByRole("checkbox").check();
  await page.getByRole("region", { name: t.send.selection }).getByRole("button", { name: c.takeOut }).click();
  await expect(row.getByText(c.badge, { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: t.send.selection })).toHaveCount(0);
  await page.getByRole("button", { name: en.toast.undo }).click();
  await expect(row.getByText(c.badge, { exact: true })).toHaveCount(0);
  await expect(section(c.title)).toHaveCount(0);
});

test("Export CSV downloads the current filter with a header row", async () => {
  await page.goto("/leads?owner=mine");
  const csv = await exportShown();
  const [header, ...rows] = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  expect(header.replaceAll("\"", "")).toMatch(/^created_time,meta_lead_id,stage,full_name,email,/);
  expect(rows.length).toBeGreaterThanOrEqual(1);
  expect(csv).toContain(ZERNIO_LEAD.email);
});

test("Delete erases the lead: it shows as Deleted lead and its email is gone from the page and a new export", async () => {
  await page.goto(leadPath);
  await page.getByRole("button", { name: t.detail.delete.button }).click();
  // What goes, and what stays: mentions elsewhere, which assistants read too.
  await expect(page.getByRole("alertdialog")).toContainText(t.detail.delete.body);
  await page.getByRole("alertdialog").getByRole("button", { name: t.detail.delete.confirm }).click();
  await expect(page.getByRole("heading", { name: t.deleted, level: 1 })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(ZERNIO_LEAD.email);
  await page.goto("/leads?owner=mine");
  await expect(leadRow(t.deleted)).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(ZERNIO_LEAD.email);
  expect(await exportShown()).not.toContain(ZERNIO_LEAD.email);
});

test("a native lead of the Page's form appears after the worker's poll", async () => {
  test.setTimeout(180_000);
  await addLead({
    source: "native",
    ad_id: "7003",
    ad_name: "Sklep Online - formularz",
    adset_id: "8003",
    campaign_id: "9101",
    field_data: [
      { name: "full_name", values: [NATIVE_LEAD.name] },
      { name: "email", values: [NATIVE_LEAD.email] },
    ],
  });
  // Polls run every 5 minutes, each form's too: make both due on every check (a poll that just ran would push them out again).
  await expect
    .poll(async () => {
      sql("update app_setting set value = jsonb_set(value::jsonb - 'seenAt', '{polledAt}', '0')::text where name = 'leads_cursor_native';");
      await page.goto("/leads");
      // The list streams in after the load event: count only once the page has rendered (slow under load).
      await page.getByLabel(t.filters.owner).waitFor();
      return leadRow(NATIVE_LEAD.email).count();
    }, { timeout: 150_000, intervals: [5_000] })
    .toBe(1);
  await expect(leadRow(NATIVE_LEAD.email)).toContainText(NATIVE_LEAD.name);
  await expect(leadRow(NATIVE_LEAD.email)).toContainText("Sklep Online - formularz");
});

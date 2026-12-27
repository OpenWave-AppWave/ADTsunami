import en from "../messages/en.json" with { type: "json" };
import { accountSynced, createMember, expect, nextStep, openFields, saveKey, signIn, test, toasts } from "./fixtures";
import { compose, knowLeads, sql } from "./mail";
import { FAKE } from "./stack";

// The page never scrolls sideways (DESIGN.md §5), nor down past its content: every main page at six widths. Scroll boxes inside it (tables, tab rows,
// carousels) may; the document may not. Every kind of record its detail pages open is made first: a tracked ad account
// with its campaigns and ads, a lead, and a new ad published to the fake Meta.
test.describe.configure({ mode: "serial" });

const WIDTHS = [320, 390, 768, 1024, 1440, 1920];
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

function pages() {
  const one = (statement: string) => {
    const [id] = value(statement).split("\n");
    if (!id) throw new Error(`No record for a page: ${statement}`);
    return id;
  };
  const lead = one("select id from lead where erased_at is null order by received_at desc limit 1");
  const account = one("select id from ad_account order by tracked desc, id limit 1");
  const ad = one("select id from ad order by id limit 1");
  const campaign = one("select id from campaign order by id limit 1");
  const other = one("select id from campaign order by id offset 1 limit 1");
  const brief = one("select brief_id from ad_publish where brief_id is not null order by created_at desc limit 1");
  const publish = one("select id from ad_publish order by created_at desc limit 1");
  return [
    "/",
    "/leads",
    "/leads?view=meetings",
    `/leads/${lead}`,
    "/campaigns",
    "/campaigns?level=ad",
    "/campaigns?level=ad&view=cards",
    "/campaigns?view=cards",
    "/campaigns/forms",
    "/campaigns/forms/new",
    "/accounts",
    `/accounts/${account}`,
    "/analysis",
    // The ad analysis (feature 020): lanes, quadrant and the table by default; the same ads as cards.
    "/analysis/details",
    "/analysis/details?view=cards",
    `/ads/${ad}`,
    `/campaigns/${campaign}`,
    "/stats",
    // The most rows a chart's hidden table has: a row a day up to 45 days, then one a week.
    `/stats?period=custom&since=${daysAgo(44)}&until=${daysAgo(0)}`,
    "/stats?period=90d",
    `/compare?a=${campaign}&b=${other}`,
    "/manager",
    "/manager?tab=tests",
    "/manager?tab=offer",
    "/manager?tab=settings",
    "/winners",
    "/alerts",
    "/changes",
    "/generator",
    "/generator/new",
    // A step an ad has not reached shows the one it has.
    ...["offer", "text", "image", "place", "check"].map((step) => `/generator/${brief}?step=${step}`),
    `/generator/publish/${publish}`,
    "/inspirations",
    "/inspirations/competitors",
    "/inspirations/saved",
    "/integrations",
    "/settings/leads",
    "/team",
    "/account",
  ];
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  sql(
    "delete from ad_publish; delete from ad_score; delete from ad_window; delete from ad_day; delete from campaign_day; delete from ad; delete from adset; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from app_setting where name in ('zernio', 'zernio_webhook', 'publish_pages');",
  );
  await fetch(`${FAKE}/__reset`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.229.0.1" } });
  const page = await context.newPage();
  const member = createMember("records");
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
  await saveKey(page, "runware", member);
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await accountSynced(value, "1001");
  sql(
    `insert into lead (meta_lead_id, source, ad_id, adset_id, campaign_id, ad_account_id, created_time, intake_at, full_name, email) values ('e2e-responsive-${Date.now()}', 'native', '7101', '8101', '9001', '1001', now() at time zone 'utc', now(), 'Aleksandra Szeroka-Długonazwiskowa', 'aleksandra@example.com');`,
  );
  knowLeads();
  sql("update ad_account set stored_since = current_date - 120 where id = '1001';");

  const { place, check, image, offer } = en.newAd;
  await page.goto("/generator/new?account=1001");
  await page.getByLabel(offer.label, { exact: true }).fill("Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.");
  await nextStep(page, "text", offer.write);
  await expect(page.getByRole("radio").first()).toBeChecked({ timeout: 60_000 });
  await nextStep(page, "image");
  await page.getByRole("button", { name: "Generate a picture" }).click();
  await expect(page.getByRole("radio", { name: image.generated.replace("{n}", "1") })).toBeChecked({ timeout: 90_000 });
  await nextStep(page, "place");
  await page.getByLabel(place.budget.replace("{currency}", "PLN")).fill("50");
  await page.getByRole("button", { name: new RegExp(`^${en.newAd.change}\\W+${place.form.title}$`) }).click();
  await page.getByLabel(place.form.privacy).fill("https://ogrody.example/prywatnosc");
  await page.getByText(place.more.title, { exact: true }).click();
  await page.getByLabel(place.more.website).fill("https://ogrody.example/oferta");
  await nextStep(page, "check");
  const summary = page.getByRole("form", { name: check.form });
  await expect(summary).toBeVisible();
  for (const note of await summary.getByRole("checkbox").all()) await note.check();
  await page.getByRole("button", { name: check.create }).click();
  await expect(page).toHaveURL(/\/generator\/publish\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByText(en.publish.result.states.created, { exact: true })).toBeVisible();
  // Every kind of change the history words, with a name as long as Ads Manager takes; one failed, one nobody knows the end of.
  const long = "Zima 2026 | Leady | Polska 25-45 | Automatyczne_nawadnianie_i_roboty_koszące_bez_spacji | kopia 3";
  const changes = [
    ["campaign", "9001", "status", "active", "paused", "applied", null],
    ["campaign", "9001", "lifetime_budget", "", "123456789000", "failed", "change_unknown"],
    ["adset", "8101", "daily_budget", "5000", "1250000000", "failed", "provider_limit"],
    ["adset", "8101", "edit", JSON.stringify({ name: "Polska 25-45" }), JSON.stringify({ name: long }), "applied", null],
    ["ad", "7101", "copy", JSON.stringify({ name: "Zima - karuzela" }), long, "applied", null],
    ["ad", "7102", "delete", "paused", "archived", "applied", null],
  ];
  const text = (value: string | null) => (value === null ? "null" : `'${value}'`);
  for (const [type, id, field, before, after, state, error] of changes) {
    const key = `e2e-responsive-${Date.now()}-${field}-${type}`;
    sql(`insert into ad_change (connection_id, source, ad_account_id, campaign_id, object_type, object_id, object_name, field, before, after, currency, requested_by, idempotency_key)
        select id, 'native', '1001', '9001', '${type}', '${id}', '${long}', '${field}', '${before}', '${after}', 'PLN', (select id from "user" where email = '${member.email}'), '${key}' from meta_connection where kind = 'native';
      update ad_change set state = '${state}', applied_at = ${state === "applied" ? "now()" : "null"}, error_code = ${text(error)} where idempotency_key = '${key}';`);
  }
  expect(value(`select count(*) from ad_change where idempotency_key like 'e2e-responsive-%' and requested_by = (select id from "user" where email = '${member.email}');`)).toBe(String(changes.length));
  await context.close();
});

test("no page scrolls sideways or past its end at any width", async ({ page, browser }) => {
  test.setTimeout(15 * 60_000);
  await signIn(page, createMember("responsive"));
  const wide: string[] = [];
  const check = async (target: typeof page, path: string) => {
    for (const width of WIDTHS) {
      await target.setViewportSize({ width, height: width < 768 ? 844 : 900 });
      await target.goto(path);
      await target.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
      const over = await target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) wide.push(`${path} @${width}px: ${over}px wider`);
      const below = await target.evaluate(() => {
        const end = (document.querySelector("main")?.getBoundingClientRect().bottom ?? -Infinity) + window.scrollY;
        return end === -Infinity ? null : Math.floor(document.documentElement.scrollHeight - Math.max(end, document.documentElement.clientHeight));
      });
      if (below === null) wide.push(`${path}: no <main>`);
      else if (below > 0) wide.push(`${path} @${width}px: ${below}px of nothing below`);
    }
  };
  for (const path of pages()) await check(page, path);
  const signedOut = await browser.newPage();
  for (const path of ["/sign-in", "/forgot-password"]) await check(signedOut, path);
  await signedOut.close();
  expect(wide).toEqual([]);
});

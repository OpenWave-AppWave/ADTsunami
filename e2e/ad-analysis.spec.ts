import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, choose, createMember, expect, type FakeRequest, signIn, test, toasts } from "./fixtures";
import { compose, knowLeads, sql } from "./mail";

// Ad analysis, phase A (feature 020) against the fake Meta (e2e/fake-ads/server.mjs). Sklep Online (act_1001, native) is
// tracked and synced: the video ad 7102 ("Zima - wideo") has PLN 55.50, 4,000 impressions and 105 clicks over the two
// synced days, so the fake's new fields give 63 link clicks, 42 landing page views, 1,200 3-second plays and 400
// ThruPlays (hook rate 30 %, hold rate 33.33 %, CPM PLN 13.88). Its breakdowns are the fake's fixed three segments per
// dimension. Older data exists back to the first day of the month two months before this one (UTC), and the month
// before that is empty. Runs in the shared ads chain (it resets the ads tables and the fake).
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const tb = en.adAccount.backfill;
const tm = en.ads.page.metrics;
const tp = en.ads.breakdown;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const adsSync = () => JSON.parse(compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync").trim().split("\n").at(-1) ?? "{}");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

let page: Page;
let memberEmail: string;

async function audit() {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, `${page.url()}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

/** The value of a result figure on the ad page, as a screen reader hears it: a Figure is a group named by its label, and
 * its AnimatedNumber keeps the digits it rolls aria-hidden beside one sr-only copy of the formatted value. */
const tile = (label: string) =>
  page.getByRole("region", { name: en.ads.page.resultsTitle }).getByRole("group", { name: label, exact: true }).locator("[data-numeric] .sr-only");

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  // Leads stay (the responsive spec at the end of the chain opens one); ad accounts cascade to their days, backfill
  // and cached breakdowns.
  sql(
    "delete from ad_score; delete from ad_window; delete from reach_cache; delete from ad_day; delete from campaign_day; delete from adset; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from app_setting where name in ('zernio', 'zernio_webhook');",
  );
  // Earlier specs edited these ads today, and an ad changed within the period gets no verdict.
  sql("set session_replication_role = replica; update ad_change set requested_at = requested_at - interval '1 year', applied_at = applied_at - interval '1 year'; set session_replication_role = origin;");
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.220.0.1" } });
  page = await context.newPage();
  const member = createMember("analysis");
  memberEmail = member.email;
  await signIn(page, member);

  await page.goto("/integrations");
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
  await expect
    .poll(() => {
      adsSync();
      return value("select count(*) from ad_day where ad_account_id = '1001';");
    })
    .toBe("7");
});

test("the ad page shows link clicks, landing page views, CPM and the video's hook and hold rates", async () => {
  await page.goto("/ads/7102");
  await expect(page.getByRole("heading", { name: "Zima - wideo", level: 1 })).toBeVisible();
  // Hook and hold rate show for video ads: read the creative now (the worker would within minutes).
  await page.getByRole("button", { name: en.ads.page.refresh }).click();
  await expect(page.getByText(en.ads.page.refreshed).first()).toBeVisible();
  await page.reload();
  await expect(tile(tm.linkClicks)).toHaveText("63");
  await expect(tile(tm.landingPageViews)).toHaveText("42");
  await expect(tile(tm.linkCtr)).toHaveText(/^1\.5[78]%$/);
  expect(plain(await tile(tm.cpm).innerText())).toBe("PLN 13.88");
  await expect(tile(tm.hookRate)).toHaveText("30%");
  await expect(tile(tm.holdRate)).toHaveText("33.33%");
});

test("the Breakdown panel reads placement, age and gender only when asked, with the note about CRM leads", async () => {
  await page.goto("/ads/7102");
  const panel = page.getByRole("region", { name: tp.title });
  await expect(panel.getByText(tp.intro)).toBeVisible();
  const reads = async () => ((await fake("/__log")) as FakeRequest[]).filter((r) => r.path === "/meta/act_1001/insights" && r.query.includes("breakdowns")).length;
  expect(await reads()).toBe(0);

  await panel.getByRole("button", { name: tp.show }).click();
  const table = panel.getByRole("table", { name: "Breakdown by Placement" });
  await expect(table.locator("tbody tr")).toHaveCount(3);
  // Ocean: no middot between platform and placement; the platform steps back in tone instead.
  await expect(table.getByRole("row", { name: /Facebook Feed/ })).toContainText("PLN 60.00");
  await expect(table.getByRole("row", { name: /Instagram Stories/ })).toBeVisible();
  await expect(table.getByRole("row", { name: /Instagram Reels/ })).toContainText("—");
  await expect(panel.getByText(new RegExp(escape(tp.crmNote)))).toBeVisible();
  // The dimension is an Ocean SegmentedControl: a radio group, the chosen one checked.
  await expect(panel.getByRole("radio", { name: tp.dimensions.placement })).toHaveAttribute("aria-checked", "true");
  await audit();

  await panel.getByRole("radio", { name: tp.dimensions.age }).click();
  const ages = panel.getByRole("table", { name: "Breakdown by Age" });
  await expect(ages.locator("tbody tr").first()).toContainText("25-34");
  await expect(ages.locator("tbody tr")).toHaveCount(3);
  await panel.getByRole("radio", { name: tp.dimensions.gender }).click();
  const genders = panel.getByRole("table", { name: "Breakdown by Gender" });
  await expect(genders.locator("tbody tr").first()).toContainText(tp.genders.female);
  await expect(genders.getByRole("row", { name: new RegExp(tp.genders.male) })).toBeVisible();
  // Each dimension is read once; going back to one already shown reads nothing.
  await panel.getByRole("radio", { name: tp.dimensions.placement }).click();
  await expect(table).toBeVisible();
  expect(await reads()).toBe(3);
});

test("a breakdown of an ad account the team does not track is refused", async () => {
  const today = value("select to_char(now() at time zone 'Europe/Warsaw', 'YYYY-MM-DD');");
  const response = await page.request.get(`/api/breakdowns?account=2001&level=account&dimension=age&since=${today}&until=${today}`);
  expect(response.status()).toBe(404);
  expect(await response.json()).toEqual({ ok: false, error: "not_found" });
});

test("Fetch older data fills older months on the account page without touching the synced window", async () => {
  const windowSince = value("select min(day) from ad_day where ad_account_id = '1001';");
  const windowRows = `select string_agg(ad_id || '@' || day || '@' || fetched_at, ',' order by ad_id, day) from ad_day where ad_account_id = '1001' and day >= '${windowSince}';`;
  const before = value(windowRows);
  // The account waits (as after a rate limit), so the run stays in progress until the test lets it go on.
  sql("update ad_account set wait_until = now() + interval '1 hour' where id = '1001';");
  await page.goto("/accounts/1001");
  const section = page.getByRole("region", { name: tb.title });
  await expect(section.getByText(tb.intro)).toBeVisible();
  await audit();
  await section.getByRole("button", { name: tb.request }).click();
  await expect(page.getByText(tb.requested).first()).toBeVisible();
  await expect(section.getByRole("status")).toHaveText(tb.starting);
  await expect(section.getByRole("button", { name: tb.request })).toHaveCount(0);
  adsSync();
  expect(value("select status || ' ' || coalesce(fetched_since::text, '-') from ad_backfill where ad_account_id = '1001';")).toBe("running -");

  sql("update ad_account set wait_until = null where id = '1001';");
  // The worker reads up to 3 months a round, back to Meta's 37 (12 rounds); the CLI runs a round now (the worker may run one meanwhile).
  test.setTimeout(180_000);
  await expect
    .poll(
      () => {
        adsSync();
        return value("select status from ad_backfill where ad_account_id = '1001';");
      },
      { timeout: 150_000 },
    )
    .toBe("done");
  const now = new Date();
  const oldest = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1));
  expect(value("select min(day) from ad_day where ad_account_id = '1001';")).toBe(oldest.toISOString().slice(0, 10));
  expect(value(windowRows)).toBe(before);
  expect(Number(value(`select count(*) from ad_day where ad_account_id = '1001' and day < '${windowSince}' and link_clicks is not null;`))).toBeGreaterThanOrEqual(4);

  await page.reload();
  const date = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" }).format(oldest);
  await expect(section.getByText(tb.done.replace("{date}", date))).toBeVisible();
  await expect(section.getByRole("button", { name: tb.again })).toBeVisible();
  await audit();
});

// Phase B: the analysis, the second tab of "Analysis" since feature 027. The AI manager's target CPL is PLN 20.00 (floor PLN 40.00 or 5 leads):
// with these leads 7103 (PLN 34.50, 5 leads, CPL 6.90) scales, 7101 (PLN 110.00, 4 leads, CPL 27.50) is watched,
// 7102 (PLN 55.50, 1 lead) stops and 7104 (PLN 30.00, no lead) has too little data.
const ta = en.adAccount.analysis;
const DETAILS = "/analysis/details?account=1001";
const LEADS: [string, string, string, number][] = [
  ["7101", "8101", "9001", 4],
  ["7102", "8101", "9001", 1],
  ["7103", "8102", "9001", 5],
];
const analysis = () => page.getByRole("region", { name: ta.title, exact: true });
const results = () => analysis().getByRole("region", { name: ta.results.titles.ad, exact: true });
const lane = (name: string) => analysis().getByRole("listitem").filter({ has: page.getByRole("link", { name: new RegExp(`^${escape(name)}\\s*\\d`) }) });
const listed = () => results().getByRole("table").locator("tbody tr a[href^='/ads/']").allTextContents();

test.describe("phase B", () => {
  test.beforeAll(() => {
    sql(
      `delete from analysis_view; delete from lead where ad_account_id = '1001'; insert into ad_account_goal (ad_account_id, target_cpl) values ('1001', 20) on conflict (ad_account_id) do update set target_cpl = 20; insert into lead (meta_lead_id, source, ad_id, adset_id, campaign_id, ad_account_id, created_time) select 'e2e-analysis-' || x.ad || '-' || g, 'native', x.ad, x.adset, x.campaign, '1001', now() from (values ${LEADS.map(([ad, adset, campaign, n]) => `('${ad}', '${adset}', '${campaign}', ${n})`).join(", ")}) x(ad, adset, campaign, n), generate_series(1, x.n) g;`,
    );
    knowLeads();
  });

  test("the analysis answers what worked: the basis, four lanes, filters in the URL and a sortable table", async () => {
    // The format filter needs the ads' creatives: read Marka - film's now (the worker would within minutes).
    await page.goto("/ads/7104");
    await page.getByRole("button", { name: en.ads.page.refresh }).click();
    await expect(page.getByText(en.ads.page.refreshed).first()).toBeVisible();
    await page.goto(DETAILS);
    await expect(analysis().getByText("Judged against the target CPL PLN 20.00 from the AI manager.")).toBeVisible();
    await expect(lane(ta.lanes.scale)).toContainText("Zima - remarketing");
    await expect(lane(ta.lanes.watch)).toContainText("Zima - karuzela");
    await expect(lane(ta.lanes.stop)).toContainText("Zima - wideo");
    await expect(lane(ta.lanes.unknown)).toContainText("Marka - film");
    await expect(lane(ta.lanes.stop)).toContainText("+178% vs basis");
    // Its campaign is for awareness: no verdict by leads, whatever it spends.
    await expect(lane(ta.lanes.unknown)).toContainText(ta.reasons.otherGoal);
    await expect(analysis().getByRole("img", { name: ta.quadrant.title })).toBeVisible();
    await audit();

    // A lane is a filter link; its chip removes it again.
    await analysis().getByRole("link", { name: new RegExp(`^${ta.lanes.stop}\\s*1 ad$`) }).click();
    await expect(page).toHaveURL(/[?&]lane=stop/);
    await expect.poll(listed).toEqual(["Zima - wideo"]);
    await analysis().getByRole("link", { name: `Remove filter: Verdict: ${ta.lanes.stop}` }).click();
    await expect(page).not.toHaveURL(/lane=/);
    await expect.poll(listed).toEqual(["Zima - karuzela", "Zima - wideo", "Zima - remarketing", "Marka - film"]);

    // Sorting is done on the server; the sorted header says so.
    const table = results().getByRole("table");
    await table.getByRole("button", { name: ta.results.columns.cpl, exact: true }).click();
    await expect(page).toHaveURL(/sort=cpl/);
    const cplHead = table.locator("th", { has: page.getByRole("button", { name: ta.results.columns.cpl, exact: true }) });
    await expect(cplHead).toHaveAttribute("aria-sort", "descending");
    await expect.poll(listed).toEqual(["Zima - wideo", "Zima - karuzela", "Zima - remarketing", "Marka - film"]);
    await table.getByRole("button", { name: ta.results.columns.cpl, exact: true }).click();
    await expect(cplHead).toHaveAttribute("aria-sort", "ascending");
    await expect.poll(listed).toEqual(["Zima - remarketing", "Zima - karuzela", "Zima - wideo", "Marka - film"]);

    // Filters apply live and land in the URL; a shortcut keeps the period and sort.
    await page.getByText(ta.filters.more).click();
    await choose(analysis(), ta.filters.format, "video");
    await expect(page).toHaveURL(/format=video/);
    await expect.poll(listed).toEqual(["Zima - wideo", "Marka - film"]);
    await analysis().getByRole("link", { name: ta.shortcuts.toScale }).click();
    await expect(page).toHaveURL(/lane=scale/);
    await expect(page).not.toHaveURL(/format=/);
    await expect.poll(listed).toEqual(["Zima - remarketing"]);
    await expect(analysis().getByRole("link", { name: ta.shortcuts.toScale })).toHaveAttribute("aria-current", "true");
  });

  test("a saved view applies its filters for the whole team, and can be renamed and deleted", async () => {
    await page.goto(`${DETAILS}&format=video&lane=stop`);
    const views = analysis().getByRole("group", { name: ta.views.label });
    await views.getByRole("button", { name: ta.views.save }).click();
    await analysis().getByLabel(ta.views.name).fill("Wideo do wyłączenia");
    await analysis().getByRole("button", { name: ta.views.saveConfirm }).click();
    await expect(page.getByText("View saved: Wideo do wyłączenia.").first()).toBeVisible();
    expect(value("select query from analysis_view;")).toBe("format=video&lane=stop");

    await page.goto(DETAILS);
    await views.getByRole("link", { name: "Wideo do wyłączenia" }).click();
    await expect(page).toHaveURL(/\/analysis\/details\?account=1001&format=video&lane=stop$/);
    await expect.poll(listed).toEqual(["Zima - wideo"]);
    await expect(views.getByRole("link", { name: "Wideo do wyłączenia" })).toHaveAttribute("aria-current", "true");

    await views.getByRole("button", { name: "Options for the view Wideo do wyłączenia" }).click();
    await page.getByRole("menuitem", { name: ta.views.rename }).click();
    await analysis().getByLabel("New name for Wideo do wyłączenia").fill("Wideo: stop");
    await analysis().getByRole("button", { name: ta.views.renameConfirm }).click();
    await expect(views.getByRole("link", { name: "Wideo: stop" })).toBeVisible();
    await views.getByRole("button", { name: "Options for the view Wideo: stop" }).click();
    await page.getByRole("menuitem", { name: ta.views.delete }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: ta.views.deleteConfirm }).click();
    await expect(views.getByRole("link", { name: "Wideo: stop" })).toHaveCount(0);
    expect(value("select count(*) from analysis_view;")).toBe("0");
  });

  test("Pause selected previews every ad live in one confirmation and writes one history row per paused ad", async () => {
    const memberId = value(`select id from "user" where email = '${memberEmail}';`);
    const writesBefore = adWrites(await fake("/__log")).length;
    await page.goto(DETAILS);
    for (const name of ["Zima - karuzela", "Zima - wideo", "Zima - remarketing"]) await results().getByRole("checkbox", { name: `Select ${name}` }).check();
    const bar = analysis().getByRole("region", { name: ta.results.selectionLabel });
    await expect(bar).toContainText("3 ads selected");
    await bar.getByRole("button", { name: ta.results.pauseSelected }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("heading", { name: "Pause 3 ads?" })).toBeVisible();
    // Read live from the fake Meta: 7103 is paused there already.
    await expect(dialog.getByRole("heading", { name: ta.bulk.alreadyPaused })).toBeVisible();
    await expect(dialog.getByText("Zima - remarketing")).toBeVisible();
    expect(adWrites(await fake("/__log"))).toHaveLength(writesBefore);
    await dialog.getByRole("button", { name: "Pause 2 ads" }).click();
    await expect(page.getByText("Paused 2 ads.").first()).toBeVisible();
    await expect(dialog.getByRole("list", { name: ta.bulk.results }).getByText(ta.bulk.paused)).toHaveCount(2);
    await dialog.getByRole("button", { name: ta.bulk.close }).click();

    const writes = adWrites(await fake("/__log")).slice(writesBefore);
    expect(writes.map((w) => [w.path, w.body?.status])).toEqual([
      ["/meta/7101", "PAUSED"],
      ["/meta/7102", "PAUSED"],
    ]);
    expect(value(`select string_agg(object_type || ':' || object_id || ':' || before || '>' || after || ':' || state, ',' order by object_id) from ad_change where requested_by = '${memberId}';`)).toBe(
      "ad:7101:active>paused:applied,ad:7102:active>paused:applied",
    );
    await expect(results().getByRole("row", { name: /Zima - wideo/ })).toContainText(en.ads.status.paused);
  });

  test("the breakdown in the analysis splits what the filters name over the analysis period", async () => {
    const reads = async () => ((await fake("/__log")) as FakeRequest[]).filter((r) => r.path === "/meta/act_1001/insights" && r.query.includes("breakdowns")).length;
    const before = await reads();
    await page.goto(`${DETAILS}&campaign=9001`);
    const panel = analysis().getByRole("region", { name: ta.breakdown.title });
    await expect(panel.getByText(/Meta's figures for the campaign Zimowa wyprzedaż in /)).toBeVisible();
    await panel.getByRole("button", { name: tp.show }).click();
    await expect(panel.getByRole("table", { name: "Breakdown by Placement" }).locator("tbody tr")).toHaveCount(3);
    expect(await reads()).toBe(before + 1);
    await audit();
  });

  test("the analysis reads well on a phone and a wide screen", async () => {
    await page.goto(DETAILS);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.reload();
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}`).toBe(true);
      // The whole analysis in page coordinates, so the sticky top bar does not cover its heading.
      await page.evaluate(() => window.scrollTo(0, 0));
      const box = await analysis().boundingBox();
      if (!box) throw new Error("analysis not shown");
      await page.screenshot({ path: `e2e/results/screenshots/020-analysis-${width}.png`, fullPage: true, clip: { x: 0, y: box.y - 8, width, height: box.height + 16 } });
    }
    await page.emulateMedia({ colorScheme: "dark" });
    await audit();
    await page.emulateMedia({ colorScheme: "light" });
  });
});

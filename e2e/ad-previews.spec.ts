import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { createMember, expect, signIn, test, toasts } from "./fixtures";
import { compose, sql } from "./mail";

// Ad previews (feature 008) against the fake Meta and Zernio (e2e/fake-ads/server.mjs, CREATIVES): Sklep Online
// (act_1001, native) has the carousel 7101, the video 7102, the image 7103 and the video 7104; Zernio Shop (act_2001,
// through Zernio) the carousel 7001, the image 7004 and the video 7005. Images come from the fake's test host, videos
// with Range. It resets the ads tables, so it runs in the chain after stats.spec.ts.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const APP_ID = "1234567890";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const GOOD_TOKEN = "EAABfakeGoodToken0000000000000001";
const GOOD_KEY = "zernio-good-key-0001";
const t = en.ads;
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
const adsSync = () => JSON.parse(compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync").trim().split("\n").at(-1) ?? "{}");
type LogEntry = { method: string; path: string; query: string[]; range?: string | null; cookie?: boolean; authorization?: boolean };

let page: Page;
let leadId: string;

let member: ReturnType<typeof createMember>;
test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  sql(
    "delete from lead; delete from ad; delete from adset; delete from reach_cache; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from zernio_delivery; delete from app_setting where name in ('zernio', 'zernio_webhook', 'leads_cursor_zernio', 'leads_cursor_native'); update notification set sent_at = now() where sent_at is null;",
  );
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.204.0.1" } });
  page = await context.newPage();
  // Meta's preview is an iframe from facebook.com: the test never leaves the machine.
  await page.route(/^https:\/\/(www|business)\.facebook\.com\//, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Meta preview</title>" }));
  member = createMember("previews");
  await signIn(page, member);

  // Native: Sklep Online tracked and synced.
  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill(APP_ID);
  await meta.getByLabel("App secret", { exact: true }).fill(APP_SECRET);
  await meta.getByLabel("Access token", { exact: true }).fill(GOOD_TOKEN);
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(toasts(page).getByText("Connected to Meta: 2 ad accounts. Pick the ones to track in Ad accounts.").first()).toBeVisible();
  // Zernio: the key, the hosted login, Zernio Shop tracked and synced.
  const zernio = page.getByRole("region", { name: "Zernio" });
  await zernio.getByLabel("Zernio API key").fill(GOOD_KEY);
  await zernio.getByLabel("Your ADTsunami password").fill(member.password);
  await zernio.getByRole("button", { name: "Check and save" }).click();
  await expect(zernio.getByText(en.integrations.webhooks.state.active, { exact: true })).toBeVisible();
  await zernio.getByRole("button", { name: "Connect a business account" }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(zernio.getByText(/Connected through Zernio/)).toBeVisible();
  // Sklep Online tracked and synced (the worker may have synced it already). Zernio Shop stays untracked: the fake's
  // two accounts share campaign ids, so only its two ads are stored, as a lead of each would store them.
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  await expect
    .poll(() => {
      adsSync();
      return value("select count(*) from ad_account where id = '1001' and last_synced_at is not null;");
    })
    .toBe("1");
  sql("insert into ad (id, ad_account_id, campaign_id, name) values ('7001', '2001', '9001', 'Zima -30% karuzela'), ('7005', '2001', '9002', 'Marka - film DE');");
  // One lead of the carousel (the lead page and the generator's winners show it); no worker tick needed.
  leadId = value(
    "insert into lead (meta_lead_id, source, ad_id, adset_id, campaign_id, ad_account_id, created_time, full_name) values ('e2e-preview-1', 'native', '7101', '8101', '9001', '1001', now(), 'Ewa Podgląd') returning id;",
  ).split("\n")[0];
});

/** Opens an ad page and reads its preview now (the worker would do it within minutes). */
async function openWithPreview(adId: string, name: string) {
  await page.goto(`/ads/${adId}`);
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await page.getByRole("button", { name: t.page.refresh }).click();
  await expect(page.getByText(t.page.refreshed).first()).toBeVisible();
  const preview = page.getByRole("article", { name: `Preview of the ad ${name}` });
  await expect(preview).toBeVisible();
  return preview;
}

test("the account page lists its ads as cards that open the ad page", async () => {
  await page.goto("/accounts/1001?view=cards");
  const gallery = page.getByRole("region", { name: en.adAccount.analysis.results.titles.ad, exact: true });
  // The Table / Cards switch in the region's header is a list of two links too (Ocean SegmentedControl): count the cards' list.
  const cards = gallery
    .getByRole("list")
    .filter({ hasNot: page.getByRole("link", { name: en.adAccount.analysis.results.table, exact: true }) })
    .getByRole("link");
  await expect(cards).toHaveCount(4);
  await expect(gallery.getByText("4 ads")).toBeVisible();
  // The analysis filters drive the cards too: the name search sits under "More filters".
  await page.getByText(en.adAccount.analysis.filters.more).click();
  await page.getByLabel(en.adAccount.analysis.filters.q).fill("wideo");
  await expect(cards).toHaveCount(1);
  await page.getByLabel(en.adAccount.analysis.filters.q).fill("");
  await expect(cards).toHaveCount(4);
  await gallery.getByRole("link", { name: /Zima - karuzela/ }).click();
  await expect(page).toHaveURL(/\/ads\/7101$/);
  await expect(page.getByRole("heading", { name: "Zima - karuzela", level: 1 })).toBeVisible();
});

test("a carousel shows its cards, texts and call to action after Refresh preview", async () => {
  const preview = await openWithPreview("7101", "Zima - karuzela");
  const cards = preview.getByRole("list", { name: t.preview.cardsLabel }).getByRole("listitem");
  await expect(cards).toHaveCount(3);
  await expect(cards.first()).toContainText("Kurtki");
  await cards.first().focus();
  await expect(cards.first()).toBeFocused();
  await expect(preview.getByRole("link", { name: /Learn more/ })).toHaveAttribute("href", "https://sklep.example/zima?utm_source=meta");
  await expect(preview.getByText("sklep.example")).toBeVisible();
  const image = preview.getByRole("img", { name: "Card 2 of the ad Zima - karuzela" });
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  const media = await page.request.get("/api/ads/7101/media/2");
  expect(media.status()).toBe(200);
  expect(media.headers()).toMatchObject({ "content-type": "image/png", "x-content-type-options": "nosniff", "cache-control": "private, max-age=86400" });
  await expect(page.getByText(t.status.active, { exact: true })).toBeVisible();
  // The gallery now shows the stored preview image and the status.
  await page.goto("/accounts/1001?view=cards");
  const card = page.getByRole("region", { name: en.adAccount.analysis.results.titles.ad, exact: true }).getByRole("link", { name: /Zima - karuzela/ });
  await expect(card.locator('img[src="/api/ads/7101/media/0"]')).toBeVisible();
});

test("a native video plays through the app with byte ranges (206)", async () => {
  const preview = await openWithPreview("7102", "Zima - wideo");
  const ranged = page.waitForResponse((r) => r.url().endsWith("/api/ads/7102/video") && r.status() === 206);
  await preview.getByRole("button", { name: t.preview.play }).click();
  const video = preview.getByLabel("Video of the ad Zima - wideo");
  await expect(video).toHaveAttribute("src", "/api/ads/7102/video");
  await expect(video).toBeFocused();
  expect((await ranged).headers()["content-type"]).toBe("video/mp4");
  const part = await page.request.get("/api/ads/7102/video", { headers: { Range: "bytes=10-19" } });
  expect(part.status()).toBe(206);
  expect(part.headers()["content-range"]).toBe(`bytes 10-19/${256 * 1024}`);
  expect((await part.body()).length).toBe(10);
  // The video host got the range, never the member's cookie or a token.
  const log: LogEntry[] = await fake("/__log");
  const fetched = log.filter((e) => e.path === "/assets/videos/87102.mp4");
  expect(fetched.some((e) => e.range === "bytes=10-19")).toBe(true);
  expect(fetched.every((e) => !e.cookie && !e.authorization)).toBe(true);
  // An ad the team does not have answers 404.
  expect((await page.request.get("/api/ads/7002/video")).status()).toBe(404);
  expect((await page.request.get("/api/ads/7002/media/0")).status()).toBe(404);
  expect((await page.request.get("/api/ads/7002/meta-preview?format=INSTAGRAM_STORY")).status()).toBe(404);
});

test("Meta's preview loads on demand as an iframe of Meta's preview address", async () => {
  await page.goto("/ads/7101");
  const section = page.getByRole("region", { name: t.meta.title });
  await expect(section.getByText(t.meta.note)).toBeVisible();
  await expect(section.locator("iframe")).toHaveCount(0);
  await section.getByRole("button", { name: t.meta.show }).click();
  const frame = section.locator("iframe");
  await expect(frame).toHaveAttribute("src", "https://www.facebook.com/ads/api/preview_iframe.php?d=fake_7101&t=MOBILE_FEED_STANDARD");
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-same-origin allow-popups");
  await expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(frame).toHaveAttribute("title", `Meta's preview: ${t.meta.formats.MOBILE_FEED_STANDARD}`);
  await section.getByRole("tab", { name: t.meta.formats.MOBILE_FEED_STANDARD }).press("ArrowRight");
  await expect(section.getByRole("tab", { name: t.meta.formats.DESKTOP_FEED_STANDARD })).toHaveAttribute("aria-selected", "true");
  await expect(frame).toHaveAttribute("src", /t=DESKTOP_FEED_STANDARD$/);
  await section.getByRole("tab", { name: t.meta.formats.INSTAGRAM_REELS }).click();
  await expect(frame).toHaveAttribute("src", /t=INSTAGRAM_REELS$/);
});

test("a Zernio video ad plays and shows Meta's preview through Zernio", async () => {
  const preview = await openWithPreview("7005", "Marka - film DE");
  await expect(page.getByText(t.status.paused, { exact: true })).toBeVisible();
  const ranged = page.waitForResponse((r) => r.url().endsWith("/api/ads/7005/video") && r.status() === 206);
  await preview.getByRole("button", { name: t.preview.play }).click();
  await ranged;
  const section = page.getByRole("region", { name: t.meta.title });
  await section.getByRole("button", { name: t.meta.show }).click();
  await expect(section.locator("iframe")).toHaveAttribute("src", "https://business.facebook.com/ads/api/preview_iframe.php?d=fake_7005&t=MOBILE_FEED_STANDARD");
  const log: LogEntry[] = await fake("/__log");
  expect(log.some((e) => e.path === "/zernio/ads/7005/media")).toBe(true);
  expect(log.some((e) => e.path === "/zernio/ads/7005/previews" && e.query.includes("formats"))).toBe(true);
  expect(log.some((e) => e.path === "/zernio/ads/7005" && e.query.includes("include"))).toBe(true);
  // The Zernio carousel shows its cards too.
  const carousel = await openWithPreview("7001", "Zima -30% karuzela");
  await expect(carousel.getByRole("list", { name: t.preview.cardsLabel }).getByRole("listitem")).toHaveCount(2);
});

test("statistics rows open the ad page, a creative its first ad", async () => {
  await page.goto("/stats?scope=account%3A1001&level=ad");
  await page.getByRole("main").getByRole("table").getByRole("link", { name: "Zima - wideo" }).click();
  await expect(page).toHaveURL(/\/ads\/7102$/);
  // Creatives come from the worker's ad read (leads-sync, every minute): 7101 and 7102 share 17100.
  test.setTimeout(180_000);
  await expect.poll(() => value("select count(*) from ad where creative_id = '17100';"), { timeout: 150_000, intervals: [5_000] }).toBe("2");
  await page.goto("/stats?scope=account%3A1001&level=creative");
  const row = page.getByRole("main").getByRole("table").locator("tbody tr").filter({ hasText: "2 ads" });
  await row.getByRole("link").click();
  await expect(page).toHaveURL(/\/ads\/7101$/);
});

test("the lead page shows the larger creative of its ad and links to the ad page", async () => {
  await page.goto(`/leads/${leadId}`);
  const preview = page.getByRole("article", { name: "Preview of the ad Zima - karuzela" });
  await expect(preview.getByRole("list", { name: t.preview.cardsLabel }).getByRole("listitem")).toHaveCount(3);
  await page.getByRole("link", { name: en.leads.detail.openAd }).click();
  await expect(page).toHaveURL(/\/ads\/7101$/);
});

test("the generator previews the winner ad picked as the reference", async () => {
  await page.goto("/generator/new");
  await page.getByLabel(en.generator.fields.name, { exact: true }).fill(`Podgląd ${Date.now()}`);
  await page.getByLabel(en.generator.fields.offer, { exact: true }).fill("Kurtki zimowe z rabatem 30%.");
  await page.getByRole("button", { name: en.generator.createBrief }).click();
  await expect(page).toHaveURL(/\/generator\/[0-9a-f-]{36}$/);
  await page.getByText(/Pick a winning ad/).click();
  await page.getByRole("button", { name: "Use Zima - karuzela as the reference" }).click();
  // exact: the toaster also announces the text, prefixed with its region name, for screen readers.
  await expect(page.getByText(en.generator.reference.set, { exact: true })).toBeVisible();
  await expect(page.getByRole("article", { name: "Preview of the ad Zima - karuzela" })).toBeVisible();
  await page.getByRole("link", { name: en.generator.reference.openAd }).click();
  await expect(page).toHaveURL(/\/ads\/7101$/);
});

test("the new pages pass axe at 390 and 1440 px, in light and dark", async () => {
  test.setTimeout(120_000);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const path of ["/accounts/1001", "/ads/7101", "/ads/7102", `/leads/${leadId}`]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
        expect(violations, `${path} ${width}px ${colorScheme}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      }
    }
  }
});

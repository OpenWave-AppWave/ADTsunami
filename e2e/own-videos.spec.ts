import { execFileSync } from "node:child_process";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { adWrites, choose, createMember, expect, type FakeRequest, type Member, nextStep, posted, signIn, test, toasts } from "./fixtures";
import { compose, needsRoom, sql } from "./mail";

// A member's own video (feature 022, FR-10) against the fake Runware, Meta and Zernio: uploaded in parts, checked by the
// worker, chosen for a new ad and put into one that runs. Every write is a change the member confirmed; the film goes to
// Meta in the parts Meta asks for, or through Zernio's own storage. Runs in the shared ads chain: it resets the fake and
// the ads tables.
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const SHOTS = "e2e/results/screenshots";
const n = en.newAd;
const v = en.videoUpload;
const c = en.adContent;
const t = en.publish.result;
const review = en.adEdit.review;

const fake = (path: string, body?: object) =>
  fetch(`${FAKE}${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then((r) => r.json());
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-qtAc", statement).trim();
/** A film of a few KB as a phone's MOV, made by the image's own ffmpeg. */
const film = (size: string, seconds = 2) =>
  execFileSync("docker", ["compose", "exec", "-T", "web", "ffmpeg", "-v", "error", "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=15:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-movflags", "frag_keyframe+empty_moov", "-f", "mov", "-"]);
const allFiles = () => compose("exec", "-T", "web", "ls", "-1R", "/data/recordings").split("\n").filter((f) => /^[0-9a-f-]{36}\.(part|src|out|jpg|mp4)$/.test(f));

let page: Page;
let member: Member;
let briefPath: string;
/** Writes checked so far: every test looks only at its own. */
let seen = 0;
/** Files of earlier runs: the worker deletes them in its own time. */
let old: string[];
const videoFiles = () => allFiles().filter((f) => !old.includes(f));

const writes = async () => {
  const all = adWrites(await fake("/__log")).filter((w) => w.body?.execution_options === undefined && !w.path.endsWith("/validations"));
  const own = all.slice(seen);
  seen = all.length;
  return own;
};
const paths = (list: FakeRequest[]) => list.map((w) => w.path.replace(/^\/(meta\/act_1001|zernio)\//, "").replace(/upl_\d+/, "upl"));
/** What Meta's parts of a film add up to; they must be more than one. */
const parts = (list: FakeRequest[]) => list.filter((w) => w.path.endsWith("/advideos"));
const upload = (buffer: Buffer, name = "film.mov", mimeType = "video/quicktime") => page.getByLabel(v.choose, { exact: true }).and(page.locator("input")).setInputFiles({ name, mimeType, buffer });
const option = (label: string, k: number) => page.getByRole("radio", { name: new RegExp(`^${label.replace("{n}", String(k))}\\b`) });

async function audit(label: string) {
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((x) => `${label}: ${x.id} ${x.nodes[0].html}`)).toEqual([]);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${label} at ${width}`).toBe(true);
    await page.screenshot({ path: `${SHOTS}/022-videos-${label}-${width}.png`, fullPage: true });
  }
}

/** From the chosen film to the summary, on an account. */
async function toCheck(account: string, currency: string, first = false) {
  await page.goto(`${briefPath}?step=offer`);
  await choose(page, n.offer.account, account);
  await nextStep(page, "text");
  await nextStep(page, "image");
  await expect(option(n.image.video, 1)).toBeChecked();
  await nextStep(page, "place");
  await expect(posted(page, "ad-page")).toHaveValue("5001");
  await page.getByLabel(n.place.budget.replace("{currency}", currency)).fill("50");
  if (first) {
    // Remembered for the Page afterwards.
    await page.getByRole("button", { name: new RegExp(`^${n.change}\\W+${n.place.form.title}$`) }).click();
    await page.getByLabel(n.place.form.privacy).fill("https://ogrody.example/prywatnosc");
    await page.getByText(n.place.more.title, { exact: true }).click();
    await page.getByLabel(n.place.more.website).fill("https://ogrody.example/oferta");
  }
  await nextStep(page, "check");
}
async function create() {
  const summary = page.getByRole("form", { name: n.check.form });
  await expect(summary).toBeVisible();
  for (const note of await summary.getByRole("checkbox").all()) await note.check();
  await page.getByRole("button", { name: n.check.create }).click();
  await expect(page).toHaveURL(/\/generator\/publish\/[0-9a-f-]{36}$/, { timeout: 30_000 });
}
const created = () => expect(page.getByText(t.states.created, { exact: true })).toBeVisible({ timeout: 60_000 });

test.beforeAll(async ({ browser }) => {
  needsRoom();
  sql(
    "delete from ad_video; delete from ad_publish; delete from ad_score; delete from ad_window; delete from lead; delete from ad; delete from adset; delete from ad_day; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection; delete from zernio_connect; delete from app_setting where name in ('zernio', 'zernio_webhook');",
  );
  old = allFiles();
  await fake("/__reset", {});
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.217.0.1" } });
  page = await context.newPage();
  await page.route(/^https:\/\/([\w-]+\.)*facebook\.com\//, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Meta</title>" }));
  member = createMember("videos");
  await signIn(page, member);
});
test.afterAll(async () => {
  await fake("/__scenario", { scenario: "ok" });
  await page.close();
});

test("set up: both ways to Meta, and an ad with its text", async () => {
  test.setTimeout(240_000);
  await page.goto("/integrations");
  const meta = page.getByRole("region", { name: "Meta Ads (native)" });
  await meta.getByLabel("App ID", { exact: true }).fill("1234567890");
  await meta.getByLabel("App secret", { exact: true }).fill(["01234567", "89abcdef"].join("").repeat(2));
  await meta.getByLabel("Access token", { exact: true }).fill("EAABfakeGoodToken0000000000000001");
  await meta.getByLabel("Your ADTsunami password").fill(member.password);
  await meta.getByRole("button", { name: "Check and save" }).click();
  await expect(meta.getByText(en.integrations.meta.changes.ok)).toBeVisible();
  const runware = page.getByRole("region", { name: en.integrations.runware.title });
  if (!(await runware.getByText(/••••0001/).isVisible())) {
    await runware.getByLabel(en.integrations.runware.fields.key, { exact: true }).fill("runware-good-key-0001");
    await runware.getByLabel("Your ADTsunami password").fill(member.password);
    await runware.getByRole("button", { name: en.integrations.runware.save }).click();
    await expect(toasts(page).getByText(en.integrations.runware.saved)).toBeVisible();
  }
  const zernio = page.getByRole("region", { name: "Zernio" });
  await zernio.getByLabel("Zernio API key").fill("zernio-good-key-0001");
  await zernio.getByLabel("Your ADTsunami password").fill(member.password);
  await zernio.getByRole("button", { name: "Check and save" }).click();
  await expect(zernio.getByText(/••••0001/)).toBeVisible();
  await zernio.getByRole("button", { name: "Connect a business account" }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(page).toHaveURL(/\/integrations\?zernio=ok/);
  await page.goto("/accounts");
  await page.getByRole("checkbox", { name: "Track Sklep Online" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Sklep Online" })).toBeChecked();
  // Its ads are edited below; the running worker may take the sync first, so this waits for either.
  await expect
    .poll(() => {
      compose("exec", "-T", "web", "node", "cli.mjs", "ads-sync");
      return value("select last_synced_at is not null and sync_requested_at is null from ad_account where id = '1001';");
    })
    .toBe("t");
  await page.getByRole("checkbox", { name: "Track Zernio Shop" }).check();
  await expect(page.getByRole("checkbox", { name: "Track Zernio Shop" })).toBeChecked();

  await page.goto("/generator/new?account=1001&goal=leads");
  await page.getByLabel(n.offer.label, { exact: true }).fill("Automatyczne nawadnianie i robot koszący z montażem w jeden dzień.");
  await nextStep(page, "text", n.offer.write);
  briefPath = new URL(page.url()).pathname;
  await expect(page.getByRole("radio").first()).toBeChecked({ timeout: 60_000 });
  await nextStep(page, "image");
});

test("a film is refused with its reason, or stopped on the way, and leaves nothing behind", async () => {
  test.setTimeout(120_000);
  await upload(film("480x160"), "wide.mov");
  await expect(page.getByText(v.errors.video_shape)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: new RegExp(`^${v.remove}\\W+`) }).click();
  await expect(page.getByText(v.errors.video_shape)).toBeHidden();
  await upload(Buffer.from("%PDF-1.7 not a film"), "film.mp4", "video/mp4");
  await expect(page.getByText(v.errors.video_type)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: new RegExp(`^${v.remove}\\W+`) }).click();

  // A slow line: the part never ends, until the member stops it.
  await page.route(/\/api\/uploads\/videos\/[^/]+\?offset=/, () => {});
  await upload(film("320x320"));
  await expect(page.getByRole("progressbar", { name: v.sending })).toBeVisible();
  await page.getByRole("button", { name: v.cancel }).click();
  await expect(page.getByRole("button", { name: v.choose })).toBeVisible();
  await page.unroute(/\/api\/uploads\/videos\/[^/]+\?offset=/);
  await expect.poll(() => value("select count(*) from ad_video;")).toBe("0");
  expect(videoFiles()).toEqual([]);
});

test("an uploaded film is checked, plays, and becomes a new paused ad through Meta itself", async () => {
  test.setTimeout(180_000);
  await upload(film("360x640"));
  await expect(option(n.image.video, 1)).toBeChecked({ timeout: 30_000 });
  await expect(option(n.image.video, 1)).toHaveAccessibleName(/0:02$/);
  const player = page.getByLabel(v.player.replace("{name}", n.image.video.replace("{n}", "1")));
  expect((await page.request.get((await player.getAttribute("src")) as string, { headers: { range: "bytes=0-99" } })).status()).toBe(206);
  await player.evaluate((el: HTMLVideoElement) => el.play());
  await expect.poll(() => player.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(0);
  expect((await page.request.get((await player.getAttribute("poster")) as string)).headers()["content-type"]).toBe("image/jpeg");
  await audit("choice");

  await toCheck("1001", "PLN", true);
  const summary = page.getByRole("form", { name: n.check.form });
  await expect(summary).toContainText(n.check.videoValue.replace("{length}", "0:02"));
  await expect(page.getByText(n.check.videoLater)).toBeVisible();
  await expect(page.getByText(n.check.metaPreview, { exact: true })).toHaveCount(0);
  await audit("check");
  expect(await writes()).toEqual([]);
  await create();
  await created();
  const own = await writes();
  const sent = parts(own);
  expect(paths(own).filter((p) => p !== "advideos")).toEqual(["adimages", "/meta/5001/leadgen_forms", "campaigns", "adsets", "adcreatives", "ads"]);
  expect(sent[0].body).toMatchObject({ upload_phase: "start" });
  expect(sent.length).toBeGreaterThan(2);
  expect(sent.at(-1)?.body).toMatchObject({ upload_phase: "finish" });
  const total = sent.reduce((sum, w) => sum + ((w.body?.video_file_chunk as { bytes: number } | undefined)?.bytes ?? 0), 0);
  expect(String(total)).toBe(sent[0].body?.file_size);
  const body = (edge: string) => own.find((w) => w.path.endsWith(`/${edge}`))?.body as Record<string, string>;
  const story = JSON.parse(body("adcreatives").object_story_spec);
  expect(story).not.toHaveProperty("link_data");
  expect(story.video_data).toMatchObject({ image_hash: expect.stringMatching(/^[0-9a-f]{40}$/), call_to_action: { value: { link: "http://fb.me/", lead_gen_form_id: expect.any(String) } } });
  for (const edge of ["campaigns", "adsets", "ads"]) expect(body(edge).status).toBe("PAUSED");
  await audit("created");
});

test("an ad that runs gets another film with its cover, and one with a picture becomes one with a film", async () => {
  test.setTimeout(180_000);
  const dialog = page.getByRole("alertdialog");
  for (const [id, open, edge] of [["7102", c.video.change, "video"], ["7103", c.video.insert, "picture"]] as const) {
    await page.goto(`/campaigns/edit/ad/${id}`);
    await page.getByRole("button", { name: open, exact: true }).click();
    await option(c.video.option, 1).check();
    await expect(page.getByText(edge === "video" ? c.video.noPicture : c.picture.coverHelp)).toBeVisible();
    await audit(`edit-${edge}`);
    await page.getByRole("button", { name: review.open }).click();
    await expect(dialog.getByRole("group", { name: review.list })).toContainText("0:02");
    await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    await audit(`review-${edge}`);
    expect(await writes()).toEqual([]);
    await dialog.getByRole("button", { name: review.save }).click();
    await expect(page).not.toHaveURL(/\/edit\//, { timeout: 30_000 });
    // The account's library has the film since the first ad: only its cover, the creative and the ad.
    const own = await writes();
    expect(paths(own)).toEqual(["adimages", "adcreatives", `/meta/${id}`]);
    const { video_data, link_data } = JSON.parse((own[1].body as Record<string, string>).object_story_spec);
    expect(link_data).toBeUndefined();
    expect(video_data).toMatchObject({ video_id: expect.stringMatching(/^9\d+$/), image_hash: expect.any(String) });
  }
  // A new one from here goes to the library first, in the same confirmation.
  await page.goto("/campaigns/edit/ad/7102");
  await page.getByRole("button", { name: c.video.change, exact: true }).click();
  await upload(film("320x320"));
  await expect(option(c.video.option, 1)).toBeChecked({ timeout: 30_000 });
  await page.getByRole("button", { name: review.open }).click();
  await dialog.getByRole("button", { name: review.save }).click();
  await expect(page).not.toHaveURL(/\/edit\//, { timeout: 60_000 });
  const own = await writes();
  expect(parts(own).length).toBeGreaterThan(2);
  expect(paths(own).filter((p) => p !== "advideos")).toEqual(["adimages", "adcreatives", "/meta/7102"]);
  await page.goto("/changes");
  await expect(page.getByRole("table")).toContainText(en.changes.fields.createVideo);
});

test("when Meta cannot process the film the publish stops there, and goes on without making anything twice", async () => {
  test.setTimeout(180_000);
  sql("update ad_video set libraries = '{}';");
  await toCheck("1001", "PLN");
  await fake("/__scenario", { scenario: "video_error" });
  await create();
  await expect(page.getByRole("alert").filter({ hasText: en.errors.video_refused })).toBeVisible({ timeout: 60_000 });
  const first = await writes();
  expect(paths(first).filter((p) => p !== "advideos")).toEqual(["adimages"]);
  await fake("/__scenario", { scenario: "ok" });
  await page.getByRole("button", { name: t.continue }).click();
  await created();
  const rest = paths(await writes());
  expect(rest).not.toContain("adimages");
  expect(rest.filter((p) => p === "ads")).toEqual(["ads"]);
});

test("through Zernio the film goes to its storage without our key, then into one paused job", async () => {
  test.setTimeout(180_000);
  await toCheck("2001", "EUR");
  await create();
  await created();
  const own = await writes();
  expect(paths(own)).toEqual(["ad-accounts/act_2001/images", "media/uploads", "media/uploads/upl/complete", "ad-accounts/act_2001/videos", expect.stringMatching(/lead-forms$|^ad-accounts\/act_2001\/ads$/), ...(own.length > 5 ? ["ad-accounts/act_2001/ads"] : [])]);
  expect(own.at(-1)?.body).toMatchObject({ status: "PAUSED", video: { id: expect.any(String), thumbnailUrl: expect.stringMatching(/^https:/) } });
  expect(own.at(-1)?.body).not.toHaveProperty("imageUrl");
  const stored = ((await fake("/__log")) as (FakeRequest & { bytes?: number; authorization?: boolean })[]).filter((r) => r.path.startsWith("/storage/"));
  expect(stored).toEqual([expect.objectContaining({ method: "PUT", authorization: false, bytes: own[1].body?.size })]);
});

test("a film joins an ad set that is there already, through Zernio, with nothing the ad set has", async () => {
  test.setTimeout(240_000);
  const made = JSON.parse(value("select progress from ad_publish where ad_account_id = '2001' and state = 'created' order by created_at desc limit 1;"));
  await page.goto(`/generator/new?account=2001&campaign=${made.campaign.id}&adset=${made.adset.id}`);
  await page.getByLabel(n.offer.label, { exact: true }).fill("Automatyczne nawadnianie z montażem w jeden dzień.");
  await nextStep(page, "text", n.offer.write);
  await expect(page.getByRole("radio").first()).toBeChecked({ timeout: 60_000 });
  await nextStep(page, "image");
  await upload(film("640x360"));
  await expect(option(n.image.video, 1)).toBeChecked({ timeout: 30_000 });
  await nextStep(page, "place");
  await expect(posted(page, "ad-adset")).toHaveValue(made.adset.id);
  await nextStep(page, "check");
  await expect(page.getByRole("form", { name: n.check.form })).toContainText(n.check.videoValue.replace("{length}", "0:02"));
  await expect(page.getByText(n.check.sharesBudget)).toBeVisible();
  await audit("join-check");
  await create();
  await created();
  const own = await writes();
  expect(paths(own)).toEqual(["ad-accounts/act_2001/images", "media/uploads", "media/uploads/upl/complete", "ad-accounts/act_2001/videos", expect.stringMatching(/^accounts\/.+\/lead-forms$/), "ad-accounts/act_2001/ads"]);
  const body = own.at(-1)?.body;
  expect(body).toMatchObject({ adSetId: made.adset.id, status: "PAUSED", leadGenFormId: expect.any(String), video: { id: expect.any(String), thumbnailUrl: expect.stringMatching(/^https:/) } });
  for (const key of ["imageUrl", "adSetName", "budgetAmount", "countries", "goal", "campaignName", "existingCampaignId"]) expect(body).not.toHaveProperty(key);
});

test("every film sent was one change of this member, and a deleted ad takes its film along", async () => {
  expect(value(`select count(*) from ad_change where state = 'pending';`)).toBe("0");
  expect(value(`select string_agg(state, ',' order by requested_at) from ad_change c join "user" u on u.id = c.requested_by where u.email = '${member.email}' and object_type = 'video';`)).toBe("applied,applied,failed,applied,applied,applied");
  expect(videoFiles()).toHaveLength(3);
  const id = briefPath.split("/").at(-1);
  const publish = value(`select id from ad_publish where brief_id = '${id}' order by created_at desc limit 1;`);
  await page.goto("/generator");
  await page.getByRole("listitem").filter({ has: page.locator(`a[href="/generator/publish/${publish}"]`) }).getByRole("button").click();
  await page.getByRole("menuitem", { name: n.menu.delete }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: n.menu.delete }).click();
  await expect.poll(() => value(`select count(*) from ad_brief where id = '${id}';`)).toBe("0");
  await expect.poll(() => videoFiles().length).toBe(2);
});

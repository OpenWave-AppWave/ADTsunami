import { execFileSync } from "node:child_process";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import { createMember, expect, signIn, test, toasts } from "./fixtures";
import { compose, needsRoom, sql } from "./mail";

// Call recordings (feature 018) against the fake OpenRouter (compose.dev.yaml: OPENROUTER_API_URL on fake-ads): the key in
// Integrations, a 2-second audio file uploaded to a lead, transcribed by the worker with two speakers and summarised,
// played back with byte ranges, deleted with its files. Runs after leads.spec.ts (it wipes the leads table first).
test.describe.configure({ mode: "serial" });

const FAKE = "http://127.0.0.1:3002";
const GOOD_KEY = "sk-or-v1-fake-good-key-0001";
const SHOTS = "e2e/results/screenshots";
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const tr = en.integrations.openrouter;
const r = en.leads.detail.recordings;
const run = `${Date.now()}`;
const NOTE_URL = "https://example.com/x";

let page: Page;
let leadId: string;

/** One value from a single-row query. */
const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-qtAc", statement).trim().split("\n")[0];
const fakeLog = (): Promise<{ method: string; path: string; body?: Record<string, unknown> }[]> => fetch(`${FAKE}/__log`).then((res) => res.json());
const recordingFiles = () => compose("exec", "-T", "web", "ls", "-1", "/data/recordings").split("\n").filter(Boolean);
const openRouter = () => page.getByRole("region", { name: tr.title });
const conversations = () => page.getByRole("region", { name: r.title });

async function audit() {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  expect(violations, violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")).toEqual([]);
}

let member: ReturnType<typeof createMember>;
test.beforeAll(async ({ browser }) => {
  needsRoom();
  sql("delete from app_setting where name = 'openrouter';");
  leadId = value(`insert into lead (meta_lead_id, source, organic, created_time, full_name, intake_at) values ('e2e-recording-${run}', 'native', true, now(), 'Ewa Nagranie', now()) returning id;`);
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.218.0.1" } });
  page = await context.newPage();
  member = createMember("recordings");
  await signIn(page, member);
});

test.afterAll(() => {
  sql(`delete from lead where meta_lead_id = 'e2e-recording-${run}';`);
});

test("OpenRouter key: a wrong key is refused, the good one is saved, tested and never shown again", async () => {
  await page.goto(`/leads/${leadId}`);
  await expect(conversations().getByRole("link", { name: /OpenRouter API key/ })).toHaveAttribute("href", "/integrations#openrouter");

  await page.goto("/integrations");
  await openRouter().getByLabel(tr.fields.key, { exact: true }).fill("sk-or-v1-wrong-key-0002");
  await openRouter().getByLabel("Your ADTsunami password").fill(member.password);
  await openRouter().getByRole("button", { name: tr.save }).click();
  await expect(openRouter().getByText(en.errors.openrouter_key_refused)).toBeVisible();
  await openRouter().getByLabel(tr.fields.key, { exact: true }).fill(GOOD_KEY);
  await openRouter().getByLabel("Your ADTsunami password").fill(member.password);
  await openRouter().getByRole("button", { name: tr.save }).click();
  await expect(toasts(page).getByText(tr.saved)).toBeVisible();
  await expect(openRouter().getByText("Saved: ••••0001")).toBeVisible();
  // Saved: no field to fill in. "Change" opens one with the focus in it, "Cancel" drops what was typed.
  await expect(openRouter().getByLabel(tr.fields.key, { exact: true })).toHaveCount(0);
  await expect(openRouter().getByLabel("Your ADTsunami password")).toHaveCount(0);
  const change = openRouter().getByRole("button", { name: `Change: ${tr.fields.key}` });
  await change.click();
  await expect(openRouter().getByLabel(tr.fields.key, { exact: true })).toBeFocused();
  await openRouter().getByLabel(tr.fields.key, { exact: true }).fill("sk-or-v1-typed-by-mistake");
  await openRouter().getByRole("button", { name: en.replaceable.cancel }).click();
  await expect(change).toBeFocused();
  await change.click();
  await expect(openRouter().getByLabel(tr.fields.key, { exact: true })).toHaveValue("");
  await openRouter().getByRole("button", { name: en.replaceable.cancel }).click();
  expect(await page.content()).not.toContain(GOOD_KEY);

  await openRouter().getByRole("button", { name: tr.test }).click();
  await expect(toasts(page).getByText("The key works. Used $0.25 of its $10.00 limit.")).toBeVisible();
  await expect(openRouter().getByLabel(tr.fields.sttModel)).toHaveValue("elevenlabs/scribe-v2");
  await audit();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openRouter().screenshot({ path: `${SHOTS}/018-openrouter-card-1440.png` });
});

test("a link in a note opens in a new tab", async () => {
  await page.goto(`/leads/${leadId}`);
  await page.getByRole("textbox", { name: en.leads.detail.note.label, exact: true }).fill(`Oferta: ${NOTE_URL}, do omówienia.`);
  await page.getByRole("button", { name: en.leads.detail.note.save }).click();
  const link = page.getByRole("link", { name: `${NOTE_URL} (${en.leads.detail.newTab})` });
  await expect(link).toHaveAttribute("href", NOTE_URL);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
});

test("an uploaded recording is transcribed with two speakers and summarised, plays with ranges, and is deleted with its files @critical @component:audio-player", async () => {
  test.setTimeout(150_000);
  // 2 s of a tone as Ogg/Opus (a few kB), made by the image's own ffmpeg.
  const audio = execFileSync("docker", ["compose", "exec", "-T", "web", "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-ac", "1", "-c:a", "libopus", "-b:a", "16k", "-f", "ogg", "-"]);
  expect(audio.length).toBeLessThan(20_000);
  await page.goto(`/leads/${leadId}`);
  // A file set before hydration reaches no change handler: set it again until the form takes it.
  await expect(async () => {
    await conversations().getByLabel(r.file).setInputFiles({ name: "rozmowa-z-klientem.ogg", mimeType: "audio/ogg", buffer: audio });
    await expect(conversations().getByRole("button", { name: r.upload })).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await conversations().getByRole("button", { name: r.upload }).click();
  await expect(toasts(page).getByText(r.uploaded)).toBeVisible();

  const item = conversations().getByRole("listitem").filter({ hasText: "rozmowa-z-klientem.ogg" });
  await expect(item.getByRole("heading", { name: r.summary })).toBeVisible({ timeout: 90_000 });
  await expect(item.getByText("Klient prosi o wycenę ogrodu; ustalono wizytę w czwartek.")).toBeVisible();
  await expect(item.getByRole("heading", { name: r.agreements })).toBeVisible();
  await expect(item.getByText("Wizyta w czwartek o 10:00")).toBeVisible();
  await expect(item.getByRole("heading", { name: r.nextSteps })).toBeVisible();
  await expect(item.getByText("Wysłać wycenę mailem po wizycie")).toBeVisible();
  await item.getByText(r.transcript, { exact: true }).click();
  await expect(item.getByText("Speaker 1", { exact: true })).toHaveCount(2);
  await expect(item.getByText("Speaker 2", { exact: true })).toHaveCount(1);
  await expect(item.getByText("Dzień dobry, chętnie przyjedziemy w czwartek o dziesiątej.")).toBeVisible();
  await expect(page.getByText(en.leads.detail.history.recordingTranscribed)).toBeVisible();

  // The speech-to-text call asked for speakers and zero data retention and carried the compressed audio.
  const stt = (await fakeLog()).filter((e) => e.path === "/openrouter/api/v1/audio/transcriptions").at(-1);
  expect(stt?.body).toMatchObject({ model: "elevenlabs/scribe-v2", format: "ogg", diarize: true, response_format: "verbose_json", provider: { zdr: true } });

  // The player streams the stored original with byte ranges.
  const player = item.locator("audio");
  const src = (await player.getAttribute("src")) ?? "";
  expect(src).toMatch(/^\/api\/recordings\/[\w-]+\/media$/);
  const id = src.split("/")[3];
  const ranged = await page.request.get(src, { headers: { range: "bytes=0-3" } });
  expect(ranged.status()).toBe(206);
  expect(ranged.headers()["content-type"]).toBe("audio/ogg");
  expect((await ranged.body()).toString("latin1")).toBe("OggS");
  await expect.poll(() => player.evaluate((a: HTMLAudioElement) => a.readyState >= 1 && a.duration > 1.5)).toBe(true);

  // The Ocean player: the position in words, play and pause, speed, mute, the rail by keyboard, a transcript line seeks.
  const pl = en.player;
  const rail = item.getByRole("slider");
  await expect(rail).toHaveAttribute("aria-valuetext", pl.valueText.replace("{at}", "0 s").replace("{total}", "2 s"));
  await item.getByRole("button", { name: pl.rate.replace("{rate}", "1") }).click();
  await expect.poll(() => player.evaluate((a: HTMLAudioElement) => a.playbackRate)).toBe(1.25);
  const mute = item.getByRole("button", { name: pl.mute });
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await rail.focus();
  await page.keyboard.press("End");
  await expect.poll(() => player.evaluate((a: HTMLAudioElement) => a.currentTime)).toBeGreaterThan(1.5);
  await item.getByRole("button", { name: pl.seekTo.replace("{time}", "0 s") }).first().click();
  await expect.poll(() => player.evaluate((a: HTMLAudioElement) => !a.paused && a.currentTime < 1.5)).toBe(true);
  await item.getByRole("button", { name: pl.pause.replace("{name}", "rozmowa-z-klientem.ogg") }).click();
  await expect.poll(() => player.evaluate((a: HTMLAudioElement) => a.paused)).toBe(true);
  await item.getByRole("button", { name: pl.play.replace("{name}", "rozmowa-z-klientem.ogg") }).click();
  await expect.poll(() => player.evaluate((a: HTMLAudioElement) => !a.paused || a.ended)).toBe(true);
  // The copy made for the transcription goes once it is saved; the original stays.
  await expect.poll(() => recordingFiles().filter((f) => f.startsWith(id))).toEqual([id]);

  await audit();
  await page.emulateMedia({ colorScheme: "light" });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await item.getByText(r.transcript, { exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `lead page at ${width}`).toBe(true);
    // From the page's top, so the sticky top bar does not cover the panel.
    await page.evaluate(() => window.scrollTo(0, 0));
    const box = await conversations().boundingBox();
    if (box) await page.screenshot({ path: `${SHOTS}/018-conversations-${width}.png`, fullPage: true, clip: box });
  }

  await item.getByRole("button", { name: r.delete }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: r.delete }).click();
  await expect(toasts(page).getByText(r.deleted)).toBeVisible();
  await expect(conversations().getByText(r.empty)).toBeVisible();
  expect(recordingFiles().filter((f) => f.startsWith(id))).toEqual([]);
  expect((await page.request.get(src)).status()).toBe(404);
});

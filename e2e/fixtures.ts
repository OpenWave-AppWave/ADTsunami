import { execFileSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import en from "../messages/en.json" with { type: "json" };
import { type Browser, type BrowserContextOptions, test as base, expect, type Locator, type Page } from "@playwright/test";

export { expect };

export type Member = { email: string; name: string; password: string };

/**
 * Picks an option of an Ocean Select by the value it posts, as `selectOption` did on the native select it replaced
 * (owner #28), and waits until the form field holds it. `scope` narrows the label search to a region or form.
 */
export async function choose(scope: Page | Locator, label: string, value: string) {
  const page = "page" in scope ? scope.page() : scope;
  const trigger = scope.getByLabel(label, { exact: true });
  await trigger.click();
  // Select items carry the posted value in data-value; Combobox (cmdk) items in data-option-value.
  await page.getByRole("option").and(page.locator(`[data-value="${value}"], [data-option-value="${value}"]`)).click();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
}

/** The value an Ocean Select or DateField posts: its named hidden input. */
export const posted = (scope: Page | Locator, name: string) => scope.locator(`input[name="${name}"]`);

/**
 * The toasts' own region (Radix names it "{label} (F8)"). Radix also announces each toast once in a separate live region
 * for screen readers, so the same words are on the page twice for a moment: read them where they are shown.
 */
export const toasts = (page: Page) => page.getByRole("region", { name: `${en.toast.label} (F8)`, exact: true });

/** The question of a step of a new ad (feature 024). */
export const step = (page: Page, key: keyof typeof en.newAd.steps) => page.getByRole("heading", { level: 1, name: en.newAd.steps[key].title, exact: true });
/** On to the next step of a new ad: the main button at the bottom, which saves the one on screen. */
export async function nextStep(page: Page, to: keyof typeof en.newAd.steps, button = "Next") {
  await page.getByRole("button", { name: button, exact: true }).click();
  await expect(step(page, to)).toBeVisible({ timeout: 15_000 });
}

/** On Integrations: "Change", when the service is saved already (its fields show only then or while there is none). */
export async function openFields(service: Locator) {
  await service.waitFor();
  const change = service.getByRole("button", { name: /^Change: / });
  if (await change.count()) {
    // A click before hydration does nothing: again until the fields are there.
    await expect(async () => {
      if (await change.count()) await change.click();
      await expect(change).toHaveCount(0, { timeout: 1_000 });
    }).toPass();
  }
}

/** Saves the fake's key for pictures and texts, for the AI or of Zernio on Integrations, whatever stood there before. */
export async function saveKey(page: Page, name: "runware" | "openrouter" | "zernio", { password }: Pick<Member, "password">) {
  const t = en.integrations[name];
  const service = page.getByRole("region", { name: t.title });
  await openFields(service);
  await service.getByLabel(t.fields.key, { exact: true }).fill({ runware: "runware-good-key-0001", openrouter: "sk-or-v1-fake-good-key-0001", zernio: "zernio-good-key-0001" }[name]);
  await service.getByLabel("Your ADTsunami password").fill(password);
  await service.getByRole("button", { name: t.save, exact: true }).click();
  await expect(toasts(page).getByText(t.saved)).toBeVisible();
}

// Locally there is no proxy, so each browser context gets its own client address for the sign-in rate limiter.
const clientIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

/**
 * A loaded page answers to nobody until React has taken it over: a click before that is lost, and a form is sent the
 * browser's way. On a busy machine that takes a second, so an address is opened once the app answers.
 */
function openedWhenAnswering(page: Page) {
  const answers = () =>
    expect
      .poll(() => page.evaluate(() => !document.querySelector('script[src^="/_next/"]') || Object.keys(document.body).some((key) => key.startsWith("__react"))).catch(() => false), { timeout: 15_000, message: "React has not taken the page over" })
      .toBe(true);
  for (const name of ["goto", "reload"] as const) {
    const open = page[name].bind(page) as (...args: unknown[]) => ReturnType<Page["goto"]>;
    page[name] = async (...args: unknown[]) => {
      const response = await open(...args);
      await answers();
      return response;
    };
  }
}

/** A browser whose pages count as opened once React answers on them; for a spec that starts one of its own. */
export function answering(browser: Browser): Browser {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    if (options?.javaScriptEnabled !== false) context.on("page", openedWhenAnswering);
    return context;
  };
  return browser;
}

export const test = base.extend<object, object>({
  browser: [
    async ({ browser }, provide) => provide(answering(browser)),
    { scope: "worker" },
  ],
  context: async ({ context }, provide) => {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": clientIp() });
    await provide(context);
  },
});

export async function newUserPage(browser: Browser, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext({ ...options, extraHTTPHeaders: { "x-forwarded-for": clientIp(), ...options.extraHTTPHeaders } });
  return context.newPage();
}

export const uniqueEmail = (label: string) => `${label}.${Date.now()}.${randomBytes(3).toString("hex")}@example.com`;
export const newPassword = () => `e2e-${randomBytes(15).toString("base64url")}`;

/** Seeds a member through the same CLI an operator uses (password on stdin). */
export function createMember(label: string, name = `${label[0].toUpperCase()}${label.slice(1)} ${randomBytes(2).toString("hex")}`): Member {
  const member = { email: uniqueEmail(label), name, password: newPassword() };
  execFileSync(
    "docker",
    ["compose", "exec", "-T", "web", "node", "cli.mjs", "create-member", "--email", member.email, "--name", member.name, "--password-stdin"],
    { input: `${member.password}\n`, stdio: ["pipe", "ignore", "inherit"] },
  );
  return member;
}

/** Signs in and, unless a failure is expected, waits until the app has left the sign-in page. */
export async function signIn(page: Page, member: Pick<Member, "email" | "password">, { path = "/sign-in", expectSuccess = true } = {}) {
  await page.goto(path);
  // Language-independent selectors: the same helper serves Polish and English runs.
  await page.locator("#email").fill(member.email);
  await page.locator("#password").fill(member.password);
  await page.locator('form button[type="submit"]').click();
  if (expectSuccess) await expect(page).not.toHaveURL(/\/sign-in/);
}

/** One request the fake ads server logged (`GET /__log`); writes keep their body (feature 014). */
/** Tracking an account or asking for a refresh starts its sync in the worker at once; this waits until it is done. */
export const accountSynced = (value: (query: string) => string, id: string) =>
  expect.poll(() => value(`select last_synced_at is not null and sync_requested_at is null from ad_account where id = '${id}';`), { timeout: 30_000 }).toBe("t");

export type FakeRequest = { method: string; path: string; query: string[]; body?: Record<string, unknown>; idempotencyKey?: string | null };

/**
 * SR-008: the requests to Meta or Zernio that changed something besides ADTsunami's own Zernio profile, logins and
 * webhook (and the insights query and creative previews, reads sent as POST). Only changes a member confirmed may appear
 * here (features 014 and 015).
 * Meta and Zernio only: other specs share the fake (e.g. the generator's Runware calls) and run alongside.
 */
export function adWrites(log: FakeRequest[]) {
  const own = (path: string) =>
    ["/zernio/profiles", "/zernio/connections", "/zernio/metrics/platform-queries/meta-ads"].includes(path) ||
    path.startsWith("/zernio/webhooks") ||
    /^\/zernio\/ad-accounts\/act_\d+\/previews$/.test(path) ||
    // Removing a connection disconnects ADTsunami's own Zernio login (not an ad account).
    /^\/zernio\/accounts\/[\w-]+$/.test(path);
  return log.filter((r) => (r.path.startsWith("/meta/") || r.path.startsWith("/zernio/")) && r.method !== "GET" && !own(r.path));
}

/** The form's own message (Next.js also renders an empty role=alert route announcer). */
export const formAlert = (page: Page) => page.locator("form").getByRole("alert");

export async function signOut(page: Page) {
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
}

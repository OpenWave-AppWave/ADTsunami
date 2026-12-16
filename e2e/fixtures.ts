import { execFileSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { type Browser, type BrowserContextOptions, test as base, expect, type Page } from "@playwright/test";

export { expect };

export type Member = { email: string; name: string; password: string };

// Locally there is no proxy, so each browser context gets its own client address for the sign-in rate limiter.
const clientIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

export const test = base.extend({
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

/** The form's own message (Next.js also renders an empty role=alert route announcer). */
export const formAlert = (page: Page) => page.locator("form").getByRole("alert");

export async function signOut(page: Page) {
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
}

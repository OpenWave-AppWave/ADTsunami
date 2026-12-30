import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext, Page } from "@playwright/test";
import { createMember, expect, newPassword, newUserPage, signIn, test } from "./fixtures";
import en from "../messages/en.json" with { type: "json" };
import { sql } from "./mail";
import { ASSISTANT } from "./stack";

const reads = en.assistantReads;
const CODE = "https://claude.ai/oauth/claude-code-client-metadata";
const BACK = `${ASSISTANT}/callback`;
const verifier = "e2e".repeat(20);

/** What Claude Code does: reads where to sign in from the 401, then opens the browser there. */
async function start(outside: APIRequestContext, extra: Record<string, string> = {}) {
  const refused = await outside.post("/api/mcp", { data: {} });
  expect(refused.status()).toBe(401);
  const metadata = /resource_metadata="([^"]+)"/.exec(refused.headers()["www-authenticate"])?.[1] ?? "";
  const { resource, authorization_servers } = await (await outside.get(new URL(metadata).pathname)).json();
  const issuer = new URL(authorization_servers[0]);
  const server = await (await outside.get(`/.well-known/oauth-authorization-server${issuer.pathname}`)).json();
  const query = new URLSearchParams({ response_type: "code", client_id: CODE, redirect_uri: BACK, scope: "mcp write", state: "e2e", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", resource, ...extra });
  return { url: `${server.authorization_endpoint}?${query}`, resource: resource as string, token: new URL(server.token_endpoint).pathname, revoke: new URL(server.revocation_endpoint).pathname };
}

/** The assistant's own small server, where the browser brings the answer. */
async function answered(page: Page, act: () => Promise<unknown>) {
  await page.route(`${ASSISTANT}/**`, (route) => route.fulfill({ body: "You can close this tab." }));
  await Promise.all([page.waitForURL(`${ASSISTANT}/**`), act()]);
  return new URL(page.url()).searchParams;
}

const violations = async (page: Page) => (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations.map((v) => v.id);

test("a member signs in from Claude Code, allows reading, and disconnects it", async ({ page, playwright, baseURL }) => {
  const member = createMember(`assistant-${"x".repeat(40)}`, "Assistant Tester");
  const outside = await playwright.request.newContext({ baseURL });
  const { url, resource, token } = await start(outside);

  await page.goto(url);
  await expect(page.getByText("Sign in to connect Claude Code.")).toBeVisible();
  await page.getByLabel("Email").fill(member.email);
  await page.getByLabel("Password", { exact: true }).fill(member.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Connect Claude Code to ADTsunami?" })).toBeVisible();
  await expect(page.getByText(member.email)).toBeVisible();
  await expect(page.getByText("A program on this computer")).toBeVisible();
  // Asked for no refresh token, and still stays signed in: the page says how long.
  await expect(page.getByText("not used for 30 days")).toBeVisible();
  // It asked to write, and reading is all there is to allow.
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await expect(page.getByLabel(reads.label)).toBeChecked();
  // What it reads, what is hidden from it, and that this does not catch everything.
  await expect(page.getByLabel(reads.label)).toHaveAccessibleDescription(`${reads.reads} ${reads.hides} ${reads.gaps}`);
  expect(await violations(page)).toEqual([]);
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width}`).toBeLessThanOrEqual(width);
  }

  const back = await answered(page, () => page.getByRole("button", { name: "Connect" }).click());
  expect(back.get("state")).toBe("e2e");
  const tokens = await (await outside.post(token, { form: { grant_type: "authorization_code", client_id: CODE, redirect_uri: BACK, code: back.get("code") ?? "", code_verifier: verifier, resource } })).json();
  const call = (method: string, params = {}) => outside.post("/api/mcp", { headers: { authorization: `Bearer ${tokens.access_token}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" }, data: { jsonrpc: "2.0", id: 1, method, params } });
  const list = await call("tools/list");
  expect(list.status()).toBe(200);
  expect(await list.text()).toContain("get_stats");
  expect(await list.text()).not.toContain("propose");
  expect((await outside.get("/api/v1/ad-accounts", { headers: { authorization: `Bearer ${tokens.access_token}` } })).status()).toBe(401);

  await page.goto("/account");
  await expect(page.getByText("connected 1 AI assistant.")).toBeVisible();
  await page.goto("/integrations#api");
  const row = page.getByRole("list", { name: "Connected assistants" }).getByRole("listitem").filter({ hasText: member.name });
  await expect(row).toContainText("Claude Code");
  await expect(row).toContainText("last used");
  await expect(row).toContainText(reads.label);
  // Allowed knowing what it reads: no word about an earlier, smaller scope, and nothing read yet.
  const [allowed, lately] = [reads.widened.split("{date}")[0], reads.lately.split("{count")[0]];
  await expect(row).not.toContainText(allowed);
  await expect(row).not.toContainText(lately);
  // The same one, had it been connected before the upgrade.
  const grant = `(select g.id from oauth_grant g join "user" u on u.id = g.user_id where u.email = '${member.email}')`;
  sql(`update oauth_grant set widened_at = '2026-12-30 12:00' where id in ${grant}; insert into mcp_read (day, principal_id, principal_name, tool, calls, items, last_at) select current_date, g.id, 'Claude Code', 'list_conversations', 1, 12, now() from oauth_grant g where g.id in ${grant};`);
  await page.reload();
  await expect(row).toContainText(reads.widened.replace("{date}", "Dec 30, 2026"));
  await expect(row).toContainText(`${lately}12`);
  expect((await new AxeBuilder({ page }).include("#api").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()).violations.map((v) => v.id)).toEqual([]);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width}`).toBeLessThanOrEqual(width);
  }
  await row.getByRole("button", { name: /^Disconnect/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Assistant disconnected.", { exact: true }).first()).toBeVisible();
  await expect(row).toHaveCount(0);
  expect((await call("tools/list")).status()).toBe(401);
  expect((await outside.post(token, { form: { grant_type: "refresh_token", client_id: CODE, refresh_token: tokens.refresh_token, resource } })).status()).toBe(400);
});

test("cancelling tells the assistant, a new password does not lose the way, and strangers end on our page", async ({ page, playwright, baseURL, browser }) => {
  const outside = await playwright.request.newContext({ baseURL });
  const member = createMember("assistant2");
  await signIn(page, member);
  const { url } = await start(outside);
  await page.goto(url);
  const back = await answered(page, () => page.getByRole("button", { name: "Cancel" }).click());
  expect(back.get("error")).toBe("access_denied");

  // Asked to sign in again although signed in.
  await page.goto((await start(outside, { prompt: "login" })).url);
  await page.getByLabel("Email").fill(member.email);
  await page.getByLabel("Password", { exact: true }).fill(member.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Connect Claude Code to ADTsunami?" })).toBeVisible();

  // A temporary password must be changed first; the sign-in then goes on.
  execFileSync("docker", ["compose", "exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-c", `update "user" set must_change_password = true where email = '${member.email}'; insert into account_event (type, target_user_id) select 'temporary_password_set', id from "user" where email = '${member.email}'`], { stdio: "ignore" });
  await page.goto(url);
  const password = newPassword();
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Repeat new password").fill(password);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByRole("heading", { name: "Connect Claude Code to ADTsunami?" })).toBeVisible();

  for (const [extra, text] of [[{ client_id: "https://evil.example/c.json" }, "ADTsunami accepts only Claude, Claude Code and ChatGPT."], [{ resource: "https://evil.example/api/mcp" }, "The assistant asked for another address."], [{ redirect_uri: "https://evil.example/cb" }, "The request was incomplete"], [{ scope: "write" }, "The request was incomplete"]] as const) {
    await page.goto((await start(outside, extra)).url);
    await expect(page.getByRole("heading", { name: "The assistant was not connected" })).toBeVisible();
    await expect(page.getByText(text)).toBeVisible();
    expect(new URL(page.url()).origin).toBe(new URL(baseURL ?? "").origin);
  }
  expect(await violations(page)).toEqual([]);
  // A consent page no one signed is not shown; one asked of somebody else asks again, for whoever is here.
  await page.goto(`/oauth/consent?client_id=${encodeURIComponent(CODE)}&redirect_uri=${encodeURIComponent(BACK)}&scope=mcp`);
  await expect(page.getByRole("heading", { name: "The assistant was not connected" })).toBeVisible();
  await page.goto(url);
  const theirs = page.url();
  // Opened again after its 10 minutes, the question is not shown any more: its answer would be refused.
  const late = new URL(theirs);
  late.searchParams.set("exp", String(Math.floor(Date.now() / 1000) - 1));
  await page.goto(late.href);
  await expect(page.getByText("The request was incomplete or is no longer valid. Start again from the assistant.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect" })).toHaveCount(0);
  const other = await newUserPage(browser);
  await signIn(other, createMember("assistant3"));
  await other.goto(theirs);
  await expect(other.getByRole("heading", { name: "Connect Claude Code to ADTsunami?" })).toBeVisible();
  expect(new URL(other.url()).searchParams.get("sig")).not.toBe(new URL(theirs).searchParams.get("sig"));
});

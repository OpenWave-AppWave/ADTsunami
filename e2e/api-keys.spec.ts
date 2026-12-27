import AxeBuilder from "@axe-core/playwright";
import { createMember, expect, signIn, test } from "./fixtures";

test("an API key reads what it was allowed to, until it is revoked", async ({ page, playwright, baseURL }) => {
  const member = createMember("apikeys");
  const name = `Reports ${Date.now()}`;
  // Its own request context: no session cookie can help.
  const outside = await playwright.request.newContext({ baseURL });
  const get = (path: string, key?: string) => outside.get(`/api/v1${path}`, { headers: key ? { authorization: `Bearer ${key}` } : {}, maxRedirects: 0 });

  const refused = await get("/ad-accounts");
  expect(refused.status()).toBe(401);
  expect(await refused.json()).toEqual({ error: { code: "unauthorized", message: expect.any(String) } });
  expect((await (await get("/openapi.json")).json()).openapi).toBe("3.1.0");

  await signIn(page, member);
  await page.goto("/integrations#api");
  const section = page.getByRole("region", { name: "API and MCP", exact: true });
  await section.getByLabel("Name").fill(name);
  await expect(section.getByLabel("Read results and leads")).toBeChecked();
  await section.getByLabel("Change leads").check();
  await section.getByLabel("Your ADTsunami password").fill(member.password);
  await section.getByRole("button", { name: "Create key" }).click();
  const key = await section.getByRole("textbox", { name: "New API key" }).inputValue();
  expect(key).toMatch(/^ocn_adtsunami_[A-Za-z0-9_-]{43}$/);
  await expect(section.getByRole("listitem").filter({ hasText: name })).toContainText("never used");
  const { violations } = await new AxeBuilder({ page }).include("#api").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);

  expect((await get("/ad-accounts", key)).status()).toBe(200);
  const leads = await get("/leads?limit=100", key);
  expect(leads.headers()["cache-control"]).toBe("no-store");
  for (const lead of (await leads.json()).items) for (const field of ["name", "email", "phone", "crmRef"]) expect(lead).not.toHaveProperty(field);
  // A key for assistants opens their server only.
  await section.getByLabel("Name").fill(`${name} assistant`);
  await section.getByLabel("Personal data of leads").check();
  await section.getByRole("radio", { name: "An AI assistant (MCP)" }).check();
  for (const more of ["Personal data of leads", "Change leads", "Propose changes to leads"]) await expect(section.getByLabel(more)).toHaveCount(0);
  await section.getByLabel("Your ADTsunami password").fill(member.password);
  await section.getByRole("button", { name: "Create key" }).click();
  await expect(section.getByRole("textbox", { name: "New API key" })).not.toHaveValue(key);
  const assistant = await section.getByRole("textbox", { name: "New API key" }).inputValue();
  expect((await get("/leads", assistant)).status()).toBe(401);
  const tool = (headers: Record<string, string>) =>
    outside.post("/api/mcp", { headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25", ...headers }, data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_ad_accounts", arguments: {} } }, maxRedirects: 0 });
  expect((await tool({})).status()).toBe(401);
  expect((await tool({ authorization: `Bearer ${key}`, origin: "https://evil.example" })).status()).toBe(403);
  expect((await tool({ authorization: `Bearer ${key}` })).status()).toBe(401);
  const accounts = await tool({ authorization: `Bearer ${assistant}` });
  expect(accounts.status()).toBe(200);
  expect(await accounts.text()).toContain('"isError":false');
  await section.getByLabel("Text with tokens").fill("Call [OSOBA_000000]");
  await section.getByRole("button", { name: "Decode" }).click();
  await expect(section.getByText("1 token stands for no one any more")).toBeVisible();
  // The key opens the API only, not the app's own routes.
  expect((await outside.get("/api/leads/export", { headers: { authorization: `Bearer ${key}` }, maxRedirects: 0 })).status()).toBe(401);

  await page.goto("/account");
  await expect(page.getByText("You made 2 working API keys and connected 0 AI assistants.")).toBeVisible();
  await page.goto("/integrations#api");
  await expect(section.getByRole("textbox", { name: "New API key" })).toHaveCount(0);
  await expect(section.getByRole("listitem").filter({ hasText: name }).last()).toContainText("last used");
  await section.getByRole("button", { name: `Revoke key ${name}`, exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke key" }).click();
  // The open dialog hides the page behind it from roles, the list included.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(section.getByRole("listitem").filter({ hasText: name })).toHaveCount(1);
  expect((await get("/ad-accounts", key)).status()).toBe(401);

  await page.goto("/team");
  await expect(page.getByRole("row").filter({ hasText: "API key revoked" }).filter({ hasText: name })).toBeVisible();
  await outside.dispose();
});

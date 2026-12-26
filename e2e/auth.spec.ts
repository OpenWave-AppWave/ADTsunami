import { createMember, expect, formAlert, signIn, signOut, test } from "./fixtures";
import { APP } from "./stack";

test("signs in, returns to the requested page and signs out", async ({ page }) => {
  const member = createMember("auth");
  await signIn(page, member, { path: "/sign-in?next=%2Fteam" });
  await expect(page).toHaveURL(/\/team$/);
  await expect(page.getByRole("heading", { name: "Team" })).toBeVisible();
  await signOut(page);
  await page.goto("/account");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount$/);
});

test("unknown email and wrong password get the same message", async ({ page }) => {
  const member = createMember("generic");
  await signIn(page, { email: member.email, password: "wrong-password-123" }, { expectSuccess: false });
  await expect(formAlert(page)).toHaveText("Invalid email or password.");
  await signIn(page, { email: `nobody.${member.email}`, password: member.password }, { expectSuccess: false });
  await expect(formAlert(page)).toHaveText("Invalid email or password.");
});

test("email is case-insensitive and surrounding spaces are ignored", async ({ page }) => {
  const member = createMember("case");
  await signIn(page, { email: `  ${member.email.toUpperCase()} `, password: member.password });
  await expect(page.getByRole("button", { name: `Account menu: ${member.name}` })).toBeVisible();
});

for (const next of ["https%3A%2F%2Fevil.example%2F", "%2F.%2F%2Fevil.example%2F"]) {
  test(`an external next parameter (${decodeURIComponent(next)}) falls back to the home page`, async ({ page }) => {
    const member = createMember("redirect");
    await signIn(page, member, { path: `/sign-in?next=${next}` });
    await expect(page).toHaveURL(`${APP}/`);
  });
}

test("a form sent before the page's scripts run never puts the password in the address", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  for (const path of ["/sign-in", `/reset-password/${"a".repeat(43)}`]) {
    await page.goto(path);
    const fields = page.locator("input[type=password]");
    if (!(await fields.count())) continue;
    for (const field of await fields.all()) await field.fill("a-secret-password-1");
    if (path === "/sign-in") await page.locator("input[name=email]").fill("someone@example.com");
    await page.locator("form button[type=submit]").click();
    await page.waitForLoadState();
    expect(page.url()).not.toContain("secret");
  }
  await context.close();
});

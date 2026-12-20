import { expect, test } from "@playwright/test";

test("a fourth sign-in attempt within 10 seconds is refused", async ({ browser }) => {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "10.255.255.1" } });
  const page = await context.newPage();
  await page.goto("/sign-in");
  for (let attempt = 1; attempt <= 4; attempt++) {
    await page.getByLabel("Email").fill("nobody@example.com");
    await page.getByLabel("Password", { exact: true }).fill(`wrong-password-${attempt}`);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.locator("form").getByRole("alert")).toHaveText(attempt < 4 ? "Invalid email or password." : /^Too many attempts\. Try again in \d+ s\.$/);
  }
  await context.close();
});

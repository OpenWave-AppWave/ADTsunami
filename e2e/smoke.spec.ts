import { expect, test } from "@playwright/test";

// Environment-agnostic: also runs read-only against production (BASE_URL).
test("health reports the database as up", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ ok: true, db: "up", worker: "up" });
});

test("sign-in page renders and the app requires a session", async ({ page }) => {
  await page.goto("/team");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fteam$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

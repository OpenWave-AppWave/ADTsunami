import AxeBuilder from "@axe-core/playwright";
import { createMember, expect, signIn, test } from "./fixtures";

test("Ctrl+K opens the command palette, filters pages, Enter goes there and Escape closes it", async ({ page }) => {
  await signIn(page, createMember("navigator"));
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const input = palette.getByPlaceholder("Go to a page…");

  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  await expect(palette.getByRole("option", { name: "Ad accounts" })).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => `${v.id} (${v.nodes.length})`)).toEqual([]);

  await input.fill("lead handling");
  await expect(palette.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/settings\/leads$/);
  await expect(palette).toBeHidden();

  await page.keyboard.press("Control+k");
  await input.fill("no such page");
  await expect(palette.getByText("Nothing found.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();

  await page.getByRole("button", { name: "Go to a page…" }).click();
  await expect(input).toHaveValue("");
  await input.fill("integrations");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/integrations$/);
});

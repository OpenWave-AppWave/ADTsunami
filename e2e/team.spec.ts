import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { createMember, expect, formAlert, newPassword, newUserPage, signIn, test } from "./fixtures";

async function memberAction(page: Page, name: string, action: string) {
  await page.goto("/team");
  await page.getByRole("button", { name: `Actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: action }).click();
}

test("a temporary password ends sessions and forces a new password", async ({ page, browser }) => {
  // Three sign-ins, and the gate's traces make it some 20 % slower.
  test.setTimeout(60_000);
  const owner = createMember("tempowner");
  const target = createMember("temptarget");
  await signIn(page, owner);
  const targetPage = await newUserPage(browser);
  await signIn(targetPage, target);
  await expect(targetPage.getByRole("button", { name: `Account menu: ${target.name}` })).toBeVisible();

  await memberAction(page, target.name, "Set temporary password");
  await page.getByRole("alertdialog").getByLabel("Your ADTsunami password").fill("not-the-right-one");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByText("The current password is wrong.")).toBeVisible();
  await page.getByRole("alertdialog").getByLabel("Your ADTsunami password").fill(owner.password);
  // After an answer that took some 0.4 s the button may let go for a few ms and then hold its progress half a second more
  // (`PendingButton` of the design system): a press at that moment is ignored, and pressed again, as a person would.
  await expect(async () => {
    await page.getByRole("button", { name: "Set password" }).click({ timeout: 1_000 });
    await expect(page.getByText("works for 72 hours")).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
  const temporary = await page.getByRole("textbox", { name: `Temporary password for ${target.name}` }).inputValue();
  expect(temporary).toHaveLength(16);

  await targetPage.reload();
  await expect(targetPage).toHaveURL(/\/sign-in/);
  await signIn(targetPage, { email: target.email, password: temporary });
  await expect(targetPage).toHaveURL(/\/new-password$/);
  // The form card fades in: axe measures contrast mid-fade under load unless the entry animation has ended.
  await targetPage.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
  const { violations } = await new AxeBuilder({ page: targetPage }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  await targetPage.goto("/team");
  await expect(targetPage).toHaveURL(/\/new-password$/);

  await targetPage.getByLabel("New password", { exact: true }).fill(temporary);
  await targetPage.getByLabel("Repeat new password").fill(temporary);
  await targetPage.getByRole("button", { name: "Set password" }).click();
  await expect(targetPage.getByText("The new password must differ from the temporary one.")).toBeVisible();

  const chosen = newPassword();
  await targetPage.getByLabel("New password", { exact: true }).fill(chosen);
  await targetPage.getByLabel("Repeat new password").fill(chosen);
  await targetPage.getByRole("button", { name: "Set password" }).click();
  await expect(targetPage.getByRole("button", { name: `Account menu: ${target.name}` })).toBeVisible();

  await page.goto("/team");
  await expect(page.getByRole("cell", { name: "Temporary password set" }).first()).toBeVisible();
});

test("deactivation signs the member out everywhere and reactivation restores access", async ({ page, browser }) => {
  // Four sign-ins, and the gate's traces make it some 20 % slower.
  test.setTimeout(60_000);
  const owner = createMember("deactowner");
  const target = createMember("deacttarget");
  await signIn(page, owner);
  const targetPage = await newUserPage(browser);
  await signIn(targetPage, target);
  await expect(targetPage.getByRole("button", { name: `Account menu: ${target.name}` })).toBeVisible();

  await memberAction(page, target.name, "Deactivate");
  await page.getByRole("alertdialog").getByLabel("Your ADTsunami password").fill(owner.password);
  await page.getByRole("button", { name: "Deactivate" }).click();
  await expect(page.getByRole("row", { name: new RegExp(target.name) }).getByText("Deactivated", { exact: true })).toBeVisible();

  await targetPage.reload();
  await expect(targetPage).toHaveURL(/\/sign-in/);
  await signIn(targetPage, target, { expectSuccess: false });
  await expect(formAlert(targetPage)).toHaveText("Invalid email or password.");

  await memberAction(page, target.name, "Reactivate");
  await page.getByRole("alertdialog").getByLabel("Your ADTsunami password").fill(owner.password);
  await page.getByRole("button", { name: "Reactivate" }).click();
  await expect(page.getByRole("row", { name: new RegExp(target.name) }).getByText("Active", { exact: true })).toBeVisible();
  const again = await newUserPage(browser);
  await signIn(again, target);
  await expect(again.getByRole("button", { name: `Account menu: ${target.name}` })).toBeVisible();
});

test("members cannot act on themselves", async ({ page }) => {
  const owner = createMember("selfowner");
  await signIn(page, owner);
  await page.goto("/team");
  await expect(page.getByRole("button", { name: `Actions for ${owner.name}` })).toHaveCount(0);
});

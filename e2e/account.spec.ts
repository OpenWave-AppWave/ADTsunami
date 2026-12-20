import { createMember, expect, newPassword, newUserPage, signIn, signOut, test } from "./fixtures";

test("changing the password requires the current one and ends other sessions", async ({ page, browser }) => {
  const member = createMember("pwchange");
  await signIn(page, member);
  const otherDevice = await newUserPage(browser);
  await signIn(otherDevice, member);
  await expect(otherDevice.getByRole("button", { name: `Account menu: ${member.name}` })).toBeVisible();

  await page.goto("/account");
  const chosen = newPassword();
  await page.getByLabel("Current password").fill("not-the-current-one");
  await page.getByLabel("New password", { exact: true }).fill(chosen);
  await page.getByLabel("Repeat new password").fill(chosen);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("The current password is wrong.")).toBeVisible();

  await page.getByLabel("Current password").fill(member.password);
  await page.getByLabel("New password", { exact: true }).fill(chosen);
  await page.getByLabel("Repeat new password").fill(chosen);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Password changed. Your other sessions have ended.")).toBeVisible();

  await otherDevice.reload();
  await expect(otherDevice).toHaveURL(/\/sign-in/);
  await signOut(page);
  await signIn(page, { email: member.email, password: chosen });
  await expect(page.getByRole("button", { name: `Account menu: ${member.name}` })).toBeVisible();
});

test("the chosen language follows the member to a new session", async ({ page, browser }) => {
  const member = createMember("lang");
  await signIn(page, member);
  await page.goto("/account");
  // An Ocean Select (owner #28): open it and pick the option. Not `choose()`: the switch re-renders the page in Polish,
  // so the trigger's English label is gone by the time choose() would check that the list closed.
  await page.getByRole("combobox", { name: "Language" }).click();
  await page.getByRole("option", { name: "Polski" }).click();
  await expect(page.getByRole("heading", { name: "Konto" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Konto" })).toBeVisible();

  const elsewhere = await newUserPage(browser, { locale: "en-US" });
  await signIn(elsewhere, member);
  await expect(elsewhere.getByRole("button", { name: `Menu konta: ${member.name}` })).toBeVisible();
});

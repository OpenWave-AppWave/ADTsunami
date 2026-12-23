import type { Page } from "@playwright/test";
import { createMember, expect, newPassword, newUserPage, signIn, test, uniqueEmail } from "./fixtures";

async function createInvite(page: Page, email: string, password: string) {
  await page.goto("/team");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Your ADTsunami password").fill(password);
  await page.getByRole("button", { name: /^(Create link|Send invite)$/ }).click();
  const link = page.getByRole("textbox", { name: `Invite link for ${email}` });
  // Creating the invite may also send it over SMTP: give the round trip time under a loaded test run.
  await expect(link).toBeVisible({ timeout: 20_000 });
  return link.inputValue();
}

test("an invite creates exactly one account and signs the invitee in", async ({ page, browser }) => {
  const owner = createMember("inviter");
  await signIn(page, owner);
  const email = uniqueEmail("invitee");
  const link = await createInvite(page, email, owner.password);

  const invitee = await newUserPage(browser);
  await invitee.goto(link);
  await expect(invitee.getByLabel("Email")).toHaveValue(email);
  await invitee.getByLabel("Full name").fill("Jan Invitee");
  await invitee.getByLabel("Password", { exact: true }).fill(newPassword());
  await invitee.getByRole("button", { name: "Create account" }).click();
  await expect(invitee.getByRole("button", { name: "Account menu: Jan Invitee" })).toBeVisible();

  const stranger = await newUserPage(browser);
  await stranger.goto(link);
  await expect(stranger.getByRole("heading", { name: "Invite no longer valid" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("cell", { name: "Invite accepted" }).first()).toBeVisible();
});

test("duplicate and existing-member invites are refused", async ({ page }) => {
  const owner = createMember("dupinviter");
  await signIn(page, owner);
  const email = uniqueEmail("dup");
  await createInvite(page, email, owner.password);
  await page.getByLabel("Email").fill(uniqueEmail("wrong"));
  await page.getByLabel("Your ADTsunami password").fill("not-the-right-one");
  await page.getByRole("button", { name: /^(Create link|Send invite)$/ }).click();
  await expect(page.getByText("The current password is wrong.")).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Your ADTsunami password").fill(owner.password);
  await page.getByRole("button", { name: /^(Create link|Send invite)$/ }).click();
  await expect(page.getByText("There is already an open invite for this address.")).toBeVisible();

  await page.getByLabel("Email").fill(owner.email);
  await page.getByLabel("Your ADTsunami password").fill(owner.password);
  await page.getByRole("button", { name: /^(Create link|Send invite)$/ }).click();
  await expect(page.getByText("This person already has an account.")).toBeVisible();
});

test("a revoked invite no longer works", async ({ page, browser }) => {
  const owner = createMember("revoker");
  await signIn(page, owner);
  const email = uniqueEmail("revoked");
  const link = await createInvite(page, email, owner.password);
  await page.reload();
  await page.getByRole("button", { name: `Revoke invite for ${email}` }).click();
  await expect(page.getByRole("button", { name: `Revoke invite for ${email}` })).toHaveCount(0);

  const invitee = await newUserPage(browser);
  await invitee.goto(link);
  await expect(invitee.getByRole("heading", { name: "Invite no longer valid" })).toBeVisible();
});

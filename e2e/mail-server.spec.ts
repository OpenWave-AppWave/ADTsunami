import { createMember, expect, newPassword, newUserPage, openFields, signIn, test, toasts } from "./fixtures";
import { inbox, sql } from "./mail";

// Home says that the mail stands still once there are results to show: an ad account synced a moment ago, left alone by the worker.
const CONNECTION = "00000000-0000-4000-8000-00000000e2e1";
test.beforeAll(() => {
  sql(`insert into meta_connection (id, kind, label, accounts_listed_at, wait_until) values ('${CONNECTION}', 'zernio', 'Mail server spec', now(), now() + interval '1 day');
    insert into ad_account (id, name, status, currency, time_zone, tracked, connection_id, last_synced_at, wait_until) values ('e2e-mail', 'Mail server spec', 1, 'PLN', 'Europe/Warsaw', true, '${CONNECTION}', now(), now() + interval '1 day');`);
});
test.afterAll(() => {
  sql(`delete from ad_account where id = 'e2e-mail'; delete from meta_connection where id = '${CONNECTION}';`);
});

test("the mail server stops with the password of whoever set it, until somebody confirms it", async ({ page, browser }) => {
  test.setTimeout(90_000);
  sql("delete from app_setting where name = 'system_smtp'");
  const [setter, other] = [createMember("setter"), createMember("other")];
  await signIn(page, setter);
  await page.goto("/integrations");
  const smtp = page.getByRole("region", { name: "System mail (SMTP)" });
  const save = async (from: string) => {
    await openFields(smtp);
    await smtp.getByLabel("SMTP server").fill("greenmail");
    await smtp.getByLabel("Port").fill("3465");
    await smtp.getByLabel("Login").fill("jan");
    await smtp.getByLabel("Password", { exact: true }).fill("greenmail-pass-123");
    await smtp.getByLabel("Sender address").fill(from);
    await smtp.getByLabel("Your ADTsunami password").fill(setter.password);
    await smtp.getByRole("button", { name: "Test and save" }).click();
    await expect(toasts(page).getByText("Signed in to the server and saved.").first()).toBeVisible({ timeout: 40_000 });
  };
  await save("no-reply@adtsunami.test");
  await expect(smtp.getByText("Set up", { exact: true })).toBeVisible();
  // Another sender: the team hears of it through the server it had.
  await save("elsewhere@adtsunami.test");
  await expect.poll(async () => (await inbox(other.email).catch(() => [])).map((m) => m.subject), { timeout: 30_000 }).toContain("ADTsunami: the system mail server changed");
  await save("no-reply@adtsunami.test");

  await page.goto("/account");
  const chosen = newPassword();
  await page.getByLabel("Current password").fill(setter.password);
  await page.getByLabel("New password", { exact: true }).fill(chosen);
  await page.getByLabel("Repeat new password").fill(chosen);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Password changed. Your other sessions and open invites have ended.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Confirm it in Integrations" })).toBeVisible();

  const visitor = await newUserPage(browser);
  await visitor.goto("/sign-in");
  await expect(visitor.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Forgot your password?" })).toHaveCount(0);

  const teammate = await newUserPage(browser);
  await signIn(teammate, other);
  await teammate.goto("/");
  await teammate.getByRole("link", { name: "System mail is stopped: confirm the server" }).click();
  const theirs = teammate.getByRole("region", { name: "System mail (SMTP)" });
  await expect(theirs.getByText("To confirm", { exact: true })).toBeVisible();
  const own = theirs.getByLabel("Your ADTsunami password").first();
  await own.fill("not-the-right-one");
  await theirs.getByRole("button", { name: "Confirm the server" }).click();
  await expect(theirs.getByText("The current password is wrong.")).toBeVisible();
  await own.fill(other.password);
  await theirs.getByRole("button", { name: "Confirm the server" }).click();
  await expect(theirs.getByText("Set up", { exact: true })).toBeVisible();

  await visitor.goto("/sign-in");
  await expect(visitor.getByRole("link", { name: "Forgot your password?" })).toBeVisible();
});

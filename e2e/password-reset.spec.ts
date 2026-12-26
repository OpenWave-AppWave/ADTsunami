import { createMember, expect, newPassword, newUserPage, openFields, signIn, test, toasts } from "./fixtures";
import { decodedBody, inbox } from "./mail";

// GreenMail (compose.dev.yaml) stands in for the transactional SMTP service; INSECURE_MAIL_TEST_HOSTS lets
// its private address, port 3465 and self-signed certificate through.
test("a member who forgot the password gets a one-time link over the system SMTP server", async ({ page, browser }) => {
  // Five visitors' steps with two mails, each waited for up to 30 seconds; every step keeps its own limit.
  test.setTimeout(90_000);
  const admin = createMember("smtp-admin");
  await signIn(page, admin);
  await page.goto("/integrations");
  const smtp = page.getByRole("region", { name: "System mail (SMTP)" });
  await openFields(smtp);
  await smtp.getByLabel("SMTP server").fill("greenmail");
  await smtp.getByLabel("Port").fill("3465");
  await smtp.getByLabel("Login").fill("jan");
  await smtp.getByLabel("Password", { exact: true }).fill("wrong-password-123");
  await smtp.getByLabel("Your ADTsunami password").fill(admin.password);
  await smtp.getByLabel("Sender address").fill("no-reply@adtsunami.test");
  await smtp.getByRole("button", { name: "Test and save" }).click();
  await expect(smtp.getByText(/^Not saved: wrong login or password/)).toBeVisible();
  await smtp.getByLabel("Password", { exact: true }).fill("greenmail-pass-123");
  await smtp.getByLabel("Your ADTsunami password").fill(admin.password);
  await smtp.getByRole("button", { name: "Test and save" }).click();
  await expect(toasts(page).getByText("Signed in to the server and saved.").first()).toBeVisible();
  await expect(smtp.getByText("Set up", { exact: true })).toBeVisible();

  // With system mail set up, invites go out by email too.
  const invitee = `invitee.${Date.now()}@example.com`;
  await page.goto("/team");
  await page.getByLabel("Email").fill(invitee);
  await page.getByLabel("Your ADTsunami password").fill(admin.password);
  await page.getByRole("button", { name: "Send invite" }).click();
  await expect(page.getByText(`Invite emailed to ${invitee}.`)).toBeVisible({ timeout: 20_000 });
  const inviteMail = async () => (await inbox(invitee).catch(() => [])).find((m) => /invited you to ADTsunami$/.test(m.subject));
  await expect.poll(async () => Boolean(await inviteMail()), { timeout: 30_000 }).toBe(true);
  const invited = decodedBody((await inviteMail())!.source).match(/\/invite\/[A-Za-z0-9_-]{40,}/)?.[0];
  expect(invited).toBeTruthy();
  expect((await inviteMail())!.source).toMatch(/Content-Type: text\/html/i);
  const guest = await newUserPage(browser);
  await guest.goto(invited!);
  await expect(guest.getByRole("heading", { name: "Join ADTsunami" })).toBeVisible();

  const forgetful = createMember("forgetful");
  const visitor = await newUserPage(browser);
  await visitor.goto("/sign-in");
  await visitor.getByRole("link", { name: "Forgot your password?" }).click();
  await expect(visitor.getByRole("heading", { name: "Reset password" })).toBeVisible();

  // An unknown address gets the same answer and no mail.
  const stranger = `stranger.${Date.now()}@example.com`;
  await visitor.getByLabel("Email").fill(stranger);
  await visitor.getByRole("button", { name: "Send link" }).click();
  const sent = visitor.getByText(/If this address belongs to a ADTsunami account, a link is on its way/);
  await expect(sent).toBeVisible();

  await visitor.goto("/forgot-password");
  await visitor.getByLabel("Email").fill(forgetful.email.toUpperCase());
  await visitor.getByRole("button", { name: "Send link" }).click();
  await expect(sent).toBeVisible();

  // GreenMail creates the recipient's account on delivery; until then the IMAP login fails.
  const resetMail = async () => (await inbox(forgetful.email).catch(() => [])).find((m) => m.subject === "Reset your ADTsunami password");
  await expect.poll(async () => Boolean(await resetMail()), { timeout: 30_000 }).toBe(true);
  const mail = (await resetMail())!;
  expect(mail.source).toMatch(/^From: ADTsunami <no-reply@adtsunami\.test>/im);
  const link = decodedBody(mail.source).match(/\/reset-password\/[A-Za-z0-9_-]{40,}/)?.[0];
  expect(link).toBeTruthy();
  expect(await inbox(stranger).catch(() => [])).toEqual([]);

  await visitor.goto(link!);
  await expect(visitor.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  await expect(visitor.getByLabel("Email")).toHaveValue(forgetful.email);
  const fresh = newPassword();
  await visitor.getByLabel("New password", { exact: true }).fill(fresh);
  await visitor.getByLabel("Repeat new password").fill(`${fresh}x`);
  await visitor.getByRole("button", { name: "Save and sign in" }).click();
  await expect(visitor.locator("form").getByRole("alert")).toHaveText("The passwords do not match.");
  await visitor.getByLabel("Repeat new password").fill(fresh);
  await visitor.getByRole("button", { name: "Save and sign in" }).click();
  await expect(visitor).not.toHaveURL(/reset-password|sign-in/);

  // The link works once; the old password no longer does.
  await visitor.goto(link!);
  await expect(visitor.getByRole("heading", { name: "Link no longer valid" })).toBeVisible();
  const other = await newUserPage(browser);
  await signIn(other, forgetful, { expectSuccess: false });
  await expect(other.locator("form").getByRole("alert")).toHaveText("Invalid email or password.");
  await signIn(other, { email: forgetful.email, password: fresh });
});

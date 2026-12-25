import en from "../messages/en.json" with { type: "json" };
import { plainPng } from "../src/test/report-sample";
import { createMember, expect, formAlert, newUserPage, signIn, test, toasts } from "./fixtures";

const t = en.integrations.reports;

test("a member sets the logo and the colour of PDF reports, and strangers get neither", async ({ page, browser }) => {
  await signIn(page, createMember("brand"));
  await page.goto("/integrations#reports");
  const reports = page.getByRole("region", { name: t.title });
  const file = { mimeType: "image/png", buffer: plainPng(300, 120) };

  await reports.getByLabel(t.chooseLogo).setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from("<svg/>") });
  await expect(reports.getByText(en.errors.logo_invalid)).toBeVisible();
  await reports.getByLabel(t.chooseLogo).setInputFiles({ name: "logo.png", ...file });
  await expect(toasts(page).getByText(t.logoSaved)).toBeVisible();
  await expect(reports.getByRole("img", { name: t.logoAlt })).toBeVisible();

  await reports.getByLabel(t.color, { exact: true }).fill("#ffe14d");
  await expect(reports.getByText(t.colorTooLight)).toBeVisible();
  await reports.getByRole("button", { name: t.saveColor }).click();
  await expect(reports.getByText(t.colorSaved)).toBeVisible();
  await reports.getByLabel(t.color, { exact: true }).fill("blue");
  await reports.getByRole("button", { name: t.saveColor }).click();
  await expect(formAlert(page).getByText(en.errors.color_invalid)).toBeVisible();

  const stranger = await newUserPage(browser);
  expect((await stranger.request.get("/api/uploads/report-logo")).status()).toBe(401);
  expect((await stranger.request.post("/api/uploads/report-logo", { data: file.buffer })).status()).toBe(401);

  await reports.getByLabel(t.color, { exact: true }).fill("");
  await reports.getByRole("button", { name: t.saveColor }).click();
  await reports.getByRole("button", { name: t.removeLogo }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.removeLogo }).click();
  await expect(toasts(page).getByText(t.logoRemoved)).toBeVisible();
  await expect(reports.getByRole("img", { name: t.logoAlt })).toHaveCount(0);
});

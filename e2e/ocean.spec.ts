import AxeBuilder from "@axe-core/playwright";
import en from "../messages/en.json" with { type: "json" };
import { createMember, expect, signIn, test } from "./fixtures";
import { sql } from "./mail";

const t = en.integrations.ocean;
const named = (text: string, name = "Hydrophone") => text.replaceAll("{name}", name);
const fake = async (path: string, body?: object) => (await fetch(`http://127.0.0.1:3002/fake/ocean/${path}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined)).json();

test("two Ocean apps connect with a code from either side, talk and disconnect", async ({ page }) => {
  const member = createMember("ocean");
  sql("delete from app_connection; delete from connection_code");
  await signIn(page, member);
  await page.goto("/integrations#ocean");
  const app = page.getByRole("region", { name: "Hydrophone", exact: true });
  await expect(app.getByText(t.off)).toBeVisible();

  // The code made here, pasted in the other app.
  await app.getByRole("button", { name: `${t.make}: Hydrophone` }).click();
  await expect(app.getByRole("textbox", { name: named(t.addressNamed) })).toHaveValue("http://web:3000");
  const code = await app.getByRole("textbox", { name: named(t.codeNamed) }).inputValue();
  const { violations } = await new AxeBuilder({ page }).include("#ocean").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  expect(await fake("join", { app: "mailocean", code })).toEqual({ status: 403, error: "wrong_app" });
  expect(await fake("join", { app: "hydrophone", code })).toEqual({ status: 403, error: "code_invalid" });
  await app.getByRole("button", { name: `${t.makeAgain}: Hydrophone` }).click();
  await expect(app.getByRole("textbox", { name: named(t.codeNamed) })).not.toHaveValue(code);
  expect(await fake("join", { app: "hydrophone", code: await app.getByRole("textbox", { name: named(t.codeNamed) }).inputValue() })).toEqual({ status: 200, error: null });
  await page.reload();
  await expect(app.getByText(t.connected, { exact: true })).toBeVisible();
  await app.getByRole("button", { name: named(t.testNamed) }).click();
  await expect(page.getByText(named(t.tested)).first()).toBeVisible();

  // The other app disconnects.
  expect(await fake("emit", { type: "connection.closed", data: {} })).toEqual({ status: 200, body: { status: "applied", result: {} } });
  await page.reload();
  await expect(app.getByText(t.off)).toBeVisible();

  // A code from the other app, pasted here.
  const { address } = await fake("expect", { app: "hydrophone", code: "ocp_from_the_other_app" });
  const connect = async (at: string, given: string) => {
    await app.getByLabel(named(t.theirAddress)).fill(at);
    await app.getByRole("form").getByLabel(t.theirCode, { exact: true }).fill(given);
    await app.getByRole("button", { name: named(t.connectNamed) }).click();
  };
  await connect("https://10.0.0.1", "ocp_x");
  await expect(app.getByRole("alert")).toHaveText(t.errors.address_not_allowed);
  await connect(address, "ocp_wrong");
  await expect(app.getByRole("alert")).toHaveText(t.errors.code_invalid);
  await connect(address, "ocp_from_the_other_app");
  await expect(page.getByText(named(t.connectedNow)).first()).toBeVisible();
  await expect(app.getByText(address)).toBeVisible();

  await app.getByRole("button", { name: named(t.disconnectNamed) }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.disconnect }).click();
  await expect(page.getByText(named(t.disconnected)).first()).toBeVisible();
  await expect(app.getByText(t.off)).toBeVisible();
  expect((await fake("events")).at(-1)).toMatchObject({ type: "connection.closed", origin: "adtsunami", data: {} });

  await page.goto("/team");
  await expect(page.getByRole("row").filter({ hasText: "Ocean app connected" }).first()).toBeVisible();
});

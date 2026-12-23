import AxeBuilder from "@axe-core/playwright";
import en from "../messages/en.json" with { type: "json" };
import { createMember, expect, signIn, test } from "./fixtures";
import { compose, sql } from "./mail";

const t = en.approvals;

test("an assistant proposes, a member sees the real change and decides", async ({ page, playwright, baseURL }) => {
  const member = createMember("approvals");
  const tag = `${Date.now()}`;
  const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
  // Known to be ours: only such leads are shown to an assistant.
  sql(`delete from ocean_proposal; insert into ad_account (id, name, status, currency, time_zone, tracked) values ('990${tag}', 'Approvals', 1, 'PLN', 'Europe/Warsaw', true); insert into lead (meta_lead_id, created_time, source, ad_account_id, full_name, email, answers) values ('77${tag}', now(), 'native', '990${tag}', 'Celina Zawadzka', 'celina@klient.example', '[]')`);
  const id = value(`select id from lead where meta_lead_id = '77${tag}'`);

  await signIn(page, member);
  await page.goto("/integrations#api");
  const section = page.getByRole("region", { name: "API and MCP", exact: true });
  await section.getByLabel("Name").fill(`Claude ${tag}`);
  await section.getByRole("radio", { name: "An AI assistant (MCP)" }).check();
  await section.getByLabel("Propose changes to leads").check();
  await section.getByLabel("Your ADTsunami password").fill(member.password);
  await section.getByRole("button", { name: "Create key" }).click();
  const key = await section.getByRole("textbox", { name: "New API key" }).inputValue();
  const outside = await playwright.request.newContext({ baseURL });
  const call = async (name: string, args: object) => {
    const response = await outside.post("/api/mcp", { headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" }, data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
    const raw = await response.text();
    return JSON.parse(JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? raw).result.content[0].text);
  };

  const seen = await call("get_lead", { id });
  expect(JSON.stringify(seen)).not.toContain("Zawadzka");
  const note = await call("propose_note", { id, text: `Call ${seen.name} on Monday` });
  expect(note.status).toBe("pending");
  expect((await call("propose_stage", { id, version: seen.version, stage: "qualified" })).status).toBe("pending");

  await page.goto(note.url);
  await expect(page.getByRole("navigation").getByRole("link", { name: en.nav.approvals }).first()).toContainText("2");
  await expect(page.getByText("Call Celina Zawadzka on Monday")).toBeVisible();
  await expect(page.getByText("New → Qualified")).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);

  await page.getByRole("button", { name: "Approve: Add a note, Celina Zawadzka" }).click();
  // The toast and its screen reader announcement both carry the text.
  await expect(page.getByText(t.approved).first()).toBeVisible();
  await expect(page.getByText("Call Celina Zawadzka on Monday")).toHaveCount(0);
  // Someone changes the lead: the stage can no longer be applied, only dismissed.
  sql(`update lead set version = version + 1 where id = '${id}'`);
  await page.reload();
  await expect(page.getByText(t.blocked.changed)).toBeVisible();
  await page.getByRole("button", { name: "Dismiss: Change the stage, Celina Zawadzka" }).click();
  await expect(page.getByRole("heading", { name: t.empty.title })).toBeVisible();
  await page.goto(`/leads/${id}`);
  await expect(page.getByText("Call Celina Zawadzka on Monday")).toBeVisible();
  expect(value(`select stage from lead where id = '${id}'`)).toBe("new");
  await outside.dispose();
});

import AxeBuilder from "@axe-core/playwright";
import en from "../messages/en.json" with { type: "json" };
import { choose, createMember, expect, signIn, test } from "./fixtures";
import { compose, sql } from "./mail";
import { APP_INSIDE, FAKE, FAKE_INSIDE } from "./stack";

const t = en.integrations.ocean;
const named = (text: string, name = "Hydrophone") => text.replaceAll("{name}", name);
const fake = async (path: string, body?: object) => (await fetch(`${FAKE}/fake/ocean/${path}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined)).json();

test("two Ocean apps connect with a code from either side, talk and disconnect", async ({ page }) => {
  const member = createMember("ocean");
  sql("delete from app_connection; delete from connection_code");
  await signIn(page, member);
  await page.goto("/integrations#ocean");
  const app = page.getByRole("region", { name: "Hydrophone", exact: true });
  await expect(app.getByText(t.off)).toBeVisible();

  // The code made here, pasted in the other app.
  await app.getByLabel(named(t.theirAddress)).fill(FAKE_INSIDE);
  await app.getByLabel("Your ADTsunami password").fill(member.password);
  await app.getByRole("button", { name: `${t.make}: Hydrophone` }).click();
  await expect(app.getByRole("textbox", { name: named(t.addressNamed) })).toHaveValue(APP_INSIDE);
  const code = await app.getByRole("textbox", { name: named(t.codeNamed) }).inputValue();
  const { violations } = await new AxeBuilder({ page }).include("#ocean").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  expect(await fake("join", { app: "mailocean", code })).toEqual({ status: 403, error: "wrong_app" });
  expect(await fake("join", { app: "hydrophone", code })).toEqual({ status: 403, error: "code_invalid" });
  await app.getByLabel("Your ADTsunami password").fill(member.password);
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
    await app.getByLabel("Your ADTsunami password").fill(member.password);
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

test("leads go to Hydrophone after a preview and one confirmation; it keeps the stage from then on", async ({ page }) => {
  test.setTimeout(120_000);
  const s = en.leads.send;
  const member = createMember("send");
  const tag = `${Date.now()}`;
  const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
  sql("delete from app_connection; delete from connection_code; delete from lead");
  sql(`insert into ad_account (id, name, status, currency, time_zone, tracked) values ('992${tag}', 'Send', 1, 'PLN', 'Europe/Warsaw', true)`);
  const add = (n: number, name: string) => {
    sql(`insert into lead (meta_lead_id, created_time, source, ad_account_id, full_name, email, form_id, form_name, answers) values ('79${n}${tag}', now(), 'native', '992${tag}', '${name}', 'lead${n}@klient.example', '6001', 'Winter form', '[{"key":"b","question":"Budget","answer":"5000 PLN"}]')`);
    return value(`select id from lead where meta_lead_id = '79${n}${tag}'`);
  };
  const [first, second, third] = [add(1, "Celina Zawadzka"), add(2, "Damian Lis"), add(3, "Ewa Kruk")];
  // Two recordings of the call, a little longer than one 16 MB part.
  const [picked, later] = ["call.mp3", "second call.mp3"].map((name) => {
    const id = value(`insert into lead_recording (lead_id, file_name, mime, size_bytes, duration_ms, status, transcript) values ('${first}', '${name}', 'audio/mpeg', 17000000, 90000, 'done', 'Dzień dobry') returning id`).split("\n")[0];
    compose("exec", "-T", "web", "sh", "-c", `head -c 17000000 /dev/urandom > /data/recordings/${id}`);
    return id;
  });
  await signIn(page, member);

  // Nothing about Hydrophone until it is connected.
  await page.goto(`/leads/${first}`);
  await expect(page.getByRole("button", { name: s.open })).toHaveCount(0);
  await page.goto("/integrations#ocean");
  const app = page.getByRole("region", { name: "Hydrophone", exact: true });
  await app.getByLabel(named(t.theirAddress)).fill(FAKE_INSIDE);
  await app.getByLabel("Your ADTsunami password").fill(member.password);
  await app.getByRole("button", { name: `${t.make}: Hydrophone` }).click();
  expect(await fake("join", { app: "hydrophone", code: await app.getByRole("textbox", { name: named(t.codeNamed) }).inputValue() })).toEqual({ status: 200, error: null });

  await page.goto(`/leads/${first}`);
  await page.getByRole("button", { name: s.open }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("heading", { name: "Send this lead to Hydrophone?" })).toBeVisible();
  for (const text of ["Celina Zawadzka", "lead1@klient.example", "Winter form", "5000 PLN"]) await expect(dialog.getByText(text, { exact: true }).first()).toBeVisible();
  await choose(dialog, s.stage, "s-talks");
  await choose(dialog, s.owner, "m-1");
  await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  const { violations } = await new AxeBuilder({ page }).include("[role=alertdialog]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: /^call\.mp3/ }).check();
  await dialog.getByRole("button", { name: "Send to Hydrophone" }).click();
  const card = page.getByRole("region", { name: s.title1 });
  await expect(card.getByText(s.sent, { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(card.getByRole("link", { name: s.openDeal })).toHaveAttribute("href", `${FAKE_INSIDE}/deals/${first}`);
  await expect(page.getByLabel(en.leads.detail.stage, { exact: true })).toBeDisabled();
  await expect(page.getByText(`${member.name} sent it to Hydrophone`)).toBeVisible();
  const sent = (await fake("events")).filter((e: { type: string; data: { ref?: { id: string } } }) => e.type === "record.send" && e.data.ref?.id === first);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ actor: { name: member.name }, data: { ref: { type: "lead", id: first }, person: { name: "Celina Zawadzka" }, target: { pipelineId: "sales", stageId: "s-talks", ownerId: "m-1" } } });

  // The picked recording followed its lead and arrived whole; the other one goes when somebody sends it.
  const calls = page.getByRole("region", { name: en.leads.detail.recordings.title });
  const call = (name: string) => calls.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
  await expect(call("call.mp3").getByRole("link", { name: s.openRecording })).toHaveAttribute("href", `${FAKE_INSIDE}/recordings/${picked}`, { timeout: 20_000 });
  await call("second call.mp3").getByRole("button", { name: `${s.recordingOpen}: second call.mp3` }).click();
  await dialog.getByRole("button", { name: s.recordingConfirm }).click();
  await expect(call("second call.mp3").getByRole("link", { name: s.openRecording })).toHaveAttribute("href", `${FAKE_INSIDE}/recordings/${later}`, { timeout: 20_000 });

  // The deal moves there: matched stages move the lead, winning it brings the value.
  await page.goto("/integrations#ocean");
  await app.getByRole("button", { name: t.stages.open }).click();
  await expect(dialog.getByRole("heading", { name: t.stages.title })).toBeVisible();
  await choose(dialog, "Talks", "contacted");
  await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  const stagesAxe = await new AxeBuilder({ page }).include("[role=alertdialog]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(stagesAxe.violations.map((v) => v.id)).toEqual([]);
  await dialog.getByRole("button", { name: t.stages.save }).click();
  await expect(page.getByText(t.stages.saved, { exact: true })).toBeVisible();
  const deal = { ref: { type: "lead", id: first }, deal: { id: `deals-${first}`, url: `${FAKE_INSIDE}/deals/${first}` }, amountMinor: null, currency: null };
  const status = (data: object) => fake("emit", { type: "record.status", data: { ...deal, ...data } });
  const applied = { status: 200, body: { status: "applied", result: {} } };
  expect(await status({ stage: { id: "s-talks", name: "Talks" }, state: "open", changedAt: "2026-12-20T10:00:00Z" })).toEqual(applied);
  await page.goto(`/leads/${first}`);
  await expect(card.getByText("Stage in Hydrophone: Talks")).toBeVisible();
  await expect(page.getByLabel(en.leads.detail.stage, { exact: true })).toHaveText(en.leads.stages.contacted);
  expect(await status({ stage: { id: "s-won", name: "Won" }, state: "won", amountMinor: 1050000, currency: "PLN", changedAt: "2026-12-20T11:00:00Z" })).toEqual(applied);
  await page.reload();
  await expect(page.getByLabel(en.leads.detail.stage, { exact: true })).toHaveText(en.leads.stages.won);
  expect(value(`select stage || ' ' || value || ' ' || currency from lead where id = '${first}'`)).toBe("won 10500.00 PLN");

  // Two from the list, one of them refused.
  await fake("refuse", { status: 409, code: "erased_here" });
  await page.goto("/leads");
  // One that is there already can be picked for the statistics, never sent again.
  await page.getByRole("checkbox", { name: "Choose Celina Zawadzka" }).check();
  await expect(page.getByRole("region", { name: s.selection }).getByRole("button", { name: en.leads.counting.takeOut })).toBeVisible();
  await expect(page.getByRole("region", { name: s.selection }).getByRole("button", { name: s.open })).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Choose Celina Zawadzka" }).uncheck();
  await page.getByRole("checkbox", { name: "Choose Damian Lis" }).check();
  await page.getByRole("checkbox", { name: "Choose Ewa Kruk" }).check();
  await page.getByRole("region", { name: s.selection }).getByRole("button", { name: s.open }).click();
  await expect(dialog.getByRole("heading", { name: "Send 2 leads to Hydrophone?" })).toBeVisible();
  await dialog.getByRole("button", { name: "Send 2 leads" }).click();
  await expect.poll(() => value(`select string_agg(state, ',' order by state) from ocean_outbox where subject_id in ('${second}', '${third}')`), { timeout: 20_000 }).toBe("delivered,rejected");
  const refused = value(`select subject_id from ocean_outbox where state = 'rejected'`);
  await page.goto(`/leads/${refused}`);
  await expect(page.getByRole("region", { name: s.title1 }).getByText(s.errors.erased_here)).toBeVisible();

  // Hydrophone deletes the first person. Of two new leads one is that person: named, and left out until it is ticked.
  expect(await fake("emit", { type: "record.erased", data: { scope: "person", ref: { type: "person", id: `people-${first}` }, peer: { type: "lead", id: first } } })).toEqual(applied);
  sql(`insert into lead (meta_lead_id, created_time, source, ad_account_id, full_name, email) select '76${tag}' || n, now(), 'native', (select ad_account_id from lead where id = '${first}'), name, mail from (values (1, 'Celina Again', 'LEAD1@klient.example'), (2, 'Filip Nowy', 'filip@klient.example')) v(n, name, mail)`);
  await page.goto("/leads");
  await page.getByRole("checkbox", { name: "Choose Celina Again" }).check();
  await page.getByRole("checkbox", { name: "Choose Filip Nowy" }).check();
  await page.getByRole("region", { name: s.selection }).getByRole("button", { name: s.open }).click();
  await expect(dialog.getByRole("heading", { name: "Send this lead to Hydrophone?" })).toBeVisible();
  await expect(dialog.getByText(/^This person was deleted in Hydrophone on .+\.$/)).toHaveCount(1);
  const tick = dialog.getByRole("checkbox", { name: "Send anyway: Celina Again" });
  await expect(tick).not.toBeChecked();
  await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  const namedAxe = await new AxeBuilder({ page }).include("[role=alertdialog]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(namedAxe.violations.map((v) => v.id)).toEqual([]);
  await tick.check();
  await expect(dialog.getByRole("heading", { name: "Send 2 leads to Hydrophone?" })).toBeVisible();
  await tick.uncheck();
  await dialog.getByRole("button", { name: "Send to Hydrophone", exact: true }).click();
  const count = (n: number) => value(`select count(*) from ocean_outbox o join lead l on l.id = o.subject_id where l.meta_lead_id = '76${tag}${n}'`);
  await expect.poll(() => count(2)).toBe("1");
  expect(count(1)).toBe("0");
  // Alone, on its own page: nothing goes before the tick.
  await page.goto(`/leads/${value(`select id from lead where meta_lead_id = '76${tag}1'`)}`);
  await card.getByRole("button", { name: s.open }).click();
  const go = dialog.getByRole("button", { name: "Send to Hydrophone", exact: true });
  await expect(go).toBeDisabled();
  await tick.check();
  await go.click();
  await expect(card.getByText(s.sent, { exact: true })).toBeVisible({ timeout: 20_000 });
  sql("delete from app_connection");
});

test("a member adds a lead to a campaign in MailOcean, only after confirming the basis for it", async ({ page }) => {
  const s = en.leads.enroll;
  const member = createMember("enrol");
  const tag = `${Date.now()}`;
  const value = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-tAc", statement).trim();
  sql("delete from app_connection; delete from connection_code; delete from lead");
  sql(`insert into ad_account (id, name, status, currency, time_zone, tracked) values ('993${tag}', 'Enrol', 1, 'PLN', 'Europe/Warsaw', true)`);
  sql(`insert into lead (meta_lead_id, created_time, source, ad_account_id, full_name, email, consents) values ('78${tag}', now(), 'native', '993${tag}', 'Celina Zawadzka', 'celina@klient.example', '[{"key":"Marketing emails","checked":true}]')`);
  const id = value(`select id from lead where meta_lead_id = '78${tag}'`);
  await signIn(page, member);
  await page.goto("/integrations#ocean");
  const app = page.getByRole("region", { name: "MailOcean", exact: true });
  await app.getByLabel(named(t.theirAddress, "MailOcean")).fill(FAKE_INSIDE);
  await app.getByLabel("Your ADTsunami password").fill(member.password);
  await app.getByRole("button", { name: `${t.make}: MailOcean` }).click();
  expect(await fake("join", { app: "mailocean", code: await app.getByRole("textbox", { name: named(t.codeNamed, "MailOcean") }).inputValue() })).toEqual({ status: 200, error: null });

  await page.goto(`/leads/${id}`);
  const card = page.getByRole("region", { name: "MailOcean" });
  const dialog = page.getByRole("alertdialog");
  const confirm = dialog.getByRole("button", { name: s.confirm });
  const add = async () => {
    await card.getByRole("button", { name: s.open }).click();
    await expect(dialog.getByText("celina@klient.example")).toBeVisible();
    await expect(dialog.getByText("Marketing emails")).toBeVisible();
    await expect(confirm).toBeDisabled();
    await choose(dialog, s.campaign, "spring");
    await expect(dialog.getByText(s.effect.active)).toBeVisible();
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("checkbox", { name: s.basis }).check();
  };
  await fake("refuse", { status: 409, code: "campaign_state_changed" });
  await add();
  await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  const { violations } = await new AxeBuilder({ page }).include("[role=alertdialog]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  await confirm.click();
  await expect(card.getByText(s.errors.campaign_state_changed)).toBeVisible({ timeout: 20_000 });
  await add();
  await confirm.click();
  await expect(card.getByText(s.state.enrolled, { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(card.getByRole("link", { name: s.openContact })).toHaveAttribute("href", `${FAKE_INSIDE}/contacts/contact-1`);
  await expect(page.getByText(`${member.name} sent it to a campaign in MailOcean`).first()).toBeVisible();
  const sent = (await fake("events")).filter((e: { type: string; data: { ref?: { id: string } } }) => e.type === "campaign.enroll" && e.data.ref?.id === id);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({ actor: { name: member.name }, data: { campaignId: "spring", expectedState: "active", consents: [{ key: "Marketing emails", checked: true }], basis: { confirmed: true } } });

  // Erased in MailOcean: nobody is told, and the lead stays. Only who adds them again hears of it.
  expect(await fake("emit", { type: "record.erased", data: { scope: "person", ref: { type: "contact", id: "contact-1" }, peer: { type: "lead", id } } })).toEqual({ status: 200, body: { status: "applied", result: {} } });
  expect(value("select count(*) from erasure_request")).toBe("0");
  await page.goto("/approvals");
  await expect(page).toHaveURL(new URL("/", page.url()).href);
  await expect(page.getByRole("navigation").getByRole("link", { name: "To confirm" })).toHaveCount(0);
  await page.goto(`/leads/${id}`);
  await expect(page.getByText(/deleted in MailOcean/)).toHaveCount(0);
  await card.getByRole("button", { name: s.open }).click();
  await expect(dialog.getByText(/^This person was deleted in MailOcean on .+, so they cannot be added again from here\.$/)).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await dialog.getByRole("button", { name: s.close }).click();
  // Another lead of the same person: MailOcean would take it, so the member is asked.
  sql(`insert into lead (meta_lead_id, created_time, source, ad_account_id, full_name, email) values ('79${tag}', now(), 'native', '993${tag}', 'Celina Z.', 'Celina@klient.example')`);
  const again = value(`select id from lead where meta_lead_id = '79${tag}'`);
  await page.goto(`/leads/${again}`);
  await card.getByRole("button", { name: s.open }).click();
  await expect(dialog.getByText(/^This person was deleted in MailOcean on /)).toBeVisible();
  await choose(dialog, s.campaign, "spring");
  await dialog.getByRole("checkbox", { name: s.basis }).check();
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("checkbox", { name: s.erasedThere.anyway }).check();
  await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  const asked = await new AxeBuilder({ page }).include("[role=alertdialog]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(asked.violations.map((v) => v.id)).toEqual([]);
  await confirm.click();
  await expect(card.getByText(s.state.enrolled, { exact: true })).toBeVisible({ timeout: 20_000 });
  sql("delete from app_connection");
});

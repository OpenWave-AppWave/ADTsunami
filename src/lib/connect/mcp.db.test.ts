import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { eq, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ad, adChange, adAccount, adDay, apiKey, campaign, lead, leadEvent, oceanProposal, piiToken, piiTokenRef, session } from "@/db/schema";
import { authenticateKey, createKey, revokeKey } from "@/lib/connect/keys";
import { mcp } from "@/lib/connect/mcp";
import { decodeTokens, tokens, tokensOf } from "@/lib/connect/tokens";
import { db } from "@/lib/db";
import { eraseLead } from "@/lib/leads";
import { createApiKey } from "@/lib/ocean/api-key";
import { piiHmac } from "@/lib/ocean/pii";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

// These tests own the ads, leads and token tables of the local database (stop the compose worker first).
const tag = randomBytes(4).toString("hex");
let memberId = "";
let ours = "";

const rpc = async (method: string, params: object, key = ours) => {
  const response = await mcp.handle(
    new Request("http://localhost/api/mcp", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
  );
  const raw = await response.text();
  return { status: response.status, raw, result: JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? raw).result };
};
const call = async (name: string, args: object = {}) => {
  const { raw, result } = await rpc("tools/call", { name, arguments: args });
  return { raw, failed: result.isError as boolean, value: JSON.parse(result.content[0].text) };
};

async function clean() {
  await db.execute(sql`delete from pii_token; delete from lead_event; delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account`);
}

beforeAll(async () => {
  const made = await createMember(`mcp.${tag}@example.com`, "Bogna Opiekunka", `pass-${randomBytes(12).toString("hex")}`);
  if (!made.ok) throw new Error(made.error);
  memberId = made.userId;
  const sessionId = randomUUID();
  await db.insert(session).values({ id: sessionId, token: randomUUID(), userId: memberId, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  const created = await createKey(memberId, sessionId, { name: `Mcp ${tag}`, scopes: ["mcp"], days: 30 });
  if (!created.ok) throw new Error(created.error);
  ours = created.key;
});

beforeEach(async () => {
  await clean();
  await db.insert(adAccount).values({ id: "1234567890", name: "Garden", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, storedSince: "2026-12-01", lastSyncedAt: new Date() });
  await db.insert(campaign).values({ id: "120210000000000001", adAccountId: "1234567890", name: "Spring" });
  await db.insert(ad).values({ id: "120210000000000003", adAccountId: "1234567890", campaignId: "120210000000000001", adsetId: "61", name: "Carousel" });
  await db.insert(adDay).values({ adId: "120210000000000003", day: "2026-12-01", adAccountId: "1234567890", campaignId: "120210000000000001", adsetId: "61", spend: "100.50", impressions: BigInt(1000), clicks: BigInt(20) });
});

afterAll(async () => {
  await clean();
  await db.delete(apiKey).where(like(apiKey.name, `%${tag}`));
  await db.$client.end();
});

const answer = (question: string, value: string) => ({ key: question, question, answer: value });
const addLead = async (extra: Partial<typeof lead.$inferInsert> = {}) => {
  const [row] = await db
    .insert(lead)
    .values({
      metaLeadId: randomUUID(),
      source: "zernio",
      adAccountId: "1234567890",
      campaignId: "120210000000000001",
      adsetId: "61",
      adId: "120210000000000003",
      createdTime: new Date("2026-12-01T10:00:00Z"),
      ownerId: memberId,
      fullName: "Łucja Wrońska",
      email: "lucja@klient.example",
      phone: "+48 600 100 200",
      crmRef: "https://crm.example/lucja-wronska",
      answers: [answer("street address", "ul. Lipowa 7"), answer("nazwa firmy", "Usługi Wrońska"), answer("date of birth", "1980-02-03"), answer("budżet", "5000 zł, tel. do męża 601 602 603")],
      ...extra,
    })
    .returning();
  await db.insert(leadEvent).values([
    { leadId: row.id, type: "note", actorId: memberId, body: "Rozmowa z Wrońską, mieszka ul. Lipowa 7, firma Usługi Wrońska, PESEL 44051401359, pisać na lucja@klient.example" },
    { leadId: row.id, type: "owner", actorId: memberId, toValue: memberId },
  ]);
  return row;
};
const SECRETS = ["Łucja", "Lucja", "lucja", "Wrońsk", "wronsk", "600 100 200", "600100200", "Lipowa", "1980-02-03", "601 602 603", "44051401359", "crm.example", "Bogna", "Opiekunka"];

describe("tools", () => {
  it("offers only reads, each with a schema a client can fill in", async () => {
    const { result } = await rpc("tools/list", {});
    expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual(["find_leads", "get_ad_analysis", "get_breakdown", "get_lead", "get_manager_plan", "get_stats", "get_transcript", "get_trend", "list_ad_accounts", "list_alerts", "list_campaign_questions", "list_changes", "list_conversations", "list_winners"]);
    for (const tool of result.tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
    expect(result.tools.find((t: { name: string }) => t.name === "list_changes").inputSchema.properties.limit).toMatchObject({ type: "integer", maximum: 100 });
  });

  it("tells an assistant that everything here only reads, and asks it for no more", async () => {
    const { result } = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(result.instructions).toContain("All tools only read");
    expect(JSON.stringify([result, (await rpc("tools/list", {})).result])).not.toMatch(/propos|To confirm|approve/i);
    const refused = await mcp.handle(new Request("http://localhost/api/mcp", { method: "POST" }));
    expect(refused.headers.get("www-authenticate")).toContain('scope="mcp",');
  });

  it("a key from before 034 that could propose goes on reading, and what it proposed is closed with it", async () => {
    const made = createApiKey("adtsunami");
    const [old] = await db.insert(apiKey).values({ name: `Old ${tag}`, scopes: ["mcp", "write"], hash: made.hash, last4: made.last4, createdById: memberId }).returning();
    const row = await addLead();
    expect((await authenticateKey(new Request("http://localhost", { headers: { authorization: `Bearer ${made.key}` } })))?.scopes).toEqual(["mcp"]);
    expect((await rpc("tools/list", {}, made.key)).result.tools).toEqual((await rpc("tools/list", {})).result.tools);
    expect((await rpc("tools/call", { name: "get_lead", arguments: { id: row.id } }, made.key)).result.isError).toBe(false);
    for (const name of ["propose_note", "propose_contact", "propose_follow_up", "propose_stage"]) {
      const { result } = await rpc("tools/call", { name, arguments: { id: row.id, version: row.version, text: "x", kind: "call", at: null, stage: "contacted" } }, made.key);
      expect([name, result.isError, JSON.parse(result.content[0].text)]).toEqual([name, true, { error: { code: "unknown_tool" } }]);
    }
    expect(await db.select().from(oceanProposal)).toEqual([]);
    await db.insert(oceanProposal).values({ source: "mcp", sourceId: old.id, sourceName: old.name, kind: "note", subjectType: "lead", subjectId: row.id, subjectVersion: 1, params: { text: "x" }, expiresAt: new Date(Date.now() + 86_400_000) });
    expect(await revokeKey(memberId, old.id)).toEqual({ ok: true });
    expect((await db.select().from(oceanProposal))[0]).toMatchObject({ state: "expired", errorCode: "key_revoked" });
    expect(await eraseLead(row.id, memberId)).toEqual({ ok: true });
    expect(await db.select().from(oceanProposal)).toEqual([]);
  });

  it("never gives a person's data in any answer (SC-002)", async () => {
    const row = await addLead();
    const range = { since: "2026-12-01", until: "2026-12-02" };
    await db.insert(adChange).values({ connectionId: randomUUID(), source: "native", adAccountId: "901", objectType: "ad", objectId: String(Math.floor(1e14 + Math.random() * 8e14)), objectName: "Carousel", field: "status", before: "active", after: "paused", requestedBy: memberId, idempotencyKey: randomUUID() });
    expect((await call("list_changes", { limit: 1 })).value.items[0].member).toMatch(/^\[OSOBA_/);
    const calls: [string, object][] = [["list_ad_accounts", {}], ["get_stats", { currency: "PLN", ...range }], ["get_trend", { currency: "PLN", ...range }], ["get_breakdown", { currency: "PLN", level: "ad", ...range }], ["get_ad_analysis", { id: "1234567890", ...range }], ["list_alerts", {}], ["list_changes", { limit: 5 }], ["list_winners", {}], ["find_leads", {}], ["get_lead", { id: row.id }]];
    for (const [name, args] of calls) {
      const { raw, failed } = await call(name, args);
      expect([name, failed]).toEqual([name, false]);
      for (const secret of SECRETS) expect([name, secret, raw.includes(secret)]).toEqual([name, secret, false]);
    }
  });

  it("an erasure also deletes a token whose fingerprint an older version counted in another way", async () => {
    const answer = "600 100 200, po 17";
    const [row] = await db.insert(lead).values({ metaLeadId: String(Math.floor(1e15 + Math.random() * 8e15)), createdTime: new Date(), source: "native", adAccountId: "1234567890", fullName: "Ola Dawna", answers: [{ key: "telefon", question: "Telefon", answer }] }).returning();
    // Every digit of the answer, the hour too: found by the lead it is linked to, not by its value.
    const [token, hmac] = ["[TELEFON_ABCDEF]", createHmac("sha256", tokens.hmacKey).update("TELEFON\u000060010020017").digest("hex")];
    expect(hmac).not.toBe(piiHmac(tokens.hmacKey, "TELEFON", answer));
    await db.insert(piiToken).values({ token, kind: "TELEFON", valueHmac: hmac, valueEnc: encryptSecret(answer, `pii_token:${token}:value`) });
    await db.insert(piiTokenRef).values({ token, subject: row.id });
    expect(await eraseLead(row.id, memberId)).toEqual({ ok: true });
    expect(await db.select().from(piiToken).where(eq(piiToken.token, token))).toEqual([]);
  });

  it("recognises a person's answers by the question, however the form words it", async () => {
    const answers = [answer("imię i nazwisko", "Celina Zawadzka"), answer("adres e-mail", "celina@klient.example"), answer("Numer telefonu do kontaktu", "501-502-503"), answer("ulica i numer", "Lipowa 7"), answer("nazwa firmy", "Zawadzka Ogrody Sp. z o.o."), answer("dowód osobisty", "ABC123456"), answer("gdzie ma powstać ogród?", "ul. Długa 5/7, Poznań"), answer("czy możemy zadzwonić na telefon?", "tak"), answer("budżet", "5000")];
    const row = await addLead({ fullName: null, email: null, phone: null, answers });
    await db.insert(leadEvent).values({ leadId: row.id, type: "note", actorId: memberId, body: "Pani Zawadzka, spotkanie na Lipowej 7, tel. 501 502 503" });
    const { raw, value } = await call("get_lead", { id: row.id });
    // The phone as people write it: "501" alone also turns up in random ids.
    for (const secret of ["Celina", "Zawadzk", "celina@", "501-502", "501 502", "501502", "Lipow", "ABC123456", "Długa"]) expect([secret, raw.includes(secret)]).toEqual([secret, false]);
    const said = Object.fromEntries(value.answers.map((a: { question: string; answer: string }) => [a.question, a.answer.replace(/_\w{6}\]/g, "]")]));
    expect(said).toEqual({ "imię i nazwisko": "[OSOBA]", "adres e-mail": "[EMAIL]", "Numer telefonu do kontaktu": "[TELEFON]", "ulica i numer": "[ADRES]", "nazwa firmy": "[OSOBA] Ogrody Sp. z o.o.", "dowód osobisty": "[ID]", "gdzie ma powstać ogród?": "[ADRES]", "czy możemy zadzwonić na telefon?": "tak", budżet: "5000" });
    expect(await eraseLead(row.id, memberId)).toEqual({ ok: true });
    expect((await db.select().from(piiToken)).map((t) => t.kind)).toEqual(["OSOBA"]);
  });

  it.each([
    ["Jak się nazywasz?", "Celina Zawadzka", "[OSOBA]", "Rozmowa z Celiną Zawadzką", "Rozmowa z [OSOBA]"],
    ["Kto będzie osobą kontaktową?", "Celina Zawadzka", "[OSOBA]", "od Zawadzkiej", "od [OSOBA]"],
    ["Gdzie mieszkasz?", "Lipowa 7, Gdańsk", "[ADRES]", "na Lipowej 7", "na [ADRES]"],
    ["E-mail", "celinaz.wp.pl", "[EMAIL]", "pisać na celinaz.wp.pl", "pisać na [EMAIL]"],
    ["Imię i nazwisko, nazwa firmy", "Celina Zawadzka, Ogrody Sp. z o.o.", "[OSOBA]", "Zawadzka chce ogrody", "[OSOBA] chce ogrody"],
    ["Imię i numer telefonu", "Celina Zawadzka 501 502 503", "[OSOBA]", "Pani Zawadzka, 501-502-503", "Pani [OSOBA], [TELEFON]"],
    ["nazwa firmy", "Usługi Wrońska", "[FIRMA]", "Pani Wrońska", "Pani [OSOBA]"],
    ["dowód osobisty", "ABC123456", "[ID]", "Dowód ABC 123456", "Dowód [ID]"],
    ["imię i nazwisko", "Олена Шевченко", "[OSOBA]", "Олена Шевченко prosi", "[OSOBA] prosi"],
    ["gdzie ma powstać ogród?", "ul.Długa 5/7, Poznań", "[ADRES]", "na ul.Długą 5", "na [ADRES]"],
    ["Gdzie znajduje się działka?", "Lipowa 7, Gdańsk", "[ADRES]", "na Lipowej 7", "na [ADRES]"],
    ["Nazwa firmy, imię i nazwisko", "Ogrody Sp. z o.o., Celina Zawadzka", "[OSOBA]", "Zawadzka chce ogrody", "[OSOBA] chce ogrody"],
    ["Your name and company", "Anna Kowalska, Green Garden Ltd", "[OSOBA]", "Kowalska, garden", "[OSOBA], garden"],
    ["Name (first and last)", "Anna Kowalska", "[OSOBA]", "Kowalska", "[OSOBA]"],
    ["Name and phone number", "Anna Kowalska 501 502 503", "[OSOBA]", "Kowalska 501502503", "[OSOBA] [TELEFON]"],
    ["Dane kontaktowe", "Celina Zawadzka, 501 502 503", "[OSOBA]", "Zawadzka", "[OSOBA]"],
    ["Contact number", "07700 900123", "[TELEFON]", "07700900123", "[TELEFON]"],
    ["Where do you live?", "12 Oak Street, London", "[ADRES]", "visit 12 Oak Street", "visit [ADRES]"],
    ["Nazwa firmy i NIP", "Ogrody Zawadzka 5213456785", "[ID]", "faktura na NIP 521-345-67-85", "faktura na NIP [ID]"],
    ["Imię i nazwisko, data urodzenia", "Jan Kowalski, 03.02.1980", "[OSOBA]", "ur. 3.02.1980", "ur. [ID]"],
    ["date of birth", "1980-02-03", "[ID]", "ur. 03.02.1980", "ur. [ID]"],
    ["Z kim rozmawiamy?", "Celina Zawadzka", "[OSOBA]", "Zawadzka", "[OSOBA]"],
    ["Kiedy zacząć?", "Wiosna 2027, budżet 5000", "Wiosna 2027, budżet 5000", "od wiosny", "od wiosny"],
    ["Your name and company", "Anna Kowalska - Green Garden Ltd", "[OSOBA]", "Kowalska prosi", "[OSOBA] prosi"],
    ["Imię i nazwisko, firma", "Celina Zawadzka Ogrody Sp. z o.o.", "[OSOBA]", "Zawadzka prosi", "[OSOBA] prosi"],
    ["Miejsce inwestycji", "Lipowa 7A, Gdańsk", "[ADRES]", "na Lipowej 7", "na [ADRES]"],
    ["Miejsce inwestycji", "Lipowa 7 m. 3, Gdańsk", "[ADRES]", "na Lipowej 7", "na [ADRES]"],
    ["Data urodzenia", "03.02.1980r.", "[ID]", "ur. 03.02.1980", "ur. [ID]"],
    ["PESEL i data urodzenia", "44051401359 14.05.1944", "[ID]", "ur. 14.05.1944", "ur. [ID]"],
    ["Nazwa firmy i NIP", "Ogrody 24 5213456785", "[ID]", "NIP 5213456785", "NIP [ID]"],
    ["company name", "Green Garden Ltd", "Green Garden Ltd", "Green Garden", "Green Garden"],
  ])("hides what '%s' asks for, there and in the notes", async (question, value, shown, note, noteShown) => {
    const row = await addLead({ fullName: null, email: null, phone: null, answers: [answer(question, value)] });
    await db.insert(leadEvent).values({ leadId: row.id, type: "note", actorId: memberId, body: note });
    const plain = JSON.parse((await call("get_lead", { id: row.id })).raw.replace(/^[^]*?data: /, "").split("\n")[0]).result.content[0].text.replace(/\[([A-Z]+)_\w{6}\]/g, "[$1]");
    const got = JSON.parse(plain);
    expect([got.answers[0].answer, JSON.stringify(got).includes(noteShown)]).toEqual([shown, true]);
  });

  it("still hides the surname in a company when another answer only looks like a name", async () => {
    const row = await addLead({ fullName: null, email: null, phone: null, answers: [answer("nazwa firmy", "Usługi Wrońska"), answer("Jaki produkt?", "Ogród Zimowy")] });
    await db.insert(leadEvent).values({ leadId: row.id, type: "note", actorId: memberId, body: "Pani Wrońska" });
    expect((await call("get_lead", { id: row.id })).raw).not.toContain("Wrońska");
  });

  it("hides members in notes and company names, and deletes a lead's tokens also from texts about others", async () => {
    const row = await addLead({ answers: [answer("nazwa firmy", "Opiekunka Ogrody Sp. z o.o.")] });
    const other = await addLead({ fullName: "Damian Lis", email: "damian@klient.example", phone: "+48 601 602 603" });
    await db.insert(leadEvent).values([
      { leadId: row.id, type: "note", actorId: memberId, body: "Bogna Opiekunka dzwoniła" },
      { leadId: other.id, type: "note", actorId: memberId, body: "Wspólny adres: lucja@klient.example" },
    ]);
    const { raw, value } = await call("get_lead", { id: row.id });
    expect(raw).not.toContain("Opiekunk");
    const member = value.history.find((e: { text: string | null }) => e.text?.endsWith("dzwoniła"));
    expect(member.text).toBe(`${member.author.memberName} dzwoniła`);
    await call("get_lead", { id: other.id });
    expect(await eraseLead(row.id, memberId)).toEqual({ ok: true });
    expect((await db.select().from(piiToken).where(eq(piiToken.kind, "EMAIL"))).map((t) => decryptSecret(t.valueEnc, `pii_token:${t.token}:value`))).toEqual(["damian@klient.example"]);
  });

  it("shows a member's id as it is in the history, also one that looks like an IBAN", async () => {
    const row = await addLead();
    const looks = "cd613e30-d8f1-4adf-91b7-584a2265b1f5";
    await db.insert(leadEvent).values({ leadId: row.id, type: "owner", actorId: memberId, toValue: looks });
    expect((await call("get_lead", { id: row.id })).value.history.map((e: { to?: string }) => e.to)).toContain(looks);
  });

  it("does not say a token's value back through a field that is not about a person", async () => {
    const row = await addLead({ answers: [answer("date of birth", "2001-05-17")] });
    const birth = (await call("get_lead", { id: row.id })).value.answers[0].answer;
    expect(birth).toMatch(/^\[ID_/);
    expect((await call("get_stats", { currency: "PLN", since: birth, until: birth })).value).toEqual({ error: { code: "invalid_input", fields: ["since", "until"] } });
    expect((await call("find_leads", { createdFrom: birth })).value).toEqual({ error: { code: "invalid_input", fields: ["createdFrom"] } });
  });

  it("keeps the facts: ids, dates, amounts and who did what", async () => {
    const row = await addLead({ stage: "won", value: "1900.00", currency: "PLN" });
    const { value } = await call("get_lead", { id: row.id });
    expect(value).toMatchObject({ id: row.id, createdAt: "2026-12-01T10:00:00.000Z", stage: "won", valueMinor: 190000, campaign: { id: "120210000000000001", name: "Spring" }, hasCrmLink: true });
    const [address, firm, birth, budget] = value.answers;
    expect(address.answer).toMatch(/^\[ADRES_/);
    expect(firm.answer).toMatch(/^\[FIRMA_/);
    expect(birth.answer).toMatch(/^\[ID_/);
    expect(budget.answer).toMatch(/^5000 zł, tel\. do męża \[TELEFON_\w{6}\]$/);
    const note = value.history.find((e: { type: string }) => e.type === "note");
    expect(note.text).toBe(`Rozmowa z ${value.name}, mieszka ${address.answer}, firma ${firm.answer}, PESEL ${/\[PESEL_\w+\]/.exec(note.text)?.[0]}, pisać na ${value.email}`);
    expect(note.author).toMatchObject({ kind: "member", memberName: value.owner.name });
    expect((await call("get_stats", { currency: "PLN", since: "2026-12-01", until: "2026-12-02" })).value).toMatchObject({ spendMinor: 10050, revenueMinor: 190000, leads: 1 });
  });

  it("finds a person by a whole value or its token, never by a part", async () => {
    const row = await addLead();
    await addLead({ fullName: "Inna Osoba", email: "inna@klient.example", phone: "+49 30 901820" });
    const { value } = await call("get_lead", { id: row.id });
    const found = async (args: object) => (await call("find_leads", args)).value.items?.map((l: { id: string }) => l.id);
    for (const args of [{ email: value.email }, { name: value.name }, { phone: value.phone }, { email: "LUCJA@klient.example" }, { phone: "0048600100200" }, { phone: "600-100-200" }, { name: " łucja  wrońska " }]) expect([args, await found(args)]).toEqual([args, [row.id]]);
    for (const args of [{ email: "lucja" }, { email: "%" }, { name: "Łucja" }, { phone: "600" }, { phone: "100200" }, { phone: "x" }]) expect([args, await found(args)]).toEqual([args, []]);
    expect((await call("find_leads", { q: "lucja" })).value).toEqual({ error: { code: "invalid_input", fields: [] } });
  });

  it("answers a wrong call with a code", async () => {
    expect((await call("get_stats", {})).value).toEqual({ error: { code: "invalid_query" } });
    expect((await call("get_lead", { id: randomUUID() })).value).toEqual({ error: { code: "not_found" } });
    expect((await call("find_leads", { cursor: "abc" })).value).toEqual({ error: { code: "invalid_cursor" } });
    expect((await call("get_breakdown", { level: "planet" })).value).toEqual({ error: { code: "invalid_input", fields: ["level"] } });
  });
});

describe("tokens", () => {
  const value = (v: string, subject: string | null) => ({ kind: "EMAIL" as const, value: v, hmac: piiHmac(tokens.hmacKey, "EMAIL", v), subject });

  it("stay the same for the same value, also when asked for at the same moment", async () => {
    const values = Array.from({ length: 20 }, (_, i) => value(`p${i}@klient.example`, null));
    const all = await Promise.all(Array.from({ length: 8 }, (_, i) => tokens.store.issue(i % 2 ? values : [...values].reverse())));
    for (const one of all) expect(Object.fromEntries(one)).toEqual(Object.fromEntries(all[0]));
    expect(new Set(all[0].values()).size).toBe(20);
    expect(await db.select().from(piiToken)).toHaveLength(20);
  });

  it("are stored without the value in the clear, and only a member's page turns them back", async () => {
    const [token] = (await tokens.store.issue([value("lucja@klient.example", null)])).values();
    expect(JSON.stringify(await db.select().from(piiToken))).not.toContain("lucja");
    expect(await decodeTokens(`Napisz do ${token} i [OSOBA_000000]`)).toEqual({ text: "Napisz do lucja@klient.example i [OSOBA_000000]", unknown: 1 });
  });

  it("go away with the person's data, and an erased person gets no new ones", async () => {
    const row = await addLead();
    const { value: shown } = await call("get_lead", { id: row.id });
    expect((await tokensOf(row.id)).length).toBeGreaterThan(5);
    expect(await eraseLead(row.id, memberId)).toEqual({ ok: true });
    expect(await tokensOf(row.id)).toEqual([]);
    expect(await decodeTokens(shown.email)).toEqual({ text: shown.email, unknown: 1 });
    expect((await call("find_leads", { email: shown.email })).value).toEqual({ error: { code: "unknown_token" } });
    expect((await call("get_lead", { id: row.id })).value).toMatchObject({ erased: true, name: null, email: null });
    await expect(tokens.store.issue([value("x@klient.example", row.id)])).rejects.toThrow("erased");
    // A member's token does not belong to the lead.
    expect((await db.select().from(piiToken).where(eq(piiToken.kind, "OSOBA"))).length).toBe(1);
  });
});

import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ad, adAccount, campaign, campaignChatTurn, lead, leadEvent, leadRecording, managerRecommendation, managerRun, mcpRead, oauthGrant, type RecordingSegment, session } from "@/db/schema";
import { createKey, listKeys } from "@/lib/connect/keys";
import { mcp } from "@/lib/connect/mcp";
import { leadSubjects, peopleOf } from "@/lib/connect/people";
import { cleanUpReads, countRead } from "@/lib/connect/reads";
import { db } from "@/lib/db";
import { eraseLead } from "@/lib/leads";
import { planDay } from "@/lib/manager/settings";
import { listGrants } from "@/lib/oauth-grants";
import { decodeCursor, encodeCursor } from "@/lib/ocean/rest";
import { createMember } from "@/lib/team";

// Feature 036: what assistants read of conversations, "Ask AI" and the plan.

type Value = Record<string, unknown> & { turns: { speaker: number | null; text: string }[]; items: Record<string, unknown>[]; nextCursor: string | null; error?: { code: string; fields?: string[] } };
const call = async (key: string, name: string, args: object = {}) => {
  const response = await mcp.handle(
    new Request("http://localhost/api/mcp", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }),
  );
  const raw = await response.text();
  if (response.status !== 200) throw new Error(`${response.status}`);
  const { result } = JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? raw);
  return { raw, value: JSON.parse(result.content[0].text) as Value };
};
async function member(name: string) {
  const made = await createMember(`${randomUUID()}@example.com`, name, `pass-${randomBytes(12).toString("hex")}`);
  if (!made.ok) throw new Error(made.error);
  const sessionId = randomUUID();
  await db.insert(session).values({ id: sessionId, token: randomUUID(), userId: made.userId, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  const key = async (called: string) => {
    const created = await createKey(made.userId, sessionId, { name: called, scopes: ["mcp"], days: 30 });
    if (!created.ok) throw new Error(created.error);
    return created.key;
  };
  return { id: made.userId, key };
}

const ACCOUNT = "1234567890";
const UNTRACKED = "2234567890";
const CAMPAIGN = "120210000000000001";
const OTHER_CAMPAIGN = "120210000000000002";
const AD = "120210000000000003";
let bogna: Awaited<ReturnType<typeof member>>;
/** A key of its own in each test: 120 calls a minute are its limit. */
let ours = "";

beforeAll(async () => {
  bogna = await member("Bogna Opiekunka");
  await db.insert(adAccount).values([{ id: ACCOUNT, name: "Garden", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, lastSyncedAt: new Date() }, { id: UNTRACKED, name: "Old", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: false }]);
  await db.insert(campaign).values([{ id: CAMPAIGN, adAccountId: ACCOUNT, name: "Spring" }, { id: OTHER_CAMPAIGN, adAccountId: UNTRACKED, name: "Autumn" }]);
  await db.insert(ad).values({ id: AD, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: "61", name: "Carousel" });
});
beforeEach(async () => {
  await db.execute(sql`delete from pii_token; delete from lead; delete from campaign_chat_turn; delete from manager_recommendation; delete from manager_run; delete from mcp_read`);
  ours = await bogna.key("Test");
});
afterAll(() => db.$client.end());

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const SPOKEN_PHONE = "sześćset, sto, dwieście";
const addLead = async (extra: Partial<typeof lead.$inferInsert> = {}) =>
  (
    await db
      .insert(lead)
      .values({ metaLeadId: randomUUID(), source: "zernio", adAccountId: ACCOUNT, campaignId: CAMPAIGN, adId: AD, createdTime: daysAgo(3), fullName: "Łucja Wrońska", email: "lucja@klient.example", phone: "+48 600 100 200", answers: [{ key: "miasto", question: "street address", answer: "ul. Lipowa 7" }], ...extra })
      .returning()
  )[0];
const addNote = async (leadId: string, body: string, at = daysAgo(2), extra: Partial<typeof leadEvent.$inferInsert> = {}) => (await db.insert(leadEvent).values({ leadId, type: "note", actorId: bogna.id, body, createdAt: at, ...extra }).returning())[0];
const addRecording = async (leadId: string, transcript: string | null, at = daysAgo(1), extra: Partial<typeof leadRecording.$inferInsert> = {}) =>
  (await db.insert(leadRecording).values({ leadId, fileName: "Lucja Wronska 600100200.mp3", mime: "audio/mpeg", sizeBytes: 5, durationMs: 90_500, status: "done", transcript, summary: { summary: "Rozmowa o ogrodzie", agreements: [], nextSteps: [] }, createdAt: at, ...extra }).returning())[0];
const addQuestion = (question: string, answer: string, extra: Partial<typeof campaignChatTurn.$inferInsert> = {}) =>
  db.insert(campaignChatTurn).values({ id: randomUUID(), chatId: randomUUID(), campaignId: CAMPAIGN, since: "2026-12-01", until: "2026-12-30", question, hidden: false, locale: "pl", model: "anthropic:claude@opus-5.6", state: "done", answer, createdById: bogna.id, accessEnds: 0, finishedAt: new Date(), ...extra });
const recommendation = (extra: Partial<typeof managerRecommendation.$inferInsert> = {}) =>
  db.insert(managerRecommendation).values({ adAccountId: ACCOUNT, planDate: planDay().date, kind: "cut_budget", level: "campaign", objectId: CAMPAIGN, objectName: "Spring", snapshot: { currency: "PLN", target: 50, basis: "target", spend: 412.5, leads: 0, cpl: null, frequency: null, window: 14, reasons: ["cpl_high"], writable: true }, proposed: { type: "budget", objectType: "campaign", before: 100, after: 80 }, priority: 1, ...extra });

/** What a part of a transcript says, without who said it. */
const saidIn = (value: Value) => value.turns.map((turn) => turn.text).join("|");
const SECRETS = ["Łucja", "Lucja", "lucja", "Wrońsk", "wronsk", "600 100 200", "600100200", "sześćset", "dwieście", "małpa", "klient.example", "Lipow", "Damian", "Lisow", "damian", "44051401359", "601 602 603", "Bogna", "Opiekun", ".mp3"];

const shownTurns = async (id: string) => (await call(ours, "get_transcript", { id })).value.turns.map((turn) => [turn.speaker, turn.text.replace(/_\w{6}\]/g, "]")]);

describe("people's data", () => {
  it("stands in no answer of any tool, also said in words (SC-002)", async () => {
    const row = await addLead({ answers: [{ key: "a", question: "street address", answer: "ul. Lipowa 7" }, { key: "b", question: "Uwagi", answer: `dzwonić: ${SPOKEN_PHONE}` }] });
    await addLead({ fullName: "Damian Lisowski", email: "damian@klient.example", phone: "600-100-200" });
    const said = `Tu Łucja Wrońska, mój numer to ${SPOKEN_PHONE}, a mail lucja małpa klient kropka example. Mąż Damian Lisowski, 601 602 603, PESEL 44051401359, mieszkamy na Lipowej 7. Pani Bogna wie.`;
    const recording = await addRecording(row.id, said, undefined, { summary: { summary: said, agreements: [said], nextSteps: [said] } });
    await addNote(row.id, said);
    await addNote(row.id, said, undefined, { type: "contact", contactKind: "call" });
    await addQuestion(`Bogna pyta: ${SPOKEN_PHONE}?`, "Pisać na lucja małpa klient kropka example, 601 602 603, PESEL 44051401359, Bogna");
    await db.insert(managerRun).values({ adAccountId: ACCOUNT, planDate: planDay().date, focus: "Bogna: 601 602 603" });
    await recommendation({ status: "dismissed", decidedById: bogna.id, decidedAt: new Date(), dismissReason: `Bogna: ${SPOKEN_PHONE}`, explanation: "Bogna, 601 602 603" });
    const calls: [string, object, number][] = [["list_conversations", {}, 1], ["get_transcript", { id: recording.id }, 1], ["get_lead", { id: row.id }, 1], ["list_campaign_questions", {}, 1], ["get_manager_plan", {}, 1], ["find_leads", {}, 1]];
    for (const [name, args] of calls) {
      const { raw, value } = await call(ours, name, args);
      expect([name, value.error]).toEqual([name, undefined]);
      for (const secret of SECRETS) expect([name, secret, raw.includes(secret)]).toEqual([name, secret, false]);
    }
    // One value, one token, however it was written and in every tool.
    const { value: whole } = await call(ours, "get_lead", { id: row.id });
    const { value: transcript } = await call(ours, "get_transcript", { id: recording.id });
    expect(saidIn(transcript)).toContain(`mój numer to ${whole.phone}, a mail ${whole.email}`);
    expect((whole.answers as { answer: string }[])[1].answer).toBe(`dzwonić: ${whole.phone}`);
    const { items } = (await call(ours, "list_conversations")).value;
    expect(items.map((i) => i.kind).sort()).toEqual(["contact", "note", "recording"]);
    for (const text of [items.find((i) => i.kind === "recording")?.summary, items.find((i) => i.kind === "note")?.text]) expect(text).toBe(saidIn(transcript));
  });

  it("cannot be confirmed by guessing: no field of a new tool takes a word, a token or a name", async () => {
    const row = await addLead();
    await addNote(row.id, "Łucja Wrońska, 600 100 200, lucja@klient.example");
    const token = (await call(ours, "find_leads")).value.items[0].name as string;
    const fields = { list_conversations: ["since", "until", "adAccountId", "campaignId", "stage", "kinds", "cursor", "limit"], get_lead: ["id"], get_transcript: ["id", "part", "version"], list_campaign_questions: ["campaignId", "cursor", "limit"], get_manager_plan: ["adAccountId"] };
    const shape = (raw: string) => raw.replace(/"fields\\":\[[^\]]*\]/, "");
    for (const [name, known] of Object.entries(fields)) {
      for (const field of [...known, "q", "query", "text", "name", "email", "phone"]) {
        const base = name === "get_transcript" && field !== "id" ? { id: randomUUID() } : {};
        const random = await call(ours, name, { ...base, [field]: "zxqv" });
        expect([name, field, random.value.error?.code]).toEqual([name, field, field === "cursor" ? "invalid_cursor" : "invalid_input"]);
        for (const guess of ["Wroń", "Łucja Wrońska", "lucja@", "600100"]) {
          // An account's id is digits: a piece of a phone is just an account that is not there.
          if (guess === "600100" && /Id$/.test(field)) continue;
          expect([name, field, guess, shape((await call(ours, name, { ...base, [field]: guess })).raw)]).toEqual([name, field, guess, shape(random.raw)]);
        }
        if (known.includes(field)) expect([name, field, (await call(ours, name, { ...base, [field]: token })).value]).toEqual([name, field, { error: { code: "invalid_input", fields: [field] } }]);
      }
      ours = await bogna.key("Test");
    }
    for (const piece of ["600100", "600100200", "48600100200"]) expect((await call(ours, "list_conversations", { adAccountId: piece })).value.items).toEqual([]);
  });

  it("is hidden whole where a text is cut, and nothing between two parts is lost", async () => {
    const row = await addLead();
    // The number begins at every place around the 20,000th character; the note is cut at 2,000.
    for (const before of [19_980, 19_990, 19_995, 19_999]) {
      const recording = await addRecording(row.id, `${"słowo ".repeat(3332).slice(0, before - 1)} 600 100 200 i dalej lucja@klient.example ${"potem ".repeat(500)}`);
      const first = (await call(ours, "get_transcript", { id: recording.id })).value;
      const second = (await call(ours, "get_transcript", { id: recording.id, part: 2 })).value;
      expect(first.parts).toBe(2);
      const all = `${saidIn(first)}${saidIn(second)}`;
      expect(second.version).toBe(first.version);
      expect(all).toMatch(/ \[TELEFON_\w{6}\] i dalej \[EMAIL_\w{6}\] potem /);
      for (const part of [first, second]) expect(saidIn(part)).not.toMatch(/600|100|200|\[[A-Z]+_?\w*$|^\w*\]/);
      expect((await call(ours, "get_transcript", { id: recording.id, part: 3 })).value).toEqual({ error: { code: "no_such_part" } });
    }
    for (const before of [1_985, 1_992, 1_999]) await addNote(row.id, `${"x".repeat(before)} 600 100 200 koniec`);
    // Without a space to cut at, too: never inside a token.
    await addNote(row.id, `${"x".repeat(1_990)}(600 100 200) koniec`);
    const notes = (await call(ours, "list_conversations", { kinds: ["note"] })).value.items;
    expect(notes).toHaveLength(4);
    for (const { text, cut } of notes) expect([/600|\[[A-Z]+_?\w*$/.test(text as string), cut]).toEqual([false, true]);
  });

  it("is hidden where one speaker said it in two breaths", async () => {
    const segment = (speaker: number | null, text: string): RecordingSegment => ({ speaker, start: 0, end: 1, text });
    const row = await addLead({ phone: null });
    const recording = await addRecording(row.id, "x", undefined, { segments: [segment(1, "Proszę o numer"), segment(2, "sześćset dwa, sto dwadzieścia trzy,"), segment(2, "czterysta pięćdziesiąt sześć")] });
    expect(await shownTurns(recording.id)).toEqual([[1, "Proszę o numer"], [2, "[TELEFON]"]]);
  });

  it("is hidden where a number goes on in the next turn or the next line of a list, and the turns stay who said them", async () => {
    const row = await addLead();
    const turns = (list: [number | null, string][]) => ({ segments: list.map(([speaker, text]): RecordingSegment => ({ speaker, start: 0, end: 1, text })) });
    const first = await addRecording(row.id, "x", undefined, turns([[1, "mój numer to 601 602"], [2, "603 dziękuję"], [null, "sześćset sto"], [1, "dwieście"], [2, "Speaker 1: 600\n\nSpeaker 2: Zgadzam się"], [null, "Speaker 2: tak"]]));
    expect(await shownTurns(first.id)).toEqual([[1, "mój numer to [TELEFON]"], [2, "dziękuję"], [null, "[TELEFON]"], [2, "Speaker 1: 600 Speaker 2: Zgadzam się"], [null, "Speaker 2: tak"]]);
    await addRecording(row.id, "x", undefined, { summary: { summary: "Rozmowa", agreements: ["numer 601", "602 603", "faktura"], nextSteps: ["dzwonić 600 100", "200"] } });
    const shown = (await call(ours, "get_lead", { id: row.id })).raw;
    for (const piece of ["602 603", "600 100"]) expect([piece, shown.includes(piece)]).toEqual([piece, false]);
    expect((await call(ours, "list_conversations", { kinds: ["recording"] })).value.items.find((i) => (i.agreements as string[]).length)).toMatchObject({ agreements: [expect.stringMatching(/^numer \[TELEFON_\w{6}\]$/), "faktura"], nextSteps: [expect.stringMatching(/^dzwonić \[TELEFON_/)] });
  });

  it("is hidden however the lead's own phone and street are said", async () => {
    const row = await addLead();
    const { value } = await call(ours, "get_lead", { id: row.id });
    const [phone, street] = [value.phone as string, (value.answers as { answer: string }[])[0].answer];
    const said = { "jeden sześćset sto dwieście": `jeden ${phone}`, "sześćset, potem sto dwieście złotych": `${phone} złotych`, "600 i 100 i 200": phone, "na Lipowej siedem": `na ${street}`, "Lipowa numer 7": street };
    for (const [text, shown] of Object.entries(said)) {
      const recording = await addRecording(row.id, text);
      expect([text, saidIn((await call(ours, "get_transcript", { id: recording.id })).value)]).toEqual([text, shown]);
    }
  });

  // A known gap: contract K25 leaves what was typed about others in their records.
  it("of an erased lead: phone and email stay hidden in the texts of another, the name does not", async () => {
    const row = await addLead();
    const other = await addLead({ fullName: "Damian Lisowski", email: "damian@klient.example", phone: "600 100 200" });
    const recording = await addRecording(row.id, "Mąż Damian Lisowski, 600 100 200, damian@klient.example");
    const shown = async () => saidIn((await call(ours, "get_transcript", { id: recording.id })).value).replace(/_\w{6}\]/g, "]");
    expect(await shown()).toBe("Mąż [OSOBA], [TELEFON], [EMAIL]");
    expect(await eraseLead(other.id, bogna.id)).toEqual({ ok: true });
    expect(await shown()).toBe("Mąż Damian Lisowski, [TELEFON], [EMAIL]");
  });

  it("is looked for within a bound that forms cannot raise: the longest answers go first, never the lead's contact", () => {
    const answer = (question: string, value: string) => ({ key: question, question, answer: value });
    const long = (word: string, i: number) => `${word} ${"słowo ".repeat(200)}${i}`;
    const names = Array.from({ length: 45 }, (_, i) => answer("Imię i nazwisko", `${"Zofia Anna Maria ".repeat(15)}${i}`));
    const person = { id: randomUUID(), name: "Łucja Wrońska", email: "lucja@klient.example", phone: "600 100 200" };
    const others = Array.from({ length: 20 }, (_, i) => ({ ...person, id: randomUUID(), name: "Damian ".repeat(70), phone: `600 100 2${10 + i}` }));
    const { subjects } = peopleOf({ ...person, answers: [answer("street address", long("ul.", 1)), answer("street address", long("al.", 2)), ...names, answer("street address", "ul. Krótka 1"), answer("Telefon", "601 602 603")] }, others, [{ id: "member:1", name: "Bogna" }]);
    expect(subjects[0]).toMatchObject({ name: person.name, email: person.email, phone: person.phone });
    expect(subjects.filter((s) => s.phone)).toHaveLength(22);
    expect(subjects.map((s) => s.address).filter(Boolean)).toEqual([]);
    expect(subjects.at(-1)?.name).toBe("Bogna");
    expect(JSON.stringify(subjects.map(({ name, address }) => [name, address])).length).toBeLessThan(6_000);
    // An ordinary form is looked for whole.
    const usual = [answer("street address", "ul. Lipowa 7"), answer("nazwa firmy", "Usługi Wrońska"), answer("Imię", "Łucja"), answer("q1", "Damian Lisowski")];
    expect(peopleOf({ ...person, answers: usual }, [], []).subjects).toEqual(leadSubjects({ ...person, answers: usual }));
  });

});

describe("list_conversations", () => {
  it("shows each conversation with its lead, by the filters", async () => {
    const row = await addLead({ stage: "contacted" });
    const recording = await addRecording(row.id, "Dzień dobry");
    const note = await addNote(row.id, "Chce ogród zimowy");
    const contact = await addNote(row.id, "Oddzwonić w maju", daysAgo(40), { type: "contact", contactKind: "email" });
    await addNote(row.id, "", daysAgo(1), { type: "contact", contactKind: "call" });
    await db.insert(leadEvent).values({ leadId: row.id, type: "stage", fromValue: "new", toValue: "contacted" });
    const other = await addLead({ adAccountId: UNTRACKED, campaignId: OTHER_CAMPAIGN, adId: null, fullName: "Ola Inna", email: null, phone: null });
    const old = await addNote(other.id, "Konto, którego już nie śledzimy");
    const ids = async (args: object) => (await call(ours, "list_conversations", args)).value.items.map((i) => i.id);
    const { value } = await call(ours, "list_conversations");
    expect(value.items[0]).toEqual({ id: recording.id, kind: "recording", at: recording.createdAt.toISOString(), lead: { id: row.id, stage: "contacted" }, adAccountId: ACCOUNT, campaign: { id: CAMPAIGN, name: "Spring" }, ad: { id: AD, name: "Carousel" }, durationSeconds: 91, hasTranscript: true, summary: "Rozmowa o ogrodzie", agreements: [], nextSteps: [] });
    expect(value.items.find((i) => i.id === note.id)).toMatchObject({ kind: "note", contactKind: null, text: "Chce ogród zimowy", cut: false });
    // SR-012: as in find_leads, also of an ad account the team no longer tracks.
    expect([...(await ids({}))].sort()).toEqual([recording.id, note.id, old.id].sort());
    expect((await call(ours, "find_leads", { adAccountId: UNTRACKED })).value.items.map((l) => l.id)).toEqual([other.id]);
    expect(await ids({ adAccountId: UNTRACKED })).toEqual([old.id]);
    expect(await ids({ campaignId: CAMPAIGN, kinds: ["note", "contact"] })).toEqual([note.id]);
    expect(await ids({ stage: "contacted", kinds: ["recording"] })).toEqual([recording.id]);
    expect(await ids({ stage: "won" })).toEqual([]);
    const day = contact.createdAt.toLocaleDateString("sv", { timeZone: "Europe/Warsaw" });
    expect(await ids({ since: day, until: day })).toEqual([contact.id]);
    expect((await call(ours, "list_conversations", { since: day })).value).toEqual({ error: { code: "invalid_query" } });
    for (const at of ["2026-99-99 10:00:00", "2026-02-31 10:00:00", "0000-01-01 10:00:00"]) expect([at, (await call(ours, "list_conversations", { cursor: encodeCursor({ at, id: note.id, since: day, until: day }) })).value.error?.code]).toEqual([at, "invalid_cursor"]);
    // A next page stays in the period of the first, whatever day it is by then.
    const before = encodeCursor({ at: "2099-01-01 10:00:00", id: note.id, since: day, until: day });
    expect(await ids({ cursor: before })).toEqual([contact.id]);
    const first = (await call(ours, "list_conversations", { limit: 1 })).value;
    expect(decodeCursor(first.nextCursor as string, z.object({ since: z.string(), until: z.string() }))).toEqual({ since: first.since, until: first.until });
  });

  it("pages without gaps or repeats, also through one same time and past what was erased meanwhile", async () => {
    const row = await addLead();
    const gone = await addLead({ fullName: "Jan Znikający", email: null, phone: null });
    // Finer than a millisecond, and many at once.
    const at = "2026-12-20 10:00:00.123456";
    await db.execute(sql`insert into lead_event (lead_id, type, body, created_at) select ${row.id}::uuid, 'note', 'n' || n, ${at}::timestamp from generate_series(1, 6) n`);
    await db.execute(sql`insert into lead_event (lead_id, type, body, created_at) select ${gone.id}::uuid, 'note', 'g' || n, ${at}::timestamp - n * interval '1 second' from generate_series(1, 3) n`);
    const last = await addNote(row.id, "ostatnia", new Date("2026-12-20T09:00:00Z"));
    const recording = await addRecording(row.id, "x", new Date("2026-12-20T09:30:00Z"));
    const range = { since: "2026-12-01", until: "2026-12-31", limit: 2 };
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const { value }: { value: Value } = await call(ours, "list_conversations", { ...range, ...(cursor ? { cursor } : {}) });
      expect(value.items.length).toBeGreaterThan(0);
      seen.push(...value.items.map((i) => i.id as string));
      cursor = value.nextCursor;
      if (seen.length === 8) {
        // The page ended with a note of this lead: the next one begins where it stood.
        expect(await eraseLead(gone.id, bogna.id)).toEqual({ ok: true });
        await db.delete(leadRecording).where(eq(leadRecording.id, recording.id));
      }
    } while (cursor);
    expect(seen).toHaveLength(9);
    expect(new Set(seen).size).toBe(9);
    expect(seen.at(-1)).toBe(last.id);
  });

  it("ends a page early instead of refusing it for its size", async () => {
    const row = await addLead();
    const line = "Zażółć gęślą jaźń. ".repeat(700).trim();
    for (let i = 0; i < 12; i += 1) await addRecording(row.id, "x", daysAgo(1 + i / 100), { summary: { summary: line, agreements: [], nextSteps: [] } });
    const first = (await call(ours, "list_conversations")).value;
    expect(first.items.length).toBeGreaterThan(3);
    expect(first.items.length).toBeLessThan(12);
    const second = (await call(ours, "list_conversations", { cursor: first.nextCursor })).value;
    expect([first.items.length + second.items.length, second.nextCursor]).toEqual([12, null]);
  });

  it("ends a page early also when the forms of its leads would hold everybody up", async () => {
    const answers = Array.from({ length: 50 }, (_, i) => ({ key: `q${i}`, question: "street address", answer: `Długa ${i + 1}, ${"Miasto ".repeat(12)}` }));
    for (let i = 0; i < 10; i += 1) await addNote((await addLead({ answers, email: null, phone: null })).id, `Notatka ${i}`, daysAgo(1 + i / 10));
    const seen: unknown[] = [];
    let cursor: string | null = null;
    do {
      const { value }: { value: Value } = await call(ours, "list_conversations", cursor ? { cursor } : {});
      expect(value.items.length).toBeGreaterThan(0);
      expect(value.items.length).toBeLessThan(6);
      seen.push(...value.items.map((i) => i.text));
      cursor = value.nextCursor;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 10 }, (_, i) => `Notatka ${i}`));
  });

  it("ends a page early for form answers it only reads, too", async () => {
    const answers = Array.from({ length: 50 }, (_, i) => ({ key: `q${i}`, question: `Ile metrów ma ogród ${i}`, answer: "1".repeat(2_000) }));
    for (let i = 0; i < 6; i += 1) await addNote((await addLead({ answers })).id, `Notatka ${i}`, daysAgo(1 + i / 10));
    const first = (await call(ours, "list_conversations")).value;
    expect(first.items.map((i) => i.text)).toEqual(["Notatka 0", "Notatka 1"]);
    expect((await call(ours, "list_conversations", { cursor: first.nextCursor })).value.items.map((i) => i.text)).toEqual(["Notatka 2", "Notatka 3"]);
  });

  it("keeps lists of figures somebody typed, and hides the same digits read out in a call", async () => {
    const row = await addLead();
    await addNote(row.id, "Kliknięcia: 531, 480, 612");
    await addRecording(row.id, "531, 480, 612", undefined, { summary: { summary: "531, 480, 612", agreements: [], nextSteps: [] } });
    const { items } = (await call(ours, "list_conversations")).value;
    expect(items.map((i) => i.text ?? i.summary)).toEqual([expect.stringMatching(/^\[TELEFON_\w{6}\]$/), "Kliknięcia: 531, 480, 612"]);
  });

  it("gives nothing of erased leads, leads not known to be ours and recordings without a finished transcript", async () => {
    const row = await addLead();
    const stranger = await addLead({ adAccountId: null });
    const hidden = await addRecording(stranger.id, "Obcy");
    await addNote(stranger.id, "Obca notatka");
    const waiting = await addRecording(row.id, null, undefined, { status: "uploaded", summary: null });
    const half = await addRecording(row.id, "w trakcie", undefined, { status: "processing" });
    const mine = await addRecording(row.id, "Dzień dobry");
    expect((await call(ours, "list_conversations")).value.items.map((i) => i.id)).toEqual([mine.id]);
    expect(((await call(ours, "get_lead", { id: row.id })).value.recordings as { id: string }[]).map((r) => r.id)).toEqual([mine.id]);
    const missing = { error: { code: "not_found" } };
    for (const id of [hidden.id, waiting.id, half.id, randomUUID()]) expect((await call(ours, "get_transcript", { id })).value).toEqual(missing);
    expect((await call(ours, "get_transcript", { id: mine.id })).value.turns).toEqual([{ speaker: null, text: "Dzień dobry" }]);
    // Marked as erased with everything still there: the state of the lead decides.
    await db.update(lead).set({ erasedAt: new Date() }).where(eq(lead.id, row.id));
    expect((await call(ours, "get_transcript", { id: mine.id })).value).toEqual(missing);
    expect((await call(ours, "list_conversations")).value.items).toEqual([]);
    await db.update(lead).set({ erasedAt: null }).where(eq(lead.id, row.id));
    expect(await eraseLead(row.id, bogna.id)).toEqual({ ok: true });
    expect((await call(ours, "get_lead", { id: row.id })).value).toMatchObject({ erased: true, recordings: [], olderLeftOut: 0 });
  });
});

it("get_lead keeps the newest whole and says how many older entries it left out", async () => {
  const row = await addLead();
  const long = "Rozmowa o ogrodzie. ".repeat(245);
  await db.insert(leadEvent).values(Array.from({ length: 120 }, (_, i) => ({ leadId: row.id, type: "note" as const, body: `${i} ${long}`, createdAt: daysAgo(200 - i) })));
  const recording = await addRecording(row.id, "x");
  const { value } = await call(ours, "get_lead", { id: row.id });
  const history = value.history as { text: string }[];
  expect((value.recordings as { id: string }[]).map((r) => r.id)).toEqual([recording.id]);
  expect(history.length + 1 + (value.olderLeftOut as number)).toBe(121);
  expect(value.olderLeftOut).toBeGreaterThan(0);
  expect(history.at(-1)?.text).toBe(`119 ${long}`);
  expect(history[0].text.split(" ")[0]).toBe(String(value.olderLeftOut));
});

it("get_lead answers also when the form is full of signs that take twice their room", async () => {
  const row = await addLead({ answers: Array.from({ length: 50 }, (_, i) => ({ key: `q${i}`, question: `Uwagi do ogrodu ${i}`, answer: '"'.repeat(2_000) })) });
  await addNote(row.id, "Notatka");
  const { value } = await call(ours, "get_lead", { id: row.id });
  expect(value.error).toBeUndefined();
  expect((value.answers as { answer: string; cut?: boolean }[]).map((a) => [a.answer.length > 400, a.cut])).toEqual(Array(50).fill([true, true]));
  expect([(value.history as unknown[]).length, value.olderLeftOut]).toEqual([1, 0]);
});

it("get_transcript says when its parts were cut anew, for the names to hide are others", async () => {
  const row = await addLead();
  const recording = await addRecording(row.id, "Kowalska chce ogród. ".repeat(1_500));
  const { version } = (await call(ours, "get_transcript", { id: recording.id })).value;
  expect((await call(ours, "get_transcript", { id: recording.id, part: 2, version })).value).toMatchObject({ part: 2, version });
  await db.update(lead).set({ fullName: "Ola Kowalska" }).where(eq(lead.id, row.id));
  expect((await call(ours, "get_transcript", { id: recording.id, part: 2, version })).value).toEqual({ error: { code: "transcript_changed" } });
  expect((await call(ours, "get_transcript", { id: recording.id, part: 2 })).value.version).not.toBe(version);
});

describe("Ask AI and the plan", () => {
  it("lists finished questions of a campaign or of all, without who asked", async () => {
    await addQuestion("Dlaczego drożej?", "Bo zima.", { createdAt: daysAgo(3) });
    await addQuestion("Co wyłączyć?", "x".repeat(10_050), { createdAt: daysAgo(2), error: "answer_cut" });
    await addQuestion("Stare konto?", "Tak.", { campaignId: OTHER_CAMPAIGN, createdAt: daysAgo(1) });
    await addQuestion("Czeka", "", { state: "waiting", finishedAt: null });
    await addQuestion("Zatrzymane", "pół", { state: "cancelled" });
    const { raw, value } = await call(ours, "list_campaign_questions", { limit: 2 });
    expect(raw).not.toContain(bogna.id);
    expect(value.items.map((i) => [i.question, i.unfinished, i.cut, String(i.answer).length])).toEqual([["Stare konto?", false, false, 4], ["Co wyłączyć?", true, true, 10_000]]);
    const next = (await call(ours, "list_campaign_questions", { limit: 2, cursor: value.nextCursor })).value;
    expect(next).toEqual({ items: [{ campaign: { id: CAMPAIGN, name: "Spring" }, askedAt: expect.any(String), since: "2026-12-01", until: "2026-12-30", question: "Dlaczego drożej?", answer: "Bo zima.", unfinished: false, cut: false }], nextCursor: null });
    expect((await call(ours, "list_campaign_questions", { campaignId: OTHER_CAMPAIGN })).value.items).toHaveLength(1);
  });

  it("gives the plan of tracked accounts field by field, with nothing to apply it by", async () => {
    await db.insert(managerRun).values({ adAccountId: ACCOUNT, planDate: planDay().date, focus: "Taniej niż wczoraj" });
    const [open] = await recommendation({ explanation: "Drogo" }).returning();
    await recommendation({ kind: "fix_nurture", level: "account", objectId: ACCOUNT, objectName: "Garden", proposed: { type: "link", href: "/leads?view=uncontacted" }, status: "dismissed", decidedById: bogna.id, decidedAt: new Date(), dismissReason: "Nie teraz" });
    await recommendation({ adAccountId: UNTRACKED, objectName: "Nieśledzone" });
    const { raw, value } = await call(ours, "get_manager_plan");
    for (const never of [open.id, "/leads", "href", "writable", "Nieśledzone"]) expect([never, raw.includes(never)]).toEqual([never, false]);
    expect(value.plans).toEqual([{ adAccountId: ACCOUNT, name: "Garden", currency: "PLN", planDate: planDay().date, focus: "Taniej niż wczoraj" }]);
    expect(value.items.find((i) => i.state === "open")).toEqual({ adAccountId: ACCOUNT, planDate: planDay().date, kind: "cut_budget", state: "open", object: { id: CAMPAIGN, type: "campaign", name: "Spring" }, currency: "PLN", replaces: null, action: { type: "change_daily_budget", beforeMinor: 10_000, afterMinor: 8_000 }, figures: { targetMinor: 5_000, spendMinor: 41_250, cplMinor: null, basis: "target", leads: 0, frequency: null, reasons: ["cpl_high"], windowDays: 14 }, explanation: "Drogo", decidedAt: null, decidedBy: null, dismissReason: null });
    expect(value.items.find((i) => i.state === "dismissed")).toMatchObject({ action: { type: "advice" }, dismissReason: "Nie teraz", decidedBy: expect.stringMatching(/^\[OSOBA_/) });
    expect((await call(ours, "get_manager_plan", { adAccountId: UNTRACKED })).value).toEqual({ error: { code: "not_found" } });
  });
});

describe("limits and the count", () => {
  it("one member's assistants share a limit, another member has their own", async () => {
    const [ala, ola] = [await member("Ala Pierwsza"), await member("Ola Druga")];
    const keys = [await ala.key("Claude"), await ala.key("ChatGPT")];
    const id = randomUUID();
    for (const [tool, args, limit] of [["get_transcript", { id }, 60], ["list_conversations", {}, 120], ["get_lead", { id }, 300]] as const) {
      for (let i = 0; i < limit; i += 1) {
        // A key has a limit of a minute of its own.
        if (i && i % 200 === 0) keys.splice(0, 2, await ala.key("Claude"), await ala.key("ChatGPT"));
        expect((await call(keys[i % 2], tool, args)).value.error?.code).not.toBe("too_many_requests");
      }
      for (const key of keys) expect((await call(key, tool, args)).value).toEqual({ error: { code: "too_many_requests" } });
      expect((await call(await ola.key("Claude"), tool, args)).value.error?.code).not.toBe("too_many_requests");
      // Its other tools go on, with keys that are not at their own limit of a minute.
      keys.splice(0, 2, await ala.key("Claude"), await ala.key("ChatGPT"));
    }
  });

  it("counts calls and conversations of every new tool, also two at once, and never what was read", async () => {
    const row = await addLead();
    const recording = await addRecording(row.id, "słowo ".repeat(5000));
    await addNote(row.id, "Notatka");
    await Promise.all([call(ours, "list_conversations"), call(ours, "list_conversations"), call(ours, "list_conversations")]);
    const { version } = (await call(ours, "get_transcript", { id: recording.id })).value;
    await call(ours, "get_transcript", { id: recording.id, part: 2, version });
    // Begun in the middle: a conversation all the same.
    await call(ours, "get_transcript", { id: recording.id, part: 2 });
    await call(ours, "get_transcript", { id: randomUUID() });
    await db.insert(leadEvent).values({ leadId: row.id, type: "stage", fromValue: "new", toValue: "contacted" });
    await call(ours, "get_lead", { id: row.id });
    await call(ours, "list_campaign_questions");
    await call(ours, "get_manager_plan");
    const rows = await db.select().from(mcpRead).orderBy(mcpRead.tool);
    expect(rows.map((r) => [r.tool, r.calls, r.items])).toEqual([["get_lead", 1, 2], ["get_manager_plan", 1, 0], ["get_transcript", 3, 2], ["list_campaign_questions", 1, 0], ["list_conversations", 3, 6]]);
    expect(rows[1]).toEqual({ day: new Date().toISOString().slice(0, 10), principalId: expect.any(String), principalName: "Test", memberId: bogna.id, tool: "get_manager_plan", calls: 1, items: 0, lastAt: expect.any(Date) });
    const [mine] = await listKeys();
    expect(mine).toMatchObject({ id: rows[0].principalId, conversationsRead: 10, widenedAt: null });
  });

  it("shows the last 7 days beside a key and a sign-in, and forgets after 180", async () => {
    const [grant] = await db.insert(oauthGrant).values({ authorizationCodeId: randomUUID(), userId: bogna.id, clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata", scopes: ["mcp"] }).returning();
    const reader = { id: grant.id, name: "Claude", scopes: ["mcp"], memberId: bogna.id };
    for (const [days, items] of [[0, 1], [6, 10], [7, 100], [181, 1000]]) await countRead(reader, "list_conversations", items, daysAgo(days));
    await countRead(reader, "list_campaign_questions", 10_000);
    expect((await listGrants()).find((g) => g.id === grant.id)).toMatchObject({ conversationsRead: 11, widenedAt: null });
    expect((await listKeys())[0].conversationsRead).toBe(0);
    await cleanUpReads();
    expect((await db.select().from(mcpRead)).map((r) => r.items).sort((a, b) => a - b)).toEqual([1, 10, 100, 10_000]);
  });
});

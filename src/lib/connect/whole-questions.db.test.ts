import { randomBytes, randomUUID } from "node:crypto";
import { eq, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adChange, apiKey, lead, type LeadAnswer, leadEvent, metaConnection, piiToken, session } from "@/db/schema";
import { api } from "@/lib/connect/api";
import { createKey } from "@/lib/connect/keys";
import { mcp } from "@/lib/connect/mcp";
import { composeLeads } from "@/lib/connect/records";
import { tokensOf } from "@/lib/connect/tokens";
import { db } from "@/lib/db";
import { fillQuestions } from "@/lib/form-words";
import { formQuestions, type LeadForm, nativeFormBody, zernioFormBody } from "@/lib/lead-form";
import { eraseLead } from "@/lib/leads";
import { importZernioLead } from "@/lib/leads-import";
import { createMember } from "@/lib/team";

// Whole questions of forms with their leads. These tests own the ads, leads and token tables. All people are invented.
const tag = randomBytes(4).toString("hex");
let memberId = "";
let assistant = "";
let reader = "";
let plainReader = "";
let next = 0;

const newForm = (questions: LeadForm["questions"]): LeadForm => ({
  name: "Wycena",
  locale: "PL_PL",
  higherIntent: false,
  intro: { headline: "", text: "" },
  contact: ["full_name"],
  questions,
  privacy: { url: "https://ogrody.example/prywatnosc", text: "Polityka prywatności" },
  consents: { title: "", text: "", boxes: [] },
  thankYou: { headline: "Dziękujemy", text: "", button: "none", buttonText: "", website: "", phone: "" },
});
const open = (text: string) => ({ text, kind: "open" as const, options: [] });
/** A form made here: its id and the keys its leads carry. */
async function makeForm(questions: LeadForm["questions"], body: typeof nativeFormBody | typeof zernioFormBody = nativeFormBody) {
  const id = `${Date.now()}${next++}`;
  const [made] = await db.insert(adChange).values({ connectionId: randomUUID(), source: "native", adAccountId: "901", objectType: "form", objectId: `form:${randomUUID()}`, objectName: "Wycena", field: "create", before: "", after: JSON.stringify(body(newForm(questions), "5101")), requestedBy: memberId, idempotencyKey: `${tag}:${randomUUID()}`}).returning({ id: adChange.id });
  await db.update(adChange).set({ state: "applied", appliedAt: new Date(), readBack: id }).where(eq(adChange.id, made.id));
  return { id, keys: formQuestions({ contact: [], questions }).map((q) => q.key as string) };
}
/** As leads were stored before their questions were kept whole. */
const byKey = (key: string, answer: string): LeadAnswer => ({ key, question: key.replace(/_/g, " "), answer });
async function addLead(answers: LeadAnswer[], extra: Partial<typeof lead.$inferInsert> = {}, note?: string) {
  const [row] = await db.insert(lead).values({ metaLeadId: randomUUID(), source: "zernio", organic: true, createdTime: new Date(), answers, ...extra }).returning();
  if (note) await db.insert(leadEvent).values({ leadId: row.id, type: "note", actorId: memberId, body: note });
  return row;
}
const read = async (id: string) => (await db.select().from(lead).where(eq(lead.id, id)))[0];

/** What an assistant is told about a lead: each answer and the notes, tokens by their kind only. */
async function told(id: string) {
  const response = await mcp.handle(new Request("http://localhost/api/mcp", { method: "POST", headers: { authorization: `Bearer ${assistant}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_lead", arguments: { id } } }) }));
  const raw = await response.text();
  const text = JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? raw).result.content[0].text.replace(/\[([A-Z]+)_\w{6}\]/g, "[$1]");
  const value = JSON.parse(text) as { answers: { question: string; answer: string }[]; history: { type: string; text: string | null }[] };
  return { text, answers: value.answers.map((a) => a.answer), notes: value.history.flatMap((e) => (e.type === "note" ? [e.text] : [])) };
}

async function clean() {
  await db.execute(sql`delete from pii_token; delete from lead_event; delete from lead`);
}

beforeAll(async () => {
  await db.execute(sql`delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`);
  const made = await createMember(`whole.${tag}@example.com`, "Bogna Opiekunka", `pass-${randomBytes(12).toString("hex")}`);
  if (!made.ok) throw new Error(made.error);
  memberId = made.userId;
  const sessionId = randomUUID();
  await db.insert(session).values({ id: sessionId, token: randomUUID(), userId: memberId, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  const key = async (scopes: string[]) => {
    const created = await createKey(memberId, sessionId, { name: `Whole ${scopes.join()} ${tag}`, scopes, days: 30 });
    if (!created.ok) throw new Error(created.error);
    return created.key;
  };
  [assistant, reader, plainReader] = [await key(["mcp"]), await key(["read", "pii:read"]), await key(["read"])];
  await db.insert(metaConnection).values({ id: randomUUID(), kind: "zernio", label: "Zernio", zernioAccountId: "zacc_whole" });
});
beforeEach(clean);
afterAll(async () => {
  await clean();
  await db.delete(metaConnection).where(eq(metaConnection.zernioAccountId, "zacc_whole"));
  await db.delete(apiKey).where(like(apiKey.name, `%${tag}`));
  await db.$client.end();
});

const PL = "Żeby przygotować dla Ciebie umowę jeszcze tego samego dnia, w którym wyślesz formularz,";
const EN = "So that we can prepare your contract on the very day you send us this form, please write";

describe("a new lead", () => {
  it.each([
    [`${PL} napisz swoje imię`, "Celina", "[OSOBA]", "Celina prosi", "[OSOBA] prosi"],
    [`${PL} napisz, jak się nazywasz`, "Zawadzka", "[OSOBA]", "od Zawadzkiej", "od [OSOBA]"],
    [`${PL} podaj adres poczty elektronicznej`, "celina na wp", "[EMAIL]", "pisać: celina na wp", "pisać: [EMAIL]"],
    [`${PL} podaj numer komórki`, "22 123456", "[TELEFON]", "dzwonić 22-123456", "dzwonić [TELEFON]"],
    [`${PL} podaj swój adres`, "Lipowa 7 Krakow", "[ADRES]", "na Lipowej 7", "na [ADRES]"],
    [`${PL} napisz, gdzie mieszkasz`, "Lipowa 7 Krakow", "[ADRES]", "na Lipowej 7", "na [ADRES]"],
    [`${PL} podaj datę urodzenia`, "3 lutego 1980", "[ID]", "ur. 3 lutego 1980", "ur. [ID]"],
    [`${PL} podaj numer dowodu`, "ABC 123456", "[ID]", "dowód ABC123456", "dowód [ID]"],
    [`${PL} podaj numer paszportu`, "AB 1234567", "[ID]", "paszport AB1234567", "paszport [ID]"],
    [`${PL} podaj NIP`, "5213456785", "[ID]", "NIP 521-345-67-85", "NIP [ID]"],
    [`${PL} podaj nazwę firmy`, "zawadzka ogrody", "[FIRMA]", "firma Zawadzka Ogrody", "firma [OSOBA]"],
    [`${EN} your name`, "Celina", "[OSOBA]", "Celina asks", "[OSOBA] asks"],
    [`${EN} your e-mail`, "celina at wp", "[EMAIL]", "write: celina at wp", "write: [EMAIL]"],
    [`${EN} your phone number`, "020 7946 0958", "[TELEFON]", "call 02079460958", "call [TELEFON]"],
    [`${EN} your address`, "7 Oak Street", "[ADRES]", "visit 7 Oak Street", "visit [ADRES]"],
    [`${EN} where you are located`, "7 Oak Street", "[ADRES]", "visit 7 Oak Street", "visit [ADRES]"],
    [`${EN} your date of birth`, "3 February 1980", "[ID]", "born 3 February 1980", "born [ID]"],
    [`${EN} your passport number`, "AB 1234567", "[ID]", "passport AB1234567", "passport [ID]"],
    [`${EN} your tax number`, "AB 1234567", "[ID]", "tax AB1234567", "tax [ID]"],
    [`${EN} the name of your company`, "zawadzka gardens", "[FIRMA]", "from Zawadzka Gardens", "from [OSOBA]"],
  ])("keeps the whole question '%s' and is judged by it", async (question, value, shown, note, noteShown) => {
    const form = await makeForm([open(question), open("Kiedy zacząć?")], next % 2 ? zernioFormBody : nativeFormBody);
    expect(form.keys[0].length).toBeLessThanOrEqual(60);
    const leadgenId = randomUUID();
    await db.transaction((tx) => importZernioLead(tx, { leadgenId, platform: "meta", accountId: "zacc_whole", isOrganic: true, formId: form.id, fieldData: [{ name: form.keys[0], values: [value] }, { name: form.keys[1], values: ["wiosną"] }] } as never));
    const [row] = await db.select().from(lead).where(eq(lead.metaLeadId, leadgenId));
    expect(row.answers).toEqual([{ key: form.keys[0], question, answer: value }, { key: form.keys[1], question: "Kiedy zacząć?", answer: "wiosną" }]);
    await db.insert(leadEvent).values({ leadId: row.id, type: "note", actorId: memberId, body: note });
    expect(await told(row.id)).toMatchObject({ answers: [shown, "wiosną"], notes: [noteShown] });
  });

  it("keeps a question on one line, with letters that are one character", async () => {
    const form = await makeForm([open("Numer\u00a0do  kontaktu na komo\u0301rkę")]);
    await db.transaction((tx) => importZernioLead(tx, { leadgenId: `line-${tag}`, platform: "meta", accountId: "zacc_whole", isOrganic: true, formId: form.id, fieldData: [{ name: form.keys[0], values: ["22 123456"] }] } as never));
    expect((await db.select().from(lead).where(eq(lead.metaLeadId, `line-${tag}`)))[0].answers[0].question).toBe("Numer do kontaktu na komórkę");
  });
});

describe("a question known only by its key", () => {
  // As long as a cut key may be: one of 60 characters loses a separator at its end, or at both.
  const cut = [60, 59, 58].map((n) => "do_przygotowania_umowy_ktora_wyslemy_ci_jeszcze_tego_samego_dnia".slice(0, n));

  it.each(cut)("has its answer hidden when the key may be cut (%s)", async (key) => {
    const row = await addLead([byKey(key, "ABC 123456"), byKey("jaki_budzet", "5000 zł")], {}, "Nie odbiera, dowód ABC123456, budżet 5000 zł");
    expect(await told(row.id)).toMatchObject({ answers: ["[ID]", "5000 zł"], notes: ["Nie odbiera, dowód [ID], budżet 5000 zł"] });
  });

  it("hides names and addresses of such an answer in notes, but not the words of a sentence", async () => {
    const row = await addLead([byKey(cut[0], "Lipowa 7 Krakow")], {}, "na Lipowej 7");
    expect((await told(row.id)).notes).toEqual(["na [ADRES]"]);
    const name = await addLead([byKey(cut[0], "zawadzka")], {}, "od Zawadzkiej");
    expect((await told(name.id)).notes).toEqual(["od [OSOBA]"]);
    const sentence = await addLead([byKey(cut[0], "Nie mam jeszcze firmy")], {}, "Nie odbiera, firmy jeszcze nie ma");
    expect(await told(sentence.id)).toMatchObject({ answers: ["[ID]"], notes: ["Nie odbiera, firmy jeszcze nie ma"] });
    const letter = await addLead([byKey(cut[0], "A")], {}, "Ania zadzwoni");
    expect((await told(letter.id)).notes).toEqual(["Ania zadzwoni"]);
  });

  it("leaves short questions and a plain yes or no readable", async () => {
    const row = await addLead([byKey("jaki_ogrod", "z oczkiem"), byKey(cut[0], "tak"), byKey("kiedy_zaczac?", "wiosną")]);
    expect((await told(row.id)).answers).toEqual(["z oczkiem", "tak", "wiosną"]);
  });

  it("hides the answer to a field whose name says nothing", async () => {
    const row = await addLead([...["q1", "Pytanie_2", "custom_question_3", "0"].map((key) => byKey(key, "ABC 123456")), byKey("wiek", "35 lat")]);
    expect((await told(row.id)).answers).toEqual(["[ID]", "[ID]", "[ID]", "[ID]", "35 lat"]);
  });

  it.each(["text_1", "odpowiedz_1", "answer_2", "input_1", "open_question_1", "short_answer_1", "dodatkowe_pytanie", "pole_tekstowe", "Odpowiedź_2", "Odpowiedź_2".normalize("NFD"), "Krótkie pytanie".normalize("NFD"), "textfield1", "pytanie_nr_3", "question_a"])("hides the answer to %s", async (key) => {
    expect((await told((await addLead([byKey(key, "ABC 123456")])).id)).answers).toEqual(["[ID]"]);
  });

  it("leaves the answers to short names that say what they ask readable", async () => {
    const said = ["miasto", "budget", "wiek", "termin", "open_house", "nowa_strona", "długość_płotu", "pole_działki", "number_of_rooms", "text_or_call", "area", "नाम", "ชื่อ", "שֵׁם"].map((key) => byKey(key, "35 lat"));
    expect((await told((await addLead(said)).id)).answers).toEqual(said.map((a) => a.answer));
  });

  it("hides the answer to a question of our own form that says nothing, before and after the questions are filled in", async () => {
    const form = await makeForm(["Pytanie 1", "Dodatkowe pytanie", "Jaki ogród?"].map(open));
    const [first, extra, garden] = form.keys;
    const { id } = await addLead([byKey(first, "ABC 123456"), byKey(extra, "J. Kowalska"), byKey(garden, "z oczkiem")], { formId: form.id }, "od Kowalskiej, ABC 123456");
    for (const filled of [1, 0]) {
      const { answers, notes } = await told(id);
      expect(answers).toEqual(["[ID]", "[ID]", "z oczkiem"]);
      expect(notes).toEqual([expect.not.stringMatching(/Kowalsk|123456/)]);
      expect(await fillQuestions()).toBe(filled);
    }
    expect((await read(id)).answers.map((a) => a.question)).toEqual(["Pytanie 1", "Dodatkowe pytanie", "Jaki ogród?"]);
  });

  it("hides what a note repeats of such an answer, however it is written there", async () => {
    const long = (start: string) => start.padEnd(60, "_abc").slice(0, 60);
    for (const [key, answer, note, kept] of [
      [long("nazwisko"), "J. Kowalska", "od Kowalskiej", /Kowalsk/],
      [long("osoba_do_kontaktu"), "Kowalska 501 502 503", "od Kowalskiej, 501502503", /Kowalsk|501/],
      [long("phone_number"), "+44 20 7946 0958", "call 020 7946 0958", /7946/],
      ["q1", "J. Kowalska", "od Kowalskiej", /Kowalsk/],
    ] as const) {
      const { notes } = await told((await addLead([byKey(key, answer)], {}, note)).id);
      expect(notes).toHaveLength(1);
      expect([key, notes[0]]).toEqual([key, expect.not.stringMatching(kept)]);
    }
  });

  it("deletes the tokens of such an answer with the lead", async () => {
    const row = await addLead([byKey(cut[0], "ABC 123456")]);
    await told(row.id);
    expect(await tokensOf(row.id)).toHaveLength(1);
    expect(await eraseLead(row.id, memberId)).toEqual({ ok: true });
    expect(await db.select().from(piiToken)).toEqual([]);
  });

  it("names no company for the connected apps when more may have been asked", async () => {
    const key = "zebysmy_mogli_wyslac_ci_umowe_podaj_prosze_jej_nazwe_firmy_i";
    const row = await addLead([byKey(key, "Ogrody, Lipowa 7")]);
    expect((await composeLeads([row.id])).get(row.id)?.person.company).toBeNull();
  });
});

describe("leads stored before", () => {
  it("get the whole questions once, with their answers and their time of change as they were", async () => {
    const texts = [`${PL} podaj numer dowodu`, "Kiedy zacząć?"];
    const form = await makeForm(texts.map(open));
    const [dowod, start] = form.keys;
    const stranger = byKey("miasto", "Łódź");
    const answers = [byKey(dowod, "ABC 123456"), stranger, byKey(start, "za_miesiac")];
    const stored = await addLead(answers, { formId: form.id });
    const elsewhere = await addLead(answers, { formId: "1" });
    const erased = await addLead(answers, { formId: form.id, erasedAt: new Date() });
    // Before anything is filled in.
    expect((await told(stored.id)).answers).toEqual(["[ID]", "Łódź", "za_miesiac"]);
    expect((await told(elsewhere.id)).answers).toEqual(["[ID]", "Łódź", "za_miesiac"]);

    expect(await fillQuestions()).toBe(1);
    const whole = [{ ...answers[0], question: texts[0] }, stranger, { ...answers[2], question: texts[1] }];
    expect(await read(stored.id)).toEqual({ ...stored, answers: whole });
    expect([await read(elsewhere.id), await read(erased.id)]).toEqual([elsewhere, erased]);
    expect(await fillQuestions()).toBe(0);

    // Every reader has the same questions now.
    expect((await told(stored.id)).answers).toEqual(["[ID]", "Łódź", "za_miesiac"]);
    expect((await composeLeads([stored.id])).get(stored.id)?.answers.map((a) => a.question)).toEqual([texts[0], "miasto", texts[1]]);
    const asked = async (key: string) => (await (await api.handle(new Request(`http://localhost/api/v1/leads/${stored.id}`, { headers: { authorization: `Bearer ${key}` } }))).json()) as { answers?: LeadAnswer[] };
    expect((await asked(reader)).answers).toEqual(whole);
    expect((await asked(plainReader)).answers).toBeUndefined();
    expect(await eraseLead(stored.id, memberId)).toEqual({ ok: true });
    expect(await tokensOf(stored.id)).toEqual([]);
  });

  it("are all reached when there are more than one round takes, and a changed answer still counts as a change", async () => {
    const form = await makeForm([open("Kiedy zacząć?")]);
    await db.insert(lead).values(Array.from({ length: 501 }, (_, i) => ({ metaLeadId: `${tag}-${i}`, source: "zernio" as const, organic: true, createdTime: new Date(), formId: form.id, answers: [byKey(form.keys[0], "wiosną")] })));
    expect(await fillQuestions()).toBe(501);
    const [one] = await db.select().from(lead).where(eq(lead.metaLeadId, `${tag}-0`));
    await db.update(lead).set({ answers: [{ ...one.answers[0], answer: "latem" }] }).where(eq(lead.id, one.id));
    expect((await read(one.id)).updatedAt.getTime()).toBeGreaterThan(one.updatedAt.getTime());
  });
});

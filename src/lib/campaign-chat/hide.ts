import { randomBytes } from "node:crypto";
import { setImmediate as othersFirst } from "node:timers/promises";
import { and, desc, eq, gte, isNull, or, isNotNull, type SQL, sql } from "drizzle-orm";
import { campaignChatTurn, lead } from "@/db/schema";
import { db } from "@/lib/db";
import type { Locale } from "@/lib/locale";
import { answerSubjects } from "@/lib/ocean/answers";
import { type Kind, mask, piiHmac, type PiiStore, type Subject, text } from "@/lib/ocean/pii";
import { boundedSubjects, subjectSize } from "@/lib/subject-bound";
import type { Tx } from "@/lib/team";
import { visible } from "./answer";

// Feature 033: a client's data is taken out of a question before it is stored, and out of a whole conversation before it is
// sent (SR-004): somebody may have become a lead since they were asked about.

/** Whose names are looked for: the newest leads. With 5,000 a question takes 0.2 s of the web's only thread, a conversation of ten 0.7 s of the worker's. */
export const MAX_LEADS = 5_000;
/** Names out of form answers, of all those leads together: a name in two answers of each. A stranger can send forms full of them. */
const MAX_ANSWERED = 10_000;
const MAX_ANSWERED_CHARS = 200_000;
const AT_ONCE = 250;

const WORDS: Record<Locale, Record<Kind, string>> = {
  pl: { OSOBA: "imię lub nazwisko", FIRMA: "firma", EMAIL: "e-mail", TELEFON: "telefon", ADRES: "adres", PESEL: "PESEL", IBAN: "numer konta", ID: "dane osoby" },
  en: { OSOBA: "name", FIRMA: "company", EMAIL: "email", TELEFON: "phone", ADRES: "address", PESEL: "PESEL", IBAN: "account number", ID: "personal data" },
};
const REMOVED: Record<Locale, string> = { pl: "usunięto", en: "removed" };

// Meta's own test lead, "<test lead: dummy data for full_name>", and a "Test Test" somebody typed: looked for, they would take
// every "lead" and "test" out of the texts. Their email and phone still count.
const ORDINARY = /^(?:test|testy|testow[aye]|lead|leady|dummy|data|for|full|name)$/iu;
const named = <T extends Subject>(one: T): T => {
  const parts = one.name?.match(/\p{L}+/gu) ?? [];
  return /^<test lead:/i.test(one.name ?? "") || (parts.length > 0 && parts.every((part) => ORDINARY.test(part))) ? { ...one, name: null } : one;
};

/** The leads of an ad account as their names, emails and phones may stand in a text, with those whose account is not known yet. */
export async function peopleOf(accountId: string): Promise<Subject[]> {
  const rows = await db
    .select({ id: lead.id, name: lead.fullName, email: lead.email, phone: lead.phone, answers: sql<typeof lead.$inferSelect.answers | null>`case when ${lead.fullName} is null then ${lead.answers} end` })
    .from(lead)
    .where(and(or(eq(lead.adAccountId, accountId), isNull(lead.adAccountId)), isNull(lead.erasedAt), or(isNotNull(lead.fullName), isNotNull(lead.email), isNotNull(lead.phone), sql`${lead.answers} <> '[]'`)))
    .orderBy(desc(lead.createdTime))
    .limit(MAX_LEADS);
  return peopleIn(rows);
}

type Person = { id: string; name: string | null; email: string | null; phone: string | null; answers: typeof lead.$inferSelect.answers | null };
/**
 * The leads as who to look for, the newest first. What each of them has in its own fields always counts; of the names in
 * answers (a form that asked in its own words) those of the oldest leads are left out when there are too many.
 */
export async function peopleIn(leads: Person[]): Promise<Subject[]> {
  const people: Subject[] = [];
  let names = 0;
  let chars = 0;
  for (const [i, { answers, ...person }] of leads.entries()) {
    // Reading thousands of forms takes a while: the web answers everybody else in between.
    if (i % AT_ONCE === AT_ONCE - 1) await othersFirst();
    const open = names < MAX_ANSWERED && chars < MAX_ANSWERED_CHARS;
    const answered = open ? answerSubjects(person.id, answers ?? [], false).flatMap(({ id, name }) => (name ? [{ subject: { id, name }, guessed: false }] : [])) : [];
    const [own, ...others] = boundedSubjects(person, answered);
    names += others.length;
    chars += others.reduce((sum, one) => sum + subjectSize(one), 0);
    people.push(named(own), ...others.map(named));
  }
  return people;
}

/**
 * The texts with a plain word in the place of every piece of personal data. Nothing is kept of what stood there. `only`:
 * the pieces it says yes to, by their kind and `piiHmac`; the others stay.
 */
export async function withoutPeople(given: string[], people: readonly Subject[], locale: Locale, only?: { hmacKey: Buffer; theirs: (kind: Kind, hmac: string) => boolean }): Promise<{ texts: string[]; hidden: boolean }> {
  const start = `[${REMOVED[locale]}: `;
  const store: PiiStore = {
    issue: async (values) => new Map(values.map(({ hmac, kind, value }) => [hmac, only && !only.theirs(kind, hmac) ? value : `${start}${WORDS[locale][kind]}]`])),
    reveal: async () => new Map(),
    linked: async () => new Set(),
  };
  const texts = given.map(visible);
  const masked = (await mask(texts.map((one) => text(one, people, Infinity)), { store, hmacKey: only?.hmacKey ?? randomBytes(32) })) as (string | null)[];
  // One in which nothing was found stays as it was: the search takes joined emoji apart.
  const found = texts.map((one, i) => (masked[i] ?? "").split(start).length > one.split(start).length);
  return { texts: texts.map((one, i) => (found[i] ? (masked[i] as string) : one)), hidden: found.includes(true) };
}

/**
 * Takes one person out of every conversation, in the transaction that erases them (`eraseLead`): somebody may have asked
 * about them before the app knew them. Locked are only the rows that name them and the answers being written: these stop,
 * whatever they are about, because the worker holds more of them than their row and would write the name back.
 * One person needs no bound (`peopleIn`): everything in their answers is looked for, however much it is.
 */
export async function eraseFromChats(tx: Tx, gone: Pick<typeof lead.$inferSelect, "id" | "email" | "phone" | "answers"> & { name: string | null }) {
  const { answers, ...person } = gone;
  const people = [person, ...answerSubjects(gone.id, answers, gone.name !== null)].map(named);
  const hmacKey = randomBytes(32);
  const hmacs = new Set(people.flatMap(({ email, phone, ids = [] }: Subject) => [["EMAIL", email] as const, ["TELEFON", phone] as const, ...ids.flatMap((one) => (["ID", "PESEL", "IBAN"] as const).map((kind) => [kind, one] as const))].flatMap(([kind, value]) => (value ? [piiHmac(hmacKey, kind, value)] : []))));
  const addressed = people.some((one: Subject) => one.address);
  // What only looks like contact data may be the company's own, which stands in many answers. Names are found by the person alone.
  const theirs = (kind: Kind, hmac: string) => kind === "OSOBA" || kind === "FIRMA" || (kind === "ADRES" && addressed) || hmacs.has(hmac);
  const columns = { id: campaignChatTurn.id, question: campaignChatTurn.question, answer: campaignChatTurn.answer, locale: campaignChatTurn.locale };
  const without = ({ question, answer, locale }: { question: string; answer: string; locale: Locale }) => withoutPeople([question, answer], people, locale, { hmacKey, theirs });
  // A conversation about any campaign can name them, so all are read (no lock, some 0.8 ms each); SQL cannot rule one out: "Lew" is "Lwa" in a sentence.
  const clean = async (which?: SQL) => {
    for (const turn of await tx.select(columns).from(campaignChatTurn).where(which).orderBy(campaignChatTurn.chatId, campaignChatTurn.createdAt)) {
      // Seconds for thousands of questions: the web answers everybody else between two of them.
      await othersFirst();
      if (!(await without(turn)).hidden) continue;
      // Read again under a lock: its answer may have grown meanwhile. `hidden` stays: it says that the AI never saw them.
      const [now] = await tx.select(columns).from(campaignChatTurn).where(eq(campaignChatTurn.id, turn.id)).for("update");
      if (!now) continue;
      const [question, answer] = (await without(now)).texts;
      await tx.update(campaignChatTurn).set({ question, answer }).where(eq(campaignChatTurn.id, now.id));
    }
  };
  // One erasure after another: two would lock the same rows in different orders.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('erase_from_chats'))`);
  const began = new Date(Date.now() - 60_000);
  await clean();
  // Nothing more is written from here on; then once more, for what was asked or written meanwhile.
  await tx.update(campaignChatTurn).set({ state: "cancelled" }).where(eq(campaignChatTurn.state, "writing"));
  await clean(or(gte(campaignChatTurn.createdAt, began), gte(campaignChatTurn.beatAt, began)));
}

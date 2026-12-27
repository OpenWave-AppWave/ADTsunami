import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull, or, isNotNull, sql } from "drizzle-orm";
import { lead } from "@/db/schema";
import { db } from "@/lib/db";
import type { Locale } from "@/lib/locale";
import { answerSubjects } from "@/lib/ocean/answers";
import { type Kind, mask, type PiiStore, type Subject, text } from "@/lib/ocean/pii";

// Feature 033: a client's data is taken out of a question before it is stored or sent (SR-004).

/** Whose names are looked for: the newest leads. 5,000 of them take 0.1 to 0.6 s of the web's only thread. */
export const MAX_LEADS = 5_000;

const WORDS: Record<Locale, Record<Kind, string>> = {
  pl: { OSOBA: "imię lub nazwisko", FIRMA: "firma", EMAIL: "e-mail", TELEFON: "telefon", ADRES: "adres", PESEL: "PESEL", IBAN: "numer konta", ID: "dane osoby" },
  en: { OSOBA: "name", FIRMA: "company", EMAIL: "email", TELEFON: "phone", ADRES: "address", PESEL: "PESEL", IBAN: "account number", ID: "personal data" },
};
const REMOVED: Record<Locale, string> = { pl: "usunięto", en: "removed" };

/** The leads of a campaign as their names, emails and phones may stand in a question. */
export async function peopleOf(campaignId: string): Promise<Subject[]> {
  const rows = await db
    .select({ id: lead.id, name: lead.fullName, email: lead.email, phone: lead.phone, answers: sql<typeof lead.$inferSelect.answers | null>`case when ${lead.fullName} is null then ${lead.answers} end` })
    .from(lead)
    // Meta's test lead is called "<test lead: dummy data for full_name>": looked for, it would hide every "lead".
    .where(and(eq(lead.campaignId, campaignId), isNull(lead.erasedAt), or(isNull(lead.fullName), sql`${lead.fullName} not ilike '<test lead:%'`), or(isNotNull(lead.fullName), isNotNull(lead.email), isNotNull(lead.phone), sql`${lead.answers} <> '[]'`)))
    .orderBy(desc(lead.createdTime))
    .limit(MAX_LEADS);
  // A form that asked for the name in its own words.
  return rows.flatMap(({ answers, ...person }) => [person, ...answerSubjects(person.id, answers ?? [], false).flatMap(({ id, name }) => (name ? [{ id, name }] : []))]);
}

/** The question with a plain word in the place of every piece of personal data. Nothing is kept of what stood there. */
export async function withoutPeople(question: string, people: readonly Subject[], locale: Locale): Promise<{ question: string; hidden: boolean }> {
  let hidden = false;
  const store: PiiStore = {
    issue: async (values) => {
      hidden = values.length > 0;
      return new Map(values.map(({ hmac, kind }) => [hmac, `[${REMOVED[locale]}: ${WORDS[locale][kind]}]`]));
    },
    reveal: async () => new Map(),
    linked: async () => new Set(),
  };
  return { question: String(await mask(text(question, people), { store, hmacKey: randomBytes(32) })), hidden };
}

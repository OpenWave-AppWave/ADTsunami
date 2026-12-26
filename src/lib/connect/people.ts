import { type LeadAnswer, user } from "@/db/schema";
import { db } from "@/lib/db";
import { KEY_LENGTH } from "@/lib/lead-form";
import { answerFacts, answerSubjects, idsIn, kindsOf } from "@/lib/ocean/answers";
import { pii, piiHmac, type Subject, text } from "@/lib/ocean/pii";

// Whose data may stand in a lead's texts.

// "q1", "pytanie 2": a field somebody named without saying what it asks.
const NAMELESS = /^[^\p{L}]*(?:(?:custom|pytanie|question|pole|field|q|p)[^\p{L}]*){0,2}$/iu;
/**
 * Whether we know the question only by its key, and the key may not say what was asked: it is as long as a cut one (which
 * may have lost a separator at either end), or says nothing. Nobody knows where Meta cuts the keys of forms made there.
 */
const unsure = ({ key, question }: LeadAnswer) => question === key.replace(/_/g, " ") && ([...key].length >= KEY_LENGTH - 2 || NAMELESS.test(key));
/** "tak" and the like say nothing about a person, whatever was asked. */
const isPlain = (answer: string) => !kindsOf({ question: "id", answer }).length;

/** An answer to a question we may not know whole, as it could stand in a text: a name, an address, a number. */
function anything(id: string, answer: string): Subject[] {
  if (isPlain(answer)) return [];
  const names = answer.match(/(?<!\p{L})\p{Lu}[\p{L}'’-]+/gu) ?? [];
  // Of a sentence only names: its other words, "nie" among them, stand in every note.
  const name = /^\p{L}{3,}$/u.test(answer) ? answer : names.length > 1 ? names.join(" ") : null;
  // A shorter one would be found inside other words.
  return [{ id, name, address: answer.length > 4 ? answer : null, ids: idsIn(answer) }];
}

/** One answer, marked for an AI client: hidden when we may not know what it answers. */
export const answerFor = (a: LeadAnswer, id: string, subjects: Subject[]) =>
  unsure(a) && !isPlain(a.answer) ? { question: text(a.question, subjects, 500), answer: pii("ID", a.answer, id) } : answerFacts(a, id, subjects);

/**
 * Everyone and everything of a lead that its texts must hide: the contact fields and each personal answer. The reading
 * tools and the proposals must use exactly this list (`text`, `unmaskFor`).
 */
export function leadSubjects(l: { id: string; name: string | null; email: string | null; phone: string | null; answers: LeadAnswer[] }): Subject[] {
  const known = l.answers.filter((a) => !unsure(a));
  return [{ id: l.id, name: l.name, email: l.email, phone: l.phone }, ...answerSubjects(l.id, known, l.name !== null), ...l.answers.filter(unsure).flatMap((a) => anything(l.id, a.answer))];
}

// "How many work in your company?" is about a company too, but its answer is no name.
const ASKS_COMPANY_NAME = /(?:nazw\p{L}{1,2}|name of)(?:[ _]\p{L}+)?[ _](?:firm|company|business|działalno|dzialalno)|(?:company|business)(?:'s)?[ _]name|nazywa[ _](?:si[eę][ _])?(?:\p{L}+[ _])?firm|^\P{L}*(?:firma|company)\P{L}*$/iu;
/** The company a lead named, when the form surely asked for its name and nothing else in the same question. */
export const companyIn = (answers: LeadAnswer[]): string | null => answers.find((a) => !unsure(a) && ASKS_COMPANY_NAME.test(a.question) && kindsOf(a).join() === "FIRMA")?.answer ?? null;

/** The team: members' names stand in notes and in the names of companies too. After the lead, whose own Jan is meant first. */
export const teamSubjects = async (): Promise<Subject[]> => (await db.select({ id: user.id, name: user.name }).from(user)).map((m) => ({ id: `member:${m.id}`, name: m.name }));

/** The lookup keys of everything personal a lead gave, to delete its tokens also where they were made for another text. */
export const hmacsOf = (l: Parameters<typeof leadSubjects>[0], key: Buffer): string[] =>
  leadSubjects(l).flatMap(({ name, email, phone, address, company, ids }) =>
    ([["OSOBA", name], ["EMAIL", email], ["TELEFON", phone], ["ADRES", address], ["FIRMA", company], ...(ids ?? []).flatMap((id) => [["ID", id] as const, ["PESEL", id] as const])] as const).flatMap(([kind, value]) => (value ? [piiHmac(key, kind, value)] : [])),
  );

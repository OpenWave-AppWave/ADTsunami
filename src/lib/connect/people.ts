import { type LeadAnswer, user } from "@/db/schema";
import { db } from "@/lib/db";
import { KEY_LENGTH } from "@/lib/lead-form";
import { answerFacts, answerSubjects, idsIn, kindsOf } from "@/lib/ocean/answers";
import { pii, piiHmac, type Subject, text } from "@/lib/ocean/pii";
import { type Answered, boundedSubjects, otherSubject } from "@/lib/subject-bound";
import { type Known, knownOf, written } from "./spoken";

// Whose data may stand in a lead's texts.

// The words that name a kind of field, or say which one it is, and never what it asks; also written together ("textfield").
const FIELD_WORD = /^(?:\p{L}|(?:custom|open|short|long|extra|additional|other|optional|new|single|multi|line|questions?|answers?|replies|reply|responses?|inputs?|fields?|forms?|text|textarea|box|select|choice|options?|number|num|nr|no|pytani[ea]|odpowied(?:[zź]\p{M}?|zi)|pol[ea]|tekst(?:ow[yae])?|formularz|opcj[ae]|numer|dodatkow[yae]|otwart[yae]|kr[oó]\p{M}?tk(?:i|a|ie)|d[lł]ug(?:i|a|ie)|w[lł]asn[yae]|inn[yae]|now[yae])+)$/iu;
/** "q1", "Pytanie 2", "short_answer_1": somebody named a field without saying what it asks. */
const saysNothing = (name: string) => (name.match(/\p{L}[\p{L}\p{M}]*/gu) ?? []).every((word) => FIELD_WORD.test(word));
/**
 * Whether we may not know what was asked: the question says nothing, or we know it only by a key as long as a cut one
 * (which may have lost a separator at either end). Nobody knows where Meta cuts the keys of forms made there.
 */
const unsure = ({ key, question }: LeadAnswer) => saysNothing(question || key) || (question === key.replace(/_/g, " ") && [...key].length >= KEY_LENGTH - 2);
/** "tak" and the like say nothing about a person, whatever was asked. */
const isPlain = (answer: string) => !kindsOf({ question: "id", answer }).length;

/** An answer to a question we may not know whole, as it could stand in a text: a name, an address, a number. */
function anything(id: string, answer: string): Subject[] {
  if (isPlain(answer)) return [];
  const names = answer.match(/(?<!\p{L})\p{Lu}[\p{L}'’-]+/gu) ?? [];
  // Of a sentence only names: its other words, "nie" among them, stand in every note.
  const name = /^\p{L}{3,}$/u.test(answer) ? answer : names.length > 1 ? names.join(" ").slice(0, 300) : null;
  // A shorter one would be found inside other words.
  return [{ id, name, address: answer.length > 4 ? answer : null, ids: idsIn(answer) }];
}

/** One answer, marked for an AI client: hidden when we may not know what it answers. */
export const answerFor = (a: LeadAnswer, id: string, subjects: Subject[]) =>
  unsure(a) && !isPlain(a.answer) ? { question: text(a.question, subjects, 500), answer: pii("ID", a.answer, id) } : answerFacts(a, id, subjects);

/** Answers with what was said aloud in them written down, so that a text finds them too. */
export const writtenAnswers = (answers: LeadAnswer[], known?: Known) => answers.map((a) => ({ ...a, answer: written(a.answer, known) }));

/**
 * Everyone and everything of a lead: the contact fields and each personal answer. The reading tools look for `peopleOf`,
 * which is this list with a bound.
 */
export function leadSubjects(l: { id: string; name: string | null; email: string | null; phone: string | null; answers: LeadAnswer[] }): Subject[] {
  return [contactOf(l), ...answeredBy(l).map(({ subject }) => subject)];
}
const contactOf = ({ id, name, email, phone }: Omit<Lead, "answers">): Subject => ({ id, name, email, phone });
const answeredBy = ({ id, name, answers }: Lead): Answered[] => [
  ...answerSubjects(id, answers, name !== null).map((subject) => ({ subject, guessed: false })),
  ...answers.filter(unsure).flatMap((a) => anything(id, a.answer).map((subject) => ({ subject, guessed: true }))),
];

type Lead = Parameters<typeof leadSubjects>[0];

/** Whose data a text may hold, and what of it to look for also when it was said aloud. */
export type People = { subjects: Subject[]; known: Known };
type Contact = Omit<Lead, "answers">;
/** The people of one lead's texts: itself, other leads with its phone or email (by their contact fields alone), the team. */
export function peopleOf(lead: Lead, others: Contact[], team: Subject[]): People {
  const own = boundedSubjects(contactOf(lead), answeredBy({ ...lead, answers: writtenAnswers(lead.answers, knownOf([lead])) }));
  const subjects = [...own, ...others.map(otherSubject)];
  return { subjects: [...subjects, ...team], known: knownOf(subjects) };
}

// "How many work in your company?" is about a company too, but its answer is no name.
const ASKS_COMPANY_NAME = /(?:nazw\p{L}{1,2}|name of)(?:[ _]\p{L}+)?[ _](?:firm|company|business|działalno|dzialalno)|(?:company|business)(?:'s)?[ _]name|nazywa[ _](?:si[eę][ _])?(?:\p{L}+[ _])?firm|^\P{L}*(?:firma|company)\P{L}*$/iu;
/** The company a lead named, when the form surely asked for its name and nothing else in the same question. */
export const companyIn = (answers: LeadAnswer[]): string | null => answers.find((a) => !unsure(a) && ASKS_COMPANY_NAME.test(a.question) && kindsOf(a).join() === "FIRMA")?.answer ?? null;

/** The team: members' names stand in notes and in the names of companies too. After the lead, whose own Jan is meant first. */
export const teamSubjects = async (): Promise<Subject[]> => (await db.select({ id: user.id, name: user.name }).from(user)).map((m) => ({ id: `member:${m.id}`, name: m.name }));

/** The lookup keys of everything personal a lead gave, to delete its tokens also where they were made for another text. */
export const hmacsOf = (l: Parameters<typeof leadSubjects>[0], key: Buffer): string[] =>
  [...leadSubjects(l), ...leadSubjects({ ...l, answers: writtenAnswers(l.answers) })].flatMap(({ name, email, phone, address, company, ids }) =>
    ([["OSOBA", name], ["EMAIL", email], ["TELEFON", phone], ["ADRES", address], ["FIRMA", company], ...(ids ?? []).flatMap((id) => [["ID", id] as const, ["PESEL", id] as const])] as const).flatMap(([kind, value]) => (value ? [piiHmac(key, kind, value)] : [])),
  );

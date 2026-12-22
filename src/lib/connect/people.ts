import { user } from "@/db/schema";
import { db } from "@/lib/db";
import { isLegalEntity, type Kind, pii, piiHmac, type Subject, text } from "@/lib/ocean/pii";

// Whose data may stand in a lead's texts. Forms ask for names, phones and addresses in their own words, so an answer is
// judged by its question.

export type Answer = { question: string; answer: string };

const word = (words: string) => new RegExp(`(?<!\\p{L})(?:${words})`, "iu");
const QUESTIONS: [Kind, RegExp, (answer: string) => boolean][] = [
  ["OSOBA", word("imi[eę]|imion|nazwisk|jak si[eę] nazywa|name(?!\\p{L})|surname|osob\\p{L}* (?:do )?kontakt|dane kontaktow|contact (?:person|details|info)"), (answer) => /\p{L}{2}/u.test(answer)],
  ["EMAIL", word("e-?mail|poczt[aęy] elektroniczn"), () => true],
  ["TELEFON", word("tel(?!\\p{L})|telefon|phone|mobile|kom[oó]rk|whats ?app|numer (?:kontaktowy|do kontaktu)|contact (?:number|details|info)|dane kontaktow"), (answer) => answer.replace(/\D/g, "").length >= 6],
  ["ADRES", word("adres(?!\\p{L}*(?: poczty| elektroniczn| e-?mail| mail))|address|ulic|street|mieszka|zamieszk|lokalizacj|location|located|where do you live|gdzie (?:si[eę] )?(?:znajduje|jest|mie[sś]ci)"), () => true],
  ["ID", word("birth|urodz|pesel|nip(?!\\p{L})|national|passport|paszport|dow[oó]d|id(?!\\p{L})|tax"), () => true],
  ["FIRMA", word("firm|company|business|działalno|dzialalno"), () => true],
];
// "Can we call your phone?": "tak" is an answer, not a person's data.
const PLAIN_WORDS = /^(?:tak|nie|brak|nie mam|nie wiem|nie podaj[eę]|yes|no|none)$/iu;
/** Without what stands before the first letter or digit and after the last one: a stranger's 2,000 "!" must not cost time. */
const plain = (answer: string) => {
  const [words = ""] = /[\p{L}\p{N}](?:[^]*[\p{L}\p{N}])?/u.exec(answer) ?? [];
  return !words || PLAIN_WORDS.test(words);
};
// Taken out before looking for a person's name: "company name" is none.
const COMPANY_NAME = /(?:nazw\p{L}{1,2}|name of)(?:[ _](?:your|the|twojej|swojej|pani|pana))?[ _](?:firm\p{L}*|company|business|działalno\p{L}*)|(?:company|business)(?:'s)?[ _]name/giu;
// No list has every wording, so an answer to any other question is judged by its look: two words with capital letters
// are a name, a capitalised word with a number before a comma and a town is an address.
const LOOKS: [Kind, RegExp][] = [
  ["ADRES", /\p{Lu}\p{L}{2,60}\s\d{1,4}\s?[A-Za-z]?(?:\s?(?:\/|m\.?|lok\.?)\s?\d{1,4}[A-Za-z]?)?\s?,\s?(?:\d{2}-\d{3}\s)?\p{Lu}/u],
  ["OSOBA", /(?<!\p{L})\p{Lu}[\p{L}'’-]{1,60}[ ,]{1,2}\p{Lu}[\p{L}'’-]{1,60}/u],
];

function asked({ question, answer }: Answer): Kind[] {
  if (plain(answer)) return [];
  const person = question.replace(COMPANY_NAME, " ");
  return QUESTIONS.filter(([kind, asks, fits]) => asks.test(kind === "OSOBA" ? person : question) && fits(answer)).map(([kind]) => kind);
}

/** Every kind of personal data in an answer ("Imię i numer telefonu" asks for two); the first names the token. */
function kindsOf(a: Answer): Kind[] {
  const kinds = asked(a);
  if (kinds.length || plain(a.answer)) return kinds;
  const looks = LOOKS.find(([, look]) => look.test(a.answer));
  return looks ? [looks[0]] : [];
}

/** The words of an answer that may be a name: no numbers or emails, and no company when the person stands apart from it. */
function nameIn(answer: string) {
  const parts = answer.slice(0, 300).split(/[,;\n]/);
  const people = parts.filter((part) => !isLegalEntity(part.trim())).join(" ");
  return (/\p{L}{2,}\s+\p{L}{2,}/u.test(people) ? people : parts.join(" ")).replace(/\S*[@\d]\S*/g, " ").trim();
}

/** The numbers in an answer, together and apart, and a date also the other ways people write it. */
function idsIn(answer: string): string[] {
  const text = answer.slice(0, 300);
  const numbers = [...text.matchAll(/[\p{L}\p{N}]*\d[\p{L}\p{N}]*(?:[ ./-]{1,2}[\p{L}\p{N}]*\d[\p{L}\p{N}]*)*/gu)].flatMap((m) => [m[0], ...m[0].split(" ")]);
  const dates = [...text.matchAll(/(?<!\d)(?:(\d{4})[ ./-](\d{1,2})[ ./-](\d{1,2})|(\d{1,2})[ ./-](\d{1,2})[ ./-](\d{4}))(?!\d)/g)].flatMap(([, y, m, d, a, b, year]) =>
    // 03/02 is the 3rd of February or the 2nd of March.
    (y ? [[d, m, y]] : [[a, b, year], [b, a, year]]).flatMap(([day, month, full]) => {
      const [d1, m1] = [String(Number(day)), String(Number(month))];
      const [d2, m2] = [d1.padStart(2, "0"), m1.padStart(2, "0")];
      return [d1, d2].flatMap((dd) => [m1, m2].map((mm) => `${dd}.${mm}.${full}`)).concat(`${full}-${m2}-${d2}`, `${full}-${m1}-${d1}`);
    }),
  );
  return [...new Set([answer, ...numbers, ...dates])];
}

/**
 * Everyone and everything of a lead that its texts must hide: the contact fields and each personal answer. The reading
 * tools and the proposals must use exactly this list (`text`, `unmaskFor`).
 */
export function leadSubjects(l: { id: string; name: string | null; email: string | null; phone: string | null; answers: Answer[] }): Subject[] {
  const personal = l.answers.map((a) => ({ answer: a.answer, kinds: kindsOf(a) }));
  const named = l.name !== null || l.answers.some((a) => asked(a).includes("OSOBA"));
  const answered = personal.flatMap(({ answer, kinds }): Subject[] => {
    const only = kinds.length === 1;
    const subject: Subject = { id: l.id };
    // With no name given, the company of one person is the only place it can stand: "Usługi Wrońska".
    if (kinds.includes("OSOBA") || (kinds.includes("FIRMA") && !named && !isLegalEntity(answer))) subject.name = nameIn(answer) || null;
    if (kinds.includes("EMAIL")) subject.email = only ? answer : null;
    if (kinds.includes("TELEFON")) subject.phone = only ? answer : (/\+?\d[\d ()./-]{4,30}\d/.exec(answer)?.[0] ?? null);
    if (kinds.includes("ADRES")) subject.address = answer;
    if (kinds.includes("FIRMA")) subject.company = answer;
    if (kinds.includes("ID")) subject.ids = idsIn(answer);
    return kinds.length ? [subject] : [];
  });
  return [{ id: l.id, name: l.name, email: l.email, phone: l.phone }, ...answered];
}

/** The company a lead named, when the form asked for nothing else in the same question. */
export const companyIn = (answers: Answer[]): string | null => answers.find((a) => kindsOf(a).join() === "FIRMA")?.answer ?? null;

/** The team: members' names stand in notes and in the names of companies too. After the lead, whose own Jan is meant first. */
export const teamSubjects = async (): Promise<Subject[]> => (await db.select({ id: user.id, name: user.name }).from(user)).map((m) => ({ id: `member:${m.id}`, name: m.name }));

/** The lookup keys of everything personal a lead gave, to delete its tokens also where they were made for another text. */
export const hmacsOf = (l: Parameters<typeof leadSubjects>[0], key: Buffer): string[] =>
  leadSubjects(l).flatMap(({ name, email, phone, address, company, ids }) =>
    ([["OSOBA", name], ["EMAIL", email], ["TELEFON", phone], ["ADRES", address], ["FIRMA", company], ...(ids ?? []).flatMap((id) => [["ID", id] as const, ["PESEL", id] as const])] as const).flatMap(([kind, value]) => (value ? [piiHmac(key, kind, value)] : [])),
  );

/** One answer, marked for an AI client. */
export function answerFacts(a: Answer, id: string, subjects: Subject[]) {
  const [kind, second] = kindsOf(a);
  // A legal entity is not a person, but its name may carry the lead's surname.
  const whole = kind && !(kind === "FIRMA" && !second && isLegalEntity(a.answer));
  return { question: text(a.question, subjects, 500), answer: whole ? pii(kind, a.answer, id) : text(a.answer, subjects) };
}

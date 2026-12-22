import { isLegalEntity, type Kind, pii, type Subject, text } from "@/lib/ocean/pii";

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
const PLAIN = /^[^\p{L}\p{N}]*(?:tak|nie|brak|nie mam|nie wiem|nie podaj[eę]|yes|no|none)?[^\p{L}\p{N}]*$/iu;
// Taken out before looking for a person's name: "company name" is none.
const COMPANY_NAME = /(?:nazw\p{L}{1,2}|name of)(?:[ _](?:your|the|twojej|swojej|pani|pana))?[ _](?:firm\p{L}*|company|business|działalno\p{L}*)|(?:company|business)(?:'s)?[ _]name/giu;
// No list has every wording, so an answer to any other question is judged by its look: two words with capital letters
// are a name, a capitalised word with a number before a comma and a town is an address.
const LOOKS: [Kind, RegExp][] = [
  ["ADRES", /\p{Lu}\p{L}{2,60}\s\d{1,4}\s?[a-z]?(?:\s?\/\s?\d{1,4})?\s?,\s?(?:\d{2}-\d{3}\s)?\p{Lu}/u],
  ["OSOBA", /(?<!\p{L})\p{Lu}[\p{L}'’-]{1,60}[ ,]{1,2}\p{Lu}[\p{L}'’-]{1,60}/u],
];

/** Every kind of personal data a question asks for ("Imię i numer telefonu" asks for two); the first names the token. */
function kindsOf({ question, answer }: Answer): Kind[] {
  if (PLAIN.test(answer)) return [];
  const person = question.replace(COMPANY_NAME, " ");
  const asked = QUESTIONS.filter(([kind, asks, fits]) => asks.test(kind === "OSOBA" ? person : question) && fits(answer)).map(([kind]) => kind);
  if (asked.length) return asked;
  const looks = LOOKS.find(([, look]) => look.test(answer));
  return looks ? [looks[0]] : [];
}

/** The words of an answer that may be a name: no numbers, emails or legal entities. */
const nameIn = (answer: string) =>
  answer
    .slice(0, 300)
    .split(/[,;\n]/)
    .filter((part) => !isLegalEntity(part.trim()))
    .join(" ")
    .replace(/\S*[@\d]\S*/g, " ")
    .trim();

/** The numbers in an answer, and a date also the other ways people write it. */
function idsIn(answer: string): string[] {
  const numbers = [...answer.slice(0, 300).matchAll(/[\p{L}\p{N}]*\d[\p{L}\p{N}]*(?:[ ./-]{1,2}[\p{L}\p{N}]*\d[\p{L}\p{N}]*)*/gu)].map((m) => m[0]);
  const dates = numbers.flatMap((n) => {
    const [, y, m, d] = /^(\d{4})\D(\d{1,2})\D(\d{1,2})$/.exec(n) ?? [];
    const [, a, b, year] = /^(\d{1,2})\D(\d{1,2})\D(\d{4})$/.exec(n) ?? [];
    const parts = y ? [[d, m, y]] : year ? [[a, b, year], [b, a, year]] : [];
    return parts.flatMap(([day, month, full]) => {
      const [d1, m1] = [String(Number(day)), String(Number(month))];
      const [d2, m2] = [d1.padStart(2, "0"), m1.padStart(2, "0")];
      return [d1, d2].flatMap((dd) => [m1, m2].map((mm) => `${dd}.${mm}.${full}`)).concat(`${full}-${m2}-${d2}`, `${full}-${m1}-${d1}`);
    });
  });
  return [answer, ...numbers, ...dates];
}

/**
 * Everyone and everything of a lead that its texts must hide: the contact fields and each personal answer. The reading
 * tools and the proposals must use exactly this list (`text`, `unmaskFor`).
 */
export function leadSubjects(l: { id: string; name: string | null; email: string | null; phone: string | null; answers: Answer[] }): Subject[] {
  const personal = l.answers.map((a) => ({ answer: a.answer, kinds: kindsOf(a) }));
  const named = l.name !== null || personal.some((a) => a.kinds.includes("OSOBA"));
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

/** One answer, marked for an AI client. */
export function answerFacts(a: Answer, id: string, subjects: Subject[]) {
  const [kind, second] = kindsOf(a);
  // A legal entity is not a person, but its name may carry the lead's surname.
  const whole = kind && !(kind === "FIRMA" && !second && isLegalEntity(a.answer));
  return { question: text(a.question, subjects, 500), answer: whole ? pii(kind, a.answer, id) : text(a.answer, subjects) };
}

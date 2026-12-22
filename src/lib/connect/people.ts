import { isLegalEntity, type Kind, pii, type Subject, text } from "@/lib/ocean/pii";

// Whose data may stand in a lead's texts. Forms ask for names, phones and addresses in their own words, so an answer is
// judged by its question.

export type Answer = { question: string; answer: string };

const word = (words: string) => new RegExp(`(?<!\\p{L})(?:${words})`, "iu");
const QUESTIONS: [Kind, RegExp, (answer: string) => boolean][] = [
  ["OSOBA", word("imi[eę]|imion|nazwisk|jak si[eę] nazywa|(?:full|first|last|your|contact)[ _]name|name$|surname|osob\\p{L}* (?:do )?kontakt|contact person"), (answer) => /\p{L}{2}/u.test(answer)],
  ["EMAIL", word("e-?mail|poczt[aęy] elektroniczn"), () => true],
  ["TELEFON", word("tel(?!\\p{L})|telefon|phone|mobile|kom[oó]rk|whats ?app|numer kontaktowy"), (answer) => answer.replace(/\D/g, "").length >= 6],
  ["ADRES", word("adres(?!\\p{L}*(?: poczty| elektroniczn| e-?mail| mail))|address|ulic|street|mieszka|zamieszk|lokalizacj|location"), () => true],
  ["ID", word("birth|urodz|pesel|nip(?!\\p{L})|national|passport|paszport|dow[oó]d|id(?!\\p{L})"), () => true],
  ["FIRMA", word("firm|company|business|działalno|dzialalno"), () => true],
];
// "Can we call your phone?": "tak" is an answer, not a person's data.
const PLAIN = /^\W*(?:tak|nie|brak|nie mam|nie wiem|nie podaj[eę]|yes|no|none)?\W*$/iu;
const COMPANY_NAME = /(?:nazwa|name).{0,20}(?:firm|company|business)|(?:company|business)[ _]name/iu;

/** Every kind of personal data a question asks for ("Imię i numer telefonu" asks for two); the first names the token. */
function kindsOf({ question, answer }: Answer): Kind[] {
  if (PLAIN.test(answer)) return [];
  const asked = QUESTIONS.filter(([, asks, fits]) => asks.test(question) && fits(answer)).map(([kind]) => kind);
  // "Company name" is no name of a person; "imię i nazwisko, nazwa firmy" asks for both.
  return COMPANY_NAME.test(question) && !word("imi[eę]|nazwisk|first|last|full|contact|surname").test(question) ? asked.filter((kind) => kind !== "OSOBA") : asked;
}

/** The words of an answer that may be a name: no numbers or emails, and with a company behind a comma left out. */
const nameIn = (answer: string, kinds: Kind[]) =>
  (kinds.includes("FIRMA") ? answer.split(/[,;\n]/)[0] : answer)
    .replace(/\S*[@\d]\S*/g, " ")
    .trim()
    .slice(0, 200);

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
    if (kinds.includes("OSOBA") || (kinds.includes("FIRMA") && !named && !isLegalEntity(answer))) subject.name = nameIn(answer, kinds) || null;
    if (kinds.includes("EMAIL")) subject.email = only ? answer : null;
    if (kinds.includes("TELEFON")) subject.phone = only ? answer : (/\+?\d[\d ()./-]{4,30}\d/.exec(answer)?.[0] ?? null);
    if (kinds.includes("ADRES")) subject.address = answer;
    if (kinds.includes("FIRMA")) subject.company = answer;
    if (kinds.includes("ID")) subject.ids = [answer];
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

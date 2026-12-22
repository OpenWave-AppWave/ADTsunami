import { isLegalEntity, type Kind, pii, type Subject, text } from "@/lib/ocean/pii";

// Whose data may stand in a lead's texts. Forms ask for names, phones and addresses in their own words, so an answer is
// judged by its question.

export type Answer = { question: string; answer: string };

const word = (words: string) => new RegExp(`(?<!\\p{L})(?:${words})`, "iu");
// In this order: "adres e-mail" asks for an email, "nazwa firmy" and "company name" for a company.
const QUESTIONS: [Kind, RegExp, (answer: string) => boolean][] = [
  ["EMAIL", word("e-?mail|poczt[aęy] elektroniczn"), (answer) => answer.includes("@")],
  ["TELEFON", word("tel(?!\\p{L})|telefon|phone|mobile|kom[oó]rk|whats ?app|numer kontaktowy"), (answer) => answer.replace(/\D/g, "").length >= 6],
  ["FIRMA", word("firm|company|business name|działalno|dzialalno"), () => true],
  ["OSOBA", word("imi[eę]|imion|nazwisk|name(?!\\p{L})|first name|last name|surname|osob[aęy] kontaktow"), () => true],
  ["ADRES", word("adres|address|ulic|street|zamieszk"), () => true],
  ["ID", word("birth|urodz|pesel|nip(?!\\p{L})|national|passport|paszport|dow[oó]d"), () => true],
];

const kindOf = ({ question, answer }: Answer): Kind | null => (answer.trim() ? (QUESTIONS.find(([, asks, fits]) => asks.test(question) && fits(answer))?.[0] ?? (/^id\b/i.test(question) ? "ID" : null)) : null);

const FIELD = { OSOBA: "name", EMAIL: "email", TELEFON: "phone", ADRES: "address", FIRMA: "company" } as const;

/**
 * Everyone and everything of a lead that its texts must hide: the contact fields and each personal answer. The reading
 * tools and the proposals must use exactly this list (`text`, `unmaskFor`).
 */
export function leadSubjects(l: { id: string; name: string | null; email: string | null; phone: string | null; answers: Answer[] }): Subject[] {
  const answered = l.answers.flatMap((a): Subject[] => {
    const kind = kindOf(a);
    return kind && kind in FIELD ? [{ id: l.id, [FIELD[kind as keyof typeof FIELD]]: a.answer }] : [];
  });
  return [{ id: l.id, name: l.name, email: l.email, phone: l.phone }, ...answered];
}

/** One answer, marked for an AI client. */
export function answerFacts(a: Answer, id: string, subjects: Subject[]) {
  const kind = kindOf(a);
  // A legal entity is not a person, but its name may carry the lead's surname.
  const whole = kind && !(kind === "FIRMA" && isLegalEntity(a.answer));
  return { question: text(a.question, subjects, 500), answer: whole ? pii(kind, a.answer, id) : text(a.answer, subjects) };
}

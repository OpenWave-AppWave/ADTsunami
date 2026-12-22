import { user } from "@/db/schema";
import { db } from "@/lib/db";
import { type Answer, answerSubjects, kindsOf } from "@/lib/ocean/answers";
import { piiHmac, type Subject } from "@/lib/ocean/pii";

// Whose data may stand in a lead's texts.

/**
 * Everyone and everything of a lead that its texts must hide: the contact fields and each personal answer. The reading
 * tools and the proposals must use exactly this list (`text`, `unmaskFor`).
 */
export function leadSubjects(l: { id: string; name: string | null; email: string | null; phone: string | null; answers: Answer[] }): Subject[] {
  return [{ id: l.id, name: l.name, email: l.email, phone: l.phone }, ...answerSubjects(l.id, l.answers, l.name !== null)];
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

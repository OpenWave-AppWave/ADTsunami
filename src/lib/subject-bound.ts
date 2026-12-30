import type { Subject } from "@/lib/ocean/pii";

// Feature 036: every value more is looked for in every text, and a stranger fills in the forms. Without a bound 21 forms with
// one phone held the web's thread for 4.7 s at each reading.

const MAX_ANSWERED = 60;
const MAX_ANSWERED_CHARS = 3_000;
// Longer than any name; each word of one is looked for on its own.
const MAX_NAME = 300;
const MAX_OTHER_NAME = 100;

/** How much there is to look for: what a search costs grows with it. */
export const subjectSize = (s: Subject) => [s.name, s.email, s.phone, s.address, s.company, ...(s.ids ?? [])].reduce((sum, value) => sum + (value?.length ?? 0), 0);

/** What an answer of a form says of a person; `guessed`: we may not know what was asked. */
export type Answered = { subject: Subject; guessed: boolean };

/**
 * Who to look for in a lead's texts. The lead's own name, email and phone always stay. Of what its answers say the longest
 * are left out first: those we only guess about, then addresses and the like, and names, emails and phones last.
 */
export function boundedSubjects(contact: Subject, answered: Answered[]): Subject[] {
  const ranked = answered.map(({ subject: s, guessed }) => ({
    s,
    rank: guessed ? 2 : s.name || s.email || s.phone ? 0 : 1,
    size: subjectSize(s),
  }));
  let chars = 0;
  const kept = new Set(
    ranked
      .sort((a, b) => a.rank - b.rank || a.size - b.size)
      .filter(({ size }, i) => i < MAX_ANSWERED && (chars += size) <= MAX_ANSWERED_CHARS)
      .map(({ s }) => s),
  );
  return [{ ...contact, name: contact.name?.slice(0, MAX_NAME) }, ...answered.flatMap(({ subject }) => (kept.has(subject) ? [subject] : []))];
}

/** Another lead with the same phone or email: its contact fields alone, for anybody can send a form with somebody's phone. */
export const otherSubject = ({ id, name, email, phone }: Subject): Subject => ({ id, name: name?.slice(0, MAX_OTHER_NAME), email, phone });

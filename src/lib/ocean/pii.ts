import { createHmac, randomBytes } from "node:crypto";
import { cut } from "./contract";

// People's data for AI clients: every name, email, phone, address, PESEL and IBAN becomes a token like [OSOBA_7F3K2Q].
// The same value always gets the same token; only the server and a signed-in member can turn it back.

export const KINDS = ["OSOBA", "FIRMA", "EMAIL", "TELEFON", "ADRES", "PESEL", "IBAN", "ID"] as const;
export type Kind = (typeof KINDS)[number];

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const token = () => new RegExp(`\\[(?:${KINDS.join("|")})_[${ALPHABET}]{6}\\]`, "g");
// Anything a reader could take for a token, in text that comes from outside.
const LOOKALIKE = new RegExp(`\\[(?=(?:${KINDS.join("|")})_)`, "gi");

/** A random token; the store keeps them unique (try again on a conflict). */
export const newToken = (kind: Kind) => `[${kind}_${Array.from(randomBytes(6), (b) => ALPHABET[b & 31]).join("")}]`;

/** The tokens in a text, each once. */
export const findTokens = (text: string) => [...new Set(text.match(token()) ?? [])];

/** One value to tokenise. `hmac` finds its token; `subject` is the record whose erasure must delete it. */
export type PiiValue = { kind: Kind; value: string; hmac: string; subject: string | null };
export type PiiStore = {
  /** The token of each value by its `hmac`: the existing one or a new one, linked to `subject`. */
  issue: (values: PiiValue[]) => Promise<Map<string, string>>;
  /** Values of tokens; an unknown or deleted token is missing from the map. */
  reveal: (tokens: string[]) => Promise<Map<string, string>>;
};
/** A person whose data may appear in a text; `id` is the record (e.g. the lead). */
export type Subject = { id: string; name?: string | null; email?: string | null; phone?: string | null; address?: string | null; /** Hidden unless surely a legal entity. */ company?: string | null; /** Birth date, tax or document numbers, as written. */ ids?: readonly string[] };

const MAX_STRING = 20_000;

/** Whose data may stand in a text: the people the text is about, whichever screen or answer shows it. */
export type Subjects = Subject | readonly Subject[] | null;
const listOf = (subjects: Subjects): readonly Subject[] => (subjects === null ? [] : Array.isArray(subjects) ? subjects : [subjects as Subject]);

class Marked {
  constructor(
    readonly mode: "pii" | "text" | "safe",
    readonly value: string,
    readonly kind: Kind = "ID",
    readonly subject: Subjects = null,
    readonly max = MAX_STRING,
  ) {}
}
export type { Marked };

/** A field that is personal as a whole. */
export const pii = (kind: Kind, value: string | null | undefined, subject: string | null) => (value?.trim() ? new Marked("pii", value.trim(), kind, subject ? { id: subject } : null) : null);
/** Free text (a note, an answer, an email): its subjects' own data and anything that looks like contact data is replaced. */
export const text = (value: string | null | undefined, subject: Subjects = null, max = 4000) => (value ? new Marked("text", value, "ID", subject, max) : null);
/** An id, a code or a date: passed on as it is. Never for anything a person typed. */
export const safe = (value: string) => new Marked("safe", value);

// Forms with legal personality. Not s.c., sp. j. or sp. k.: those carry the partners' surnames.
const LEGAL_FORM =
  /(?<![\p{L}\p{N}])(?:sp(?:\.|ółka)?\s*z\s*(?:o\.?\s*o\.?|ograniczoną\s+odpowiedzialnością)|(?:prosta\s+)?spółka\s+akcyjna|p\.?\s?s\.\s?a\.|s\.\s?a\.|fundacja|stowarzyszenie|spółdzielnia|gmbh|ltd\.?|llc|inc\.|plc|s\.\s?r\.\s?o\.)(?![\p{L}\p{N}])/iu;

/** Whether a company is surely not a person: it has a KRS number or a legal form in its name. A sole trader's firm is their surname. */
export const isLegalEntity = (name: string, krs?: string | null) => Boolean(krs?.trim()) || LEGAL_FORM.test(name) || /\sS\.?A\.?$/.test(name.trim());

/** A company's name: a token unless it is surely a legal entity; then a text about `subject`, whose surname it may carry. */
export const company = (name: string | null | undefined, subject: Subjects, krs?: string | null) => (name && isLegalEntity(name, krs) ? text(name, subject) : pii("FIRMA", name, listOf(subject)[0]?.id ?? null));

// ---- Finding values

/** Single letters without diacritics, one for one, so positions in the folded text are positions in the original. */
const fold = (value: string) => value.replace(/[^\x00-\x7f]/g, (c) => (c === "ł" ? "l" : c === "Ł" ? "L" : (c.normalize("NFD")[0] ?? c)));

const digitsOf = (value: string) => value.replace(/\D/g, "");

/** One kind of space and no invisible characters: a phone copied from a web page must still look like a phone. */
const readable = (value: string) =>
  value
    .normalize("NFC")
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, "")
    .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, " ");

function pesel(digits: string) {
  const sum = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3].reduce((all, weight, i) => all + weight * Number(digits[i]), 0);
  const month = Number(digits.slice(2, 4)) % 20;
  return month >= 1 && month <= 12 && (10 - (sum % 10)) % 10 === Number(digits[10]);
}

function iban(value: string) {
  if (value.length < 15 || value.length > 34) return false;
  let rest = 0;
  for (const c of value.slice(4) + value.slice(0, 4)) for (const d of String(parseInt(c, 36))) rest = (rest * 10 + Number(d)) % 97;
  return rest === 1;
}

/** `of`: the subject it was recognised by; undefined for a pattern, which may be anyone's. */
type Hit = { start: number; end: number; kind: Kind; value: string; of?: string };

// Whatever follows the @: mistyped addresses ("jan@wp,pl", "jan@ gmail.com"), ones cut off by a limit
// and "jan (at) wp.pl" count too.
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}(?:@|\s@(?=[\p{L}\p{N}-]{1,63}\.\p{L})|\s?[([{]\s?(?:at|ma[łl]pa)\s?[)\]}]\s?)(?:[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){0,8})?/giu;
const IBAN = /(?<![A-Z0-9])[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}/gi;
// A Polish account number without its country code.
const NRB = /(?<!\d)\d{2}(?:[ -]?\d{4}){6}(?!\d)/g;
const PESEL = /(?<!\d)\d{6}[ -]?\d{5}(?!\d)/g;
// A street with a number, and a postal code with its town. A street name has up to 4 words ("ul. gen. Józefa Bema 5").
const STREET = /(?<!\p{L})(?:(?:ul|al|os|pl)\.|ul(?!\p{L})|ulic\p{L}{1,2}|alej\p{L}{1,2}|osiedl\p{L}{1,2}|plac(?:u|em)?(?!\p{L}))\s{0,2}(?:[\p{L}\d][\p{L}\d.'-]{0,40}\s{1,2}){1,4}?\d{1,4}\s?[a-z]?(?![\p{L}\d])(?:\s?(?:\/|m\.?|lok\.?)\s?\d{1,4}[a-z]?(?![\p{L}\d]))?/giu;
const POSTAL = /(?<![\d-])\d{2}-\d{3}\s{1,2}\p{Lu}\p{L}{1,40}/gu;
const DASH = "\\u2010-\\u2015-";
const GAP = `(?: ?[./${DASH}]? ?)`;
// With a country code any grouping; without one only Polish shapes (9 digits), so ids, dates and amounts stay. A
// separator between digits means a longer number (an amount, a date), unless a whole phone stands on its other side.
const PHONES = [
  new RegExp(`(?<![\\p{L}\\p{N}])(?:\\+|00)\\d{1,3}(?:[ ()./${DASH}]{0,2}\\d){6,12}(?!\\d)`, "gu"),
  new RegExp(
    `(?:(?<=(?<!\\d)\\d{9}[.,:${DASH}])|(?<![\\p{L}\\p{N}_+]|\\d[.,:${DASH}])|(?<=(?<!\\p{L})(?:[Tt]el|TEL|[Kk]om|KOM|[Nn]r|NR)\\.?))(?:48${GAP})?` +
      `(?:\\(?\\d{3}\\)?${GAP}\\d{3}${GAP}\\d{3}|\\(?\\d{2}\\)?${GAP}\\d{3}${GAP}\\d{2}${GAP}\\d{2}|\\d{3}${GAP}\\d{2}${GAP}\\d{2}${GAP}\\d{2}|\\d{2}${GAP}\\d{2}${GAP}\\d{2}${GAP}\\d{3})(?![\\p{L}\\p{N}_]|[.,:${DASH}]\\d(?!\\d{8}(?!\\d)))`,
    "gu",
  ),
];

function patterns(source: string): Hit[] {
  const hits: Hit[] = [];
  const add = (kind: Kind, start: number, value: string) => hits.push({ start, end: start + value.length, kind, value });
  for (const m of source.matchAll(EMAIL)) add("EMAIL", m.index, m[0]);
  const ibans = new RegExp(IBAN);
  for (let m = ibans.exec(source); m; m = ibans.exec(source)) {
    // "UM12 GB82 …": what looks like a start may be another word, with the number behind it.
    ibans.lastIndex = m.index + 4;
    // The match may run into the next word: the longest valid beginning is the number.
    for (let end = m[0].length; end >= 15; end -= 1) {
      const value = m[0].slice(0, end);
      if (/[A-Z0-9]$/i.test(value) && iban(value.replace(/[ -]/g, "").toUpperCase())) {
        add("IBAN", m.index, value);
        break;
      }
    }
  }
  for (const m of source.matchAll(NRB)) if (iban(`PL${digitsOf(m[0])}`)) add("IBAN", m.index, m[0]);
  for (const m of source.matchAll(PESEL)) if (pesel(digitsOf(m[0]))) add("PESEL", m.index, m[0]);
  for (const pattern of [STREET, POSTAL]) for (const m of source.matchAll(pattern)) add("ADRES", m.index, m[0]);
  for (const pattern of PHONES) for (const m of source.matchAll(pattern)) add("TELEFON", m.index, m[0]);
  return hits;
}

// How a Polish name changes its last letters before a case ending: Marek → Mark(a), Monika → Monic(e), Kinga → Kindz(e).
const SHIFTS: [RegExp, string][] = [
  [/e([kclrn])$/, "$1"],
  // Stępień → Stępni(em), Kwiecień → Kwietni(a), Marzec → Marc(a), Kupiec → Kupc(a), Kozioł → Kozł(a), Gołąb → Gołębi(a).
  [/ien$/, "n"],
  [/cien$/, "tn"],
  [/dzien$/, "dn"],
  [/rzec$/, "rc"],
  [/iec$/, "c"],
  [/iol$/, "l"],
  // Kozieł → Kozł(a), Orzeł → Orł(a), Maciek → Maćk(a), Krzysiek → Krzyśk(a).
  [/iel$/, "l"],
  [/rzel$/, "rl"],
  [/iek$/, "k"],
  [/ab$/, "eb"],
  [/ja$/, "i"],
  [/ka$/, "ce"],
  [/ga$/, "dze"],
  [/cha$/, "sze"],
  [/ra$/, "rze"],
  [/ta$/, "cie"],
  [/da$/, "dzie"],
  [/la$/, "le"],
  [/t$/, "cie"],
  [/([sc])ki$/, "$1c"],
];

/** A pattern for one part of a name in any case form; masking a word too many is fine, a name too few is not. */
function inflected(part: string): string {
  const stems = new Set([part.replace(/[aeiouy]$/, "")]);
  for (const [from, to] of SHIFTS) if (from.test(part)) stems.add(part.replace(from, to));
  // A short stem takes only real endings, or "Jan" would swallow "January".
  const ending = part.length > 4 ? "\\p{L}{0,4}" : "(?:a|e|i|o|u|y|ia|iu|em|ie|iem|iowi|om|ow|owi|owie|ami|ach|ego|emu|im|ym|ych|ymi|ej)?";
  return `(?:${[...stems].map((stem) => stem + ending).join("|")})`;
}

function nameMatcher(name: string): RegExp | null {
  const parts = fold(name.normalize("NFC"))
    .toLowerCase()
    .split(/[^\p{L}\p{M}']+/u)
    .filter((part) => part.length >= 3 && /^\p{L}+$/u.test(part.replaceAll("'", "")));
  if (!parts.length) return null;
  const any = `(?:${[...new Set(parts)].map(inflected).join("|")})`;
  // Neighbouring parts are one mention: "Janem Kowalskim" is one token, not two.
  return new RegExp(`(?<![\\p{L}\\p{N}])${any}(?:[ .-]{1,3}${any}){0,3}(?![\\p{L}\\p{N}])`, "giu");
}

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const IN_WORD = /[\p{L}\p{N}._-]/u;

/** Places the matcher cannot see: a long name inside a nickname or a web address, and names of two letters ("Li"). */
function hiddenNames(folded: string, name: string): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  for (const part of new Set(fold(readable(name)).split(/[^\p{L}]+/u))) {
    if (part.length === 2) for (const m of folded.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${part[0].toUpperCase()}(?:${part[1]}|${part[1].toUpperCase()})(?![\\p{L}\\p{N}])`, "gu"))) found.push({ start: m.index, end: m.index + 2 });
    if (part.length < 5) continue;
    let done = 0;
    for (const m of folded.matchAll(new RegExp(part, "gi"))) {
      // Inside a word already taken: looking again from every repetition would take forever on a hostile text.
      if (m.index < done) continue;
      let start = m.index;
      let end = m.index + part.length;
      while (start > 0 && IN_WORD.test(folded[start - 1])) start -= 1;
      while (end < folded.length && IN_WORD.test(folded[end])) end += 1;
      // A full stop after the word ends the sentence, not the word.
      while (/[._-]/.test(folded[end - 1])) end -= 1;
      found.push({ start, end });
      done = end;
    }
  }
  return found;
}

/** The street of an address with its number, also inflected and without the rest: "Lipowa 7" as in "na Lipowej 7". */
function streetMatcher(address: string): RegExp | null {
  const written = fold(readable(address)).toLowerCase();
  // "Jana Pawła II 12": a short word may stand between the name and the number.
  const [, street, number] = /(?<!\p{L})(\p{L}{3,60})(?:\s{1,3}\p{L}{1,3})?\s{1,3}(\d{1,4})(?!\d)/u.exec(written) ?? [];
  // "12 Oak Street, London": the number first.
  const [, before, word, next] = /(?<![\p{L}\d])(\d{1,4})[a-z]?\s{1,3}(\p{L}{3,60})(?:\s{1,3}(\p{L}{2,60}))?/u.exec(written) ?? [];
  const forms = [street && `${inflected(street)}(?:\\s{1,3}\\p{L}{1,3})?\\s{1,3}${number}(?:\\s?[a-z])?(?:\\s?/\\s?\\d{1,4})?`, word && `${before}[a-z]?\\s{1,3}${word}${next ? `(?:\\s{1,3}${next})?` : ""}`].filter(Boolean);
  return forms.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${forms.join("|")})(?![\\p{L}\\p{N}])`, "giu") : null;
}

function known(source: string, subject: Subject): Hit[] {
  const folded = fold(source);
  const hits: Hit[] = [];
  const matcher = subject.name ? nameMatcher(subject.name) : null;
  if (matcher && subject.name) for (const m of folded.matchAll(matcher)) hits.push({ start: m.index, end: m.index + m[0].length, kind: "OSOBA", value: subject.name });
  if (subject.name) for (const place of hiddenNames(folded, subject.name)) hits.push({ ...place, kind: "OSOBA", value: subject.name });
  const literal = (kind: Kind, value: string | null | undefined) => {
    if (!value?.trim()) return;
    for (const m of folded.matchAll(new RegExp(escaped(fold(readable(value.trim()))), "gi"))) hits.push({ start: m.index, end: m.index + m[0].length, kind, value: value.trim() });
  };
  literal("EMAIL", subject.email);
  // Their phone in any grouping, with or without the country code.
  const digits = subject.phone ? normalised("TELEFON", subject.phone) : "";
  if (subject.phone && digits.length >= 6) {
    // A foreign number is also written without its country code, with a 0 instead.
    const spelled = new RegExp(`(?<!\\d)(?:(?:\\+|00)?\\d{1,3}[^\\p{L}\\d]{0,3})?0?${[...digits.slice(-9)].join("[^\\p{L}\\d]{0,3}")}(?!\\d)`, "gu");
    for (const m of source.matchAll(spelled)) hits.push({ start: m.index, end: m.index + m[0].length, kind: "TELEFON", value: subject.phone });
  } else literal("TELEFON", subject.phone);
  literal("ADRES", subject.address);
  const street = subject.address ? streetMatcher(subject.address) : null;
  if (street && subject.address) for (const m of folded.matchAll(street)) hits.push({ start: m.index, end: m.index + m[0].length, kind: "ADRES", value: subject.address });
  for (const id of subject.ids ?? []) {
    const characters = [...fold(readable(id))].filter((c) => /[\p{L}\p{N}]/u.test(c));
    // "nie" to "Do you have an ID?" is no number.
    if (characters.length < 5 || !/\d/.test(id)) continue;
    for (const m of folded.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${characters.join("[ ./-]{0,2}")}(?![\\p{L}\\p{N}])`, "giu"))) hits.push({ start: m.index, end: m.index + m[0].length, kind: "ID", value: id });
  }
  if (subject.company && !isLegalEntity(subject.company)) literal("FIRMA", subject.company);
  // A name too short or too odd for the matcher ("Li", "X Æ") is still replaced where it stands as written.
  if (!matcher) literal("OSOBA", subject.name);
  return hits;
}

// ---- Replacing

function normalised(kind: Kind, value: string) {
  if (kind === "TELEFON") {
    const digits = digitsOf(value).replace(/^00/, "");
    // "nie podaję" is no number: two people who wrote something else must not share a token.
    if (digits.length >= 6) return digits.length === 11 && digits.startsWith("48") ? digits.slice(2) : digits;
  }
  if (kind === "PESEL") return digitsOf(value);
  if (kind === "IBAN") return value.replace(/[ -]/g, "").toUpperCase().replace(/^(?=\d{26}$)/, "PL");
  return value.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** The lookup key of a value: apps use it to delete a person's tokens too. */
export const piiHmac = (hmacKey: Buffer, kind: Kind, value: string) => createHmac("sha256", hmacKey).update(`${kind}\0${normalised(kind, value)}`).digest("hex");

/** A text cut into what may be shown and what must be hidden, up to `max` characters. */
function split(source: string, subjects: readonly Subject[], max = Infinity): (string | Hit)[] {
  // The longest hit wins: "Anna Kowalska" is one person even beside another Anna.
  const hits = [...patterns(source), ...subjects.flatMap((subject) => known(source, subject).map((hit) => ({ ...hit, of: subject.id })))].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: (string | Hit)[] = [];
  let at = 0;
  for (const hit of hits) {
    if (hit.start >= max) break;
    if (hit.end <= at) continue;
    // An overlap keeps the earlier hit and still hides the rest of the later one.
    if (hit.start > at) out.push(source.slice(at, hit.start));
    if (hit.start >= at) out.push(hit);
    at = hit.end;
  }
  return at < Math.min(source.length, max) ? [...out, cut(source.slice(at), max - at)] : out;
}

type Piece = string | PiiValue;
type Deps = { store: PiiStore; hmacKey: Buffer };

/**
 * A copy of `tree` that may be shown to an AI client, with one call to the store. Strings nobody marked, and object keys,
 * are searched for contact data as well: a forgotten field must not give a person away.
 */
export async function mask(tree: unknown, { store, hmacKey }: Deps): Promise<unknown> {
  const values = new Map<string, PiiValue>();
  const valueOf = (kind: Kind, value: string, subject: string | null): PiiValue => {
    const hmac = piiHmac(hmacKey, kind, value);
    const seen = values.get(`${hmac}:${subject}`);
    const entry = seen ?? { kind, value, hmac, subject };
    values.set(`${hmac}:${subject}`, entry);
    return entry;
  };
  // The whole text is searched and only then cut to `max`: cut first, half an email or phone would match nothing.
  const pieces = (raw: string, subjects: Subjects, max: number): Piece[] => {
    const people = listOf(subjects);
    return split(readable(raw).replace(LOOKALIKE, "("), people, max).map((piece) => {
      if (typeof piece === "string") return piece;
      // Contact data nobody is known for is linked to all of them: erasing any one deletes its token.
      const owners = piece.of !== undefined ? [piece.of] : people.length ? people.map((p) => p.id) : [null];
      return owners.map((owner) => valueOf(piece.kind, piece.value, owner))[0];
    });
  };
  // First pass: every string becomes pieces; second pass: the pieces become text with tokens.
  type Node = { pieces: Piece[] } | { list: Node[] } | { entries: [{ pieces: Piece[] }, Node][] } | { plain: unknown };
  const walk = (node: unknown): Node => {
    if (node instanceof Marked) {
      if (node.mode === "safe") return { plain: node.value };
      return { pieces: node.mode === "pii" ? [valueOf(node.kind, node.value, listOf(node.subject)[0]?.id ?? null)] : pieces(node.value, node.subject, node.max) };
    }
    if (typeof node === "string") return { pieces: pieces(node, null, MAX_STRING) };
    if (typeof node === "bigint") return { plain: node.toString() };
    if (node instanceof Date) return { plain: node.toISOString() };
    if (Array.isArray(node)) return { list: node.map(walk) };
    if (node && typeof node === "object") return { entries: Object.entries(node).filter(([, v]) => v !== undefined).map(([k, v]) => [{ pieces: pieces(k, null, MAX_STRING) }, walk(v)]) };
    return { plain: node ?? null };
  };
  const walked = walk(tree);
  const tokens = values.size ? await store.issue([...values.values()]) : new Map<string, string>();
  const join = (list: Piece[]) =>
    list
      .map((piece) => {
        if (typeof piece === "string") return piece;
        const issued = tokens.get(piece.hmac);
        if (!issued) throw new Error("a value has no token");
        return issued;
      })
      .join("");
  const build = (node: Node): unknown => {
    if ("pieces" in node) return join(node.pieces);
    if ("list" in node) return node.list.map(build);
    if ("entries" in node) return Object.fromEntries(node.entries.map(([k, v]) => [join(k.pieces), build(v)]));
    return node.plain;
  };
  return build(walked);
}

function each(node: unknown, change: (value: string) => string): unknown {
  if (typeof node === "string") return change(node);
  if (Array.isArray(node)) return node.map((item) => each(item, change));
  if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, each(v, change)]));
  return node;
}

/** Whether a value put into `written` in place of its token would still be readable after masking for `subject`. */
function shows(written: string, values: Map<string, string>, subjects: readonly Subject[]): boolean {
  // Everything recognisable of a value: its words of 3 letters or more and its digits; all of it when it has neither.
  const traces = findTokens(written).flatMap((found) => {
    const value = fold(readable(values.get(found) as string)).toLowerCase();
    const digits = digitsOf(value);
    const parts = [...(value.match(/\p{L}{3,}/gu) ?? []).map(escaped), ...(digits.length >= 5 ? [[...digits].join("[^\\p{L}\\d]{0,3}")] : [])];
    return parts.length ? parts : [escaped(value)];
  });
  const count = (plain: string, trace: string) => fold(plain).toLowerCase().match(new RegExp(trace, "gu"))?.length ?? 0;
  const visible = (written: string) =>
    split(readable(written), subjects)
      .map((piece) => (typeof piece === "string" ? piece : "\0"))
      .join("");
  const before = visible(written.replace(token(), "\0"));
  const after = visible(written.replace(token(), (t) => values.get(t) as string));
  // Words the author wrote themselves are there before and after; only a value that was put in adds to them.
  return traces.some((trace) => count(after, trace) > count(before, trace));
}

/**
 * Text an AI client wrote with tokens, to be kept as a text about `subject`, with the values put back. `foreign_token`:
 * a value that masking for these subjects would not hide again, such as another person's name. Kept there, it would come
 * back to the client in the clear. `unknown_token`: the person was erased; a proposal that says so has expired.
 * Store the text with its tokens and call this for the preview and again when it is applied: the person may have changed.
 */
export async function unmaskFor<T>(tree: T, subject: Subject | readonly Subject[], store: PiiStore): Promise<{ ok: true; value: T } | { ok: false; error: "unknown_token" | "foreign_token" }> {
  const found = new Set<string>();
  each(tree, (value) => {
    for (const t of findTokens(value)) found.add(t);
    return value;
  });
  if (!found.size) return { ok: true, value: tree };
  const values = await store.reveal([...found]);
  if ([...found].some((t) => !values.has(t))) return { ok: false, error: "unknown_token" };
  let foreign = false;
  const value = each(tree, (written) => {
    foreign ||= shows(written, values, listOf(subject));
    return written.replace(token(), (t) => values.get(t) as string);
  }) as T;
  return foreign ? { ok: false, error: "foreign_token" } : { ok: true, value };
}

/** Tool arguments with their tokens turned back into values, for the server only: never return the result to the client. */
export async function unmask<T>(tree: T, store: PiiStore): Promise<{ ok: true; value: T } | { ok: false; error: "unknown_token" }> {
  const found = new Set<string>();
  each(tree, (value) => {
    for (const t of findTokens(value)) found.add(t);
    return value;
  });
  if (!found.size) return { ok: true, value: tree };
  const values = await store.reveal([...found]);
  if ([...found].some((t) => !values.has(t))) return { ok: false, error: "unknown_token" };
  return { ok: true, value: each(tree, (value) => value.replace(token(), (t) => values.get(t) as string)) as T };
}

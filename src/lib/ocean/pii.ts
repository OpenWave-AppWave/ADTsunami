import { createHmac, randomBytes } from "node:crypto";
import { cut } from "./contract";
import { normalized } from "./normalized";

// People's data for AI clients: every name, email, phone, address, PESEL and IBAN becomes a token like [OSOBA_7F3K2Q].
// The same value always gets the same token; only the server and a signed-in member can turn it back.

export const KINDS = ["OSOBA", "FIRMA", "EMAIL", "TELEFON", "ADRES", "PESEL", "IBAN", "ID"] as const;
export type Kind = (typeof KINDS)[number];

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** Matches every token in a text; a new pattern each time, because it is global. */
export const token = () => new RegExp(`\\[(?:${KINDS.join("|")})_[${ALPHABET}]{6}\\]`, "g");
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
  /** Which of these tokens stand for something of one of these records (`pii_token_ref`). Asked before any proposal. */
  linked: (tokens: string[], subjects: string[]) => Promise<Set<string>>;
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
  normalized(value)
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

/** How much of a match of `IBAN` is the longest valid number, 0 for none: read once, a text full of beginnings is a stranger's. */
function ibanIn(match: string) {
  const valueAt = (i: number) => {
    const code = match.charCodeAt(i);
    return code <= 57 ? code - 48 : (code | 32) - 87;
  };
  // The first four characters count last, as six digits.
  const start = valueAt(0) * 10_000 + valueAt(1) * 100 + valueAt(2) * 10 + valueAt(3);
  let rest = 0;
  let length = 4;
  let found = 0;
  for (let i = 4; i < match.length; i += 1) {
    if (match[i] === " " || match[i] === "-") continue;
    const value = valueAt(i);
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
    length += 1;
    if (length >= 15 && (rest * 1_000_000 + start) % 97 === 1) found = i + 1;
  }
  return found;
}

/** `of`: the subject it was recognised by; undefined for a pattern, which may be anyone's. */
type Hit = { start: number; end: number; kind: Kind; value: string; of?: string; /** Several people it may mean. */ any?: string[] };

// Whatever follows the @: mistyped addresses ("jan@wp,pl", "jan@ gmail.com"), ones cut off by a limit
// and "jan (at) wp.pl" count too.
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}(?:@|\s@(?=[\p{L}\p{N}-]{1,63}\.\p{L})|\s?[([{]\s?(?:at|ma[łl]pa)\s?[)\]}]\s?)(?:[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){0,8})?/giu;
const IBAN = /(?<![A-Z0-9])[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}/gi;
// A Polish account number without its country code.
const NRB = /(?<!\d)\d{2}(?:[ -]?\d{4}){6}(?!\d)/g;
const PESEL = /(?<!\d)\d{6}[ -]?\d{5}(?!\d)/g;
// A street with a number, and a postal code with its town. A street name has up to 4 words ("ul. gen. Józefa Bema 5").
const STREET = /(?<!\p{L})(?:(?:ul|al|os|pl)\.|ul(?!\p{L})|ulic\p{L}{1,2}|alej\p{L}{1,2}|osiedl\p{L}{1,2}|plac(?:u|em)?(?!\p{L}))\s{0,2}(?:[\p{L}\d][\p{L}\d.'-]{0,40}\s{1,2}){1,4}?\d{1,4}\s?[a-z]?(?![\p{L}\d])(?:\s?(?:\/|m\.?|lok\.?)\s?\d{1,4}[a-z]?(?![\p{L}\d]))?/giu;
// A code with a town. Written small, a town looks like the rest of "30-100 osób": there only whole words that follow a
// range of numbers are left out, so that Sztum and Złotów, or "sztum", are still towns.
const POSTAL = /(?<![\d-])\d{2}-\d{3}\s{1,2}\p{Lu}\p{L}{1,40}/gu;
const COUNTED =
  "os[oó]b(?:y|om|ami|ach)?|os|pracownik(?:[oó]w|om|ami)|klient(?:[oó]w|om|ami)|ludzi|z[lł]|z[lł]otych|pln|eur|euro|usd|tys|tysi[eę]cy|mln|szt|sztuk|dni|dniach|tygodni|miesi[eę]cy|lat|godz|godzin|min|minut|metr[oó]w|km|kg|mb|gb|proc|procent|razy|lead[oó]w|leads|kampanii|reklam|kontakt[oó]w|rozm[oó]w|spotka[nń]|maili|u[zż]ytkownik[oó]w|zam[oó]wie[nń]|people|persons|employees|clients|customers|days|weeks|months|years|hours|minutes|units|users|orders";
const POSTAL_SMALL = new RegExp(`(?<![\\d-])\\d{2}-\\d{3}\\s{1,2}(?!(?:${COUNTED})(?!\\p{L}))\\p{Ll}\\p{L}{1,40}`, "gu");
// A profile is a person, also when its name is only a piece of theirs.
const PROFILE = /(?<![\p{L}\p{N}@-])(?:https?:\/\/)?(?:[a-z]{1,3}\.)?(?:linkedin\.com\/(?:in|pub)|(?:facebook|fb|instagram|twitter|x|tiktok)\.com)\/[^\s<>"'()\[\]]{1,200}/giu;
const DASH = "\\u2010-\\u2015-";
const GAP = `(?: ?[./${DASH}]? ?)`;
// With a country code any grouping; without one only Polish shapes (9 digits), so ids, dates and amounts stay. A
// separator between digits means a longer number (an amount, a date), unless a whole phone stands on its other side.
const PHONES = [
  new RegExp(`(?:(?<!\\p{N})\\+|(?<![\\p{L}\\p{N}])00)\\d{1,3}(?:[ ()./${DASH}]{0,2}\\d){6,12}(?!\\d)`, "gu"),
  new RegExp(
    `(?:(?<=(?<!\\d)\\d{9}[.,:${DASH}])|(?<![\\p{L}\\p{N}_+]|\\d[.,:${DASH}])|(?<=(?<!\\p{L})(?:[Tt]el|TEL|[Kk]om|KOM|[Nn]r|NR)\\.?))(?:48${GAP})?` +
      `(?:\\(?\\d{3}\\)?${GAP}\\d{3}${GAP}\\d{3}|\\(?\\d{2}\\)?${GAP}\\d{3}${GAP}\\d{2}${GAP}\\d{2}|\\d{3}${GAP}\\d{2}${GAP}\\d{2}${GAP}\\d{2}|\\d{2}${GAP}\\d{2}${GAP}\\d{2}${GAP}\\d{3})(?![\\p{L}\\p{N}_]|[.,:${DASH}]\\d(?!\\d{8}(?!\\d)))`,
    "gu",
  ),
  // Written right after a word ("Telefon600100200"), without a separator in it: a Polish number, not any nine digits.
  /(?<=\p{L})(?:48)?[4-8]\d{8}(?![\p{L}\p{N}_])/gu,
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
    const end = ibanIn(m[0]);
    if (end) add("IBAN", m.index, m[0].slice(0, end));
  }
  for (const m of source.matchAll(NRB)) if (iban(`PL${digitsOf(m[0])}`)) add("IBAN", m.index, m[0]);
  for (const m of source.matchAll(PESEL)) if (pesel(digitsOf(m[0]))) add("PESEL", m.index, m[0]);
  for (const pattern of [STREET, POSTAL, POSTAL_SMALL]) for (const m of source.matchAll(pattern)) add("ADRES", m.index, m[0]);
  for (const m of source.matchAll(PROFILE)) add("ID", m.index, m[0].replace(/[.,;:!?]+$/, ""));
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
  // Lew → Lw(a), Gwiazda → Gwieździ(e).
  [/ew$/, "w"],
  [/iazda$/, "iezdzi"],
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

/** What finds the places of one value in a text. */
type Places = (text: Folded) => Iterable<{ start: number; end: number }>;
/** The same, for a pattern of the text as it is. */
const matching = (pattern: RegExp): Places => ({ text }) => places(text, pattern);
const places = (source: string, pattern: RegExp) => [...source.matchAll(pattern)].map((m) => ({ start: m.index, end: m.index + m[0].length }));

/**
 * Whole words of a folded text. Mostly plain a-z; a letter of another alphabet beside the word then only hides more.
 * Never `\p{L}`: with it each new pattern takes milliseconds to compile, and every person has their own, with a name a
 * stranger may have written. In `words` everything past ASCII is a letter or a digit, so a plain range says the same.
 */
function wholeWords(words: string, body: (letter: string) => string): Places {
  const plain = /^[\x00-\x7f]*$/.test(words);
  const letter = plain ? "a-z" : "a-z\\u0080-\\uffff";
  const pattern = new RegExp(`(?<![${letter}0-9])(?:${body(`[${letter}]`)})(?![${letter}0-9])`, plain ? "gi" : "g");
  return (text) => places(plain ? text.text : text.words, pattern);
}

/** What every case form of a part of a name starts with. */
function stemsOf(part: string): string[] {
  // The Cyrillic ones as `fold` leaves them ("й" is "и").
  const stems = new Set([part.replace(/[aeiouyаеиоуыэюяь]$/, "")]);
  for (const [from, to] of SHIFTS) if (from.test(part)) stems.add(part.replace(from, to));
  return [...stems];
}

/** A pattern for one part of a name in any case form; masking a word too many is fine, a name too few is not. */
function inflected(part: string, letter: string): string {
  // A short stem takes only real endings, or "Jan" would swallow "January".
  // They are Polish: in another alphabet it takes any two letters ("Иван", "Ивану"; "Анна", "Анной").
  const ending = part.length > 4 ? `${letter}{0,4}` : /[^\x00-\x7f]/.test(part) ? `${letter}{0,2}` : "(?:a|e|i|o|u|y|ia|iu|em|ie|iem|iowi|om|ow|owi|owie|ami|ach|ego|emu|im|ym|ych|ymi|ej)?";
  return `(?:${stemsOf(part).map((stem) => stem + ending).join("|")})`;
}

/** A person's data to look for. `might` is a cheap test that is true wherever `pattern` could match, made only then. */
type Look = { might: (text: Folded) => boolean; pattern: () => Places };
/**
 * A text without diacritics (`fold` keeps every position), its small letters, its digits, its letters and digits.
 * `words`: small letters at the same positions, with a space for everything past ASCII that is no letter or digit.
 * `pairs`: where its words of two letters stand, found once however many people have such a name.
 */
type Folded = { text: string; lower: string; digits: string; bare: string; words: string; pairs: () => Map<string, number[]> };
const foldedOf = (source: string): Folded => {
  const text = fold(source);
  const lower = text.toLowerCase();
  // A few capitals have small letters of another length: those stay as they are.
  const small = lower.length === text.length ? lower : text.replace(/[^\x00-\x7f]|[A-Z]/gu, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c));
  const words = small.replace(/[^\p{L}\p{N}\x00-\x7f]/gu, (c) => " ".repeat(c.length));
  let found: Map<string, number[]> | undefined;
  const pairs = () => {
    if (found) return found;
    found = new Map();
    for (const { 0: pair, index } of words.matchAll(/(?<![a-z0-9\u0080-\uffff])[a-z\u0080-\uffff]{2}(?![a-z0-9\u0080-\uffff])/g)) {
      const at = found.get(pair);
      if (at) at.push(index);
      else found.set(pair, [index]);
    }
    return found;
  };
  return { text, lower, digits: digitsOf(lower), bare: lower.replace(/[^\p{L}\p{N}]/gu, ""), words, pairs };
};

function nameMatcher(name: string): Look | null {
  const parts = fold(normalized(name))
    .toLowerCase()
    .split(/[^\p{L}\p{M}']+/u)
    .filter((part) => part.length >= 3 && /^\p{L}+$/u.test(part.replaceAll("'", "")));
  if (!parts.length) return null;
  const stems = [...new Set(parts.flatMap(stemsOf))];
  return {
    might: ({ lower }) => stems.some((stem) => lower.includes(stem)),
    pattern: () => {
      const words = wholeWords(parts.join(""), (letter) => [...new Set(parts)].map((part) => inflected(part, letter)).join("|"));
      // Neighbouring parts, up to four, are one mention: "Janem Kowalskim" is one token, not two.
      return (text) => {
        const mentions: { start: number; end: number; parts: number }[] = [];
        for (const { start, end } of words(text)) {
          const last = mentions.at(-1);
          if (last && last.parts < 4 && /^[ .-]{1,3}$/.test(text.text.slice(last.end, start))) Object.assign(last, { end, parts: last.parts + 1 });
          else mentions.push({ start, end, parts: 1 });
        }
        return mentions.map(({ start, end }) => ({ start, end }));
      };
    },
  };
}

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const IN_WORD = /[\p{L}\p{N}._-]/u;

/** Places the matcher cannot see: a long name inside a nickname or a web address, and names of two letters ("Li"). */
function hiddenNames(name: string): (folded: Folded) => { start: number; end: number }[] {
  const parts = [...new Set(fold(readable(name)).split(/[^\p{L}]+/u))];
  const short = parts.filter((part) => part.length === 2);
  const long = parts.filter((part) => part.length >= 5).map((part) => part.toLowerCase());
  return ({ text, lower, pairs }) => {
    const found: { start: number; end: number }[] = [];
    for (const part of short) {
      // Written with a capital, or it is a word like any other ("li").
      for (const at of pairs().get(part.toLowerCase()) ?? []) if (text[at] === part[0].toUpperCase()) found.push({ start: at, end: at + 2 });
    }
    for (const part of long) {
      if (!lower.includes(part)) continue;
      let done = 0;
      for (const m of text.matchAll(new RegExp(part, "gi"))) {
        // Inside a word already taken: looking again from every repetition would take forever on a hostile text.
        if (m.index < done) continue;
        let start = m.index;
        let end = m.index + m[0].length;
        while (start > 0 && IN_WORD.test(text[start - 1])) start -= 1;
        while (end < text.length && IN_WORD.test(text[end])) end += 1;
        // A full stop after the word ends the sentence, not the word.
        while (/[._-]/.test(text[end - 1])) end -= 1;
        found.push({ start, end });
        done = end;
      }
    }
    return found;
  };
}

/** The streets of an address with their numbers, also inflected and without the rest: "Lipowa 7" as in "na Lipowej 7". */
function streetMatchers(address: string): Look[] {
  const written = fold(readable(address)).toLowerCase();
  const look = (words: string[], pattern: () => Places): Look => ({ might: ({ lower }) => words.some((part) => lower.includes(part)), pattern });
  // Every word with a number after it, "Gdańsk 80-180, Lipowa 7" has two. "Jana Pawła II 12": a short word may stand between.
  const named = [...written.matchAll(/(?<!\p{L})(\p{L}{3,60})(?:\s{1,3}\p{L}{1,3})?\s{1,3}(\d{1,4})(?!\d)/gu)].slice(0, 4).map(([, street, number]) =>
    look(stemsOf(street), () => wholeWords(street, (letter) => `${inflected(street, letter)}(?:\\s{1,3}${letter}{1,3})?\\s{1,3}${number}(?:\\s?[a-z])?(?:\\s?/\\s?\\d{1,4})?`)),
  );
  // "12 Oak Street, London": the number first. A short word needs the next one: "12 St John's Road".
  const [, before, word, next] = /(?<![\p{L}\d])(\d{1,4})[a-z]?\s{1,3}(\p{L}{2,60})(?:\s{1,3}(\p{L}{2,60}))?/u.exec(written) ?? [];
  if (!word || (word.length < 3 && !next)) return named;
  const rest = next ? `\\s{1,3}${next}` : "";
  return [...named, look([word], () => wholeWords(`${word}${next ?? ""}`, () => `${before}[a-z]?\\s{1,3}${word}${word.length < 3 ? rest : rest && `(?:${rest})?`}`))];
}

// Between the digits of a number. Not `\p{L}`: on a text with Polish letters such a pattern takes most of a second to
// compile, for every new number. The texts it runs on are folded, so a-z is enough.
const APART = "[^a-z\\d]{0,3}";

type Finder = (text: Folded) => Hit[];
/** What finds one person's data in a text. */
function finderOf(subject: Subject): Finder {
  const all: { look: Look; kind: Kind; value: string; made?: Places }[] = [];
  const literal = (kind: Kind, value: string | null | undefined) => {
    const plain = value ? fold(readable(value.trim())) : "";
    if (value && plain) all.push({ look: { might: ({ lower }) => lower.includes(plain.toLowerCase()), pattern: () => matching(new RegExp(escaped(plain), "gi")) }, kind, value: value.trim() });
  };
  const { name, phone, address } = subject;
  const matcher = name ? nameMatcher(name) : null;
  if (matcher && name) all.push({ look: matcher, kind: "OSOBA", value: name });
  // A name too short or too odd for the matcher ("Li", "X Æ") is still replaced where it stands as written.
  else literal("OSOBA", name);
  literal("EMAIL", subject.email);
  // Their phone in any grouping, with or without the country code; a foreign one also with a 0 in its place.
  const digits = phone ? normalised("TELEFON", phone) : "";
  if (phone && /^\d{6}/.test(digits)) {
    const last = digits.slice(-9);
    all.push({ look: { might: (text) => text.digits.includes(last), pattern: () => matching(new RegExp(`(?<!\\d)(?:(?:\\+|00)?\\d{1,3}${APART})?0?${[...last].join(APART)}(?!\\d)`, "gi")) }, kind: "TELEFON", value: phone });
  } else literal("TELEFON", phone);
  literal("ADRES", address);
  if (address) for (const look of streetMatchers(address)) all.push({ look, kind: "ADRES", value: address });
  for (const id of subject.ids ?? []) {
    const characters = [...fold(readable(id)).toLowerCase()].filter((c) => /[\p{L}\p{N}]/u.test(c));
    // "nie" to "Do you have an ID?" is no number.
    if (characters.length < 5 || !/\d/.test(id)) continue;
    const bare = characters.join("");
    all.push({ look: { might: (text) => text.bare.includes(bare), pattern: () => wholeWords(bare, () => characters.join("[ .,/-]{0,2}")) }, kind: "ID", value: id });
  }
  if (subject.company && !isLegalEntity(subject.company)) literal("FIRMA", subject.company);
  const hidden = name ? hiddenNames(name) : null;
  return (text) => {
    const hits: Hit[] = name && hidden ? hidden(text).map((place) => ({ ...place, kind: "OSOBA", value: name })) : [];
    for (const one of all) {
      if (!one.look.might(text)) continue;
      one.made ??= one.look.pattern();
      for (const place of one.made(text)) hits.push({ ...place, kind: one.kind, value: one.value });
    }
    return hits;
  };
}

/** Each person's finder, made once however many texts are about them. */
function finders(): (subject: Subject) => Finder {
  const made = new Map<string, Finder>();
  return (subject) => {
    const key = JSON.stringify(subject);
    const finder = made.get(key) ?? finderOf(subject);
    made.set(key, finder);
    return finder;
  };
}

// ---- Replacing

/** The number in an answer that says more ("600 100 200, po 17"): the token stands for it alone, whoever wrote it first. */
function numberIn(kind: Kind, value: string) {
  const number = kind === "TELEFON" && /\p{L}/u.test(value) ? /\+?\d[\d ()./-]{4,30}\d/.exec(value)?.[0] : null;
  return number && digitsOf(number).length >= 6 ? number : value;
}

function normalised(kind: Kind, value: string) {
  if (kind === "TELEFON") {
    const digits = digitsOf(numberIn(kind, value)).replace(/^00/, "");
    // "nie podaję" is no number: two people who wrote something else must not share a token.
    if (digits.length >= 6) return digits.length === 11 && digits.startsWith("48") ? digits.slice(2) : digits;
  }
  if (kind === "PESEL") return digitsOf(value);
  if (kind === "IBAN") return value.replace(/[ -]/g, "").toUpperCase().replace(/^(?=\d{26}$)/, "PL");
  return normalized(value).trim().replace(/\s+/g, " ").toLowerCase();
}

/** The lookup key of a value: apps use it to delete a person's tokens too. */
export const piiHmac = (hmacKey: Buffer, kind: Kind, value: string) => createHmac("sha256", hmacKey).update(`${kind}\0${normalised(kind, value)}`).digest("hex");

// How many people a contact found in a text is linked to: a text about hundreds would otherwise make a link for each.
const MAX_OWNERS = 30;

/** A text cut into what may be shown and what must be hidden, up to `max` characters. */
function split(source: string, subjects: readonly Subject[], finder: (subject: Subject) => Finder, max = Infinity): (string | Hit)[] {
  // The longest hit wins: "Anna Kowalska" is one person even beside another Anna.
  const folded = foldedOf(source);
  const hits = [...patterns(source), ...subjects.flatMap((subject) => finder(subject)(folded).map((hit) => ({ ...hit, of: subject.id })))].sort((a, b) => a.start - b.start || b.end - a.end);
  const names = new Map<string, string>();
  const nameOf = (value: string) => names.get(value) ?? names.set(value, normalised("OSOBA", value)).get(value);
  const out: (string | Hit)[] = [];
  let at = 0;
  for (let i = 0; i < hits.length; ) {
    const hit = hits[i];
    if (hit.start >= max) break;
    // Hits on the same place stand together.
    const first = i;
    while (i < hits.length && hits[i].start === hit.start && hits[i].end === hit.end) i += 1;
    if (hit.end <= at) continue;
    // An overlap keeps the earlier hit and still hides the rest of the later one.
    if (hit.start > at) out.push(source.slice(at, hit.start));
    if (hit.start >= at) {
      // "Anna" beside two Annas is neither of them for sure: it gets a token of its own.
      const people = hit.kind === "OSOBA" ? hits.slice(first, i).filter((h) => h.kind === "OSOBA") : [];
      const shared = people.some((h) => nameOf(h.value) !== nameOf(hit.value));
      out.push(shared ? { ...hit, value: source.slice(hit.start, hit.end), any: [...new Set(people.flatMap((h) => h.of ?? []))].slice(0, MAX_OWNERS) } : hit);
    }
    at = hit.end;
  }
  return at < Math.min(source.length, max) ? [...out, cut(source.slice(at), max - at)] : out;
}

type Piece = string | PiiValue;
type Deps = { store: PiiStore; hmacKey: Buffer };

/** One answer holds more personal values than any real one: a text made to keep the server busy. */
export class TooManyValues extends Error {}
const MAX_VALUES = 2_000;

/**
 * A copy of `tree` that may be shown to an AI client, with one call to the store. Strings nobody marked, and object keys,
 * are searched for contact data as well: a forgotten field must not give a person away. Throws `TooManyValues`.
 */
export async function mask(tree: unknown, { store, hmacKey }: Deps): Promise<unknown> {
  const values = new Map<string, PiiValue>();
  const finder = finders();
  const hmacs = new Map<string, string>();
  const valueOf = (kind: Kind, value: string, subject: string | null): PiiValue => {
    const known = `${kind}\0${value}`;
    const hmac = hmacs.get(known) ?? piiHmac(hmacKey, kind, value);
    hmacs.set(known, hmac);
    if (hmacs.size > MAX_VALUES) throw new TooManyValues("too many values");
    const seen = values.get(`${hmac}:${subject}`);
    const entry = seen ?? { kind, value: numberIn(kind, value), hmac, subject };
    values.set(`${hmac}:${subject}`, entry);
    return entry;
  };
  // The whole text is searched and only then cut to `max`: cut first, half an email or phone would match nothing.
  const pieces = (raw: string, subjects: Subjects, max: number): Piece[] => {
    const people = listOf(subjects);
    return split(readable(raw).replace(LOOKALIKE, "("), people, finder, max).map((piece) => {
      if (typeof piece === "string") return piece;
      // Contact data nobody is known for is linked to the first of them: erasing any of these deletes its token.
      const owners = piece.any ?? (piece.of !== undefined ? [piece.of] : people.length ? people.slice(0, MAX_OWNERS).map((p) => p.id) : [null]);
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
function shows(written: string, values: Map<string, string>, subjects: readonly Subject[], finder: (subject: Subject) => Finder): boolean {
  // Everything recognisable of a value: its words of 3 letters or more and its digits; all of it when it has neither.
  const traces = findTokens(written).flatMap((found) => {
    const value = fold(readable(values.get(found) as string)).toLowerCase();
    const digits = digitsOf(value);
    const parts = [...(value.match(/\p{L}{3,}/gu) ?? []).map(escaped), ...(digits.length >= 5 ? [[...digits].join(APART)] : [])];
    return parts.length ? parts : [escaped(value)];
  });
  const count = (plain: string, trace: string) => fold(plain).toLowerCase().match(new RegExp(trace, "gu"))?.length ?? 0;
  const visible = (written: string) =>
    split(readable(written), subjects, finder)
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
  const finder = finders();
  const value = each(tree, (written) => {
    foreign ||= shows(written, values, listOf(subject), finder);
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

// Feature 036: phones, PESEL numbers, emails and a lead's own street said aloud, written the way the library's patterns know
// before `text()` looks for them (SR-002). So a lead's number gets the token it always has. Pure.
//
// Hiding a word too many is better than one too few, but prices, hours, sizes and lists of figures must stay.
// Not caught: a stranger's number with words between its pieces, one with a digit wrong or left out, a foreign one in words.

type Word = { text: string; key: string; start: number; end: number };

/** Small, without diacritics: notes are often typed without them. */
const plain = (word: string) => (/[^\x00-\x7f]/.test(word) ? word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ł", "l") : word.toLowerCase());
const wordsOf = (source: string): Word[] => [...source.matchAll(/[\p{L}\p{M}\p{N}_]+/gu)].map((m) => ({ text: m[0], key: plain(m[0]), start: m.index, end: m.index + m[0].length }));

/** Between two texts read as one: the turns of a call, the lines of a list. No text holds the sign. */
const BORDER = "\n\ue000\n";
// Nobody sees them, and between two digits they would keep a number from being found; what joins an emoji stays at one.
const HIDDEN = /(?![\n\t\r\u200d\ufe0f])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\ue000]/gu;
const LOOSE_JOINERS = /(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f\u20e3])\u200d|(?<!\p{Extended_Pictographic})\ufe0f(?!\u20e3)/gu;

type Edit = { start: number; end: number; written: string };
/** Borders inside what is replaced stay behind it: a number begun in one text ends in it. */
function applied(source: string, edits: Edit[]): string {
  if (!edits.length) return source;
  let out = "";
  let at = 0;
  for (const { start, end, written } of edits) {
    out += source.slice(at, start) + written + BORDER.repeat(source.slice(start, end).split(BORDER).length - 1);
    at = end;
  }
  return out + source.slice(at);
}

// ---- What we know of the people a text is about

/** Values to look for also where a stranger's would not be recognised. */
export type Known = { phones: string[]; emails: string[]; streets: { stem: string; longest: number; number: string }[] };
const NOBODY: Known = { phones: [], emails: [], streets: [] };

export function knownOf(people: readonly { phone?: string | null; email?: string | null; address?: string | null }[]): Known {
  const some = (values: (string | null | undefined)[]) => [...new Set(values.filter((v) => v !== null && v !== undefined))];
  return {
    phones: some(people.map((p) => p.phone?.replace(/\D/g, "").slice(-9))).filter((digits) => digits.length >= 7),
    emails: some(people.map((p) => p.email?.trim().toLowerCase())),
    streets: some(people.map((p) => p.address)).flatMap((address) =>
      [...address.matchAll(/(?<!\p{L})(\p{L}{3,60})(?:\s{1,3}\p{L}{1,3})?\s{1,3}(\d{1,4})(?!\d)/gu)].slice(0, 4).map(([, street, number]) => {
        const stem = plain(street).replace(/[aeiouy]$/, "");
        return { stem, longest: stem.length + 4, number };
      }),
    ),
  };
}

// ---- Numbers

/** Every form a number is read out in, small and without diacritics. */
const VALUES = new Map(
  Object.entries({
    0: "zero zera oh", 1: "jeden jedna jedno one", 2: "dwa dwie two", 3: "trzy three", 4: "cztery four", 5: "piec five", 6: "szesc six", 7: "siedem seven", 8: "osiem eight", 9: "dziewiec nine",
    10: "dziesiec ten", 11: "jedenascie eleven", 12: "dwanascie twelve", 13: "trzynascie thirteen", 14: "czternascie fourteen", 15: "pietnascie fifteen", 16: "szesnascie sixteen", 17: "siedemnascie seventeen", 18: "osiemnascie eighteen", 19: "dziewietnascie nineteen",
    20: "dwadziescia twenty", 30: "trzydziesci thirty", 40: "czterdziesci forty fourty", 50: "piecdziesiat fifty", 60: "szescdziesiat sixty", 70: "siedemdziesiat seventy", 80: "osiemdziesiat eighty", 90: "dziewiecdziesiat ninety",
    100: "sto", 200: "dwiescie", 300: "trzysta", 400: "czterysta", 500: "piecset", 600: "szescset", 700: "siedemset", 800: "osiemset", 900: "dziewiecset",
  }).flatMap(([value, words]) => words.split(" ").map((word): [string, number] => [word, Number(value)])),
);
const REPEATED: Record<string, number> = { double: 2, triple: 3 };
const HUNDRED = "hundred";
const isNumber = ({ key }: Word) => VALUES.has(key) || Object.hasOwn(REPEATED, key) || key === HUNDRED;
const FILLER = /^(?:y+|e{2,}|h?m{2,}|mhm|uh|um|er|erm)$/;
/** Between the pieces of a number we know: anybody's own number may be read out like this. */
const LINK = /^(?:i|a|oraz|potem|dalej|no|and|then|next)$/;
/** A number beside one of these is an amount, a size or a date. */
const COUNTED =
  /^(?:tys|tysi(?:ac|ace|ecy)\p{L}*|mln|milion\p{L}*|miliard\p{L}*|zl|zlot\p{L}*|pln|eur|euro|usd|dolar\p{L}*|funt\p{L}*|grosz\p{L}*|procent\p{L}*|metr\p{L}*|m2|km|kg|sztuk\p{L}*|szt|osob\p{L}*|os|klient\p{L}*|lead\p{L}*|dni|lat|godzin\p{L}*|minut\p{L}*|thousands?|millions?|billions?|dollars?|pounds?|euros|percent|met(?:er|re)s?|units?|feet|foot|square|may|people|persons?|clients?|customers?|days?|years?|hours?|minutes?|stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|wrzesnia|pazdziernika|listopada|grudnia|january|february|april|june|july|august|september|october|november|december)$/u;
/** What makes thousands and millions of the number before it, and goes on in the one behind. */
const LARGE = /^(?:tys|tysi(?:ac|ace|ecy)\p{L}*|mln|milion\p{L}*|miliard\p{L}*|thousands?|millions?|billions?)$/u;
/** A row of digits after one of these is a phone, or the PESEL it says. */
const NAMED = /^(?:pesel|tel|telefon\p{L}{0,3}|numer\p{L}{0,3}|nr|komork\p{L}{1,3}|kom|zadzwon|zadzwonic|dzwon|dzwonic|phone|number|call|mobile|cell)$/u;
const TO_NAME = /^(?:to|jest|pod|na|do|mnie|tel|is|me|at|on|us)$/;
/** A list of numbers after one of these is one of amounts. */
const PRICED = /^(?:cen\p{L}{0,3}|budzet\p{L}*|koszt\p{L}*|stawk\p{L}*|kwot\p{L}*|wydatk\p{L}*|rozmiar\p{L}*|prices?|budgets?|costs?|spend|sizes?|cpl|cpc|cpm)$/u;

/** `said`: a word, not digits. `after`: what stands before it in the text, as far as the last piece. */
type Part = { digits: string | null; word: Word; said: boolean; after: string };
/** Digits meant together, with the first and last part they come from. */
type Group = { digits: string; from: number; to: number };
const isStop = (after: string) => /[^\s-]/.test(after);

/** What people mean: "sześćset dwa" is 602, "sześć zero dwa" too. `apart`: numbers on both sides of a comma are never one. */
function groupsOf(parts: Part[], apart: boolean): Group[] {
  const groups: Group[] = [];
  // What the last number may still take: after a hundred anything smaller, after 20 to 90 one digit.
  let open = 0;
  let last = 0;
  const add = (value: number, i: number, room: number) => {
    last = value;
    open = room;
    groups.push({ digits: String(value), from: i, to: i });
  };
  for (let i = 0; i < parts.length; i += 1) {
    const { word, digits, after } = parts[i];
    const group = groups.at(-1);
    if (digits !== null) {
      open = 0;
      groups.push({ digits, from: i, to: i });
      continue;
    }
    if (apart && isStop(after)) open = 0;
    if (word.key === HUNDRED) {
      // Only after a digit of its own ("six hundred two").
      const own = group && !open && /^[1-9]$/.test(group.digits) ? Number(group.digits) : 0;
      if (own) groups.pop();
      add((own || 1) * 100, i, 100);
      if (own && group) groups[groups.length - 1].from = group.from;
      continue;
    }
    const again = Object.hasOwn(REPEATED, word.key) ? REPEATED[word.key] : 0;
    if (again) {
      open = 0;
      const next = VALUES.get(parts[i + 1]?.word.key ?? "");
      if (next === undefined || next > 9) continue;
      groups.push({ digits: String(next).repeat(again), from: i, to: i + 1 });
      i += 1;
      continue;
    }
    const value = VALUES.get(word.key) ?? 0;
    if (group && value > 0 && value < open) {
      last += value;
      open = value >= 20 ? 10 : 0;
      group.digits = String(last);
      group.to = i;
    } else add(value, i, value < 20 ? 0 : value >= 100 ? 100 : 10);
  }
  return groups;
}

const WEIGHTS = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
/** Also a birth date that can be: one number in ten has a right check digit. */
const isPesel = (d: string) =>
  d.length === 11 && (10 - (WEIGHTS.reduce((sum, weight, i) => sum + weight * Number(d[i]), 0) % 10)) % 10 === Number(d[10]) && Number(d.slice(2, 4)) % 20 >= 1 && Number(d.slice(2, 4)) % 20 <= 12 && Number(d.slice(4, 6)) >= 1 && Number(d.slice(4, 6)) <= 31;
const spaced = (digits: string) => digits.replace(/(\d{3})(?=\d)/g, "$1 ");
const MOBILE = /^(?:45|50|51|53|57|60|66|69|7[2389]|88)/;

const formatted = (digits: string, phone: string) => `${digits.length === 9 ? "" : "+48 "}${spaced(phone)}`;
const phoneIn = (digits: string) => (digits.length === 9 ? digits : /^(?:00)?48(\d{9})$/.exec(digits)?.[1]);

/** "500, 600, 700" and "9 000, 12 000": round amounts that only rise, or only fall. */
function isPriceList(groups: Group[], parts: Part[]): boolean {
  const chunks: string[] = [];
  for (const g of groups) if (!chunks.length || isStop(parts[g.from].after)) chunks.push(g.digits);
    else chunks[chunks.length - 1] += g.digits;
  const round = (c: string) => (c.length === 2 || c.length === 3 ? c.endsWith("0") : c.endsWith("000"));
  return chunks.length > 1 && chunks.every(round) && [1, -1].some((way) => chunks.every((c, i) => i === 0 || (Number(c) - Number(chunks[i - 1])) * way > 0));
}

/** A phone or a PESEL as people write it, when some of it was said in words; null for anything else. */
function asWritten(parts: Part[], apart: boolean, named: boolean): string | null {
  const groups = groupsOf(parts, apart);
  const digits = groups.map((g) => g.digits).join("");
  if (isPesel(digits)) return digits;
  const phone = phoneIn(digits);
  // A year, or thousands: no phone is read out in fours.
  if (!phone || groups.some((g) => ![1, 2, 3, 6, 9, 11].includes(g.digits.length))) return null;
  return !named && isPriceList(groups, parts) ? null : formatted(digits, phone);
}

/** How a phone is written in pieces. Any other row of digits is more likely a list of results. */
const SHAPE = /^(?:333|2322|3222|1{9})$/;
/**
 * The same of a whole row of digits alone. In speech a comma is only a pause; in a written text it makes a list, unless the
 * row is `named` a phone.
 */
function asDigits(parts: Part[], named: boolean, speech: boolean): string | null {
  const groups = groupsOf(parts, true);
  const digits = groups.map((g) => g.digits).join("");
  const listed = !speech && parts.slice(1).some((p) => /[^\s\u2010-\u2015-]/.test(p.after));
  // One list of eleven digits in a hundred has a right check digit.
  if (isPesel(digits)) return named || !listed ? digits : null;
  const phone = phoneIn(digits);
  if (!phone) return null;
  let before = digits.length - 9;
  const shape = groups.flatMap((g) => {
    const own = g.digits.length - before;
    before = Math.max(0, -own);
    return own > 0 ? [own] : [];
  });
  if (named ? !SHAPE.test(shape.join("")) && !MOBILE.test(phone) : !SHAPE.test(shape.join("")) || listed || isPriceList(groups, parts)) return null;
  return formatted(digits, phone);
}

type Found = { from: number; to: number; written: string };
/** A row may go on in the next text only when at least two pieces of it stand in the first: "trzysta" and "pięćset" are two offers. */
function goesOn(run: Part[], from: number, to: number, named: boolean): boolean {
  let next = from + 1;
  while (next <= to && !run[next].after.includes("\ue000")) next += 1;
  return next > to || named || groupsOf(run.slice(from, next), true).length > 1;
}
// No number we look for has more than 13 digits, so a longer row need not be read as one.
const MOST = 13;

/** The parts of a run that are a phone or a PESEL. `named`: a word for a phone stands before it. */
function numbersIn(run: Part[], named: boolean, speech: boolean): Found[] {
  if (!run.some((p) => p.said)) {
    const row = (from: number, to: number): Found[] => {
      const written = to - from < MOST && goesOn(run, from, to, named && from === 0) && asDigits(run.slice(from, to + 1), named && from === 0, speech);
      return written ? [{ from, to, written }] : [];
    };
    const whole = row(0, run.length - 1);
    if (whole.length) return whole;
    // Named, it may have other numbers behind it.
    if (named) for (let to = 0; to < Math.min(run.length, MOST); to += 1) {
      const first = row(0, to);
      if (first.length) return first;
    }
    const texts = run.flatMap((p, i) => (i === 0 || p.after.includes("\ue000") ? [i] : []));
    return texts.length > 1 ? texts.flatMap((from, i) => row(from, (texts[i + 1] ?? run.length) - 1)) : [];
  }
  const read = (from: number, to: number) => {
    const known = named && from === 0;
    const some = run.slice(from, to + 1);
    // Digits alone are no piece of a longer row.
    if (!some.some((p) => p.said) || !goesOn(run, from, to, known)) return null;
    return asWritten(some, true, known) ?? asWritten(some, false, known);
  };
  const whole = run.length <= MOST && read(0, run.length - 1);
  if (whole) return [{ from: 0, to: run.length - 1, written: whole }];
  // What stands between two of its stops ("…, dwa razy").
  const starts = run.flatMap((part, i) => (i === 0 || isStop(part.after) ? [i] : []));
  const found: Found[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    for (let j = i + 1; j <= Math.min(starts.length, i + MOST); j += 1) {
      const to = (starts[j] ?? run.length) - 1;
      if (to - starts[i] >= MOST) break;
      const written = read(starts[i], to);
      if (!written) continue;
      found.push({ from: starts[i], to, written });
      i = j - 1;
      break;
    }
  }
  return found;
}

/** A known phone wherever its digits stand together in a run, whatever is around it. */
function knownIn(run: Part[], phones: string[]): Found[] {
  // Digits as they stand mean one thing.
  for (const apart of run.some((p) => p.said) ? [true, false] : [true]) {
    const groups = groupsOf(run, apart);
    const digits = groups.map((g) => g.digits).join("");
    if (!phones.some((phone) => digits.includes(phone))) continue;
    const owner = groups.flatMap((g) => Array.from(g.digits, () => g));
    const found = phones.flatMap((phone) => {
      const places: Found[] = [];
      for (let at = digits.indexOf(phone); at >= 0; at = digits.indexOf(phone, at + phone.length)) places.push({ from: owner[at].from, to: owner[at + phone.length - 1].to, written: spaced(phone) });
      return places;
    });
    return found.sort((a, b) => a.from - b.from).filter((f, i, all) => i === 0 || f.from > all[i - 1].to);
  }
  return [];
}

/** Digits of an hour, a date, an amount: "10.30", "1,50", "2026-12-30". A longer row with one sign between is a number read out. */
function figuresIn(source: string): Set<number> {
  const starts = new Set<number>();
  for (const m of source.matchAll(/(?<!\d)\d+(?:[.,:/]\d+)+|(?<!\d|\d-)(?:\d{4}-\d{2}-\d{2}|\d{1,2}-\d{1,2}-\d{4})(?!-?\d)/g)) {
    const signs = new Set(m[0].match(/[.,:/]/g));
    const pieces = m[0].split(/[.,:/]/).length;
    if (signs.size === 1 && ((signs.has(",") && pieces >= 3) || (signs.has(".") && pieces >= 4))) continue;
    for (const piece of m[0].matchAll(/\d+/g)) starts.add(m.index + piece.index);
  }
  return starts;
}

/** What may stand between two pieces of one number. */
const JOINS = /^[\s,.;…\u2010-\u2015\ue000-]{1,12}$/;

/** Rows of numbers with nothing but signs and fillers between; `links`: small words too. */
function runsOf(source: string, words: Word[], figures: Set<number>, links: boolean): { first: number; last: number; run: Part[] }[] {
  const runs: { first: number; last: number; run: Part[] }[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const run: Part[] = [];
    let after = "";
    let last = i;
    let j = i;
    for (; j < words.length; j += 1) {
      const word = words[j];
      const gap = j === i ? "" : source.slice(words[j - 1].end, word.start);
      if (j > i && !JOINS.test(gap)) break;
      after += gap;
      if (run.length && j - last <= 3 && (FILLER.test(word.key) || (word.key === "and" && words[j - 1].key === HUNDRED))) continue;
      // "o" is zero in English and a word in Polish: only between two digits.
      const zero = word.key === "o" && run.length > 0 && Number(VALUES.get(words[j - 1].key)) < 10 && Number(VALUES.get(words[j + 1]?.key)) < 100;
      const said = zero || isNumber(word);
      const digits = zero ? "0" : /^\d{1,11}$/.test(word.text) && !figures.has(word.start) ? word.text : null;
      if (!said && digits === null) {
        if (!links || !run.length || j - last > 3 || !LINK.test(word.key)) break;
        after += ",";
        continue;
      }
      run.push({ digits, word, said, after });
      last = j;
      after = "";
    }
    if (!run.length) continue;
    runs.push({ first: i, last, run });
    // What was read past the last number holds none, but the next run may begin right behind.
    i = last;
  }
  return runs;
}

const edited = (run: Part[], found: Found[]): Edit[] => found.map(({ from, to, written }) => ({ start: run[from].word.start, end: run[to].word.end, written }));

function numbers(source: string, known: Known, speech: boolean): string {
  let text = source;
  if (known.phones.length) {
    const words = wordsOf(text);
    text = applied(text, runsOf(text, words, figuresIn(text), true).flatMap(({ run }) => edited(run, knownIn(run, known.phones))));
  }
  const words = wordsOf(text);
  const edits = runsOf(text, words, figuresIn(text), false).flatMap(({ first, last, run }) => {
    const gap = (i: number) => text.slice(words[i]?.end ?? 0, words[i + 1]?.start);
    // "tel. 601", "mój numer to 601", "call me at 601".
    let name = first - 1;
    while (name > first - 3 && name > 0 && TO_NAME.test(words[name].key) && /^[\s:]{1,3}$/.test(gap(name))) name -= 1;
    const named = name >= 0 && NAMED.test(words[name].key) && /^[\s:.,-]{1,4}$/.test(gap(name));
    const found = numbersIn(run, named, speech);
    if (!found.length) return [];
    const [before, after] = [words[first - 1], words[last + 1]];
    const large = Boolean(before && /^[ \u00a0]$/.test(gap(first - 1)) && LARGE.test(before.key));
    const priced = Boolean(before && /^\s?:?\s$/.test(gap(first - 1)) && PRICED.test(before.key));
    const unit = after && /^[ \u00a0]$/.test(gap(last)) ? after.key : "";
    const counted = COUNTED.test(unit) || /^\s?[%€$£]/.test(gap(last));
    return edited(
      run,
      found.filter(({ from, to }) => {
        if (named && from === 0) return true;
        if (large && from === 0) return false;
        const some = run.slice(from, to + 1);
        // Of a list of amounts no part is a phone. One without a stop inside still is, whatever its last number counts.
        if ((counted || priced) && some.slice(1).some((p) => isStop(p.after))) return false;
        return !(counted && to === run.length - 1) || !(LARGE.test(unit) || groupsOf(some, true).every((g) => g.digits.endsWith("0")));
      }),
    );
  });
  return applied(text, edits);
}

// ---- The lead's own street

const NUMBERED = /^(?:numer\p{L}{0,3}|nr|number|no|pod|dom\p{L}{0,2}|drugiego|trzeciego|\p{L}{1,3})$/u;

/** "na Lipowej siedem", "Lipowa numer 7": written as the library looks for it. */
function streets(source: string, known: Known): string {
  if (!known.streets.length) return source;
  const words = wordsOf(source);
  const edits: Edit[] = [];
  const near = (i: number) => i + 1 < words.length && /^[\s,.]{1,3}$/.test(source.slice(words[i].end, words[i + 1].start));
  words.forEach((word, i) => {
    const same = known.streets.filter(({ stem, longest }) => word.key.startsWith(stem) && word.key.length <= longest);
    if (!same.length || !near(i)) return;
    let at = i + 1;
    while (at < i + 4 && !isNumber(words[at]) && !/^\d/.test(words[at].text) && NUMBERED.test(words[at].key) && near(at)) at += 1;
    for (let to = Math.min(at + 2, words.length - 1); to >= at; to -= 1) {
      const said = words.slice(at, to + 1);
      if (!said.every((w) => isNumber(w) || /^\d{1,4}$/.test(w.text))) continue;
      const parts = said.map((w): Part => ({ word: w, said: isNumber(w), digits: isNumber(w) ? null : w.text, after: " " }));
      const digits = groupsOf(parts, false).map((g) => g.digits).join("");
      if (!same.some(({ number }) => number === digits)) continue;
      edits.push({ start: word.end, end: words[to].end, written: ` ${digits}` });
      return;
    }
  });
  return applied(source, edits.filter((e, i) => i === 0 || e.start >= edits[i - 1].end));
}

// ---- Emails

const SIGN = /^(?:malpa|malpka)$/;
const DOTS = /^(?:kropka|kropeczka|dot)$/;
const JOINERS: [RegExp, string][] = [[DOTS, "."], [/^(?:podkreslnik|podkreslenie|podloga|underscore)$/, "_"], [/^(?:myslnik|minus|kreska|dash|hyphen)$/, "-"], [/^plus$/, "+"]];
const joiner = (word: Word | undefined) => (word && JOINERS.find(([pattern]) => pattern.test(word.key))?.[1]) || null;
/** A domain said without its dot: "małpa wp pl". */
const ENDING = /^(?:pl|com|eu|net|org|info|biz|de|uk|io)$/;
/** A bare "at" before one of these is an address also with a written dot; "site at garden.pl" is a place. */
const MAILBOX = /^(?:gmail|googlemail|wp|onet|op|o2|interia|poczta|outlook|hotmail|live|yahoo|icloud|proton|protonmail|gazeta|tlen)$/;
/** What stands before an address and is no part of it. */
const NOT_NAME = /^(?:to|na|i|a|albo|lub|oraz|jest|moj|moja|adres|mail|maila|mailem|email|e|pod|do|o|z|ze|czyli|prosze|pisac|pisz|napisac|napisz|wyslac|wyslij|kontakt|is|the|my|address|at|or|and|write|send|contact|pl|com)$/;
const NEAR = /^[\s,]{1,3}$/;
const MAX_PARTS = 12;

function emails(source: string, known: Known): string {
  // Most texts have none: a second look at every word of a long one is not free.
  if (!/ma[łl]p|(?<![a-z])at(?![a-z])/i.test(source)) return source;
  const words = wordsOf(source);
  const gap = (i: number) => source.slice(words[i].end, words[i + 1]?.start);
  /** Whether the word and the one after it may belong to one address. */
  const near = (i: number) => i >= 0 && i + 1 < words.length && NEAR.test(gap(i));
  const edits: Edit[] = [];
  let taken = -1;
  words.forEach((word, at) => {
    const sign = SIGN.test(word.key);
    if ((!sign && word.key !== "at") || !near(at - 1) || !near(at) || at - 1 <= taken) return;
    // After the sign: words with dots between, said or written.
    let to = at + 1;
    let domain = plain(words[to].text);
    let dots = 0;
    let said = sign || MAILBOX.test(domain);
    while (dots < 5) {
      const spoken = near(to) && DOTS.test(words[to + 1].key) && near(to + 1);
      const ending = !spoken && near(to) && !dots && ENDING.test(words[to + 1].key);
      const step = spoken ? 2 : ending || (to + 1 < words.length && /^[.-]$/.test(gap(to))) ? 1 : 0;
      const dash = !step && near(to) && joiner(words[to + 1]) === "-" && near(to + 1);
      if (!step && !dash) break;
      said ||= spoken || ending;
      const mark = dash || gap(to) === "-" ? "-" : ".";
      if (mark === ".") dots += 1;
      to += dash ? 2 : step;
      domain += mark + plain(words[to].text);
    }
    // "at 12.50" and "at one dot five" end in no letters of a domain.
    if (!dots || !said || !/^\p{L}{2,}$/u.test(words[to].text) || isNumber(words[to])) return;
    // Before it: the same, and a number that ends the name ("jan osiemdziesiąt pięć").
    let from = at;
    let local = "";
    let joined = false;
    for (let taking = true, n = 0; taking && n < MAX_PARTS && from - 1 > taken; n += 1) {
      let first = from - 1;
      while (isNumber(words[first]) && first - 1 > taken && near(first - 1) && isNumber(words[first - 1]) && at - first < MAX_PARTS) first -= 1;
      const number = isNumber(words[first]);
      local = (number ? groupsOf(words.slice(first, from).map((w) => ({ word: w, digits: null, said: true, after: " " })), false).map((g) => g.digits).join("") : plain(words[first].text)) + local;
      from = first;
      if (from - 1 <= taken) break;
      const between = gap(from - 1);
      const mark = near(from - 1) ? joiner(words[from - 1]) : null;
      if (/^[._+-]$/.test(between)) local = between + local;
      else if (mark && from - 2 > taken && near(from - 2)) {
        local = mark + local;
        from -= 1;
      } else taking = (number || /^\d+$/.test(words[from].text)) && near(from - 1) && /^\p{L}+$/u.test(words[from - 1].text) && !NOT_NAME.test(words[from - 1].key);
      joined ||= taking;
    }
    if (!known.emails.includes(`${local}@${domain}`)) {
      // Spelled letter by letter, or a name of two or three words said without a sign between.
      const free = (i: number) => i > taken && near(i) && !isNumber(words[i]) && !joiner(words[i]);
      let start = from;
      if (words[from].key.length === 1) {
        while (free(start - 1) && words[start - 1].key.length === 1 && from - start < 30) start -= 1;
        if (from - start < 2) start = from;
      } else if (sign && !joined) while (from - start < 2 && free(start - 1) && /^\p{L}{2,}$/u.test(words[start - 1].text) && !NOT_NAME.test(words[start - 1].key)) start -= 1;
      local = words.slice(start, from).map((w) => plain(w.text)).join("") + local;
      from = start;
    }
    edits.push({ start: words[from].start, end: words[to].end, written: `${local}@${domain}` });
    taken = to;
  });
  return applied(source, edits);
}

const all = (texts: readonly string[], known: Known, speech: boolean): string[] =>
  texts.length ? streets(numbers(emails(texts.map((text) => text.replace(HIDDEN, "").replace(LOOSE_JOINERS, "")).join(BORDER), known), known, speech), known).split(BORDER) : [];

/** What was said in a call, text after text, with numbers and emails written down; a number begun in one of them ends in it. */
export const writtenAll = (texts: readonly string[], known = NOBODY): string[] => all(texts, known, true);

/** The same of a text somebody typed: there a row of digits with commas is a list of figures. */
export const written = (text: string, known = NOBODY): string => all([text], known, false)[0];

// Feature 036: phones, PESEL numbers and emails said aloud, written as digits and addresses before `text()` looks for them
// (SR-002). So the library's own patterns hide them, and a lead's number gets the token it always has. Pure.
//
// Not caught: a number dictated in pieces with another person's words between, and one read out with a digit wrong or left out.

type Word = { text: string; key: string; start: number; end: number };

/** Small, without diacritics: notes are often typed without them. */
const plain = (word: string) => (/[^\x00-\x7f]/.test(word) ? word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ł", "l") : word.toLowerCase());
const wordsOf = (source: string): Word[] => [...source.matchAll(/[\p{L}\p{M}\p{N}_]+/gu)].map((m) => ({ text: m[0], key: plain(m[0]), start: m.index, end: m.index + m[0].length }));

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
const FILLER = /^(?:y+|e{2,}|h?m{2,}|mhm|uh|um|er|erm)$/;
/** A number beside one of these is an amount or a date. */
const COUNTED =
  /^(?:tys|tysi(?:ac|ace|ecy)\p{L}*|mln|milion\p{L}*|miliard\p{L}*|zl|zlot\p{L}*|pln|eur|euro|usd|dolar\p{L}*|funt\p{L}*|grosz\p{L}*|procent\p{L}*|thousands?|millions?|billions?|dollars?|pounds?|euros|percent|stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|wrzesnia|pazdziernika|listopada|grudnia|january|february|april|june|july|august|september|october|november|december)$/u;

/** `said`: a word, not digits. `after`: what stands before it in the text, as far as the word before. */
type Part = { digits: string | null; word: Word; said: boolean; after: string };

/** The digits people mean: "sześćset dwa" is 602, "sześć zero dwa" too. `apart`: numbers on both sides of a comma are never one. */
function digitsIn(parts: Part[], apart: boolean): string {
  let all = "";
  // What the last number may still take: after a hundred anything smaller, after 20 to 90 one digit.
  let open = 0;
  let last = 0;
  const close = () => {
    if (open) all += last;
    open = 0;
  };
  for (let i = 0; i < parts.length; i += 1) {
    const { word, digits, after } = parts[i];
    if (digits !== null) {
      close();
      all += digits;
      continue;
    }
    if (apart && /[^\s-]/.test(after)) close();
    if (word.key === HUNDRED) {
      // Only after a digit of its own ("six hundred two").
      const hundreds = open ? 0 : Number(all.at(-1) ?? 0);
      if (hundreds) all = all.slice(0, -1);
      last = (hundreds || 1) * 100;
      open = 100;
      continue;
    }
    const again = REPEATED[word.key];
    if (again) {
      close();
      const next = VALUES.get(parts[i + 1]?.word.key ?? "");
      if (next === undefined || next > 9) continue;
      all += String(next).repeat(again);
      i += 1;
      continue;
    }
    const value = VALUES.get(word.key) ?? 0;
    if (value > 0 && value < open) {
      last += value;
      open = value >= 20 ? 10 : 0;
      if (!open) all += last;
      continue;
    }
    close();
    if (value < 20) all += value;
    else {
      last = value;
      open = value >= 100 ? 100 : 10;
    }
  }
  close();
  return all;
}

const WEIGHTS = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
const isPesel = (digits: string) => (10 - (WEIGHTS.reduce((sum, weight, i) => sum + weight * Number(digits[i]), 0) % 10)) % 10 === Number(digits[10]);
/** A phone or a PESEL as people write it, or null for any other number of digits. */
function asWritten(digits: string): string | null {
  const phone = digits.length === 9 ? digits : /^(?:00)?48(\d{9})$/.exec(digits)?.[1];
  if (phone) return `${digits.length === 9 ? "" : "+48 "}${phone.slice(0, 3)} ${phone.slice(3, 6)} ${phone.slice(6)}`;
  return digits.length === 11 && isPesel(digits) ? digits : null;
}
const read = (parts: Part[]) => asWritten(digitsIn(parts, true)) ?? asWritten(digitsIn(parts, false));

/** The parts of a run that are a phone or a PESEL: the whole of it, or what stands between two of its stops ("…, dwa razy"). */
function numbersIn(run: Part[]): { from: Part; to: Part; written: string }[] {
  const starts = run.flatMap((part, i) => (i === 0 || /[^\s-]/.test(part.after) ? [i] : []));
  const whole = run.some((p) => p.said) && read(run);
  if (whole) return [{ from: run[0], to: run[run.length - 1], written: whole }];
  const found: { from: Part; to: Part; written: string }[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    // More than 13 digits is no number we look for, so no more than 13 stops are tried.
    for (let j = i + 1; j <= Math.min(starts.length, i + 13); j += 1) {
      const some = run.slice(starts[i], starts[j] ?? run.length);
      const written = some.some((p) => p.said) && read(some);
      if (!written) continue;
      found.push({ from: some[0], to: some[some.length - 1], written });
      i = j - 1;
      break;
    }
  }
  return found;
}

const isNumber = ({ key }: Word) => VALUES.has(key) || key in REPEATED || key === HUNDRED;
/** What may stand between two pieces of one number. */
const JOINS = /^[\s,.;…–-]{1,6}$/;

function numbers(source: string): string {
  const words = wordsOf(source);
  const edits: { start: number; end: number; written: string }[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const run: Part[] = [];
    let after = "";
    let lastAt = i;
    let j = i;
    for (; j < words.length; j += 1) {
      const word = words[j];
      const gap = j === i ? "" : source.slice(words[j - 1].end, word.start);
      if (j > i && !JOINS.test(gap)) break;
      after += gap;
      if (run.length && (FILLER.test(word.key) || (word.key === "and" && words[j - 1].key === HUNDRED))) continue;
      // "o" is zero in English and a word in Polish: only between two digits.
      const zero = word.key === "o" && run.length > 0 && Number(VALUES.get(words[j - 1].key)) < 10 && Number(VALUES.get(words[j + 1]?.key)) < 100;
      const said = zero || isNumber(word);
      // Digits of an hour, a date or a fraction are no piece of a phone.
      const digits = zero ? "0" : /^\d{1,11}$/.test(word.text) && !/[\d:/][:/.]?$/.test(source.slice(Math.max(0, word.start - 2), word.start)) && !/^[:/]/.test(source.slice(word.end, word.end + 1)) ? word.text : null;
      if (!said && digits === null) break;
      run.push({ digits, word, said, after });
      lastAt = j;
      after = "";
    }
    if (!run.length) continue;
    if (run.some((p) => p.said)) {
      const beside = (word: Word | undefined, gap: string) => word !== undefined && /^[ \u00a0]$/.test(gap) && COUNTED.test(word.key);
      const next = lastAt + 1;
      for (const { from, to, written } of numbersIn(run)) {
        if (from === run[0] && beside(words[i - 1], source.slice(words[i - 1]?.end ?? 0, from.word.start))) continue;
        if (to === run[run.length - 1] && (beside(words[next], source.slice(to.word.end, words[next]?.start)) || /^\s?[%€$£]/.test(source.slice(to.word.end)))) continue;
        edits.push({ start: from.word.start, end: to.word.end, written });
      }
    }
    i = j - 1;
  }
  return applied(source, edits);
}

// ---- Emails

const AT = /^(?:malpa|malpka|at)$/;
const DOTS = /^(?:kropka|kropeczka|dot)$/;
const JOINERS: [RegExp, string][] = [[DOTS, "."], [/^(?:podkreslnik|podkreslenie|podloga|underscore)$/, "_"], [/^(?:myslnik|minus|kreska|dash|hyphen)$/, "-"], [/^plus$/, "+"]];
const joiner = (word: Word | undefined) => (word && JOINERS.find(([pattern]) => pattern.test(word.key))?.[1]) || null;
/** A domain said without its dot: "małpa wp pl". */
const ENDING = /^(?:pl|com|eu|net|org|info|biz|de|uk|io)$/;
const NEAR = /^[\s,]{1,3}$/;
const MAX_PARTS = 12;

function emails(source: string): string {
  // Most texts have none: a second look at every word of a long one is not free.
  if (!/ma[łl]p|(?<![a-z])at(?![a-z])/i.test(source)) return source;
  const words = wordsOf(source);
  const gap = (i: number) => source.slice(words[i].end, words[i + 1]?.start);
  /** Whether the word and the one after it may belong to one address. */
  const near = (i: number) => i >= 0 && i + 1 < words.length && NEAR.test(gap(i));
  const edits: { start: number; end: number; written: string }[] = [];
  let taken = -1;
  words.forEach((word, at) => {
    const sign = !AT.test(word.key) ? false : near(at - 1) && near(at);
    if (!sign || at - 1 <= taken) return;
    // After the sign: words with dots between, said or written.
    let to = at + 1;
    let domain = plain(words[to].text);
    let dots = 0;
    while (dots < 5) {
      const step = near(to) && DOTS.test(words[to + 1].key) && near(to + 1) ? 2 : to + 1 < words.length && /^[.-]$/.test(gap(to)) ? 1 : near(to) && !dots && ENDING.test(words[to + 1].key) ? 1 : 0;
      const dash = !step && near(to) && joiner(words[to + 1]) === "-" && near(to + 1);
      if (!step && !dash) break;
      const mark = dash || gap(to) === "-" ? "-" : ".";
      if (mark === ".") dots += 1;
      to += dash ? 2 : step;
      domain += mark + plain(words[to].text);
    }
    if (!dots) return;
    // Before it: the same, and a number that ends the name ("jan osiemdziesiąt pięć").
    let from = at;
    let local = "";
    for (let taking = true, n = 0; taking && n < MAX_PARTS && from - 1 > taken; n += 1) {
      let first = from - 1;
      while (isNumber(words[first]) && first - 1 > taken && near(first - 1) && isNumber(words[first - 1])) first -= 1;
      const number = isNumber(words[first]);
      local = (number ? digitsIn(words.slice(first, from).map((w) => ({ word: w, digits: null, said: true, after: " " })), false) : plain(words[first].text)) + local;
      from = first;
      if (from - 1 <= taken) break;
      const between = gap(from - 1);
      const mark = near(from - 1) ? joiner(words[from - 1]) : null;
      if (/^[._+-]$/.test(between)) local = between + local;
      else if (mark && from - 2 > taken && near(from - 2)) {
        local = mark + local;
        from -= 1;
      } else taking = (number || /^\d+$/.test(words[from].text)) && near(from - 1) && /^\p{L}+$/u.test(words[from - 1].text);
    }
    edits.push({ start: words[from].start, end: words[to].end, written: `${local}@${domain}` });
    taken = to;
  });
  return applied(source, edits);
}

function applied(source: string, edits: { start: number; end: number; written: string }[]): string {
  let out = "";
  let at = 0;
  for (const { start, end, written } of edits) {
    out += source.slice(at, start) + written;
    at = end;
  }
  return edits.length ? out + source.slice(at) : source;
}

/** The text with what was said aloud written down; null stays null. */
export function written<T extends string | null>(source: T): T {
  return (source === null ? source : numbers(emails(source))) as T;
}

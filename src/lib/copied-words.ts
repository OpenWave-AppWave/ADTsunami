import type { Flag } from "@/lib/ad-generator/enforce";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import { fold } from "@/lib/fold";

// Feature 031, pure: whether a text of ours says what another advertiser's ad says, word for word.

/** This many words in a row, counted without numbers. */
export const COPIED_WORDS = 7;

type Word = { word: string; start: number; end: number };
const wordsIn = (text: string): Word[] =>
  [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].filter(([word]) => !/\p{N}/u.test(word)).map((m) => ({ word: fold(m[0]), start: m.index, end: m.index + m[0].length }));
const runAt = (words: Word[], at: number) => words.slice(at, at + COPIED_WORDS).map((w) => w.word).join(" ");
const runsOf = (texts: string[]) =>
  new Set(texts.flatMap((text) => {
    const words = wordsIn(text);
    return Array.from({ length: Math.max(0, words.length - COPIED_WORDS + 1) }, (_, at) => runAt(words, at));
  }));

/** The first passage of `text` that is in one of `others` and not in our own offer, or null. */
export const copiedPassage = (text: string, others: string[], own: string[]) => passageIn(text, foreignRuns(others, own));

function foreignRuns(others: string[], own: string[]) {
  const ours = runsOf(own);
  return new Set([...runsOf(others)].filter((run) => !ours.has(run)));
}

function passageIn(text: string, foreign: Set<string>): string | null {
  if (!foreign.size) return null;
  const words = wordsIn(text);
  const from = words.findIndex((_, at) => foreign.has(runAt(words, at)));
  if (from < 0) return null;
  let last = from;
  while (foreign.has(runAt(words, last + 1))) last++;
  return text.slice(words[from].start, words[last + COPIED_WORDS - 1].end);
}

/** Every text of a package that repeats the other ad, as marks a member sees beside it. */
export function copiedFlags({ ads, form }: Pick<CopyPackage, "ads" | "form">, others: string[], own: string[]): Flag[] {
  const foreign = foreignRuns(others, own);
  const mark = (ad: number | null, field: string, text: string): Flag[] => {
    const passage = passageIn(text, foreign);
    return passage ? [{ ad, field, message: "copied_words", text: passage.slice(0, 300) }] : [];
  };
  return [
    ...ads.flatMap((ad, i) => [...(["primaryText", "headline", "description", "hook"] as const).flatMap((field) => mark(i, field, ad[field])), ...mark(i, "onImageText", ad.image.onImageText)]),
    ...(form ? [form.intro.headline, form.intro.text, ...form.questions.map((q) => q.text), form.thankYou.headline, form.thankYou.text].flatMap((text) => mark(null, "form", text)).slice(0, 1) : []),
  ];
}

import { createHash } from "node:crypto";
import type { Flag } from "@/lib/ad-generator/enforce";
import { UPLOAD } from "@/lib/ad-generator/constants";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import type { Flow, Picked } from "@/lib/ad-generator/steps";
import { fold } from "@/lib/fold";
import { toStorable } from "@/lib/storable";

// Feature 031, pure (server only: it hashes): whether a text of ours says what another advertiser's ad says, word for word.

/** This many words in a row, counted without numbers. */
export const COPIED_WORDS = 7;

type Word = { word: string; start: number; end: number };
/** The words of a text with where they stand in it: styled letters (𝗯𝗼𝗹𝗱, ﬁ) as plain ones, without characters nobody sees. */
function wordsIn(text: string): Word[] {
  let plain = "";
  /** For each unit of `plain`, where the character it comes from begins and ends. */
  const from: [number, number][] = [];
  let at = 0;
  for (const char of text) {
    const shown = /[\p{Cf}\p{Variation_Selector}]/u.test(char) ? "" : char.normalize("NFKC");
    for (let i = 0; i < shown.length; i++) from.push([at, at + char.length]);
    plain += shown;
    at += char.length;
  }
  return [...plain.matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
    .filter(([word]) => !/\p{N}/u.test(word))
    .map((m) => ({ word: fold(m[0]), start: from[m.index][0], end: from[m.index + m[0].length - 1][1] }));
}
const runAt = (words: Word[], at: number) => createHash("sha256").update(words.slice(at, at + COPIED_WORDS).map((w) => w.word).join(" ")).digest("base64url").slice(0, 12);
/**
 * Every 7 words in a row of some texts, as hashes: enough to find them again without keeping the texts. No secret, though:
 * who has the hashes and knows one passage can guess on from there, word by word. They are kept with the ads
 * (`ad_brief.foreign_runs`), so any change of `fold`, `wordsIn`, `COPIED_WORDS` or `runAt` makes the kept ones match nothing,
 * without an error: ads begun before it would get no marks any more.
 */
export const runsOf = (texts: string[]) =>
  new Set(texts.flatMap((text) => {
    const words = wordsIn(text);
    return Array.from({ length: Math.max(0, words.length - COPIED_WORDS + 1) }, (_, at) => runAt(words, at));
  }));

/** The first passage of `text` that is in one of `others` and not in our own offer, or null. */
export const copiedPassage = (text: string, others: string[], own: string[]) => passagesIn(text, foreignTo(own, runsOf(others)))[0] ?? null;

function foreignTo(own: string[], runs: Iterable<string>) {
  const ours = runsOf(own);
  return new Set([...runs].filter((run) => !ours.has(run)));
}

/** Every passage of a text that is theirs, each up to the next word of ours. */
function passagesIn(text: string, foreign: Set<string>): string[] {
  if (!foreign.size) return [];
  const words = wordsIn(text);
  const found: { from: number; to: number }[] = [];
  for (let at = 0; at + COPIED_WORDS <= words.length; at++) {
    if (!foreign.has(runAt(words, at))) continue;
    const last = found.at(-1);
    if (last && at <= last.to + 1) last.to = at + COPIED_WORDS - 1;
    else found.push({ from: at, to: at + COPIED_WORDS - 1 });
  }
  return found.map(({ from, to }) => text.slice(words[from].start, words[to].end));
}

/** Every text of a package that repeats the other ad (`runs`: its `runsOf`), as marks a member sees beside it. */
export function copiedFlags({ ads, form }: Pick<CopyPackage, "ads" | "form">, runs: Iterable<string>, own: string[]): Flag[] {
  const foreign = foreignTo(own, runs);
  const mark = (ad: number | null, field: string, text: string) =>
    passagesIn(text, foreign).map((passage): Flag => ({ ad, field, message: "copied_words", text: toStorable(passage, passage.length) }));
  return [
    ...ads.flatMap((ad, i) => [...(["primaryText", "headline", "description", "hook"] as const).flatMap((field) => mark(i, field, ad[field])), ...mark(i, "onImageText", ad.image.onImageText)]),
    ...(form ? [form.intro.headline, form.intro.text, ...form.questions.flatMap((q) => [q.text, ...q.options]), form.thankYou.headline, form.thankYou.text].flatMap((text) => mark(null, "form", text)) : []),
  ];
}

/** How many words the marks (`copied_words`) cover: one long passage is worse than two short ones. */
export const copiedWords = (flags: Flag[]) => flags.reduce((sum, { text }) => sum + wordsIn(text ?? "").length, 0);

type Kept = {
  flow: Pick<Flow, "goal" | "pick" | "imageId" | "place">;
  versions: { id: string; flags: Flag[]; pkg: Pick<CopyPackage, "form"> }[];
  images: (Picked & { id: string; format: string })[];
};
export type CopiedPlace = { where: "passage" | "picture" | "form"; passage: string };

/**
 * What of an ad as it stands would show people words of the ad its idea comes from: in the picked text, on its picture
 * (a photo of ours, or the cover of a video, carries no words of the AI) and in the new form, as far as its questions were taken.
 */
export function copiedPlaces({ flow: { goal, pick, imageId, place }, versions, images }: Kept): CopiedPlace[] {
  const picked = versions.find((v) => v.id === pick?.versionId);
  if (!pick || !picked) return [];
  const image = images.find((i) => i.id === imageId);
  // A generated picture shows the words of the version it was made for.
  const drawn = !imageId ? pick : image && image.format !== UPLOAD ? image : null;
  const marks = (from: Flag[] | undefined, keep: (flag: Flag) => boolean) => (from ?? []).flatMap((flag) => (flag.message === "copied_words" && flag.text && keep(flag) ? [flag.text] : []));
  const form = goal === "leads" && place?.form?.kind !== "existing" ? picked.pkg.form : null;
  const chosen = place?.form?.kind === "new" ? place.form.questions : null;
  const asked = form ? [form.intro.headline, form.intro.text, form.thankYou.headline, form.thankYou.text, ...form.questions.filter((_, i) => !chosen || chosen.includes(i)).flatMap((q) => [q.text, ...q.options])] : [];
  const found: Record<CopiedPlace["where"], string[]> = {
    passage: marks(picked.flags, (flag) => flag.ad === pick.adIndex && ["primaryText", "headline", "description"].includes(flag.field)),
    picture: marks(versions.find((v) => v.id === drawn?.versionId)?.flags, (flag) => flag.ad === drawn?.adIndex && flag.field === "onImageText"),
    form: marks(picked.flags, (flag) => flag.field === "form" && asked.some((text) => text.includes(flag.text ?? ""))),
  };
  return (["passage", "picture", "form"] as const).flatMap((where) => [...new Set(found[where])].map((passage) => ({ where, passage })));
}

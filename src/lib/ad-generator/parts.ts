import type { Goal } from "@/lib/ad-goals";
import { toStorable } from "@/lib/storable";
import { enforceLimits } from "./enforce";
import type { AiField, OneAdFields } from "./one-ad-view";
import { adSchema, type CopyPackage, type Cta } from "./schema";
import { type Detail, DETAILS } from "./steps";

// Feature 029, pure: what can be shown of an answer of the AI while it is still being written.

type Ad = CopyPackage["ads"][number];
/** One text as far as it is written; a finished one is whole, validated and within Meta's limits (`ad`), and only that can be picked. */
export type TextPart = { text: { primaryText: string; headline: string; description: string; cta: Cta | null }; ad: Ad | null };
/** What a run has written so far: its texts, or the detail it is at (finished ones are in the brief already). */
export type WritingParts = { ads?: TextPart[]; now?: { key: Detail; text: string }; order?: OneAdOrder };
/**
 * What one press on the one-ad screen asked for (feature 035), paid under the run's id and `pictureTask` of it: the fields
 * to fill, as they stood at the press (one that reads otherwise when the texts are there stays), and whether a picture is
 * still to be ordered then.
 */
export type OneAdOrder = { into: Partial<Pick<OneAdFields, AiField>>; picture: boolean };
/** The picture's own id at Runware and in the ledger, made from its run's: another try of the same press finds it. */
export const pictureTask = (run: string) => `${run.slice(0, -1)}${(parseInt(run.slice(-1), 16) ^ 1).toString(16)}`;

const TRIES = 6;

/** The JSON object at the start of an unfinished answer, as far as it goes; `whole` once its last bracket is there. Null while there is none. */
export function partialJson(answer: string): { value: Record<string, unknown>; whole: boolean } | null {
  const from = answer.indexOf("{");
  if (from < 0) return null;
  const text = answer.slice(from);
  let closers = "";
  let quoted = false;
  let escaped = false;
  // The last structural character: a string after ":" is a value, one after "{" or "," in an object is a key.
  let last = "";
  // Where the longest start ends that is an object once its brackets, open there, are closed.
  let safe = { end: 1, closers: "}" };
  const isKey = () => closers[0] === "}" && last !== ":";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') {
        quoted = false;
        if (!isKey()) safe = { end: i + 1, closers };
      }
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === "{" || c === "[") {
      closers = (c === "{" ? "}" : "]") + closers;
      safe = { end: i + 1, closers };
      last = c;
    } else if (c === "}" || c === "]") {
      closers = closers.slice(1);
      safe = { end: i + 1, closers };
      last = c;
      if (!closers) break;
    } else if (c === ",") {
      safe = { end: i, closers };
      last = c;
    } else if (c === ":") last = c;
  }
  const read = (json: string) => {
    try {
      const value: unknown = JSON.parse(json);
      return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  // A value that is still being written ends where the answer does, less a half-written escape (at most `\u123`).
  for (let less = 0; quoted && !isKey() && less < TRIES; less++) {
    const value = read(`${text.slice(0, text.length - less)}"${closers}`);
    if (value) return { value, whole: false };
  }
  const value = read(text.slice(0, safe.end) + safe.closers);
  return value && { value, whole: !closers };
}

const shown = (value: unknown, max: number) => (typeof value === "string" ? toStorable(value, max) : "");

/** The texts in an unfinished answer. One is finished once something follows it and it passes the check of a whole set. */
export function textParts(answer: string, goal: Goal): TextPart[] {
  const read = partialJson(answer);
  const ads = read?.value.ads;
  if (!read || !Array.isArray(ads)) return [];
  // The form comes after the texts.
  const closed = read.whole || "form" in read.value;
  return ads.slice(0, 5).map((value: unknown, i): TextPart => {
    const parsed = closed || i < ads.length - 1 ? adSchema.safeParse(value) : null;
    const ad = parsed?.success ? enforceLimits({ analysis: null, hooks: [], ads: [parsed.data], form: null }, goal).pkg.ads[0] : null;
    if (ad) return { text: { primaryText: ad.primaryText, headline: ad.headline, description: ad.description, cta: ad.cta }, ad };
    const { primaryText, headline, description } = (value ?? {}) as Record<string, unknown>;
    return { text: { primaryText: shown(primaryText, 3000), headline: shown(headline, 120), description: shown(description, 120), cta: null }, ad: null };
  });
}

/** The details in an unfinished answer: the finished ones, and the one being written. */
export function detailParts(answer: string): { finished: Partial<Record<Detail, string>>; now?: { key: Detail; text: string } } {
  const read = partialJson(answer);
  if (!read) return { finished: {} };
  const keys = Object.keys(read.value);
  const known = (key: string): key is Detail => (DETAILS as readonly string[]).includes(key);
  const at = read.whole ? undefined : keys.at(-1);
  const finished = Object.fromEntries(keys.filter((key) => key !== at && known(key)).map((key) => [key, shown(read.value[key], 2000).trim()]));
  return { finished, ...(at && known(at) && { now: { key: at, text: shown(read.value[at], 200) } }) };
}

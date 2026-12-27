import { z } from "zod";
import type { AdObject } from "@/db/schema";
import type { ChatAction } from "./view";

// Feature 033, pure: what of the AI's answer is for the member, and which of its suggestions are for objects it was shown.

/** The objects the AI was shown, by the short names it knows them by: it can name no other. */
export type Refs = ReadonlyMap<string, { type: AdObject; id: string }>;
const MAX_SUGGESTIONS = 3;

// The same set as `HIDDEN` in `src/lib/ocean/mcp.ts`; what joins an emoji stays, but only at one.
const HIDDEN = /(?![\n\t\r\u200d\ufe0f])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const LOOSE_JOINERS = /(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f\u20e3])\u200d|(?<!\p{Extended_Pictographic})\ufe0f(?!\u20e3)/gu;
/** Text as a reader sees it: without characters nobody can see, marks that turn its direction, and heaps of accents. */
export const visible = (text: string) => text.replace(HIDDEN, "").replace(LOOSE_JOINERS, "").replace(/(\p{M}{4})\p{M}+/gu, "$1");

/** What the line of suggestions begins with in a conversation. An ad's text that has such a line cannot know its code. */
export const markerOf = (chatId: string) => `ACTIONS-${chatId.slice(0, 6)}`;

// Models like to dress a line up: `**ACTIONS-k3f9:**`. All limits are fixed, so that no text can keep the reader busy.
const DRESS = "[ \\t*_`>#-]{0,8}";
const lineOf = (marker: string) => new RegExp(`(?:^|\\n)${DRESS}${marker}${DRESS}:`);
/** An unfinished last line that may still become it. */
const begunOf = (marker: string) => new RegExp(`(?:^|\\n)${DRESS}${[...marker].reduceRight((rest, letter) => `(?:${letter}${rest})?`, DRESS)}$`);
const FENCE = /(?:^|\n)[ \t]{0,8}```\w{0,12}\s*$/;

/** The answer without its last line `<marker>: […]`, not even a part of it. `whole`: nothing more comes. */
export function shownAnswer(text: string, marker: string, whole: boolean): string {
  const line = lineOf(marker).exec(text) ?? (whole ? null : begunOf(marker).exec(text));
  return visible(line ? text.slice(0, line.index).replace(FENCE, "") : text).trimEnd();
}

const wish = z.object({ ref: z.string(), action: z.enum(["pause", "budget"]) });

/** At most three suggestions, of objects it was shown; none when the line is broken. */
export function suggestedIn(text: string, marker: string, refs: Refs): ChatAction[] {
  const line = lineOf(marker).exec(text);
  if (!line) return [];
  let wishes: unknown;
  try {
    wishes = JSON.parse(text.slice(line.index + line[0].length).replace(/^[\s*`]{1,8}|[\s*`]{1,8}$/g, ""));
  } catch {
    return [];
  }
  const found = new Map<string, ChatAction>();
  for (const item of Array.isArray(wishes) ? wishes : []) {
    const { data } = wish.safeParse(item);
    const object = data && refs.get(data.ref);
    // An ad holds no budget.
    if (object && !(data.action === "budget" && object.type === "ad")) found.set(`${data.ref} ${data.action}`, { action: data.action, type: object.type, id: object.id });
  }
  return [...found.values()].slice(0, MAX_SUGGESTIONS);
}

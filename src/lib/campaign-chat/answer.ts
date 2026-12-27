import { z } from "zod";
import type { AdObject } from "@/db/schema";
import type { ChatAction } from "./view";

// Feature 033, pure: what of the AI's answer is for the member, and which of its suggestions are for objects it was shown.

/** The objects the AI was shown, by the short names it knows them by: it can name no other. */
export type Refs = ReadonlyMap<string, { type: AdObject; id: string }>;
const MAX_SUGGESTIONS = 3;

// Models like to dress a line up: `**ACTIONS:**`. All limits are fixed, so that no text can keep the reader busy.
const DRESS = "[ \\t*_`>#-]{0,8}";
const LINE = new RegExp(`(?:^|\\n)${DRESS}ACTIONS${DRESS}:`);
/** An unfinished last line that may still become it. */
const BEGUN = new RegExp(`(?:^|\\n)${DRESS}(?:A(?:C(?:T(?:I(?:O(?:N(?:S${DRESS})?)?)?)?)?)?)?$`);
const FENCE = /(?:^|\n)[ \t]{0,8}```\w{0,12}\s*$/;

/** The answer without its last line `ACTIONS: […]`, not even a part of it. `whole`: nothing more comes. */
export function shownAnswer(text: string, whole: boolean): string {
  const line = LINE.exec(text) ?? (whole ? null : BEGUN.exec(text));
  return (line ? text.slice(0, line.index).replace(FENCE, "") : text).trimEnd();
}

const wish = z.object({ ref: z.string(), action: z.enum(["pause", "budget"]) });

/** At most three suggestions, of objects it was shown; none when the line is broken. */
export function suggestedIn(text: string, refs: Refs): ChatAction[] {
  const line = LINE.exec(text);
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

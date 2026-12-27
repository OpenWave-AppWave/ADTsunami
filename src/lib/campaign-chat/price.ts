import type { Usage } from "@/lib/runware";
import type { ChatModel } from "./view";

/** USD per million tokens, from the price lists of Runware's pages (runware.ai/docs/models/anthropic-claude-…, read 2026-12-27). */
const PRICES: Record<ChatModel, Usage> = {
  "anthropic:claude@opus-5.6": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  "anthropic:claude@opus-5.5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  "anthropic:claude@sonnet-5.5": { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 },
};
/** The longest answer, with what the model thinks before it. */
export const MAX_ANSWER_TOKENS = 8000;
/** The most one picture takes: Claude makes a larger one smaller (platform.claude.com, "Vision"). */
const PICTURE_TOKENS = 4784;

/** What a call cost by what it used. */
export function costOf(model: ChatModel, used: Usage): number {
  const price = PRICES[model];
  return (used.input * price.input + used.cacheWrite * price.cacheWrite + used.cacheRead * price.cacheRead + used.output * price.output) / 1e6;
}

/** The most a call can cost: two characters a token (figures and Polish words are cut finer than English), all of it written to the cache, and the longest answer. */
export const ceilingOf = (model: ChatModel, characters: number, pictures: number) =>
  costOf(model, { input: 0, cacheWrite: Math.ceil(characters / 2) + pictures * PICTURE_TOKENS, cacheRead: 0, output: MAX_ANSWER_TOKENS });

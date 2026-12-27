// Feature 033: what the page and the server both know of a chat about a campaign. Nothing from the server is imported here.

/** Runware's names of the models a question can go to; the first is the default. */
export const CHAT_MODELS = ["anthropic:claude@opus-5.6", "anthropic:claude@opus-5.5", "anthropic:claude@sonnet-5.5"] as const;
export type ChatModel = (typeof CHAT_MODELS)[number];
export const CHAT_DAYS = [7, 30, 90] as const;
export const DEFAULT_DAYS = 30;
export const MAX_QUESTION = 2000;
/** The code in `Turn.error` of an answer that is `done` but was cut at its length limit: shown as it is, with a note. */
export const ANSWER_CUT = "answer_cut";

export type ChatPeriod = { days: (typeof CHAT_DAYS)[number] } | { since: string; until: string };
/** An advice as it is kept: an object the server matched itself. */
export type ChatAction = { action: "pause" | "budget"; type: "campaign" | "adset" | "ad"; id: string };
/** An advice with a button. Sent only while it still makes sense and the member may change the account; the name is ours, never the answer's. */
export type Suggestion = ChatAction & {
  name: string;
  status: "active" | "paused" | null;
  budget: { field: "daily_budget" | "lifetime_budget"; units: string } | null;
};
export type Turn = {
  id: string;
  question: string;
  /** Personal data was taken out of the question. */
  hidden: boolean;
  state: "waiting" | "writing" | "done" | "failed" | "cancelled";
  answer: string;
  suggestions: Suggestion[];
  model: ChatModel;
  error: string | null;
  period: { since: string; until: string };
  /** When the figures were read from Meta last. */
  dataAt: string | null;
  /** Null while nobody knows yet. */
  costUsd: number | null;
  /** False: "about", because the provider did not say what was used. */
  costKnown: boolean;
  by: string | null;
  at: string;
};
export type Conversation = { id: string; title: string; by: string | null; at: string; costUsd: number; turns: number };
export type ChatView = {
  /** A Runware key is there. */
  ready: boolean;
  canChange: boolean;
  currency: string;
  conversations: Conversation[];
  /** Of the conversation asked for; none without one. */
  turns: Turn[];
};

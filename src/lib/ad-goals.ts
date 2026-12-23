import type { Cta } from "@/lib/ad-generator/schema";

// Feature 022, slice E, pure and client-safe: what a new ad is for, and which campaigns are for the same.

export const GOALS = ["leads", "traffic", "sales", "messages"] as const;
export type Goal = (typeof GOALS)[number];

/** Meta's campaign objectives of each goal; a new campaign gets the first one. */
export const OBJECTIVES: Record<Goal, readonly [string, ...string[]]> = {
  leads: ["OUTCOME_LEADS", "LEAD_GENERATION"],
  traffic: ["OUTCOME_TRAFFIC"],
  sales: ["OUTCOME_SALES"],
  messages: ["OUTCOME_ENGAGEMENT"],
};

/** Whether a campaign is known to be for something else than leads: then leads and their cost say nothing about it. */
export const otherGoal = (objective: string | null | undefined): boolean => Boolean(objective) && !OBJECTIVES.leads.includes(String(objective).toUpperCase());

/** The buttons an ad of each goal may carry, the default one first; a chat has one of its own, named by its app. */
export const GOAL_CTAS: Record<Goal, readonly [Cta, ...Cta[]]> = {
  leads: ["apply_now", "book_now", "download", "get_offer", "get_quote", "learn_more", "see_details", "sign_up", "subscribe"],
  traffic: ["learn_more", "shop_now", "get_offer", "book_now", "sign_up", "get_quote", "apply_now", "download", "subscribe", "contact_us", "order_now"],
  sales: ["shop_now", "order_now", "get_offer", "learn_more", "book_now", "sign_up", "subscribe"],
  messages: ["send_message"],
};

/** The button itself when the goal takes it, else the goal's default. */
export const fittingCta = (goal: Goal, cta: Cta): Cta => (GOAL_CTAS[goal].includes(cta) ? cta : GOAL_CTAS[goal][0]);

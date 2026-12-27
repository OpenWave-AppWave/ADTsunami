"use server";

import { getLocale } from "next-intl/server";
import { z } from "zod";
import { askCampaign, chatQuestion, removeChat, stopAnswer } from "@/lib/campaign-chat/chat";
import type { ChatModel, ChatPeriod } from "@/lib/campaign-chat/view";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { type Result, stillSignedIn } from "@/lib/team";

// The chat about a campaign (feature 033). These only write a row and queue it: the worker asks the AI.

const invalid = { ok: false, error: "invalid" } as const;
const id = z.uuid();

/** Asks once per `question.id`, which the browser made: sent again, it answers the same and starts nothing. */
export async function askCampaignAction(campaignId: string, question: { id: string; chatId: string; question: string; model: ChatModel; period: ChatPeriod }): Promise<Result> {
  const { user, session } = await requireMember();
  const parsed = z.object({ campaignId: z.string(), question: chatQuestion }).safeParse({ campaignId, question });
  if (!parsed.success) return invalid;
  return withoutQueryValues(askCampaign(parsed.data.campaignId, parsed.data.question, { id: user.id, locale: (await getLocale()) === "pl" ? "pl" : "en" }, (tx) => stillSignedIn(tx, user.id, session.id)));
}

export async function stopAnswerAction(turnId: string): Promise<Result> {
  await requireMember();
  const parsed = id.safeParse(turnId);
  return parsed.success ? withoutQueryValues(stopAnswer(parsed.data)) : invalid;
}

/** Removes a conversation for the whole team; the panel asks first. */
export async function removeChatAction(chatId: string): Promise<Result> {
  await requireMember();
  const parsed = id.safeParse(chatId);
  return parsed.success ? withoutQueryValues(removeChat(parsed.data)) : invalid;
}

import { and, desc, eq, sql } from "drizzle-orm";
import { campaign, campaignChatTurn } from "@/db/schema";
import type { Tx } from "@/lib/team";

/** `at`: exactly as Postgres keeps it, for the next page. */
export type FinishedPosition = { at: string; id: string };

/**
 * Finished questions with their answers, newest first, of one campaign or of all, for the team's own assistants (feature
 * 036). Without who asked. Their texts hold no lead's data known when they were stored (`hide.ts`).
 */
export const finishedQuestions = (tx: Tx, campaignId: string | undefined, after: FinishedPosition | null, limit: number) =>
  tx
    .select({
      id: campaignChatTurn.id,
      at: sql<string>`${campaignChatTurn.createdAt}::text`,
      askedAt: campaignChatTurn.createdAt,
      campaign: { id: campaign.id, name: campaign.name },
      since: campaignChatTurn.since,
      until: campaignChatTurn.until,
      question: campaignChatTurn.question,
      answer: campaignChatTurn.answer,
      error: campaignChatTurn.error,
    })
    .from(campaignChatTurn)
    .innerJoin(campaign, eq(campaign.id, campaignChatTurn.campaignId))
    .where(and(eq(campaignChatTurn.state, "done"), campaignId ? eq(campaignChatTurn.campaignId, campaignId) : undefined, after ? sql`(${campaignChatTurn.createdAt}, ${campaignChatTurn.id}) < (${after.at}::timestamp, ${after.id}::uuid)` : undefined))
    .orderBy(desc(campaignChatTurn.createdAt), desc(campaignChatTurn.id))
    .limit(limit);

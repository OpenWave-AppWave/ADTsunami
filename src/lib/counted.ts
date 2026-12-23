import { sql } from "drizzle-orm";
import { OBJECTIVES } from "@/lib/ad-goals";

/**
 * Whether a lead (`lead l`) counts: a member may take a troll or a test out of the statistics (`setCounted`). Every query
 * that counts leads for a figure, a verdict, an alert, the AI manager or autopilot asks this; what only shows leads does not.
 */
export const counted = sql`l.excluded_at is null`;

/**
 * Whether a lead (`l`) or a day of figures (`ad_day d`) belongs to what leads are bought with: not to a campaign known to
 * be for something else (`otherGoal`). The cost of a lead that verdicts, rules and budgets judge by asks this of both its
 * spend and its leads; what was spent, caps and the statistics take every campaign.
 */
export const forLeads = (alias: "l" | "d") => {
  const objectives = sql.join(OBJECTIVES.leads.map((o) => sql`${o}`), sql`, `);
  return sql`not exists (select 1 from campaign g where g.id = ${sql.raw(alias)}.campaign_id and g.objective <> '' and upper(g.objective) not in (${objectives}))`;
};

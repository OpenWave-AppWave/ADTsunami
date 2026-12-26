import { type SQL, sql } from "drizzle-orm";
import { OBJECTIVES } from "@/lib/ad-goals";

/**
 * Whether a lead (`lead l`) counts: a member may take a troll or a test out of the statistics (`setCounted`). Every query
 * that counts leads for a figure, a verdict, an alert, the AI manager or autopilot asks this; what only shows leads does not.
 */
export const counted = sql`l.excluded_at is null`;

/**
 * Whether a lead (`lead l`) was created on the days `since` to `until` of a time zone. The last two conditions change
 * nothing, no zone is a day away from UTC: they are what an index can answer, or every lead there ever was is read.
 */
export const createdOn = (zone: string | SQL, since: string, until: string) =>
  sql`((l.created_time at time zone 'UTC' at time zone ${zone})::date between ${since}::date and ${until}::date and l.created_time >= ${since}::date - 1 and l.created_time < ${until}::date + 2)`;

/** Whether a campaign (`alias`) is known to be for something else than leads. */
export const otherObjective = (alias: "c" | "g") => {
  const objective = sql.raw(`${alias}.objective`);
  return sql`(coalesce(${objective}, '') <> '' and upper(${objective}) not in (${sql.join(OBJECTIVES.leads.map((o) => sql`${o}`), sql`, `)}))`;
};

/**
 * Whether a lead (`l`) or a day of figures (`ad_day d`) belongs to what leads of Meta's forms are bought with: its
 * campaign is not for something else, and its ad is none of `without`. Shown costs leave out the ads whose leads come in
 * elsewhere (`LeadKnowledge.elsewhere`); what verdicts, rules and budgets judge by leaves out those of unknown leads as
 * well (`LeadKnowledge.unsure`). It is asked of both the spend and the leads; what was spent and caps
 * take every campaign.
 */
export const forLeads = (alias: "l" | "d", without: string[]) =>
  sql`(not exists (select 1 from campaign g where g.id = ${sql.raw(alias)}.campaign_id and ${otherObjective("g")}) and not coalesce(${sql.raw(alias)}.ad_id = any(${sql.param(without)}::text[]), false))`;

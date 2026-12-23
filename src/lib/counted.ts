import { type SQL, sql } from "drizzle-orm";
import { OBJECTIVES } from "@/lib/ad-goals";

/**
 * Whether a lead (`lead l`) counts: a member may take a troll or a test out of the statistics (`setCounted`). Every query
 * that counts leads for a figure, a verdict, an alert, the AI manager or autopilot asks this; what only shows leads does not.
 */
export const counted = sql`l.excluded_at is null`;

const list = (values: readonly string[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);
// What Meta counts as results of campaigns whose leads never reach our `lead` table: on a website, in a chat, by phone.
const ELSEWHERE = ["offsite_conversion.%", "onsite_conversion.messaging%", "click_to_call%"];

/**
 * The campaigns (of one ad account, or of all) that lead forms say nothing about ("Other goal"): known to be for something
 * else than leads, or for leads that Meta counts somewhere else than on its forms. The only place that decides it.
 * shortcut: each mention reads the results of the whole `ad_day` once (60 ms with 300,000 days); keep the answer on the
 * campaign when that gets slow.
 */
export const otherGoalCampaigns = (accountId?: string): SQL =>
  sql`(select g.id from campaign g where ${accountId === undefined ? sql`true` : sql`g.ad_account_id = ${accountId}`} and (
    (g.objective <> '' and upper(g.objective) not in (${list(OBJECTIVES.leads)}))
    or exists (select 1 from ad_day r where r.campaign_id = g.id and r.result_type like any (array[${list(ELSEWHERE)}]))))`;

/**
 * Whether a lead (`l`) or a day of figures (`ad_day d`) of the account belongs to what leads are bought with: not to one
 * of `otherGoalCampaigns`. The cost of a lead that verdicts, rules and budgets judge by asks this of both its spend and
 * its leads; what was spent, caps and the statistics take every campaign.
 */
export const forLeads = (alias: "l" | "d", accountId?: string) => sql`coalesce(${sql.raw(alias)}.campaign_id, '') not in ${otherGoalCampaigns(accountId)}`;

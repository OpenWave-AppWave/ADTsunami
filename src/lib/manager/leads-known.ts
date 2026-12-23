import { sql } from "drizzle-orm";
import { syncWindow } from "@/lib/ads-sync";
import { counted } from "@/lib/counted";
import type { db } from "@/lib/db";
import { leadsOf } from "@/lib/lead-access";
import { addDays } from "@/lib/report-period";
import type { Tx } from "@/lib/team";

const COLUMN = { campaign: "campaign_id", adset: "adset_id", ad: "ad_id" } as const;

/**
 * Whether autopilot may act on an object by our leads, asked again right before it writes; the code why not. For a member
 * an ad of unknown leads holds itself and what contains it (`leadKnowledge`); for autopilot it holds the whole account
 * (`leads_unknown`). An object with any result of the last 30 days that is not a lead of a form, whatever its ad opens, is
 * left to a member (`site_leads`): there Meta's count says nothing of our leads. A proposal made
 * before the object's leads changed is out of date (`leads_newer`); more leads speak only for a raise, never against it.
 */
export async function leadsProblem(
  tx: Tx | typeof db,
  accountId: string,
  object: { type: keyof typeof COLUMN; id: string },
  judged: { at: Date; leads?: number | null; window?: number; raise: boolean },
  now: Date,
): Promise<string | null> {
  const { rows } = await tx.execute<{ time_zone: string }>(sql`select time_zone from ad_account where id = ${accountId}`);
  if (!rows[0]) return "leads_unknown";
  const until = syncWindow(rows[0].time_zone, now).until;
  const known = await leadsOf(accountId, { since: addDays(until, -29), until }, { tx, now, strict: true });
  if (known.unread) return "leads_unknown";
  const own = sql`l.ad_account_id = ${accountId} and l.${sql.raw(COLUMN[object.type])} = ${object.id}`;
  const { rows: found } = await tx.execute<{ elsewhere: boolean; received: boolean; leads: number }>(sql`
    select exists (
        select 1 from ad_day d where d.ad_account_id = ${accountId} and d.${sql.raw(COLUMN[object.type])} = ${object.id} and d.results > 0 and d.day between ${addDays(until, -29)} and ${until}
          and (d.result_type like 'offsite%' or d.result_type like '%pixel%' or d.result_type not like '%lead%')
      ) elsewhere,
      exists (select 1 from lead l where ${own} and l.received_at >= ${judged.at.toISOString()}::timestamptz at time zone 'UTC') received,
      (select count(*)::int from lead l where ${own} and ${counted} and (l.created_time at time zone 'UTC' at time zone ${rows[0].time_zone})::date between ${addDays(until, 1 - (judged.window ?? 0))} and ${until}) leads`);
  const [{ elsewhere, received, leads }] = found;
  if (elsewhere) return "site_leads";
  const then = judged.leads ?? 0;
  return (judged.raise ? leads < then : received || leads > then) ? "leads_newer" : null;
}

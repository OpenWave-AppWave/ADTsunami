import { sql } from "drizzle-orm";
import { counted, forLeads } from "@/lib/counted";
import type { db } from "@/lib/db";
import { readCursor } from "@/lib/lead-cursors";
import type { Tx } from "@/lib/team";

// The leads of a form count as known for this long after they were last read whole (native: every 5 minutes, Zernio:
// every 15), so a few failed reads in a row do not hold autopilot back, and lost access does.
const FRESH_MS = 60 * 60_000;
const COLUMN = { campaign: "campaign_id", adset: "adset_id", ad: "ad_id" } as const;

// What Meta counted anywhere but on its own lead forms, such as a pixel's leads: `lead` never holds those.
const elsewhere = (alias: "d" | "e") => {
  const type = sql.raw(`${alias}.result_type`);
  return sql`(${type} like 'offsite%' or ${type} like '%pixel%' or ${type} not like '%lead%')`;
};

/**
 * Whether autopilot may judge an object by our leads; the code why not. "We do not know" is not "none": every form the
 * account's lead ads spent on in the last 30 days must have been read whole within the hour, and Meta may not count more
 * leads of any of them than the engine does (`leads_unknown` holds the whole account); a proposal made before a lead of
 * its object came in is out of date; an object with results from outside Meta's forms (`site_leads`), also in one of its
 * ad sets, is left to a member.
 */
export async function leadsProblem(tx: Tx | typeof db, accountId: string, object: { type: keyof typeof COLUMN; id: string }, judged: { at: Date; leads?: number | null; window?: number }, now: Date): Promise<string | null> {
  const [native, zernio] = [await readCursor("leads_cursor_native", tx), await readCursor("leads_cursor_zernio", tx)];
  const read = [native?.readAt, zernio?.readAt].flatMap((forms) => Object.entries(forms ?? {})).flatMap(([form, at]) => (at >= Date.now() - FRESH_MS ? [form] : []));
  const today = sql`(${now.toISOString()}::timestamptz at time zone t.time_zone)::date`;
  const own = (alias: string) => sql`${sql.raw(`${alias}.${COLUMN[object.type]}`)} = ${object.id}`;
  const day = sql`(l.created_time at time zone 'UTC' at time zone t.time_zone)::date`;
  const { rows } = await tx.execute<{ elsewhere: boolean; unread: boolean; missing: boolean; newer: boolean }>(sql`
    select
      exists (select 1 from ad_day d where d.ad_account_id = t.id and ${own("d")} and d.results > 0 and ${elsewhere("d")}) elsewhere,
      exists (
        select 1 from ad_day d left join ad a on a.id = d.ad_id
        where d.ad_account_id = t.id and d.spend > 0 and d.day > ${today} - 30 and ${forLeads("d")}
          and not coalesce(a.creative->>'leadFormId' = any(${sql.param(read)}::text[]), false)
          and not exists (select 1 from ad_day e where e.ad_id = d.ad_id and e.results > 0 and ${elsewhere("e")})
      ) unread,
      exists (
        select 1 from ad_day d, (values (7), (14), (30)) w(days)
        where d.ad_account_id = t.id and d.results > 0 and d.day > ${today} - w.days and ${forLeads("d")}
          and not exists (select 1 from ad_day e where e.ad_id = d.ad_id and e.results > 0 and ${elsewhere("e")})
        group by d.ad_id, w.days
        having sum(d.results) > (
          select count(*) from lead l where l.ad_id = d.ad_id and l.ad_account_id = t.id and ${day} > ${today} - w.days
        )
      ) missing,
      -- Received since the proposal, or only then linked to the account or counted again.
      exists (select 1 from lead l where l.ad_account_id = t.id and ${own("l")} and l.received_at >= ${judged.at.toISOString()}::timestamptz at time zone 'UTC')
        or (select count(*) from lead l where l.ad_account_id = t.id and ${own("l")} and ${counted} and ${day} > ${today} - ${judged.window ?? 0}::int) > ${judged.leads ?? 0}::int newer
    from ad_account t where t.id = ${accountId}`);
  const [found] = rows;
  if (!found || found.unread || found.missing) return "leads_unknown";
  return found.elsewhere ? "site_leads" : found.newer ? "leads_newer" : null;
}

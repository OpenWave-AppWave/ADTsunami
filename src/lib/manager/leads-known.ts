import { sql } from "drizzle-orm";
import { forLeads } from "@/lib/counted";
import type { db } from "@/lib/db";
import { readCursor } from "@/lib/lead-cursors";
import type { Tx } from "@/lib/team";

// The leads of a form count as known for this long after they were last read whole (native: every 5 minutes, Zernio:
// every 15), so a few failed reads in a row do not hold autopilot back, and lost access does.
const FRESH_MS = 60 * 60_000;
const COLUMN = { campaign: "campaign_id", adset: "adset_id", ad: "ad_id" } as const;

// What Meta counted anywhere but on its own lead forms, such as a pixel's leads: `lead` never holds those.
const elsewhere = sql`(d.result_type like 'offsite%' or d.result_type like '%pixel%' or d.result_type not like '%lead%')`;

/**
 * Whether autopilot may judge an object by our leads; the code why not. "We do not know" is not "none": every form the
 * account's running lead ads spent on in the last 30 days must have been read whole within the hour (`leads_unknown`
 * holds the whole account), Meta may not count more leads of the object than we hold, and an object with results from
 * outside Meta's forms (`site_leads`), also in one of its ad sets, is left to a member.
 */
export async function leadsProblem(tx: Tx | typeof db, accountId: string, object: { type: keyof typeof COLUMN; id: string }, now: Date): Promise<string | null> {
  const [native, zernio] = [await readCursor("leads_cursor_native", tx), await readCursor("leads_cursor_zernio", tx)];
  const read = [native?.readAt, zernio?.readAt].flatMap((forms) => Object.entries(forms ?? {})).flatMap(([form, at]) => (at >= Date.now() - FRESH_MS ? [form] : []));
  const day = (column: string) => sql`(${sql.raw(column)} at time zone 'UTC' at time zone t.time_zone)::date`;
  const today = sql`(${now.toISOString()}::timestamptz at time zone t.time_zone)::date`;
  const own = (alias: string) => sql`${sql.raw(`${alias}.${COLUMN[object.type]}`)} = ${object.id}`;
  const { rows } = await tx.execute<{ elsewhere: boolean; unread: boolean; missing: boolean }>(sql`
    select
      exists (select 1 from ad_day d where d.ad_account_id = t.id and ${own("d")} and d.results > 0 and ${elsewhere}) elsewhere,
      exists (
        select 1 from ad_day d left join ad a on a.id = d.ad_id
        where d.ad_account_id = t.id and d.spend > 0 and d.day > ${today} - 30 and ${forLeads("d")}
          and not coalesce(a.creative->>'leadFormId' = any(${sql.param(read)}::text[]), false)
          and not exists (select 1 from ad_day d where d.ad_id = a.id and d.results > 0 and ${elsewhere})
      ) unread,
      exists (
        select 1 from (values (7), (14), (30)) w(days)
        where (select coalesce(sum(d.results), 0) from ad_day d where d.ad_account_id = t.id and ${own("d")} and d.day > ${today} - w.days)
          > (select count(*) from lead l where ${own("l")} and ${day("l.created_time")} > ${today} - w.days)
      ) missing
    from ad_account t where t.id = ${accountId}`);
  const [found] = rows;
  if (!found || found.unread) return "leads_unknown";
  return found.elsewhere ? "site_leads" : found.missing ? "leads_unknown" : null;
}

import { sql } from "drizzle-orm";
import { forLeads } from "@/lib/counted";
import { db } from "@/lib/db";

/** Why an account's leads do not all reach us: its connection may not read leads, or not those of these Pages (by name). */
export type LeadsUnread = { why: "permission" | "pages"; pages: string[] };

/**
 * The ad accounts whose lead ads spent money in the period while the app knows it cannot read their leads: then neither
 * the number nor the cost of their leads says anything, and nothing may be judged by them. A Page is fine when any
 * working connection reads it; a native token that manages its Pages and does not list this one cannot.
 */
export async function leadsUnread(accountIds: string[], { since, until }: { since: string; until: string }): Promise<Map<string, LeadsUnread>> {
  if (!accountIds.length) return new Map();
  const { rows } = await db.execute<{ account: string; page: string | null; name: string; permission: boolean }>(sql`
    with used as (
      select distinct d.ad_account_id account, x.creative->>'pageId' page
      from ad_day d left join ad x on x.id = d.ad_id
      where d.ad_account_id in (${sql.join(accountIds.map((id) => sql`${id}`), sql`, `)}) and d.day between ${since} and ${until} and d.spend > 0 and ${forLeads("d", accountIds.length === 1 ? accountIds[0] : undefined)}
    ), pages as (
      select c.id, c.kind, c.status, c.kind = 'native' and c.lead_scopes_ok is false refused, p->>'id' page, p->>'name' name, (p->>'readable')::boolean readable
      from meta_connection c left join lateral jsonb_array_elements(coalesce(c.lead_pages, '[]'::jsonb)) p on true
    )
    select u.account, u.page, coalesce(nullif(p.name, ''), u.page) name, c.kind = 'native' and c.lead_scopes_ok is false permission
    from used u join ad_account a on a.id = u.account join meta_connection c on c.id = a.connection_id left join pages p on p.id = c.id and p.page = u.page
    where ((c.kind = 'native' and c.lead_scopes_ok is false) or p.readable is false or (c.kind = 'native' and c.lead_pages is not null and u.page is not null and p.page is null))
      and not exists (select 1 from pages o where o.page = u.page and o.readable and o.status = 'ok' and not o.refused)
    order by u.account, name`);
  const unread = new Map<string, LeadsUnread>();
  for (const r of rows) {
    const known = unread.get(r.account) ?? { why: r.permission ? "permission" : "pages", pages: [] };
    if (r.page) known.pages.push(r.name);
    unread.set(r.account, known);
  }
  return unread;
}

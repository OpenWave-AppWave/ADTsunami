import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { oceanOutbox, type PeerApp } from "@/db/schema";
import { db } from "@/lib/db";
import type { Ref } from "@/lib/ocean/contract";
import type { Tx } from "@/lib/team";

const PERSON = { hydrophone: "person", mailocean: "contact" } as const satisfies Record<PeerApp, Ref["type"]>;

/** A sending that timed out here may still be at work there: the notice must not get ahead of it (K37). */
const SETTLE_MS = 2 * 60_000;

/**
 * Tells every connected app that got a lead erased here; a member decides there. For one lead in the transaction of its
 * erasure, and for all of them in the worker: an app may have been disconnected at that moment. "Got" includes a sending
 * that is only waiting, because it may be on its way right now. Not told: an app that told us first, or knows already;
 * the same app at another address is another one (K8).
 */
export async function queueErasures(conn: Tx | typeof db = db, leadId?: string): Promise<number> {
  const { rows } = await conn.execute<{ connection_id: string; app: PeerApp; lead_id: string; peer: string | null; under_way: boolean; actor_id: string | null }>(sql`
    select c.id as connection_id, c.app, l.id as lead_id, max(coalesce(o.result->>'personId', o.result->>'contactId')) as peer, bool_or(o.state = 'pending') as under_way,
      (select e.actor_id from lead_event e where e.lead_id = l.id and e.type = 'erased' order by e.created_at desc limit 1) as actor_id
    from ocean_outbox o
    join lead l on l.id = o.subject_id and l.erased_at is not null
    join app_connection s on s.id = o.connection_id
    join app_connection c on c.app = s.app and c.base_url = s.base_url and c.state = 'active'
    where o.type in ('record.send', 'campaign.enroll') and (o.attempts > 0 or o.state in ('pending', 'dead')) ${leadId ? sql`and l.id = ${leadId}` : sql``}
      and not exists (
        select 1 from ocean_outbox told join app_connection t on t.id = told.connection_id
        where told.subject_id = l.id and told.type = 'record.erased' and t.app = c.app and t.base_url = c.base_url
          and (told.state in ('pending', 'delivered') or told.connection_id = c.id)
      )
      and not exists (select 1 from erasure_request r where r.lead_id = l.id and r.app = c.app and r.base_url = c.base_url)
    group by c.id, c.app, l.id limit 200`);
  if (!rows.length) return 0;
  const now = new Date();
  await conn.insert(oceanOutbox).values(
    rows.map((r) => ({ id: randomUUID(), connectionId: r.connection_id, type: "record.erased", subjectType: "lead" as const, subjectId: r.lead_id, params: { peer: r.peer && ({ type: PERSON[r.app], id: r.peer } satisfies Ref) }, actorId: r.actor_id, occurredAt: now, nextAttemptAt: now, notBefore: r.under_way ? new Date(now.getTime() + SETTLE_MS) : null })),
  );
  return rows.length;
}

import { randomUUID } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { oceanOutbox, type PeerApp } from "@/db/schema";
import { db } from "@/lib/db";
import type { Ref } from "@/lib/ocean/contract";
import type { Tx } from "@/lib/team";

const PERSON = { hydrophone: "person", mailocean: "contact" } as const satisfies Record<PeerApp, Ref["type"]>;

type Found = { connection_id: string; app: PeerApp; subject: string; peer: string | null; under_way: boolean; actor_id: string | null };

/** Not told yet: the app at this address has no notice, or one that failed for days and is due again. */
const untold = (subject: SQL) => sql`not exists (
  select 1 from ocean_outbox told join app_connection t on t.id = told.connection_id
  where told.subject_id = ${subject} and told.type = 'record.erased' and t.app = c.app and t.base_url = c.base_url
    and (told.state in ('pending', 'delivered') or (told.connection_id = c.id and not (told.state = 'dead' and told.finished_at < ${new Date(Date.now() - 86_400_000).toISOString()}::timestamp)))
)`;
/** The connection that is active now, for what went to the same app and address (K8: another address is another app). */
const to = sql`join app_connection s on s.id = o.connection_id join app_connection c on c.app = s.app and c.base_url = s.base_url and c.state = 'active'`;
/** "Got" includes a sending that is only waiting, because it may be on its way right now. */
const got = sql`(o.attempts > 0 or o.state in ('pending', 'dead'))`;

/** A sending that timed out here may still be at work there: the notice must not get ahead of it (K37). */
const SETTLE_MS = 2 * 60_000;

/**
 * Tells every connected app that got a lead or a recording erased here; a member decides there. For one of them in the
 * transaction of its erasure, and for all in the worker: an app may have been disconnected at that moment. Not to an app
 * that told us first, unless a member gave it the person again since, or knows already.
 */
export async function queueErasures(conn: Tx | typeof db = db, only: { leadId?: string; recordingId?: string } = {}): Promise<number> {
  const people = only.recordingId
    ? []
    : (
        await conn.execute<Found>(sql`
    select c.id as connection_id, c.app, l.id as subject, max(coalesce(o.result->>'personId', o.result->>'contactId')) as peer, bool_or(o.state = 'pending') as under_way,
      (select e.actor_id from lead_event e where e.lead_id = l.id and e.type = 'erased' order by e.created_at desc limit 1) as actor_id
    from ocean_outbox o join lead l on l.id = o.subject_id and l.erased_at is not null ${to}
    where o.type in ('record.send', 'campaign.enroll') and ${got} and ${untold(sql`l.id`)} ${only.leadId ? sql`and l.id = ${only.leadId}` : sql``}
      and not exists (select 1 from erasure_request r where r.lead_id = l.id and r.app = c.app and r.base_url = c.base_url
        and r.received_at >= greatest(o.occurred_at, coalesce(o.finished_at, o.next_attempt_at, o.occurred_at)))
    group by c.id, c.app, l.id limit 200`)
      ).rows;
  const recordings = (
    await conn.execute<Found>(sql`
    select c.id as connection_id, c.app, o.subject_id as subject, null as peer, bool_or(o.state = 'pending') as under_way, null as actor_id
    from ocean_outbox o ${to}
    where o.type = 'recording.send' and ${got} and ${untold(sql`o.subject_id`)} and not exists (select 1 from lead_recording r where r.id = o.subject_id)
      ${only.leadId ? sql`and o.params->>'leadId' = ${only.leadId}` : only.recordingId ? sql`and o.subject_id = ${only.recordingId}` : sql``}
    group by c.id, c.app, o.subject_id
    limit 200`)
  ).rows;
  const now = new Date();
  const event = (r: Found, subjectType: "lead" | "recording") => ({ id: randomUUID(), connectionId: r.connection_id, type: "record.erased", subjectType, subjectId: r.subject, params: { peer: r.peer && ({ type: PERSON[r.app], id: r.peer } satisfies Ref) }, actorId: r.actor_id, occurredAt: now, nextAttemptAt: now, notBefore: r.under_way ? new Date(now.getTime() + SETTLE_MS) : null });
  const events = [...people.map((r) => event(r, "lead")), ...recordings.map((r) => event(r, "recording"))];
  if (events.length) await conn.insert(oceanOutbox).values(events);
  return events.length;
}

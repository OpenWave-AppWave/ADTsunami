import { lt, type SQL, sql } from "drizzle-orm";
import { mcpRead } from "@/db/schema";
import { db } from "@/lib/db";
import type { Principal } from "@/lib/ocean/rest";

// Feature 036: how much each assistant read of conversations, "Ask AI" and the plan (SR-011). Numbers only.

/** A key or a sign-in with the member who made it. */
export type Reader = Principal & { memberId: string };

const KEEP_DAYS = 180;
const SHOWN_DAYS = 7;

/** Counts one reading. Two at the same moment both count. */
export async function countRead({ id, name, memberId }: Reader, tool: string, items: number, now = new Date()) {
  await db
    .insert(mcpRead)
    .values({ day: now.toISOString().slice(0, 10), principalId: id, principalName: name, memberId, tool, calls: 1, items, lastAt: now })
    .onConflictDoUpdate({ target: [mcpRead.day, mcpRead.principalId, mcpRead.tool], set: { calls: sql`${mcpRead.calls} + 1`, items: sql`${mcpRead.items} + excluded.items`, principalName: name, lastAt: now } });
}

/** How many conversations a key or a sign-in read over the last 7 days, today included. */
export const conversationsRead = (principalId: SQL | { getSQL(): SQL }) =>
  sql`(select coalesce(sum(r.items), 0) from mcp_read r where r.principal_id = ${principalId} and r.tool in ('list_conversations', 'get_transcript', 'get_lead') and r.day > (now() at time zone 'UTC')::date - ${SHOWN_DAYS}::int)`.mapWith(Number);

/** Daily, in the worker. */
export const cleanUpReads = (now = new Date()) => db.delete(mcpRead).where(lt(mcpRead.day, new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10)));

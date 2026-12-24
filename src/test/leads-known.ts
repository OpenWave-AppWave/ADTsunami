import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { writeCursor } from "@/lib/lead-cursors";

/** Makes the leads of every ad known (`leadKnowledge`): each opens a form, and all forms were read whole at `at`. What Meta counts beside our leads stays with the test. */
export async function knowLeads(at = new Date()) {
  await db.execute(sql`update ad set creative = coalesce(creative, '{"format":"image"}'::jsonb) || jsonb_build_object('leadFormId', coalesce(creative->>'leadFormId', '3001')), creative_fetched_at = ${at.toISOString()}::timestamptz at time zone 'UTC'`);
  const { rows } = await db.execute<{ id: string }>(sql`select creative->>'leadFormId' id from ad union select form_id from lead where form_id is not null`);
  await writeCursor("leads_cursor_native", { polledAt: Date.now(), forms: {}, readAt: Object.fromEntries(rows.map((r) => [r.id, at.getTime()])) });
}

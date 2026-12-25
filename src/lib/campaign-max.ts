import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import type { Tx } from "@/lib/team";

/** The maximum CPL of the campaign the object is or is in (feature 025); null without one. */
export async function campaignMaxOf(tx: Tx | typeof db, object: { type: "campaign" | "adset" | "ad"; id: string }): Promise<number | null> {
  const of = { campaign: sql`${object.id}`, adset: sql`(select campaign_id from adset where id = ${object.id})`, ad: sql`(select campaign_id from ad where id = ${object.id})` }[object.type];
  const { rows } = await tx.execute<{ max: string }>(sql`select max_cpl max from campaign_goal where campaign_id = ${of}`);
  return rows[0] ? Number(rows[0].max) : null;
}

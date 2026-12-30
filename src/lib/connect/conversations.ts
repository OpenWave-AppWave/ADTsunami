import { and, desc, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { ad, campaign, type CONTACT_KINDS, lead, type LEAD_STAGES, type LeadAnswer, leadRecording } from "@/db/schema";
import { db } from "@/lib/db";
import { resolved } from "@/lib/leads";
import { DEFAULT_TEAM_TIME_ZONE } from "@/lib/report-period";
import type { Tx } from "@/lib/team";

// Feature 036: conversations for the team's assistants: recordings, notes and logged contacts. Texts leave this file as they
// are in the database: `mcp.ts` masks them. The file name of a recording and its sound never do (SR-005).

export const CONVERSATION_KINDS = ["recording", "note", "contact"] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];
type LeadStage = (typeof LEAD_STAGES)[number];

/** Reads of one moment, stopped when they take too long (SR-010). */
export const reading = <T>(run: (tx: Tx) => Promise<T>): Promise<T> =>
  db.transaction(
    async (tx) => {
      await tx.execute(sql`set local statement_timeout = '5s'`);
      return run(tx);
    },
    { accessMode: "read only", isolationLevel: "repeatable read" },
  );

/** Leads known to be ours, whose data was not erased (SR-006). As in the other tools, also of an ad account no longer tracked (SR-012). */
const readable = and(resolved, isNull(lead.erasedAt));
/** Transcribed to the end. */
const finished = and(eq(leadRecording.status, "done"), isNotNull(leadRecording.transcript));

/** `at`: exactly as Postgres keeps it, for the next page. */
export type Position = { at: string; id: string };
export type ConversationFilters = { since: string; until: string; adAccountId?: string; campaignId?: string; stage?: LeadStage; kinds?: ConversationKind[] };

type Row = {
  id: string;
  at: string;
  kind: ConversationKind;
  body: string | null;
  contact_kind: (typeof CONTACT_KINDS)[number] | null;
  duration_ms: number | null;
  summary: { summary: string; agreements: string[]; nextSteps: string[] } | null;
  lead_id: string;
  stage: LeadStage;
  ad_account_id: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  ad_id: string | null;
  ad_name: string | null;
};

/**
 * One page, newest first, with the people of each lead on it. A day is one of the team's time zone.
 * shortcut: `lead_event` has no index by time alone, so the period's rows are found by a scan; add one at about 1M rows.
 */
export function conversationList(f: ConversationFilters, after: Position | null, limit: number) {
  const midnight = (day: string, plus: number) => sql`((${day}::date + ${plus}::int)::timestamp at time zone ${DEFAULT_TEAM_TIME_ZONE} at time zone 'UTC')`;
  const within = (at: SQL) => sql`${at} >= ${midnight(f.since, 0)} and ${at} < ${midnight(f.until, 1)}`;
  const kinds = f.kinds ?? CONVERSATION_KINDS;
  const written = kinds.filter((kind) => kind !== "recording");
  const sources = [
    ...(written.length ? [sql`select e.id, e.lead_id, e.created_at, e.type as kind, e.body, e.contact_kind, null::int as duration_ms, null::jsonb as summary from lead_event e where e.type in (${sql.join(written.map((kind) => sql`${kind}`), sql`, `)}) and e.body <> '' and ${within(sql`e.created_at`)}`] : []),
    ...(kinds.includes("recording") ? [sql`select r.id, r.lead_id, r.created_at, 'recording' as kind, null as body, null as contact_kind, r.duration_ms, r.summary from lead_recording r where r.status = 'done' and r.transcript is not null and ${within(sql`r.created_at`)}`] : []),
  ];
  const where = and(
    readable,
    f.adAccountId ? eq(lead.adAccountId, f.adAccountId) : undefined,
    f.campaignId ? eq(lead.campaignId, f.campaignId) : undefined,
    f.stage ? eq(lead.stage, f.stage) : undefined,
    after ? sql`(c.created_at, c.id) < (${after.at}::timestamp, ${after.id}::uuid)` : undefined,
  );
  return reading(async (tx) => {
    const { rows } = await tx.execute<Row>(sql`
      select c.id, c.created_at::text as at, c.kind, c.body, c.contact_kind, c.duration_ms, c.summary,
        ${lead.id} as lead_id, ${lead.stage} as stage, ${lead.adAccountId} as ad_account_id, ${lead.campaignId} as campaign_id, coalesce(${campaign.name}, ${ad.campaignName}) as campaign_name, ${lead.adId} as ad_id, ${ad.name} as ad_name
      from (${sql.join(sources, sql` union all `)}) c join ${lead} on ${lead.id} = c.lead_id left join ${ad} on ${ad.id} = ${lead.adId} left join ${campaign} on ${campaign.id} = ${lead.campaignId}
      where ${where} order by c.created_at desc, c.id desc limit ${limit}`);
    return { rows, leads: await contactsOf(tx, [...new Set(rows.map((r) => r.lead_id))]) };
  });
}

/** A finished recording with its lead, or null. */
export function transcriptOf(id: string) {
  return reading(async (tx) => {
    const [row] = await tx
      .select({ id: leadRecording.id, leadId: leadRecording.leadId, createdAt: leadRecording.createdAt, durationMs: leadRecording.durationMs, transcript: leadRecording.transcript, segments: leadRecording.segments })
      .from(leadRecording)
      .innerJoin(lead, eq(lead.id, leadRecording.leadId))
      .where(and(eq(leadRecording.id, id), readable, finished));
    if (!row) return null;
    return { ...row, turns: turnsOf(row.transcript ?? "", row.segments), ...((await contactsOf(tx, [row.leadId])).get(row.leadId) as Contacts) };
  });
}

/** On one line each, so that nothing said looks like the next turn. What a speaker said without a break stands together: a number read out in two breaths must be one text. */
export function turnsOf(transcript: string, segments: { speaker: number | null; text: string }[] | null): { speaker: number | null; text: string }[] {
  if (!segments?.some((s) => s.speaker !== null)) return [{ speaker: null, text: transcript.replace(/\s+/g, " ").trim() }];
  const turns: { speaker: number | null; texts: string[] }[] = [];
  for (const { speaker, text } of segments) {
    const last = turns.at(-1);
    if (last?.speaker === speaker) last.texts.push(text);
    else turns.push({ speaker, texts: [text] });
  }
  return turns.map(({ speaker, texts }) => ({ speaker, text: texts.join(" ").replace(/\s+/g, " ").trim() }));
}

/** The finished recordings of a lead, newest first, and the other leads its texts may be about. */
export function recordingsOf(leadId: string) {
  return reading(async (tx) => ({
    recordings: await tx
      .select({ id: leadRecording.id, createdAt: leadRecording.createdAt, durationMs: leadRecording.durationMs, summary: leadRecording.summary })
      .from(leadRecording)
      .innerJoin(lead, eq(lead.id, leadRecording.leadId))
      .where(and(eq(leadRecording.leadId, leadId), readable, finished))
      .orderBy(desc(leadRecording.createdAt), desc(leadRecording.id)),
    others: (await contactsOf(tx, [leadId])).get(leadId)?.others ?? [],
  }));
}

type Contact = { id: string; name: string | null; email: string | null; phone: string | null };
/** A lead, and up to 20 others with its phone or email. Never their answers: anybody can send a form with somebody's phone. */
export type Contacts = { lead: Contact & { answers: LeadAnswer[] }; others: Contact[] };
const OTHERS = 20;
const phoneKey = (phone: string | null) => {
  const digits = phone?.replace(/\D/g, "") ?? "";
  return digits.length < 6 ? null : digits.slice(-9);
};
const emailKey = (email: string | null) => email?.trim().toLowerCase() || null;

async function contactsOf(tx: Tx, leadIds: string[]): Promise<Map<string, Contacts>> {
  if (!leadIds.length) return new Map();
  const columns = sql`l.id, l.full_name as name, l.email, l.phone`;
  const own = (await tx.execute<Contacts["lead"]>(sql`select ${columns}, l.answers from lead l where l.id in (${sql.join(leadIds.map((id) => sql`${id}::uuid`), sql`, `)})`)).rows;
  const some = (values: (string | null)[]) => sql`array[${sql.join([...new Set(values.filter((v) => v !== null))].map((v) => sql`${v}`), sql`, `)}]::text[]`;
  // One scan for the whole page; the newest of each phone and email, however many share one.
  const same = (
    await tx.execute<Contact>(sql`
      select id, name, email, phone from (
        select ${columns}, l.created_time, row_number() over (partition by k.phone order by l.created_time desc) as by_phone, row_number() over (partition by k.email order by l.created_time desc) as by_email
        from lead l cross join lateral (select right(regexp_replace(l.phone, '[^0-9]', '', 'g'), 9) as phone, lower(btrim(l.email)) as email) k
        where l.erased_at is null and (k.phone = any(${some(own.map((p) => phoneKey(p.phone)))}) or k.email = any(${some(own.map((p) => emailKey(p.email)))}))
      ) m where by_phone <= ${OTHERS + 1} or by_email <= ${OTHERS + 1} order by created_time desc`)
  ).rows;
  return new Map(
    own.map((p) => {
      const [phone, email] = [phoneKey(p.phone), emailKey(p.email)];
      const others = same.filter((o) => o.id !== p.id && ((phone && phoneKey(o.phone) === phone) || (email && emailKey(o.email) === email))).slice(0, OTHERS);
      return [p.id, { lead: p, others }];
    }),
  );
}

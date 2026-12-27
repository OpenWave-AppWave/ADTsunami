import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { afterAll, expect, it } from "vitest";
import { adAccount, appConnection, campaign, campaignChatTurn, externalRef, lead, leadRecording, notification, oceanInbox, oceanOutbox, oceanProposal } from "@/db/schema";
import { db } from "@/lib/db";
import { addNote, eraseLead, logContact, updateLead } from "@/lib/leads";
import { storeLead } from "@/lib/leads-import";
import { mapLeadFields } from "@/lib/lead-fields";
import { createMember } from "@/lib/team";
import { safely } from "@/worker/safely";

const letters = Array.from(randomBytes(8), (b) => "abcdefghijklmnopqrstuvwxyz"[b % 26]).join("");
const last = `Testowa${letters}`;
const [email, answer, digits] = [`anna.${letters}@klient.example`, `ogród ${letters}`, `60${randomInt(1_000_000, 9_999_999)}`];
const metaLeadId = `${randomInt(1e11, 2e11)}`;

afterAll(async () => {
  await db.delete(lead).where(eq(lead.metaLeadId, metaLeadId));
  await db.delete(adAccount).where(eq(adAccount.id, metaLeadId));
  await db.$client.end();
});

/** Every column of every schema of ours that still holds something about them. */
async function where() {
  const { rows } = await db.execute<{ s: string; t: string; c: string }>(sql`select table_schema as s, table_name as t, column_name as c from information_schema.columns where table_schema not in ('pg_catalog', 'information_schema') and data_type in ('text', 'character varying', 'jsonb', 'json', 'ARRAY') order by 1, 2, 3`);
  expect(new Set(rows.map((r) => r.s))).toEqual(new Set(["drizzle", "pgboss", "public"]));
  const found: string[] = [];
  for (const { s, t, c } of rows) {
    const column = sql`${sql.identifier(c)}::text`;
    const { rows: hits } = await db.execute(sql`select 1 from ${sql.identifier(s)}.${sql.identifier(t)} where ${column} ilike ${`%${letters}%`} or regexp_replace(${column}, '\\D', '', 'g') like ${`%${digits}%`} limit 1`);
    if (hits.length) found.push(`${s === "public" ? "" : `${s}.`}${t}.${c}`);
  }
  return found;
}

it("nothing about an erased lead stays anywhere in the database, a failed job included", async () => {
  const member = await createMember(`erasure.${randomBytes(4).toString("hex")}@db-test.example`, "Erasure Test", `db-test-${randomBytes(12).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  const fields = [["full_name", `Anna ${last}`], ["email", email], ["phone_number", `+48${digits}`], ["czego", answer]].map(([name, value]) => ({ name, values: [value] }));
  const incoming = { metaLeadId, source: "zernio" as const, connectionId: null, pageId: null, formId: "3001", formName: null, adId: null, adsetId: null, campaignId: null, organic: true, platform: "facebook" as const, createdTime: new Date(), content: mapLeadFields(fields), consents: null };
  expect(await db.transaction((tx) => storeLead(tx, incoming))).toBe("stored");
  const [{ id, version }] = await db.select().from(lead).where(eq(lead.metaLeadId, metaLeadId));
  expect(await updateLead(id, member.userId, version, { stage: "qualified", inCrm: true, crmRef: `https://crm.example/${letters}` })).toMatchObject({ ok: true });
  await addNote(id, member.userId, `${last} prosi o wycenę`);
  await logContact(id, member.userId, "message", `SMS na ${digits}`);
  await db.insert(leadRecording).values({ leadId: id, fileName: `${last}.ogg`, mime: "audio/ogg", sizeBytes: 1, status: "done", transcript: `Dzień dobry, ${last}`, segments: [{ speaker: "1", start: 0, end: 1, text: last }] as never, summary: { summary: last, agreements: [], nextSteps: [] } as never });
  // What the other apps said and were told, and what an assistant proposed.
  const connectionId = randomUUID();
  await db.insert(appConnection).values({ id: connectionId, app: "hydrophone", baseUrl: "https://crm.example", state: "closed" });
  await db.insert(externalRef).values({ connectionId, remoteType: "deal", remoteId: randomUUID(), localType: "lead", localId: id, url: "https://crm.example/deals/1", status: { title: `Oferta: ${last}` } });
  await db.insert(oceanOutbox).values({ connectionId, type: "record.send", subjectType: "lead", subjectId: id, state: "delivered" });
  await db.insert(oceanInbox).values({ sourceId: connectionId, eventId: randomUUID(), type: "api", requestHash: letters, status: 200, result: { leadId: id } });
  await db.insert(oceanProposal).values({ source: "mcp", sourceId: randomUUID(), sourceName: "Claude", kind: "note", subjectType: "lead", subjectId: id, subjectVersion: 1, params: { body: `Dzwonić do ${last}` }, expiresAt: new Date(Date.now() + 86_400_000) });
  await db.insert(notification).values({ kind: "lead_new", subjectId: id });

  // Somebody asked the AI about them before the app knew them, and it repeated what they wrote.
  await db.insert(adAccount).values({ id: metaLeadId, name: "Konto", status: 1, currency: "PLN", timeZone: "Europe/Warsaw" });
  await db.insert(campaign).values({ id: metaLeadId, adAccountId: metaLeadId, name: "Zima" });
  await db.insert(campaignChatTurn).values({ id: randomUUID(), chatId: randomUUID(), campaignId: metaLeadId, since: "2026-12-01", until: "2026-12-27", question: `Co z Anną ${last}, ${digits}?`, answer: `${last} (${email}) nie widziała reklamy.`, hidden: false, locale: "pl", model: "anthropic:claude@opus-5.6", state: "done", accessEnds: 0, finishedAt: new Date() });

  // A job that fails while it handles them, as the worker runs it.
  const boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, supervise: false, schedule: false });
  await boss.start();
  const queue = `erasure-${letters.slice(0, 3)}`;
  await boss.createQueue(queue, { retryLimit: 0 });
  const fails = Object.assign(new Error(`Key (email)=(${email}) already exists.`), { code: "23505", detail: last, cause: new Error(digits) });
  await boss.work(queue, { pollingIntervalSeconds: 0.5 }, safely(async () => Promise.reject(fails)));
  const job = (await boss.send(queue, { id }))!;
  await expect.poll(async () => (await boss.getJobById(queue, job))?.output, { timeout: 10_000 }).toMatchObject({ message: "Error (23505)" });
  await boss.stop({ graceful: false });

  // The scan sees every kind of place filled above.
  expect(await where()).toEqual(["campaign_chat_turn.answer", "campaign_chat_turn.question", "external_ref.status", "lead.answers", "lead.crm_ref", "lead.email", "lead.full_name", "lead.phone", "lead_event.body", "lead_recording.file_name", "lead_recording.segments", "lead_recording.summary", "lead_recording.transcript", "ocean_inbox.request_hash", "ocean_proposal.params"]);
  expect(await eraseLead(id, member.userId)).toEqual({ ok: true });
  expect(await where()).toEqual([]);
});

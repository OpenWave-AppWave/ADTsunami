import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { appConnection, externalRef, lead, leadEvent, oceanOutbox, user } from "@/db/schema";
import { db } from "@/lib/db";
import { formWords } from "@/lib/form-words";
import { queueOceanEvents } from "@/lib/jobs";
import { DATA, type EventData, type EventResult } from "@/lib/ocean/contract";
import { fingerprint } from "@/lib/ocean/signature";
import { derivedKeys } from "@/lib/secrets";
import { actorIsActive, type Result, type Tx } from "@/lib/team";
import { activeConnection, ask, noteOutcome, peerOf } from "./connections";
import { composeLeads, erasedThere, line, linkFrom, refusal } from "./records";

// Adding a lead's person to a campaign in MailOcean: one at a time, and only by a member who says the team may email them.

type Enrolment = EventData<"campaign.enroll">;
export type EnrolState = Enrolment["expectedState"];
type Leaving = Pick<Enrolment, "ref" | "url" | "person" | "consents">;
/** `texts`: the consents as the person read them, null where only Meta's key is known. Shown to the member, never sent. */
type Seen = { leaves: Leaving; texts: (string | null)[] };

/** What leaves about the person and what the member sees of it; an error when the lead is erased or has no email. */
async function personOf(leadId: string, conn: Tx | typeof db = db): Promise<{ ok: true; seen: Seen } | { ok: false; error: "not_found" | "no_email" }> {
  const composed = (await composeLeads([leadId], conn)).get(leadId);
  if (!composed) return { ok: false, error: "not_found" };
  const { name, email, phone, company } = composed.person;
  if (!email) return { ok: false, error: "no_email" };
  const [row] = await conn.select({ consents: lead.consents, formId: lead.formId }).from(lead).where(and(eq(lead.id, leadId), isNull(lead.erasedAt)));
  if (!row) return { ok: false, error: "not_found" };
  const given = (row.consents ?? []).slice(0, 50);
  const words = given.length ? await formWords(row.formId, conn) : null;
  const consents = given.map((c) => ({ key: line(c.key, 300) ?? "—", checked: c.checked }));
  return { ok: true, seen: { leaves: { ref: composed.ref, url: composed.url, person: { name, email, phone, company }, consents }, texts: given.map((c) => words?.consents.get(c.key) ?? null) } };
}
/** Covers the texts too: another text is another statement. Without any, the print stays what it was before there were texts. */
const printsOf = ({ leaves, texts }: Seen) => derivedKeys("ocean_outbox").map((key) => fingerprint(key, texts.some((text) => text !== null) ? { ...leaves, texts } : leaves));

export type EnrolPreview = { connectionId: string; print: string; person: Leaving["person"]; consents: { /** The whole text the person read, or Meta's key. */ text: string; checked: boolean }[]; url: string; accepts: boolean; campaigns: { id: string; name: string; state: EnrolState }[]; /** MailOcean erased this person; `never`: it does not take them again as this lead. */ erasedThere: { at: string; never: boolean } | null };

/** What would leave, and MailOcean's campaigns as they are now. */
export async function previewEnrolment(leadId: unknown): Promise<Result<EnrolPreview>> {
  const id = z.uuid().safeParse(leadId);
  if (!id.success) return { ok: false, error: "invalid" };
  const connection = await activeConnection("mailocean");
  const peer = connection && (await peerOf(connection.id));
  if (!connection || !peer) return { ok: false, error: "not_connected" };
  const person = await personOf(id.data);
  if (!person.ok) return person;
  const answer = await ask(peer, "options.get", { kind: "campaigns" });
  const error = await noteOutcome(connection.id, answer);
  if (answer.kind !== "delivered" || answer.result.kind !== "campaigns") return { ok: false, error: error ?? "bad_reply" };
  const { leaves, texts } = person.seen;
  const gone = (await erasedThere("mailocean", [id.data])).get(id.data);
  return { ok: true, erasedThere: gone ? { at: gone.at.toISOString(), never: gone.own } : null, connectionId: connection.id, print: printsOf(person.seen)[0], person: leaves.person, consents: leaves.consents.map((c, i) => ({ text: texts[i] ?? c.key, checked: c.checked })), url: leaves.url, accepts: answer.result.accepts, campaigns: answer.result.campaigns };
}

const confirmation = z.object({
  leadId: z.uuid(),
  connectionId: z.uuid(),
  print: z.string().max(100),
  campaign: z.object({ id: DATA["campaign.enroll"].shape.campaignId, name: z.string().max(500), state: DATA["campaign.enroll"].shape.expectedState }),
  // The member's own statement; without it nothing leaves.
  basis: z.literal(true),
  // When MailOcean erased this person, as the member saw it and chose to add them all the same.
  erasedThere: z.iso.datetime().nullable().default(null),
});
export type EnrolConfirmation = z.input<typeof confirmation>;

/** Queues the person for the campaign the member saw, in the state they saw it; the statement stays in the history. */
export async function enrolLead(memberId: string, input: unknown): Promise<Result> {
  const parsed = confirmation.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const { leadId, connectionId, print, campaign } = parsed.data;
  const result = await db.transaction(async (tx): Promise<Result> => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    // Held like in `sendLeads`, so that a disconnect ends this event too.
    const [connection] = await tx.select({ id: appConnection.id }).from(appConnection).where(and(eq(appConnection.id, connectionId), eq(appConnection.app, "mailocean"), eq(appConnection.state, "active"))).for("no key update");
    if (!connection) return { ok: false, error: "not_connected" };
    await tx.select({ id: lead.id }).from(lead).where(eq(lead.id, leadId)).for("update");
    const person = await personOf(leadId, tx);
    if (!person.ok) return person;
    if (!printsOf(person.seen).includes(print)) return { ok: false, error: "changed_since" };
    const refused = refusal((await erasedThere("mailocean", [leadId], tx)).get(leadId), parsed.data.erasedThere);
    if (refused) return { ok: false, error: refused };
    const [waiting] = await tx
      .select({ id: oceanOutbox.id })
      .from(oceanOutbox)
      .where(and(eq(oceanOutbox.connectionId, connectionId), eq(oceanOutbox.type, "campaign.enroll"), eq(oceanOutbox.subjectId, leadId), eq(oceanOutbox.state, "pending"), sql`${oceanOutbox.params}->>'campaignId' = ${campaign.id}`));
    if (waiting) return { ok: false, error: "already_sending" };
    const now = new Date();
    const name = line(campaign.name, 300) ?? campaign.id;
    await tx.insert(oceanOutbox).values({ id: randomUUID(), connectionId, type: "campaign.enroll", subjectType: "lead", subjectId: leadId, params: { campaignId: campaign.id, campaignName: name, expectedState: campaign.state, confirmedAt: now.toISOString(), print, erasedThere: parsed.data.erasedThere }, actorId: memberId, occurredAt: now, nextAttemptAt: now });
    await tx.insert(leadEvent).values({ leadId, type: "sent", actorId: memberId, toValue: "mailocean", body: name, createdAt: now });
    return { ok: true };
  });
  if (result.ok) await queueOceanEvents();
  return result;
}

const stored = z.object({ campaignId: z.string(), campaignName: z.string(), expectedState: DATA["campaign.enroll"].shape.expectedState, confirmedAt: z.string(), print: z.string(), erasedThere: z.string().nullable().default(null) });

/**
 * The event's data at each attempt, or why it may not go any more. The state of the campaign stays the one the member saw,
 * and their statement holds only for what they saw: consents may have come since.
 */
export async function composeEnrolment(row: { subjectId: string; params: Record<string, unknown> }): Promise<Enrolment | string> {
  const params = stored.safeParse(row.params);
  if (!params.success) return "invalid";
  const person = await personOf(row.subjectId);
  if (!person.ok) return person.error === "not_found" ? "erased" : person.error;
  const refused = refusal((await erasedThere("mailocean", [row.subjectId])).get(row.subjectId), params.data.erasedThere);
  if (refused) return refused;
  if (!printsOf(person.seen).includes(params.data.print)) return "changed_since";
  return { ...person.seen.leaves, campaignId: params.data.campaignId, expectedState: params.data.expectedState, basis: { confirmed: true, confirmedAt: params.data.confirmedAt } };
}

/** Links the lead to its contact. Two leads of one person share a contact and its link; the first one keeps the row. */
export async function storeEnrolment(tx: Tx, row: { subjectId: string; connectionId: string }, baseUrl: string, result: EventResult<"campaign.enroll">) {
  const [current] = await tx.select({ erasedAt: lead.erasedAt }).from(lead).where(eq(lead.id, row.subjectId)).for("update");
  const url = current && !current.erasedAt ? linkFrom(result.contact.url, baseUrl) : null;
  await tx.insert(externalRef).values({ connectionId: row.connectionId, remoteType: "contact", remoteId: result.contact.id, localType: "lead", localId: row.subjectId, url }).onConflictDoUpdate({ target: [externalRef.connectionId, externalRef.remoteType, externalRef.remoteId], set: { url: sql`coalesce(excluded.url, ${externalRef.url})` } });
  return { contactId: result.contact.id, outcome: result.outcome, campaignState: result.campaignState };
}

export type LeadEnrolment = {
  id: string;
  campaign: string;
  by: string | null;
  at: Date;
  state: "sending" | "failed" | "enrolled" | "already_enrolled";
  /** Why it failed. There is no "try again": a new try needs a new look and a new statement. */
  error: string | null;
  url: string | null;
};

/** The campaigns a lead was added to from here, the newest try for each, at the MailOcean that is connected now. */
export async function leadEnrolments(leadId: string): Promise<LeadEnrolment[]> {
  const active = alias(appConnection, "active_connection");
  const rows = await db
    .select({ id: oceanOutbox.id, params: oceanOutbox.params, state: oceanOutbox.state, error: oceanOutbox.errorCode, result: oceanOutbox.result, at: oceanOutbox.occurredAt, by: user.name, url: externalRef.url })
    .from(oceanOutbox)
    .innerJoin(appConnection, and(eq(appConnection.id, oceanOutbox.connectionId), eq(appConnection.app, "mailocean")))
    // Also what an earlier connection with the same address sent.
    .innerJoin(active, and(eq(active.app, "mailocean"), eq(active.state, "active"), eq(active.baseUrl, appConnection.baseUrl)))
    .innerJoin(lead, and(eq(lead.id, oceanOutbox.subjectId), isNull(lead.erasedAt)))
    .leftJoin(user, eq(user.id, oceanOutbox.actorId))
    .leftJoin(externalRef, and(eq(externalRef.connectionId, active.id), eq(externalRef.remoteType, "contact"), sql`${externalRef.remoteId} = ${oceanOutbox.result}->>'contactId'`))
    .where(and(eq(oceanOutbox.type, "campaign.enroll"), eq(oceanOutbox.subjectId, leadId)))
    .orderBy(desc(oceanOutbox.occurredAt))
    .limit(50);
  const seen = new Set<unknown>();
  return rows.flatMap((r) => {
    const { campaignId, campaignName } = r.params;
    if (seen.has(campaignId)) return [];
    seen.add(campaignId);
    const state = r.state === "pending" ? "sending" : r.state !== "delivered" ? "failed" : r.result?.outcome === "already_enrolled" ? "already_enrolled" : "enrolled";
    return [{ id: r.id, campaign: String(campaignName), by: r.by, at: r.at, state, error: state === "failed" ? (r.error ?? "generic") : null, url: r.url } satisfies LeadEnrolment];
  });
}

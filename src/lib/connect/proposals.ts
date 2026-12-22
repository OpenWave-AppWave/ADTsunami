import { and, asc, count, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { apiKey, oauthGrant, CONTACT_KINDS, lead, LEAD_STAGES, oceanProposal, PROPOSAL_KINDS } from "@/db/schema";
import { db } from "@/lib/db";
import { addNote, logContact, type Origin, setFollowUp, updateLead } from "@/lib/leads";
import { fromMinor } from "@/lib/ocean/contract";
import { personal } from "@/lib/ocean/mcp";
import { findTokens, type Subject, unmaskFor } from "@/lib/ocean/pii";
import type { McpPrincipal } from "@/lib/ocean/mcp";
import { actorIsActive, type Result, type Tx } from "@/lib/team";
import { leadSubjects, teamSubjects } from "./people";
import { tokens } from "./tokens";

// "To confirm": an AI assistant proposes a change to a lead, a member applies or rejects it. `params` keeps the
// assistant's text with its tokens; values appear only in the member's preview and in the lead when applied.

const DAYS = 14;
const MAX_WAITING = 100;
export const PROPOSALS_SHOWN = 50;

const at = z.iso.datetime();
// What the assistant writes, with its tokens; the values that take their place may be longer.
const written = personal(z.string().trim().max(4000));
/** What each kind carries, as the assistant sends it and as it is stored. */
export const proposalParams = {
  note: z.strictObject({ text: written.refine((text) => text !== "", "empty") }),
  contact: z.strictObject({ kind: z.enum(CONTACT_KINDS), note: written.optional() }),
  follow_up: z.strictObject({ at: at.nullable() }),
  stage: z.strictObject({
    stage: z.enum(LEAD_STAGES),
    valueMinor: z.number().int().min(0).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
    meetingAt: at.optional(),
  }),
};
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
type Params = { [K in ProposalKind]: z.output<(typeof proposalParams)[K]> };
export type Proposed = { [K in ProposalKind]: { kind: K; params: Params[K] } }[ProposalKind];

/** Applies a proposal through the functions the panel uses; `version` is the lead's when it was proposed. */
function apply(tx: Tx, leadId: string, who: Origin, version: number, { kind, params }: Proposed): Promise<Result> {
  switch (kind) {
    case "note":
      return addNote(leadId, who, params.text, tx);
    case "contact":
      return logContact(leadId, who, params.kind, params.note, tx);
    case "follow_up":
      return setFollowUp(leadId, who, version, params.at === null ? null : new Date(params.at), tx);
    case "stage": {
      const { stage, valueMinor, currency, meetingAt } = params;
      const value = valueMinor === undefined || !currency ? undefined : fromMinor(valueMinor, currency);
      if ((valueMinor === undefined) !== (currency === undefined) || value === null || (value && !/\.\d\d$/.test(value))) return Promise.resolve({ ok: false, error: "value_invalid" });
      return updateLead(leadId, who, version, { stage, value, currency, meetingAt }, tx);
    }
  }
}

const leadNow = { id: lead.id, fullName: lead.fullName, email: lead.email, phone: lead.phone, answers: lead.answers, version: lead.version, stage: lead.stage, value: lead.value, currency: lead.currency, meetingAt: lead.meetingAt, followUpAt: lead.followUpAt, erasedAt: lead.erasedAt };
type LeadNow = Pick<typeof lead.$inferSelect, keyof typeof leadNow>;

type Trial = { ok: true; after: LeadNow } | { ok: false; error: string };
class Tried extends Error {
  constructor(readonly trial: Trial) {
    super("tried");
  }
}
/** Applies a proposal and undoes it: says whether it would work and what the lead would look like. */
async function tryOut(leadId: string, who: Origin, version: number, proposed: Proposed): Promise<Trial> {
  try {
    return await db.transaction(async (tx) => {
      const applied = await apply(tx, leadId, who, version, proposed);
      if (!applied.ok) throw new Tried(applied);
      const [after] = await tx.select(leadNow).from(lead).where(eq(lead.id, leadId));
      throw new Tried({ ok: true, after });
    });
  } catch (error) {
    if (error instanceof Tried) return error.trial;
    throw error;
  }
}

/**
 * Stores a proposal after trying it: what could not be applied now is refused at once, so the assistant can correct it.
 * It is tried with its tokens in place: no answer here may depend on what a token stands for (contract K24).
 */
export async function propose(principal: McpPrincipal, leadId: string, version: number | null, proposed: Proposed): Promise<{ ok: true; id: string } | { ok: false; code: string }> {
  const [current] = await db.select({ version: lead.version }).from(lead).where(eq(lead.id, leadId));
  if (!current) return { ok: false, code: "not_found" };
  if (version !== null && version !== current.version) return { ok: false, code: "version_conflict" };
  const trial = await tryOut(leadId, { kind: "mcp", id: principal.id, name: principal.name }, current.version, proposed);
  if (!trial.ok) return { ok: false, code: trial.error === "changed" ? "version_conflict" : trial.error };
  return db.transaction(async (tx) => {
    // Orders proposals with the revocation of the key or the assistant, which closes the waiting ones.
    const [source] = principal.signedIn
      ? await tx.select({ id: oauthGrant.id }).from(oauthGrant).where(and(eq(oauthGrant.id, principal.id), isNull(oauthGrant.revokedAt))).for("share")
      : await tx.select({ id: apiKey.id }).from(apiKey).where(and(eq(apiKey.id, principal.id), isNull(apiKey.revokedAt))).for("share");
    if (!source) return { ok: false, code: "unauthorized" };
    // One at a time per key, or several at once would get past the limit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ocean_proposal:${principal.id}`}))`);
    // The lead's row orders proposals about it with its erasure, which deletes them.
    const [live] = await tx.select({ erasedAt: lead.erasedAt }).from(lead).where(eq(lead.id, leadId)).for("share");
    if (!live) return { ok: false, code: "not_found" };
    if (live.erasedAt) return { ok: false, code: "erased" };
    const [{ n }] = await tx.select({ n: count() }).from(oceanProposal).where(and(eq(oceanProposal.sourceId, principal.id), waiting()));
    if (n >= MAX_WAITING) return { ok: false, code: "too_many_waiting" };
    const [row] = await tx
      .insert(oceanProposal)
      .values({ source: "mcp", sourceId: principal.id, sourceName: principal.name, kind: proposed.kind, subjectType: "lead", subjectId: leadId, subjectVersion: current.version, params: proposed.params, expiresAt: new Date(Date.now() + DAYS * 86_400_000) })
      .returning({ id: oceanProposal.id });
    return { ok: true, id: row.id };
  });
}

const waiting = (now = new Date()) => and(eq(oceanProposal.state, "pending"), gt(oceanProposal.expiresAt, now));

/** For the navigation badge. */
export async function waitingProposals(): Promise<number> {
  const [row] = await db.select({ n: count() }).from(oceanProposal).where(waiting());
  return row.n;
}

type Row = typeof oceanProposal.$inferSelect;
/** Why a proposal can no longer be applied. */
export type Blocked = "changed" | "gone" | "managed" | "invalid";
const blockedBy = (error: string): Blocked => (["gone", "erased", "not_found"].includes(error) ? "gone" : error === "changed" ? "changed" : error === "managed_elsewhere" ? "managed" : "invalid");
const author = (row: Row): Origin => ({ kind: "mcp", id: row.sourceId, name: row.sourceName });

/** The proposal with its values for the lead as it is now, or why it cannot be applied any more. */
async function open(row: Row, now: LeadNow | undefined, team: Subject[]): Promise<{ ok: true; proposed: Proposed } | { ok: false; error: Blocked }> {
  if (!now || now.erasedAt) return { ok: false, error: "gone" };
  // Notes and contacts add to a lead; a stage or a date replaces what the assistant saw.
  if ((row.kind === "stage" || row.kind === "follow_up") && now.version !== row.subjectVersion) return { ok: false, error: "changed" };
  const used = findTokens(JSON.stringify(row.params));
  if (used.length && (await tokens.store.linked(used, [row.subjectId])).size < used.length) return { ok: false, error: "gone" };
  // A note is cut at 5,000: one that would get longer would not be stored as shown. Asked first: the check below reads
  // the whole text many times over.
  const known = used.length ? await tokens.store.reveal(used) : new Map<string, string>();
  const length = (text: string) => findTokens(text).reduce((sum, t) => sum + (text.split(t).length - 1) * ((known.get(t)?.length ?? 0) - t.length), text.length);
  if (Object.values(row.params).some((value) => typeof value === "string" && length(value) > 5000)) return { ok: false, error: "invalid" };
  const values = await unmaskFor(row.params, [...leadSubjects({ ...now, name: now.fullName }), ...team], tokens.store);
  if (!values.ok) return { ok: false, error: values.error === "unknown_token" ? "gone" : "changed" };
  // Checked when it was stored; the values in place of the tokens change no field but texts.
  return { ok: true, proposed: { kind: row.kind, params: values.value } as Proposed };
}

/**
 * What waits for a member, the longest waiting first. `after` comes from really applying the change and undoing it, so
 * the preview shows everything it does (a contact also moves a new lead on, a closed lead loses its next contact).
 */
export async function listProposals() {
  const [rows, total] = await Promise.all([db.select().from(oceanProposal).where(waiting()).orderBy(asc(oceanProposal.createdAt)).limit(PROPOSALS_SHOWN), waitingProposals()]);
  const ids = [...new Set(rows.map((r) => r.subjectId))];
  const leads = new Map((ids.length ? await db.select(leadNow).from(lead).where(inArray(lead.id, ids)) : []).map((l) => [l.id, l]));
  const team = await teamSubjects();
  const items = [];
  for (const row of rows) {
    const before = leads.get(row.subjectId);
    const opened = await open(row, before, team);
    const trial = opened.ok && before ? await tryOut(row.subjectId, author(row), before.version, opened.proposed) : null;
    const change = opened.ok && before && trial?.ok ? { proposed: opened.proposed, before, after: trial.after } : null;
    const error = opened.ok ? (trial && !trial.ok ? trial.error : "gone") : opened.error;
    items.push({ id: row.id, sourceName: row.sourceName, createdAt: row.createdAt, expiresAt: row.expiresAt, kind: row.kind, leadId: row.subjectId, leadName: before?.fullName ?? null, change, blocked: change ? null : blockedBy(error) });
  }
  return { items, total };
}
export type ProposalView = Awaited<ReturnType<typeof listProposals>>["items"][number];

const decision = (state: "approved" | "rejected" | "expired", memberId: string, errorCode: string | null = null) => ({ state, decidedById: memberId, decidedAt: new Date(), errorCode });

/**
 * Applies a waiting proposal exactly as previewed, once. `seenVersion` is the lead's when the member saw the preview: if
 * it moved on, they look again. One that no longer fits the lead is closed instead.
 */
export async function approveProposal(memberId: string, id: string, seenVersion: number): Promise<Result> {
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "invalid" };
  const [seen] = await db.select().from(oceanProposal).where(and(eq(oceanProposal.id, id), waiting()));
  if (!seen) return { ok: false, error: "proposal_decided" };
  const [now] = await db.select(leadNow).from(lead).where(eq(lead.id, seen.subjectId));
  // Before the transaction: reading tokens takes a connection of its own.
  const opened = await open(seen, now, await teamSubjects());
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    // The lead first, as its erasure does: the other way round the two could wait for each other.
    const [current] = await tx.select({ version: lead.version }).from(lead).where(eq(lead.id, seen.subjectId)).for("update");
    const [row] = await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(and(eq(oceanProposal.id, id), waiting())).for("update");
    if (!row) return { ok: false, error: "proposal_decided" };
    // A note only adds text; anything else may do more, or something else, than the member saw.
    if (opened.ok && current && current.version !== seenVersion && seen.kind !== "note") return { ok: false, error: "proposal_outdated" };
    const applied: Result = opened.ok ? await apply(tx, seen.subjectId, author(seen), seen.subjectVersion, opened.proposed) : opened;
    await tx.update(oceanProposal).set(applied.ok ? decision("approved", memberId) : decision("expired", memberId, applied.error)).where(eq(oceanProposal.id, id));
    return applied.ok ? { ok: true } : { ok: false, error: `proposal_${blockedBy(applied.error)}` };
  });
}

export async function rejectProposal(memberId: string, id: string): Promise<Result> {
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "invalid" };
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.update(oceanProposal).set(decision("rejected", memberId)).where(and(eq(oceanProposal.id, id), eq(oceanProposal.state, "pending"))).returning({ id: oceanProposal.id });
    return row ? { ok: true } : { ok: false, error: "proposal_decided" };
  });
}

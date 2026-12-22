import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { appConnection, externalRef, lead, type LeadStage, oceanOutbox } from "@/db/schema";
import { db } from "@/lib/db";
import { type LeadChange, updateLead } from "@/lib/leads";
import { type EventData, type EventResult, fromMinor } from "@/lib/ocean/contract";
import { actorIsActive, type Result } from "@/lib/team";
import { ask, noteOutcome, peerOf } from "./connections";
import { type Outcome, once } from "./inbox";
import { type DealStatus, line, linkFrom } from "./records";

// What Hydrophone says about a deal it got from us: the lead follows its stage and value.

/** Where an open deal can put a lead; won and lost need no choice. */
export const FOLLOWED_STAGES = ["new", "contacted", "meeting_booked", "qualified"] as const satisfies readonly LeadStage[];
export type FollowedStage = (typeof FOLLOWED_STAGES)[number];
/** Hydrophone's stage id → our stage, as a member matched them; a stage without a match only shows its name. */
const stageMap = z.record(z.string().min(1).max(200), z.enum(FOLLOWED_STAGES)).refine((map) => Object.keys(map).length <= 500);
export type StageMap = z.infer<typeof stageMap>;

type From = { id: string; baseUrl: string };

/** Applies `record.status` once per event; one older than what we know changes nothing. */
export const applyStatus = (from: From, eventId: string, data: EventData<"record.status">): Promise<Outcome<EventResult<"record.status">>> =>
  // One request per id whatever it says: the sender composes it again on every attempt (K29).
  once(from.id, eventId, "event", null, async (tx) => {
    const missing = { ok: false, status: 404, code: "not_found", message: "not_found" } as const;
    if (data.ref.type !== "lead" || !z.uuid().safeParse(data.ref.id).success) return missing;
    const leadId = data.ref.id.toLowerCase();
    // Held until we are done, so that nothing arrives after a disconnect; before the lead, like the sending.
    const [connection] = await tx.select({ settings: appConnection.settings }).from(appConnection).where(and(eq(appConnection.id, from.id), eq(appConnection.state, "active"))).for("share");
    if (!connection) return { ok: false, status: 409, code: "closed", message: "closed" };
    const [current] = await tx.select().from(lead).where(eq(lead.id, leadId)).for("update");
    if (!current) return missing;
    const deal = and(eq(externalRef.connectionId, from.id), eq(externalRef.remoteType, "deal"), eq(externalRef.remoteId, data.deal.id));
    const url = current.erasedAt ? null : linkFrom(data.deal.url, from.baseUrl);
    let [known] = await tx.select({ localId: externalRef.localId, statusAt: externalRef.statusAt, erasedAt: externalRef.erasedAt }).from(externalRef).where(deal).for("update");
    if (!known) {
      // The answer to our sending got lost: only a lead we did send there, and that has no deal yet, gets its link this way.
      const [sent] = await tx
        .select({ id: oceanOutbox.id })
        .from(oceanOutbox)
        .innerJoin(appConnection, eq(appConnection.id, oceanOutbox.connectionId))
        .where(and(eq(appConnection.app, "hydrophone"), eq(appConnection.baseUrl, from.baseUrl), eq(oceanOutbox.type, "record.send"), eq(oceanOutbox.subjectId, leadId), gt(oceanOutbox.attempts, 0)))
        .limit(1);
      const [other] = await tx.select({ id: externalRef.remoteId }).from(externalRef).where(and(eq(externalRef.connectionId, from.id), eq(externalRef.remoteType, "deal"), eq(externalRef.localId, leadId), isNull(externalRef.erasedAt)));
      if (!sent || other) return missing;
      [known] = await tx.insert(externalRef).values({ connectionId: from.id, remoteType: "deal", remoteId: data.deal.id, localType: "lead", localId: leadId, url }).returning({ localId: externalRef.localId, statusAt: externalRef.statusAt, erasedAt: externalRef.erasedAt });
    }
    if (known.localId !== leadId || known.erasedAt) return missing;
    const changedAt = new Date(data.changedAt);
    // The same time is no older: after connecting again the lead may have been changed here meanwhile (K14).
    if (known.statusAt && known.statusAt > changedAt) return { ok: true, value: {} };

    // An amount we cannot keep (three decimals) counts as none.
    const amount = data.amountMinor !== null && data.currency !== null ? fromMinor(data.amountMinor, data.currency) : null;
    const value = amount !== null && /^\d{1,13}(\.\d{1,2})?$/.test(amount) ? { value: amount, currency: data.currency } : { value: null, currency: null };
    // Won without a value would count as a client worth nothing, or what the lead was worth before: it waits for one.
    const problem = data.state === "won" && value.value === null ? "value" : null;
    const change: LeadChange = { inCrm: true, crmRef: url };
    if (!problem) {
      const stages = stageMap.safeParse(connection.settings.stages).data ?? {};
      const matched = Object.hasOwn(stages, data.stage.id) ? stages[data.stage.id] : undefined;
      const closed = current.stage === "won" || current.stage === "lost";
      // Open again without a match: no longer won or lost, and a deal is at least a qualified lead.
      const stage: LeadStage | undefined = data.state === "open" ? (matched ?? (closed ? "qualified" : undefined)) : data.state;
      Object.assign(change, value, stage && { stage });
    }
    const changed = await updateLead(leadId, { kind: "connection", id: from.id, name: "Hydrophone" }, current.version, change, tx);
    if (!changed.ok) throw new Error(`cannot follow the deal: ${changed.error}`);
    await tx.update(externalRef).set({ url, status: current.erasedAt ? null : ({ stage: line(data.stage.name) ?? "—", state: data.state, problem } satisfies DealStatus), statusAt: changedAt }).where(deal);
    return { ok: true, value: {} };
  });

type Pipelines = Extract<EventResult<"options.get">, { kind: "deals" }>["pipelines"];

/** Hydrophone's stages, read now, with what they are matched to. */
export async function readStages(connectionId: string): Promise<Result<{ pipelines: Pipelines; stages: StageMap }>> {
  const peer = z.uuid().safeParse(connectionId).success ? await peerOf(connectionId) : null;
  if (!peer) return { ok: false, error: "not_found" };
  const answer = await ask(peer, "options.get", { kind: "deals" });
  const error = await noteOutcome(connectionId, answer);
  if (answer.kind !== "delivered" || answer.result.kind !== "deals") return { ok: false, error: error ?? "bad_reply" };
  const [row] = await db.select({ settings: appConnection.settings }).from(appConnection).where(eq(appConnection.id, connectionId));
  return { ok: true, pipelines: answer.result.pipelines, stages: stageMap.safeParse(row?.settings.stages).data ?? {} };
}

/** Keeps which stage of ours each stage in Hydrophone means; used from the next change of a deal on. */
export async function saveStages(memberId: string, connectionId: string, input: unknown): Promise<Result> {
  const stages = stageMap.safeParse(input);
  if (!stages.success || !z.uuid().safeParse(connectionId).success) return { ok: false, error: "invalid" };
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.select({ settings: appConnection.settings }).from(appConnection).where(and(eq(appConnection.id, connectionId), eq(appConnection.app, "hydrophone"), eq(appConnection.state, "active"))).for("no key update");
    if (!row) return { ok: false, error: "not_found" };
    await tx.update(appConnection).set({ settings: { ...row.settings, stages: stages.data } }).where(eq(appConnection.id, connectionId));
    return { ok: true };
  });
}

import { desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, managerOffer, managerOfferAudit } from "@/db/schema";
import { aiJson } from "@/lib/ai-text";
import { db } from "@/lib/db";
import { type Audit, AUDIT_SYSTEM, auditMessage, auditSchema, type Offer, offerSchema } from "@/lib/manager/offer-rules";
import { trackedAccount } from "@/lib/manager/settings";
import { allow } from "@/lib/rate-limit";
import type { Result } from "@/lib/team";

// Feature 019 B1: the offer per ad account (null: the team's default offer), kept as rows (the latest wins), and its
// value-equation audit by the team's AI. The AI sees only the offer a member wrote: no lead data, no tokens.

const HOUR = 3_600_000;
const AUDITS_PER_HOUR = 10;
const invalid = { ok: false, error: "invalid" } as const;
const scope = (accountId: string | null) => (accountId === null ? isNull(managerOffer.adAccountId) : eq(managerOffer.adAccountId, accountId));

export type SavedOffer = { id: string; adAccountId: string | null; offer: Offer; createdAt: Date };

/** The latest offer of one scope (an account, or the team's default with null). */
export async function latestOffer(accountId: string | null): Promise<SavedOffer | null> {
  const [row] = await db
    .select({ id: managerOffer.id, adAccountId: managerOffer.adAccountId, offer: managerOffer.offer, createdAt: managerOffer.createdAt })
    .from(managerOffer)
    .where(scope(accountId))
    .orderBy(desc(managerOffer.createdAt))
    .limit(1);
  if (!row) return null;
  const offer = offerSchema.safeParse(row.offer);
  return offer.success ? { ...row, offer: offer.data } : null;
}

/** One saved offer by id (the generator's "Użyj w generatorze" prefill); null when unknown. */
export async function offerById(id: string): Promise<SavedOffer | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await db.select({ id: managerOffer.id, adAccountId: managerOffer.adAccountId, offer: managerOffer.offer, createdAt: managerOffer.createdAt }).from(managerOffer).where(eq(managerOffer.id, id));
  const offer = row && offerSchema.safeParse(row.offer);
  return row && offer?.success ? { ...row, offer: offer.data } : null;
}

/** An account's offer, else the team's default (what the builder and the audit start from). */
export async function offerFor(accountId: string): Promise<SavedOffer | null> {
  return (await latestOffer(accountId)) ?? latestOffer(null);
}

/** A new offer row for an account (or the default with null), with an `offer_saved` event. */
export async function saveOffer(memberId: string, accountId: unknown, input: unknown): Promise<Result<{ id: string }>> {
  const parsed = offerSchema.safeParse(input);
  const account = accountId === null ? null : await trackedAccount(accountId);
  if (!parsed.success || (accountId !== null && !account)) return invalid;
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(managerOffer).values({ adAccountId: account?.id ?? null, offer: parsed.data, createdById: memberId }).returning({ id: managerOffer.id });
    await tx.insert(accountEvent).values({ type: "offer_saved", actorId: memberId, detail: `${account ? account.name.slice(0, 80) : "default"} · ${(parsed.data.offerName || parsed.data.offer).slice(0, 80)}` });
    return { ok: true as const, id: row.id };
  });
}

export type SavedAudit = { id: string; offerId: string | null; result: Audit; model: string; cost: number; createdAt: Date };

/** The latest audit of one scope. */
export async function latestAudit(accountId: string | null): Promise<SavedAudit | null> {
  const [row] = await db
    .select({ id: managerOfferAudit.id, offerId: managerOfferAudit.offerId, result: managerOfferAudit.result, model: managerOfferAudit.model, cost: managerOfferAudit.cost, createdAt: managerOfferAudit.createdAt })
    .from(managerOfferAudit)
    .where(accountId === null ? isNull(managerOfferAudit.adAccountId) : eq(managerOfferAudit.adAccountId, accountId))
    .orderBy(desc(managerOfferAudit.createdAt))
    .limit(1);
  if (!row) return null;
  const result = auditSchema.safeParse(row.result);
  return result.success ? { ...row, result: result.data, cost: Number(row.cost) } : null;
}

/**
 * "Oceń ofertę": one `aiJson` call (purpose `audit`, metered in `generation_cost`) on a saved offer; the validated
 * scorecard is stored with the offer as it was, the provider, model and cost. 10 audits per member per hour.
 */
export async function auditOffer(memberId: string, offerId: unknown, deps: { ask?: typeof aiJson } = {}): Promise<Result<{ id: string }>> {
  if (!z.uuid().safeParse(offerId).success) return invalid;
  const [row] = await db.select().from(managerOffer).where(eq(managerOffer.id, offerId as string));
  const offer = row && offerSchema.safeParse(row.offer);
  if (!row || !offer?.success) return { ok: false, error: "not_found" };
  if (!allow(`manager-audit:${memberId}`, AUDITS_PER_HOUR, HOUR)) return { ok: false, error: "rate_limited" };
  const answer = await (deps.ask ?? aiJson)({ purpose: "audit", system: AUDIT_SYSTEM, user: auditMessage(offer.data), schema: auditSchema, memberId, maxTokens: 3000 });
  if (!answer.ok) return answer;
  return db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(managerOfferAudit)
      .values({ offerId: row.id, adAccountId: row.adAccountId, offer: offer.data, result: answer.data, provider: answer.provider, model: answer.model, cost: answer.costUsd.toFixed(6), createdById: memberId })
      .returning({ id: managerOfferAudit.id });
    await tx.insert(accountEvent).values({ type: "offer_audited", actorId: memberId, detail: `${row.adAccountId ?? "default"} · ${answer.provider} ${answer.model}` });
    return { ok: true as const, id: saved.id };
  });
}

/** The latest offer of the team's default and of each account (the builder's choice). */
export async function latestOffers(accountIds: string[]): Promise<SavedOffer[]> {
  const rows = await Promise.all([null, ...accountIds].map((id) => latestOffer(id)));
  return rows.filter((r): r is SavedOffer => r !== null);
}

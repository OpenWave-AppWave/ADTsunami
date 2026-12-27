import { and, eq, inArray, isNotNull, max, ne, or, type SQLWrapper, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { ad, appConnection, campaign, externalRef, lead, oceanOutbox, type PeerApp, user } from "@/db/schema";
import { db } from "@/lib/db";
import { cut, type EventData, sameOrigin, toMinor } from "@/lib/ocean/contract";
import { resolved } from "@/lib/leads";
import { fingerprint } from "@/lib/ocean/signature";
import { derivedKeys } from "@/lib/secrets";
import type { Tx } from "@/lib/team";
import { companyIn } from "./people";
import { client } from "./peer";

// What a lead looks like to Hydrophone. The dialog shows exactly this and the worker sends exactly this.

/** One line anyone can read: no control or invisible characters, at most `max` long (contract K15). */
export const line = (text: string | null | undefined, max = 200) => cut((text ?? "").replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim(), max).trim() || null;

export type Composed = Omit<EventData<"record.send">, "target">;

const columns = {
  lead,
  adName: ad.name,
  adsetName: ad.adsetName,
  campaignName: sql<string | null>`coalesce(${campaign.name}, ${ad.campaignName})`,
};

/** The leads as events, by id; an erased one and one that is gone are missing. */
export async function composeLeads(ids: string[], conn: Tx | typeof db = db): Promise<Map<string, Composed>> {
  if (!ids.length) return new Map();
  const rows = await conn.select(columns).from(lead).leftJoin(ad, eq(ad.id, lead.adId)).leftJoin(campaign, eq(campaign.id, lead.campaignId)).where(and(inArray(lead.id, ids), resolved));
  const named = (id: string | null, name: string | null) => (id ? { id, name: line(name, 500) ?? "" } : null);
  return new Map(
    rows.flatMap(({ lead: l, adName, adsetName, campaignName }) => {
      if (l.erasedAt) return [];
      const name = line(l.fullName);
      const company = line(companyIn(l.answers));
      const amount = l.value !== null && l.currency ? toMinor(l.value, l.currency) : null;
      const composed: Composed = {
        ref: { type: "lead", id: l.id },
        url: new URL(`/leads/${l.id}`, process.env.BETTER_AUTH_URL).href,
        person: { name, email: line(l.email, 320), phone: line(l.phone), company, title: null },
        // Never from an email or a phone, also when a form has one in the name's place: a title is read by everybody (K31).
        deal: { title: line([[name, company].find((x) => x && !/@|\d{5}/.test(x.replace(/[^\p{L}\p{N}@]/gu, ""))) ?? "Lead (ADTsunami)", line(campaignName)].filter(Boolean).join(" – ")) as string, amountMinor: amount, currency: amount === null ? null : l.currency },
        attribution: { createdAt: l.createdTime.toISOString(), platform: line(l.platform, 100), organic: l.organic, form: named(l.formId, l.formName), campaign: named(l.campaignId, campaignName), adset: named(l.adsetId, adsetName), ad: named(l.adId, adName) },
        answers: l.answers.slice(0, 50).map((a) => ({ question: cut(a.question || a.key, 500), answer: cut(a.answer, 2000) })),
        email: null,
      };
      return [[l.id, composed] as const];
    }),
  );
}

/** Fingerprints of what a member saw, the current key's first: a lead that changed before the confirmation goes back to them. */
export const printsOf = (composed: Composed): string[] => derivedKeys("ocean_outbox").map((key) => fingerprint(key, composed));

/**
 * That an app erased a lead's person. `own`: as this very lead, which it refuses for good (`erased_here`); otherwise as
 * another lead with the same email or phone, and this one it would take, with the person made anew.
 */
export type ErasedThere = { at: Date; own: boolean };

const digits = (phone: SQLWrapper) => sql`nullif(right(regexp_replace(${phone}, '\\D', '', 'g'), 9), '')`;
// Without what nobody sees in an address (`line` hides it from the member as well).
const folded = (email: SQLWrapper) => sql`nullif(lower(regexp_replace(${email}, '[\\u0001-\\u0020\\u007f-\\u00a0\\u00ad\\u061c\\u180e\\u200b-\\u200f\\u2028-\\u202f\\u2060-\\u206f\\ufeff]', '', 'g')), '')`;

/** The leads whose person the app that is connected now has erased, and when it last did. */
export async function erasedThere(app: PeerApp, leadIds: string[], conn: Tx | typeof db = db): Promise<Map<string, ErasedThere>> {
  if (!leadIds.length) return new Map();
  const gone = alias(lead, "gone");
  const rows = await conn
    .select({ id: lead.id, at: max(externalRef.erasedAt), own: sql<boolean>`bool_or(${gone.id} = ${lead.id})` })
    .from(externalRef)
    .innerJoin(appConnection, and(eq(appConnection.id, externalRef.connectionId), eq(appConnection.app, app), eq(appConnection.state, "active")))
    .innerJoin(gone, eq(gone.id, externalRef.localId))
    .innerJoin(lead, or(eq(lead.id, gone.id), eq(folded(lead.email), folded(gone.email)), eq(digits(lead.phone), digits(gone.phone))))
    // A deal can be deleted without its person.
    .where(and(isNotNull(externalRef.erasedAt), ne(externalRef.remoteType, "deal"), inArray(lead.id, leadIds)))
    .groupBy(lead.id);
  return new Map(rows.map(({ id, at, own }) => [id, { at: at as Date, own }]));
}

/** Why a lead may not go to an app that erased its person; `seen`: the erasure a member saw and sent the lead in spite of. */
export const refusal = (gone: ErasedThere | undefined, seen: unknown): "erased_here" | "erased_there" | null =>
  !gone ? null : gone.own ? "erased_here" : gone.at.toISOString() === seen ? null : "erased_there";

/** The deal as Hydrophone last told; `problem`: what keeps the lead from following it. */
export const dealStatus = z.object({ stage: z.string(), state: z.enum(["open", "won", "lost"]), problem: z.enum(["value"]).nullable() });
export type DealStatus = z.infer<typeof dealStatus>;

/** Where a lead stands with Hydrophone; missing when it was never sent over the connection that is active now. */
export type SendState = { state: "sending" } | { state: "failed"; error: string; /** Every attempt failed: the same event can go again. Otherwise it was refused. */ again: boolean } | { state: "sent"; url: string | null; /** The deal as Hydrophone last told; null until its first change. */ deal: DealStatus | null } | { /** The deal was deleted there: the lead keeps its own stage again. Hydrophone does not take it a second time. */ state: "deal_deleted" };

/** Deleted in Hydrophone: sending the lead again would only be refused (`erased_here`). */
export const refusedForGood = (state: SendState | undefined) => state?.state === "deal_deleted" || (state?.state === "failed" && state.error === "erased_here");

export async function sendStates(leadIds: string[], conn: Tx | typeof db = db): Promise<Map<string, SendState>> {
  if (!leadIds.length) return new Map();
  const active = sql`${appConnection.state} = 'active' and ${appConnection.app} = 'hydrophone'`;
  const [refs, sends] = await Promise.all([
    conn
      .select({ id: externalRef.localId, url: externalRef.url, status: externalRef.status, erasedAt: externalRef.erasedAt })
      .from(externalRef)
      .innerJoin(appConnection, eq(appConnection.id, externalRef.connectionId))
      .where(sql`${active} and ${externalRef.remoteType} = 'deal' and ${inArray(externalRef.localId, leadIds)}`),
    conn
      .selectDistinctOn([oceanOutbox.subjectId], { id: oceanOutbox.subjectId, state: oceanOutbox.state, error: oceanOutbox.errorCode })
      .from(oceanOutbox)
      .innerJoin(appConnection, eq(appConnection.id, oceanOutbox.connectionId))
      .where(sql`${active} and ${oceanOutbox.type} = 'record.send' and ${inArray(oceanOutbox.subjectId, leadIds)}`)
      .orderBy(oceanOutbox.subjectId, sql`${oceanOutbox.occurredAt} desc`),
  ]);
  const states = new Map<string, SendState>();
  for (const r of refs) if (r.erasedAt) states.set(r.id, { state: "deal_deleted" });
  for (const s of sends) if (s.state !== "delivered") states.set(s.id, s.state === "pending" ? { state: "sending" } : { state: "failed", error: s.error ?? "generic", again: s.state === "dead" });
  for (const r of refs) if (!r.erasedAt) states.set(r.id, { state: "sent", url: r.url, deal: dealStatus.safeParse(r.status).data ?? null });
  return states;
}

/** A link from the other app, kept only when it leads there (or, in local tests, to its port on this machine). */
export function linkFrom(url: string, baseUrl: string): string | null {
  const { href, hostname } = new URL(url);
  // As long as the lead's CRM link may be.
  return href.length <= 500 && (sameOrigin(href, baseUrl) || (client.testHosts?.length && hostname === "localhost")) ? href : null;
}

export const actorOf = async (id: string | null) => (id ? ((await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, id)))[0] ?? null) : null);

import { and, eq, exists, inArray, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, adAccount, adAccountReach, campaign, metaConnection } from "@/db/schema";
import { campaignStatus } from "@/lib/ad-status";
import { breakConnection } from "@/lib/connections";
import { importZernioLead, pollZernioSoon } from "@/lib/leads-import";
import type { Tx } from "@/lib/team";
import { zernioLead } from "@/lib/zernio";

const id = z.string().max(100);
const actId = z.string().regex(/^(act_)?\d{1,32}$/).transform((v) => v.replace(/^act_/, ""));
const envelope = z.object({ id: id.optional(), type: z.string().max(100), createdAt: z.string().max(40).optional(), test: z.boolean().optional(), data: z.unknown() });
const accountObject = z.object({ object: z.object({ id }) });

const EVENTS = {
  "account.disconnected": accountObject.extend({ reason: z.object({ code: z.string().max(100).nullable().optional() }).nullable().optional() }),
  "account.ads.initial_sync_completed": accountObject.extend({ sync: z.object({ status: z.string().max(40).optional(), errorCategory: z.string().max(100).nullable().optional() }).optional() }),
  "account.ads.sync_failed": accountObject.extend({ adAccount: z.object({ platformAdAccountId: actId }), sync: z.object({ errorCategory: z.string().max(100).nullable().optional() }).optional() }),
  "account.ads.sync_recovered": accountObject.extend({ adAccount: z.object({ platformAdAccountId: actId }) }),
  "ad_account.status_changed": z.object({ object: z.object({ platformAdAccountId: actId.optional() }).passthrough() }),
  "campaign.status_changed": z.object({
    object: z.object({ platformCampaignId: z.string().max(40).optional(), platformAdSetId: z.unknown().optional(), platformAdId: z.unknown().optional() }).passthrough(),
    status: z.object({ current: z.string().max(50) }).optional(),
  }),
  // The full lead, or (when Zernio truncates the payload) only its ids.
  "lead.received": z.object({ object: z.unknown() }),
} as const;
type EventType = keyof typeof EVENTS;

/** What an event asked for that needs Zernio (done after the response): connections whose ad accounts to list again. */
export type Followup = { relist: string[] };

/** Our Zernio connection for a Zernio account id, or null when it is not one of ours (SR-004). */
async function ourConnection(tx: Tx, zernioAccountId: string) {
  const [row] = await tx
    .select({ id: metaConnection.id, updatedAt: metaConnection.updatedAt })
    .from(metaConnection)
    .where(and(eq(metaConnection.kind, "zernio"), eq(metaConnection.zernioAccountId, zernioAccountId)));
  return row ?? null;
}

/** Lists the connection again at the next tick (or right after the response); the listing reads statuses from Zernio. */
async function relistDue(tx: Tx, connectionIds: string[]) {
  if (connectionIds.length) await tx.update(metaConnection).set({ accountsListedAt: null }).where(inArray(metaConnection.id, connectionIds));
}

/** Asks the worker to sync the tracked accounts of a connection (or one account) at its next tick. */
async function requestSyncs(tx: Tx, connectionId: string, adAccountId?: string) {
  await tx
    .update(adAccount)
    .set({ syncRequestedAt: new Date() })
    .where(and(eq(adAccount.connectionId, connectionId), eq(adAccount.tracked, true), adAccountId ? eq(adAccount.id, adAccountId) : undefined));
}

async function reachedBy(tx: Tx, connectionId: string, adAccountId: string) {
  const [row] = await tx.select({ id: adAccountReach.adAccountId }).from(adAccountReach).where(and(eq(adAccountReach.connectionId, connectionId), eq(adAccountReach.adAccountId, adAccountId)));
  return Boolean(row);
}

const log = (tx: Tx, type: string, subject: string) => tx.insert(accountEvent).values({ type: "zernio_webhook_event", detail: `${type} · ${subject}`.slice(0, 300) });

/**
 * Applies one verified delivery inside the caller's transaction (research R2). Payload ids only pick among this
 * deployment's own rows; anything unknown, malformed or not ours changes nothing. Statuses other than a campaign's are
 * read again from Zernio instead of being copied from the payload.
 */
export async function applyZernioEvent(tx: Tx, body: unknown, now = new Date()): Promise<Followup> {
  const none: Followup = { relist: [] };
  const event = envelope.safeParse(body);
  if (!event.success || event.data.test || !Object.hasOwn(EVENTS, event.data.type)) return none;
  const type = event.data.type as EventType;
  const parsed = EVENTS[type].safeParse(event.data.data);
  if (!parsed.success) return none;
  const createdAt = event.data.createdAt && !Number.isNaN(Date.parse(event.data.createdAt)) ? new Date(Math.min(Date.parse(event.data.createdAt), now.getTime())) : now;

  switch (type) {
    case "account.disconnected": {
      const data = parsed.data as z.infer<(typeof EVENTS)[typeof type]>;
      const connection = await ourConnection(tx, data.object.id);
      // Older than the connection's last change: a reconnect happened since (redeliveries run for 30 days).
      if (!connection || createdAt <= connection.updatedAt) return none;
      if (await breakConnection(tx, connection.id, "zernio_disconnected")) await log(tx, type, connection.id);
      return none;
    }
    case "account.ads.initial_sync_completed": {
      const data = parsed.data as z.infer<(typeof EVENTS)[typeof type]>;
      const connection = await ourConnection(tx, data.object.id);
      if (!connection) return none;
      if (data.sync?.status === "failure") {
        if (data.sync.errorCategory === "token_invalid" && (await breakConnection(tx, connection.id, "reconnect_required"))) await log(tx, type, connection.id);
        return none;
      }
      await relistDue(tx, [connection.id]);
      await requestSyncs(tx, connection.id);
      return { relist: [connection.id] };
    }
    case "account.ads.sync_failed":
    case "account.ads.sync_recovered": {
      const data = parsed.data as z.infer<(typeof EVENTS)["account.ads.sync_failed"]>;
      const connection = await ourConnection(tx, data.object.id);
      const account = data.adAccount.platformAdAccountId;
      if (!connection || !(await reachedBy(tx, connection.id, account))) return none;
      const failed = type === "account.ads.sync_failed";
      await tx
        .update(adAccount)
        .set({ zernioSyncProblem: failed ? (data.sync?.errorCategory ?? "unknown") : null, updatedAt: now })
        .where(eq(adAccount.id, account));
      if (!failed) await requestSyncs(tx, connection.id, account);
      await log(tx, type, `act_${account}`);
      return none;
    }
    case "ad_account.status_changed": {
      const data = parsed.data as z.infer<(typeof EVENTS)[typeof type]>;
      const account = data.object.platformAdAccountId;
      // Truncated object: which account is unknown, so every Zernio connection lists again.
      const connections = account
        ? await tx
            .select({ id: adAccountReach.connectionId })
            .from(adAccountReach)
            .innerJoin(metaConnection, eq(metaConnection.id, adAccountReach.connectionId))
            .where(and(eq(adAccountReach.adAccountId, account), eq(metaConnection.kind, "zernio")))
        : await tx.select({ id: metaConnection.id }).from(metaConnection).where(eq(metaConnection.kind, "zernio"));
      const ids = connections.map((c) => c.id);
      await relistDue(tx, ids);
      return { relist: ids };
    }
    case "campaign.status_changed": {
      const data = parsed.data as z.infer<(typeof EVENTS)[typeof type]>;
      const { platformCampaignId, platformAdSetId, platformAdId } = data.object;
      // Ad sets and ads carry their campaign's id too: only a campaign's own change counts.
      const status = campaignStatus(data.status?.current);
      if (!platformCampaignId || platformAdSetId || platformAdId || !status) return none;
      const [changed] = await tx
        .update(campaign)
        .set({ status, statusAt: createdAt, updatedAt: now })
        // Only of an ad account the team reaches through Zernio: it has no say about the others.
        .where(and(eq(campaign.id, platformCampaignId), exists(tx.select({ id: adAccountReach.connectionId }).from(adAccountReach).innerJoin(metaConnection, eq(metaConnection.id, adAccountReach.connectionId)).where(and(eq(adAccountReach.adAccountId, campaign.adAccountId), eq(metaConnection.kind, "zernio")))), or(isNull(campaign.statusAt), lt(campaign.statusAt, createdAt))))
        .returning({ id: campaign.id });
      if (changed) await log(tx, type, `${platformCampaignId} → ${status}`);
      return none;
    }
    case "lead.received": {
      const data = parsed.data as z.infer<(typeof EVENTS)[typeof type]>;
      const full = zernioLead.safeParse(data.object);
      if (full.success) await importZernioLead(tx, full.data, now);
      else await pollZernioSoon(tx);
      return none;
    }
  }
}

/** The delivery's type for the processed-delivery row (≤ 100 chars), whatever the body is. */
export function eventType(body: unknown): string {
  const parsed = z.object({ type: z.string().max(100) }).safeParse(body);
  return parsed.success ? parsed.data.type : "unknown";
}


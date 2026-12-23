import { createHash } from "node:crypto";
import { eq, max, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, appSetting, user, zernioDelivery } from "@/db/schema";
import type { ProviderError } from "@/lib/ads-types";
import { deploymentId, removeZernioKey, saveZernioKey, zernioProfiles, zernioSetting } from "@/lib/connections";
import { db } from "@/lib/db";
import { zernioWebhookAddress } from "@/lib/public-url";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { newSecret } from "@/lib/ocean/signature";
import { type Result, type SignedIn, type Tx } from "@/lib/team";
import * as zernio from "@/lib/zernio";

const AAD = "app_setting:zernio_webhook:secret";
const stored = z.object({ webhookId: z.string(), url: z.string(), secret: z.string(), workspaceId: z.string() });
type Stored = z.infer<typeof stored>;
const PANEL_TIMEOUT_MS = 5_000;

const webhookName = (id: string) => `ADTsunami ${id.slice(0, 8)}`;
const codeOf = (error: ProviderError) => (error.kind === "rate_limited" ? "rate_limited" : error.kind === "transient" ? "zernio_unavailable" : error.code);

async function load(tx: Tx | typeof db = db, lock = false): Promise<Stored | null> {
  const query = tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "zernio_webhook"));
  const [row] = lock ? await query.for("update") : await query;
  return row ? stored.parse(JSON.parse(row.value)) : null;
}

/** The signing secret deliveries are checked with, or null when no webhook is set up. Server only. */
export async function webhookSigningSecret(): Promise<string | null> {
  const row = await load();
  return row ? decryptSecret(row.secret, AAD) : null;
}

const keyChanged = { ok: false, error: "webhook_busy" } as const;
/** Whether the key the setup works with is still the team's, held until the setup is saved: a removed key leaves no webhook. */
async function keyIsStill(tx: Tx, { key, workspaceId }: { key: string; workspaceId: string }) {
  const now = await zernioSetting(tx, true);
  return now?.key === key && now.workspaceId === workspaceId;
}

async function save(tx: Tx, value: Stored, memberId: string | null, detail: string) {
  const row = { value: JSON.stringify(value), updatedById: memberId, updatedAt: new Date() };
  await tx.insert(appSetting).values({ name: "zernio_webhook", ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
  await tx.insert(accountEvent).values({ type: "zernio_webhook_set_up", actorId: memberId, detail });
}

/**
 * Creates or repairs this deployment's one webhook at Zernio (research R1): the known one is pointed at the current
 * address and turned on (its secret kept, so retries in flight still verify); a lost one is found by name and adopted;
 * otherwise a new one is created with a fresh secret. `renew` (a new key) keeps no secret: whoever had the old key could
 * read it. Runs under a lock: two members pressing at once make one webhook.
 */
export async function setUpWebhook(memberId: string | null, api: typeof zernio = zernio, { renew = false } = {}): Promise<Result> {
  const address = zernioWebhookAddress();
  if (!address.reachable) return { ok: false, error: "webhook_not_public" };
  const setting = await zernioSetting();
  if (!setting) return { ok: false, error: "not_found" };
  return db.transaction(async (tx) => {
    const [{ locked }] = (await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext('zernio_webhook')) as locked`)).rows;
    if (!locked) return { ok: false, error: "webhook_busy" };
    const known = await load(tx, true);
    const keep = (webhookId: string, secret: string) => ({ webhookId, url: address.url, secret, workspaceId: setting.workspaceId });

    if (known && !renew && known.workspaceId === setting.workspaceId) {
      const repaired = await api.repairWebhook(setting.key, known.webhookId, address.url, zernioProfiles(setting));
      if (!repaired.ok) return { ok: false, error: codeOf(repaired.error) };
      if (repaired.value) {
        if (!(await keyIsStill(tx, setting))) return keyChanged;
        await save(tx, { ...known, url: address.url }, memberId, `repaired ${known.webhookId}`);
        return { ok: true };
      }
    }

    const name = webhookName(await deploymentId());
    const found = await api.findWebhooks(setting.key, name);
    // A profile-scoped key may not list webhooks: create without looking.
    if (!found.ok && !(found.error.kind === "invalid" && found.error.code === "zernio_webhook_forbidden")) return { ok: false, error: codeOf(found.error) };
    const matches = found.ok ? found.value.matches : [];
    for (const [index, match] of matches.entries()) {
      const secret = index === 0 && !renew ? await api.webhookSecret(setting.key, match.id) : null;
      if (secret?.ok && secret.value) {
        const repaired = await api.repairWebhook(setting.key, match.id, address.url, zernioProfiles(setting));
        if (!repaired.ok) return { ok: false, error: codeOf(repaired.error) };
        if (!repaired.value) continue;
        for (const extra of matches.slice(1)) await api.deleteWebhook(setting.key, extra.id);
        if (!(await keyIsStill(tx, setting))) return keyChanged;
        await save(tx, keep(match.id, encryptSecret(secret.value, AAD)), memberId, `adopted ${match.id}`);
        return { ok: true };
      }
      // One we cannot read the secret of cannot be verified: replace it.
      const deleted = await api.deleteWebhook(setting.key, match.id);
      if (!deleted.ok) return { ok: false, error: codeOf(deleted.error) };
    }

    const secret = newSecret();
    const idempotencyKey = `webhook-${await deploymentId()}-${createHash("sha256").update(secret).digest("hex").slice(0, 16)}`;
    const created = await api.createWebhook(setting.key, { name, url: address.url, secret, profileIds: zernioProfiles(setting) }, idempotencyKey);
    if (!created.ok) {
      const full = found.ok && found.value.total >= 50 && created.error.kind === "invalid" && created.error.code.startsWith("zernio_invalid_field_value");
      return { ok: false, error: full ? "zernio_webhook_limit" : codeOf(created.error) };
    }
    if (!(await keyIsStill(tx, setting))) {
      await api.deleteWebhook(setting.key, created.value.id);
      return keyChanged;
    }
    await save(tx, keep(created.value.id, encryptSecret(secret, AAD)), memberId, `created ${created.value.id}`);
    return { ok: true };
  });
}

/** After a new Zernio profile: a configured webhook is widened to it (its leads would otherwise arrive by sync only). */
export async function widenWebhook(memberId: string, api: typeof zernio = zernio): Promise<Result> {
  if (!(await load())) return { ok: true };
  return setUpWebhook(memberId, api);
}

/**
 * Deletes the webhook at Zernio with `key` (best effort: a key that cannot reach it any more must not block anything)
 * and forgets it. Used by "Remove webhooks" and before the Zernio key is removed or replaced.
 */
export async function removeWebhook(memberId: string | null, key?: string, api: typeof zernio = zernio): Promise<Result> {
  const known = await load();
  if (!known) return { ok: false, error: "not_found" };
  const apiKey = key ?? (await zernioSetting())?.key;
  if (apiKey) {
    const deleted = await api.deleteWebhook(apiKey, known.webhookId);
    if (!deleted.ok) console.error(`zernio webhook ${known.webhookId} not deleted: ${codeOf(deleted.error)}`);
  }
  await db.transaction(async (tx) => {
    await tx.delete(appSetting).where(eq(appSetting.name, "zernio_webhook"));
    await tx.insert(accountEvent).values({ type: "zernio_webhook_removed", actorId: memberId, detail: known.webhookId });
  });
  return { ok: true };
}

/** Asks Zernio for one signed test delivery; `delivered` says whether our endpoint accepted it. */
export async function sendTestEvent(api: typeof zernio = zernio): Promise<Result<{ delivered: boolean }>> {
  const [known, setting] = await Promise.all([load(), zernioSetting()]);
  if (!known || !setting) return { ok: false, error: "not_found" };
  const result = await api.testWebhook(setting.key, known.webhookId);
  return result.ok ? { ok: true, delivered: result.value } : { ok: false, error: codeOf(result.error) };
}

export type WebhookState = "not_public" | "not_set_up" | "active" | "turned_off_by_zernio" | "turned_off" | "elsewhere" | "missing" | "unknown";

/** What the Webhooki section shows: the state (read live from Zernio, 5 s), the last event and failed deliveries. */
export async function webhookPanel(api: typeof zernio = zernio) {
  const address = zernioWebhookAddress();
  const [known, setting, [last], [meta]] = await Promise.all([
    load(),
    zernioSetting(),
    db.select({ at: max(zernioDelivery.receivedAt) }).from(zernioDelivery),
    db.select({ updatedAt: appSetting.updatedAt, updatedBy: user.name }).from(appSetting).leftJoin(user, eq(user.id, appSetting.updatedById)).where(eq(appSetting.name, "zernio_webhook")),
  ]);
  const base = { address: address.url, lastEventAt: last?.at ?? null, updatedAt: meta?.updatedAt ?? null, updatedBy: meta?.updatedBy ?? null, failed: null as { count: number; more: boolean } | null };
  if (!address.reachable) return { ...base, state: "not_public" as WebhookState };
  if (!known || !setting) return { ...base, state: "not_set_up" as WebhookState };
  const [live, failed] = await Promise.all([api.getWebhook(setting.key, known.webhookId, PANEL_TIMEOUT_MS), api.failedDeliveries(setting.key, known.webhookId, PANEL_TIMEOUT_MS)]);
  const withFailed = { ...base, failed: failed.ok ? failed.value : null };
  if (!live.ok) return { ...withFailed, state: "unknown" as WebhookState };
  if (!live.value) return { ...withFailed, state: "missing" as WebhookState };
  if (!live.value.isActive) return { ...withFailed, state: (live.value.disabledReason?.startsWith("auto") ? "turned_off_by_zernio" : "turned_off") as WebhookState };
  if (live.value.url !== address.url) return { ...withFailed, state: "elsewhere" as WebhookState, elsewhere: live.value.url };
  return { ...withFailed, state: "active" as WebhookState };
}

/**
 * Saves the Zernio key, then sets the webhook up (FR-001). Another key gets a webhook with another secret; the old one is
 * deleted first, with the previous key when the new one is of another workspace and cannot reach it. The key stays saved whatever happens to the webhook.
 */
export async function saveKeyWithWebhook(key: string, by: SignedIn, deps: { save?: typeof saveZernioKey; api?: typeof zernio } = {}): Promise<Result<{ webhook: string }>> {
  const previous = await zernioSetting();
  const saved = await (deps.save ?? saveZernioKey)(key, by);
  if (!saved.ok) return saved;
  const current = await zernioSetting();
  const renew = previous?.key !== current?.key;
  if (previous && current && renew && (await load())) await removeWebhook(by.id, previous.workspaceId === current.workspaceId ? current.key : previous.key, deps.api);
  if (!zernioWebhookAddress().reachable) return { ok: true, webhook: "webhook_not_public" };
  const webhook = await setUpWebhook(by.id, deps.api, { renew });
  return { ok: true, webhook: webhook.ok ? "set_up" : webhook.error };
}

/** Deletes the webhook with the key it was made with, then removes the key (FR-005). */
export async function removeKeyWithWebhook(memberId: string, api: typeof zernio = zernio): Promise<Result> {
  if (await load()) await removeWebhook(memberId, undefined, api);
  return removeZernioKey(memberId);
}

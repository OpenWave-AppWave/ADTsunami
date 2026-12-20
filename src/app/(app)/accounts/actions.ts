"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { removeAdAccount, requestSync, restoreAdAccount, setSource, setTracked } from "@/lib/ad-accounts";
import { requestBackfill } from "@/lib/ad-backfill";
import { applyBulkPause, BULK_PAUSE_MAX, bulkPauseRequest, previewBulkPause } from "@/lib/ad-changes";
import { createView, deleteView, renameView } from "@/lib/analysis-views";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";

const accountId = z.string().regex(/^\d{1,32}$/);

export async function setTrackedAction(id: string, tracked: boolean) {
  const { user } = await requireMember();
  const parsed = z.object({ id: accountId, tracked: z.boolean() }).safeParse({ id, tracked });
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(setTracked(parsed.data.id, parsed.data.tracked, user.id));
  revalidatePath("/accounts", "layout");
  return result;
}

export async function setSourceAction(id: string, connectionId: string) {
  const { user } = await requireMember();
  if (!allow(`ads-source:${user.id}`, 20, 60 * 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.object({ id: accountId, connectionId: z.uuid() }).safeParse({ id, connectionId });
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(setSource(parsed.data.id, parsed.data.connectionId, user.id));
  revalidatePath("/accounts", "layout");
  return result;
}

/** Asks the worker for a fresh sync (1 per account per 5 minutes, 20 per member per hour). */
export async function requestRefreshAction(id: string) {
  const { user } = await requireMember();
  const parsed = accountId.safeParse(id);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(requestSync(parsed.data, user.id));
  revalidatePath(`/accounts/${parsed.data}`);
  return result;
}

/** "Fetch older data" (feature 020): asks the worker to read older months; idempotent while one runs. */
export async function requestBackfillAction(id: string) {
  const { user } = await requireMember();
  const parsed = accountId.safeParse(id);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(requestBackfill(parsed.data, user.id));
  revalidatePath(`/accounts/${parsed.data}`);
  return result;
}

/**
 * "Pause selected" (feature 020): every selected ad of the account read live now (`runLong`). Each ad counts against the
 * same 30 live reads a minute as one change's dialog, so a bulk dialog cannot read faster than single ones.
 */
export async function previewBulkPauseAction(id: string, adIds: string[]) {
  const { user } = await requireMember();
  const parsed = z.object({ id: accountId, adIds: z.array(accountId).min(1).max(100) }).safeParse({ id, adIds });
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const ads = [...new Set(parsed.data.adIds)];
  if (ads.length > BULK_PAUSE_MAX) return { ok: false, error: "too_many_ads" } as const;
  if (!ads.every(() => allow(`ad-change-preview:${user.id}`, 30, 60_000))) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(previewBulkPause(user.id, parsed.data.id, parsed.data.adIds));
}

/** Confirms a bulk pause: one 014 change per previewed ad, each with its own history row and outcome. */
export async function applyBulkPauseAction(items: unknown) {
  const { user } = await requireMember();
  const parsed = bulkPauseRequest.safeParse(items);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const results = await withoutQueryValues(applyBulkPause(user.id, parsed.data));
  if (results.some((r) => r.outcome.ok)) revalidatePath("/", "layout");
  return { ok: true, results } as const;
}

/** Saves the analysis filters under a name for the whole team (feature 020). */
export async function createViewAction(name: string, query: string) {
  const { user } = await requireMember();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
  const result = await withoutQueryValues(createView(user.id, { name, query }, today));
  if (result.ok) revalidatePath("/accounts", "layout");
  return result;
}

export async function renameViewAction(id: string, name: string) {
  await requireMember();
  const result = await withoutQueryValues(renameView({ id, name }));
  if (result.ok) revalidatePath("/accounts", "layout");
  return result;
}

export async function deleteViewAction(id: string) {
  await requireMember();
  const result = await withoutQueryValues(deleteView(id));
  if (result.ok) revalidatePath("/accounts", "layout");
  return result;
}

export async function removeAdAccountAction(id: string) {
  const { user } = await requireMember();
  const parsed = accountId.safeParse(id);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(removeAdAccount(parsed.data, user.id));
  revalidatePath("/accounts", "layout");
  return result;
}

export async function restoreAdAccountAction(id: string) {
  const { user } = await requireMember();
  const parsed = accountId.safeParse(id);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(restoreAdAccount(parsed.data, user.id));
  revalidatePath("/accounts", "layout");
  return result;
}
